import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin, ViteDevServer, PreviewServer } from 'vite';
import { WebSocketServer, WebSocket } from 'ws';

interface ConnectedClient {
  id: string;
  ws: WebSocket;
  studioReady: boolean;
  gpuBackend: string | null;
  connectedAt: number;
  lastSeenAt: number;
}

interface PendingRpc {
  id: string;
  clientId: string;
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface VideoSession {
  id: string;
  dir: string;
  targetPath: string;
  fps: number;
  width: number;
  height: number;
  crf: number;
  preset: string;
  frameCount: number;
  createdAt: number;
  lastUpdatedAt: number;
}

const VALID_FFMPEG_PRESETS = new Set([
  'ultrafast',
  'superfast',
  'veryfast',
  'faster',
  'fast',
  'medium',
  'slow',
  'slower',
  'veryslow',
]);

function resolveFfmpegBin(): string | null {
  const candidates = [
    process.env.FFMPEG_BIN,
    '/opt/homebrew/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
    'ffmpeg',
  ].filter((x): x is string => Boolean(x && x.trim()));

  for (const bin of candidates) {
    try {
      const res = spawnSync(bin, ['-version'], { timeout: 2500, stdio: 'pipe' });
      if (res.status === 0) return bin;
    } catch {
      // try next candidate
    }
  }
  return null;
}

function runFfmpegEncode(bin: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const stderrChunks: Buffer[] = [];
    child.stderr?.on('data', (chunk) => {
      stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        const stderr = Buffer.concat(stderrChunks).toString('utf8').slice(-2000);
        reject(new Error(`ffmpeg exited with code ${code}: ${stderr || 'unknown error'}`));
      }
    });
  });
}

export interface FacadeBridgePluginOptions {
  projectDir?: string;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}

async function readBodyBuffer(req: IncomingMessage, maxBytes = 128 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error(`Payload exceeds ${maxBytes} bytes limit.`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const buf = await readBodyBuffer(req, 8 * 1024 * 1024);
  if (buf.length === 0) return {};
  return JSON.parse(buf.toString('utf8')) as Record<string, unknown>;
}

function sanitizeFilename(raw: string | null | undefined, fallback: string): string {
  const cleaned = (raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^\.+/, '');
  return cleaned || fallback;
}

function atomicWriteFile(targetPath: string, data: Buffer | string): void {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, data);
  fs.renameSync(tmpPath, targetPath);
}

export function facadeBridgePlugin(options: FacadeBridgePluginOptions = {}): Plugin {
  const projectDir = path.resolve(options.projectDir ?? process.cwd());
  const bridgeDir = path.join(projectDir, '.bridge');
  const lastStatePath = path.join(bridgeDir, 'last-state.json');
  const scenesDir = path.join(projectDir, 'scenes');
  const screenshotsDir = path.join(projectDir, 'exports', 'screenshots');
  const modelsDir = path.join(projectDir, 'exports', 'models');
  const videosDir = path.join(projectDir, 'exports', 'videos');
  const videoTmpBaseDir = path.join(bridgeDir, 'video-tmp');
  const ffmpegBin = resolveFfmpegBin();

  const clients = new Map<string, ConnectedClient>();
  const pendingRpcs = new Map<string, PendingRpc>();
  const videoSessions = new Map<string, VideoSession>();
  let lastCachedState: Record<string, unknown> | null = null;
  const attachedServers = new WeakSet<object>();

  try {
    if (fs.existsSync(lastStatePath)) {
      lastCachedState = JSON.parse(fs.readFileSync(lastStatePath, 'utf8')) as Record<string, unknown>;
    }
  } catch {
    lastCachedState = null;
  }

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 128 * 1024 * 1024,
  });

  const persistCachedState = (state: Record<string, unknown>) => {
    lastCachedState = state;
    try {
      atomicWriteFile(lastStatePath, JSON.stringify(state, null, 2));
    } catch {
      // Non-fatal cache write failure
    }
  };

  wss.on('connection', (ws) => {
    const clientId = crypto.randomUUID();
    const client: ConnectedClient = {
      id: clientId,
      ws,
      studioReady: false,
      gpuBackend: null,
      connectedAt: Date.now(),
      lastSeenAt: Date.now(),
    };
    clients.set(clientId, client);

    ws.on('message', (raw) => {
      client.lastSeenAt = Date.now();
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = msg.type;
      if (type === 'hello' || type === 'state_update') {
        if (typeof msg.studioReady === 'boolean') client.studioReady = msg.studioReady;
        if (typeof msg.gpuBackend === 'string' || msg.gpuBackend === null) {
          client.gpuBackend = msg.gpuBackend as string | null;
        }
        if (msg.state && typeof msg.state === 'object') {
          persistCachedState(msg.state as Record<string, unknown>);
        }
        return;
      }

      if (type === 'rpc_result') {
        const reqId = typeof msg.id === 'string' ? msg.id : '';
        const pending = pendingRpcs.get(reqId);
        if (!pending) return;
        pendingRpcs.delete(reqId);
        clearTimeout(pending.timer);
        if (msg.ok) {
          if (
            msg.result &&
            typeof msg.result === 'object' &&
            'boxes' in (msg.result as Record<string, unknown>)
          ) {
            persistCachedState(msg.result as Record<string, unknown>);
          }
          pending.resolve(msg.result);
        } else {
          const errMsg =
            typeof msg.error === 'string' ? msg.error : 'Browser RPC execution failed.';
          pending.reject(new Error(errMsg));
        }
      }
    });

    ws.on('close', () => {
      clients.delete(clientId);
      for (const [reqId, pending] of pendingRpcs.entries()) {
        if (pending.clientId === clientId) {
          pendingRpcs.delete(reqId);
          clearTimeout(pending.timer);
          pending.reject(new Error('Browser tab disconnected while executing RPC.'));
        }
      }
    });

    ws.on('error', () => {
      // Handled by close
    });
  });

  const pickActiveClient = (requireReady = true): ConnectedClient | null => {
    const open = Array.from(clients.values()).filter((c) => c.ws.readyState === WebSocket.OPEN);
    if (open.length === 0) return null;
    const ready = open.filter((c) => c.studioReady);
    const pool = ready.length > 0 ? ready : requireReady ? [] : open;
    if (pool.length === 0) return null;
    pool.sort((a, b) => b.lastSeenAt - a.lastSeenAt || b.connectedAt - a.connectedAt);
    return pool[0];
  };

  const invokeBrowserRpc = (
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 25000,
    requireReady = method !== 'get_state'
  ): Promise<unknown> => {
    const client = pickActiveClient(requireReady);
    if (!client) {
      const hasAnyOpen = Array.from(clients.values()).some((c) => c.ws.readyState === WebSocket.OPEN);
      if (hasAnyOpen && requireReady) {
        return Promise.reject(
          new Error(
            'STUDIO_WARMING_UP: Browser tab is connected at http://localhost:5188 but WebGPU assets are still warming up. Retry shortly.'
          )
        );
      }
      return Promise.reject(
        new Error(
          'NO_BROWSER_CLIENT: No open Facade Crafter browser tab connected to Bridge. Open http://localhost:5188 or call start_studio(open_browser=true).'
        )
      );
    }

    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRpcs.delete(id);
        reject(new Error(`RPC "${method}" timed out after ${timeoutMs}ms.`));
      }, timeoutMs);

      pendingRpcs.set(id, { id, clientId: client.id, resolve, reject, timer });
      try {
        client.ws.send(JSON.stringify({ type: 'rpc', id, method, params }));
      } catch (err) {
        pendingRpcs.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };

  const attachBridge = (server: ViteDevServer | PreviewServer) => {
    if (server.httpServer && !attachedServers.has(server.httpServer)) {
      attachedServers.add(server.httpServer);
      server.httpServer.on('upgrade', (req, socket, head) => {
        const parsed = new URL(req.url ?? '/', 'http://localhost');
        if (parsed.pathname !== '/__bridge/ws') {
          return; // Leave Vite HMR and all other upgrade paths untouched!
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          wss.emit('connection', ws, req);
        });
      });
    }

    server.middlewares.use('/__bridge', async (req, res, next) => {
      try {
        const method = (req.method ?? 'GET').toUpperCase();
        const parsed = new URL(req.url ?? '/', 'http://localhost');
        const route = parsed.pathname;

        if (method === 'GET' && route === '/health') {
          const openClients = Array.from(clients.values()).filter(
            (c) => c.ws.readyState === WebSocket.OPEN
          );
          const readyClient = openClients.find((c) => c.studioReady) ?? null;
          const anyClient = openClients[0] ?? null;
          sendJson(res, 200, {
            ok: true,
            connectedClients: openClients.length,
            studioReady: Boolean(readyClient),
            gpuBackend: readyClient?.gpuBackend ?? anyClient?.gpuBackend ?? null,
            ffmpegAvailable: Boolean(ffmpegBin),
            projectDir,
            hasCachedState: Boolean(lastCachedState),
          });
          return;
        }

        if (method === 'GET' && route === '/state') {
          const client = pickActiveClient(false);
          if (client) {
            try {
              const state = await invokeBrowserRpc('get_state', {}, 8000, false);
              sendJson(res, 200, { ok: true, connected: true, state });
              return;
            } catch (err) {
              sendJson(res, 200, {
                ok: false,
                connected: true,
                error: err instanceof Error ? err.message : String(err),
                cachedState: lastCachedState,
              });
              return;
            }
          }
          sendJson(res, 200, {
            ok: Boolean(lastCachedState),
            connected: false,
            state: lastCachedState,
          });
          return;
        }

        if (method === 'POST' && route === '/rpc') {
          const body = await readJsonBody(req);
          const rpcMethod = typeof body.method === 'string' ? body.method : '';
          if (!rpcMethod) {
            sendJson(res, 400, { ok: false, error: 'Missing "method" field.' });
            return;
          }
          const params =
            body.params && typeof body.params === 'object'
              ? (body.params as Record<string, unknown>)
              : {};
          const timeoutMs =
            typeof body.timeoutMs === 'number' && body.timeoutMs > 0
              ? Math.min(600000, body.timeoutMs)
              : 30000;
          try {
            const result = await invokeBrowserRpc(rpcMethod, params, timeoutMs);
            sendJson(res, 200, { ok: true, result });
          } catch (err) {
            sendJson(res, 200, {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
          return;
        }

        if (method === 'POST' && route === '/artifact') {
          const kind = parsed.searchParams.get('kind') === 'model' ? 'model' : 'screenshot';
          const ext = kind === 'model' ? '.glb' : '.png';
          const defaultDir = kind === 'model' ? modelsDir : screenshotsDir;
          const fallbackName = `${kind}-${Date.now()}`;
          const safeName = sanitizeFilename(parsed.searchParams.get('name'), fallbackName);
          const nameWithExt = safeName.toLowerCase().endsWith(ext) ? safeName : `${safeName}${ext}`;

          const rawOutPath = parsed.searchParams.get('outputPath');
          let targetPath: string;
          if (rawOutPath && rawOutPath.trim()) {
            const resolved = path.resolve(rawOutPath.trim());
            targetPath = resolved.toLowerCase().endsWith(ext) ? resolved : `${resolved}${ext}`;
          } else {
            targetPath = path.join(defaultDir, nameWithExt);
          }

          const payload = await readBodyBuffer(req, 128 * 1024 * 1024);
          if (payload.length === 0) {
            sendJson(res, 400, { ok: false, error: 'Empty artifact body.' });
            return;
          }
          atomicWriteFile(targetPath, payload);
          sendJson(res, 200, {
            ok: true,
            kind,
            filePath: targetPath,
            bytes: payload.length,
          });
          return;
        }

        if (method === 'POST' && route === '/video/start') {
          if (!ffmpegBin) {
            sendJson(res, 500, {
              ok: false,
              error: 'Local ffmpeg binary was not found on PATH or /opt/homebrew/bin/ffmpeg.',
            });
            return;
          }

          // Clean stale sessions (> 30 minutes old)
          const cutoff = Date.now() - 30 * 60 * 1000;
          for (const [sid, sess] of videoSessions.entries()) {
            if (sess.lastUpdatedAt < cutoff) {
              videoSessions.delete(sid);
              try {
                fs.rmSync(sess.dir, { recursive: true, force: true });
              } catch {
                // ignore
              }
            }
          }

          const body = await readJsonBody(req);
          const fps = Math.min(60, Math.max(1, Math.round(Number(body.fps ?? 30) || 30)));
          const width = Math.min(3840, Math.max(128, Math.round(Number(body.width ?? 1280) || 1280)));
          const height = Math.min(2160, Math.max(128, Math.round(Number(body.height ?? 720) || 720)));
          const crf = Math.min(51, Math.max(0, Math.round(Number(body.crf ?? 19) || 19)));
          const rawPreset = typeof body.preset === 'string' ? body.preset.trim() : 'medium';
          const preset = VALID_FFMPEG_PRESETS.has(rawPreset) ? rawPreset : 'medium';

          const safeName = sanitizeFilename(
            typeof body.filename === 'string' ? body.filename : undefined,
            `walkthrough-${Date.now()}`
          );
          const nameWithExt = safeName.toLowerCase().endsWith('.mp4') ? safeName : `${safeName}.mp4`;
          const rawOutPath = typeof body.outputPath === 'string' ? body.outputPath.trim() : '';
          let targetPath: string;
          if (rawOutPath) {
            const resolved = path.resolve(rawOutPath);
            targetPath = resolved.toLowerCase().endsWith('.mp4') ? resolved : `${resolved}.mp4`;
          } else {
            targetPath = path.join(videosDir, nameWithExt);
          }

          const sessionId = crypto.randomUUID();
          const dir = path.join(videoTmpBaseDir, sessionId);
          fs.mkdirSync(dir, { recursive: true });
          const now = Date.now();
          videoSessions.set(sessionId, {
            id: sessionId,
            dir,
            targetPath,
            fps,
            width,
            height,
            crf,
            preset,
            frameCount: 0,
            createdAt: now,
            lastUpdatedAt: now,
          });
          sendJson(res, 200, { ok: true, sessionId, targetPath, fps, width, height });
          return;
        }

        if (method === 'POST' && route === '/video/frame') {
          const sessionId = parsed.searchParams.get('sessionId') ?? '';
          const idx = Number(parsed.searchParams.get('index'));
          const session = videoSessions.get(sessionId);
          if (!session) {
            sendJson(res, 404, { ok: false, error: `Unknown video session "${sessionId}".` });
            return;
          }
          if (!Number.isInteger(idx) || idx < 0) {
            sendJson(res, 400, { ok: false, error: 'Invalid frame index.' });
            return;
          }
          const payload = await readBodyBuffer(req, 16 * 1024 * 1024);
          if (payload.length === 0) {
            sendJson(res, 400, { ok: false, error: 'Empty frame buffer.' });
            return;
          }
          const framePath = path.join(session.dir, `frame_${String(idx).padStart(6, '0')}.jpg`);
          fs.writeFileSync(framePath, payload);
          session.frameCount = Math.max(session.frameCount, idx + 1);
          session.lastUpdatedAt = Date.now();
          sendJson(res, 200, { ok: true, index: idx, bytes: payload.length });
          return;
        }

        if (method === 'POST' && route === '/video/finish') {
          const body = await readJsonBody(req);
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
          const session = videoSessions.get(sessionId);
          if (!session) {
            sendJson(res, 404, { ok: false, error: `Unknown video session "${sessionId}".` });
            return;
          }
          if (!ffmpegBin) {
            sendJson(res, 500, { ok: false, error: 'FFmpeg binary not found.' });
            return;
          }
          if (session.frameCount <= 0) {
            sendJson(res, 400, { ok: false, error: 'No frames were uploaded for video session.' });
            return;
          }

          fs.mkdirSync(path.dirname(session.targetPath), { recursive: true });
          const tmpOutMp4 = `${session.targetPath}.${process.pid}.${Date.now()}.tmp.mp4`;
          try {
            await runFfmpegEncode(ffmpegBin, [
              '-y',
              '-framerate',
              String(session.fps),
              '-start_number',
              '0',
              '-i',
              path.join(session.dir, 'frame_%06d.jpg'),
              '-vf',
              'scale=trunc(iw/2)*2:trunc(ih/2)*2:out_range=tv,format=yuv420p',
              '-c:v',
              'libx264',
              '-pix_fmt',
              'yuv420p',
              '-color_range',
              'tv',
              '-crf',
              String(session.crf),
              '-preset',
              session.preset,
              '-movflags',
              '+faststart',
              tmpOutMp4,
            ]);
            fs.renameSync(tmpOutMp4, session.targetPath);
            const stat = fs.statSync(session.targetPath);
            sendJson(res, 200, {
              ok: true,
              filePath: session.targetPath,
              bytes: stat.size,
              frameCount: session.frameCount,
              fps: session.fps,
              durationSec: Number((session.frameCount / session.fps).toFixed(3)),
              width: session.width,
              height: session.height,
            });
          } finally {
            videoSessions.delete(sessionId);
            try {
              fs.rmSync(session.dir, { recursive: true, force: true });
            } catch {
              // ignore cleanup failure
            }
            if (fs.existsSync(tmpOutMp4)) {
              try {
                fs.unlinkSync(tmpOutMp4);
              } catch {
                // ignore
              }
            }
          }
          return;
        }

        if (method === 'POST' && route === '/video/abort') {
          const body = await readJsonBody(req);
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
          const session = videoSessions.get(sessionId);
          if (session) {
            videoSessions.delete(sessionId);
            try {
              fs.rmSync(session.dir, { recursive: true, force: true });
            } catch {
              // ignore
            }
          }
          sendJson(res, 200, { ok: true });
          return;
        }

        if (method === 'GET' && route === '/scenes') {
          fs.mkdirSync(scenesDir, { recursive: true });
          const files = fs
            .readdirSync(scenesDir)
            .filter((f) => f.endsWith('.json'))
            .sort();
          const scenes = files.map((file) => {
            const fp = path.join(scenesDir, file);
            const stat = fs.statSync(fp);
            let boxesCount: number | null = null;
            let style: string | null = null;
            let lighting: string | null = null;
            try {
              const doc = JSON.parse(fs.readFileSync(fp, 'utf8')) as Record<string, unknown>;
              if (Array.isArray(doc.boxes)) boxesCount = doc.boxes.length;
              if (typeof doc.style === 'string') style = doc.style;
              if (typeof doc.lighting === 'string') lighting = doc.lighting;
            } catch {
              // ignore malformed preview
            }
            return {
              name: file.replace(/\.json$/i, ''),
              filePath: fp,
              updatedAt: stat.mtime.toISOString(),
              boxesCount,
              style,
              lighting,
            };
          });
          sendJson(res, 200, { ok: true, scenes });
          return;
        }

        if (method === 'POST' && route === '/scenes') {
          const body = await readJsonBody(req);
          const action = typeof body.action === 'string' ? body.action : '';
          const rawName = typeof body.name === 'string' ? body.name : '';
          const safeName = sanitizeFilename(rawName, '');
          if (!safeName && action !== 'list') {
            sendJson(res, 400, { ok: false, error: 'Valid scene "name" is required.' });
            return;
          }
          const fileName = safeName.endsWith('.json') ? safeName : `${safeName}.json`;
          const targetPath = path.join(scenesDir, fileName);

          if (action === 'save') {
            let doc: Record<string, unknown> | null =
              body.scene && typeof body.scene === 'object'
                ? (body.scene as Record<string, unknown>)
                : null;

            if (!doc) {
              const liveState = (await invokeBrowserRpc('get_state', {}, 8000, false)) as Record<
                string,
                unknown
              >;
              doc = {
                version: 1,
                boxes: Array.isArray(liveState.boxes)
                  ? (
                      liveState.boxes as {
                        id: string;
                        min: unknown;
                        max: unknown;
                        lotId?: unknown;
                        style?: unknown;
                        kind?: unknown;
                        signText?: unknown;
                        signSubtitle?: unknown;
                        interiorType?: unknown;
                        frontDir?: unknown;
                      }[]
                    ).map((b) => ({
                      id: b.id,
                      min: b.min,
                      max: b.max,
                      ...(typeof b.lotId === 'string' ? { lotId: b.lotId } : {}),
                      ...(typeof b.style === 'string' ? { style: b.style } : {}),
                      ...(typeof b.kind === 'string' ? { kind: b.kind } : {}),
                      ...(typeof b.signText === 'string' ? { signText: b.signText } : {}),
                      ...(typeof b.signSubtitle === 'string' ? { signSubtitle: b.signSubtitle } : {}),
                      ...(typeof b.interiorType === 'string' ? { interiorType: b.interiorType } : {}),
                      ...(typeof b.frontDir === 'string' ? { frontDir: b.frontDir } : {}),
                    }))
                  : [],
                subdivisions: liveState.subdivisions ?? [],
                style: liveState.style,
                lighting: liveState.lighting,
                customLook: liveState.customLook ?? {},
                terrace: liveState.terrace,
                awnings: liveState.awnings,
                postFX: liveState.postFX,
                sliceY: liveState.sliceY ?? null,
                camera: liveState.camera,
                ...(liveState.walkthrough &&
                typeof liveState.walkthrough === 'object' &&
                (liveState.walkthrough as { route?: unknown }).route
                  ? { walkthrough: (liveState.walkthrough as { route?: unknown }).route }
                  : {}),
              };
            }

            atomicWriteFile(targetPath, JSON.stringify(doc, null, 2));
            sendJson(res, 200, {
              ok: true,
              action: 'save',
              name: safeName.replace(/\.json$/i, ''),
              filePath: targetPath,
            });
            return;
          }

          if (action === 'load') {
            if (!fs.existsSync(targetPath)) {
              sendJson(res, 404, { ok: false, error: `Scene "${safeName}" not found at ${targetPath}.` });
              return;
            }
            const doc = JSON.parse(fs.readFileSync(targetPath, 'utf8')) as Record<string, unknown>;
            const result = await invokeBrowserRpc(
              'create_scene',
              {
                boxes: doc.boxes,
                subdivisions: doc.subdivisions,
                style: doc.style,
                lighting: doc.lighting,
                customLook: doc.customLook,
                terrace: doc.terrace,
                awnings: doc.awnings,
                postFX: doc.postFX,
                sliceY: doc.sliceY,
                camera: doc.camera,
                ...(doc.walkthrough !== undefined ? { walkthrough: doc.walkthrough } : {}),
                frameCamera: !doc.camera,
              },
              20000
            );
            sendJson(res, 200, {
              ok: true,
              action: 'load',
              name: safeName.replace(/\.json$/i, ''),
              filePath: targetPath,
              result,
            });
            return;
          }

          sendJson(res, 400, { ok: false, error: `Unknown scenes action "${action}".` });
          return;
        }

        next();
      } catch (err) {
        sendJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  };

  return {
    name: 'facade-crafter-bridge',
    configureServer(server) {
      attachBridge(server);
    },
    configurePreviewServer(server) {
      attachBridge(server);
    },
  };
}
