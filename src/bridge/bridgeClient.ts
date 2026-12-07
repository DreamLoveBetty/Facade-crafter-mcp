import type {
  CameraAnglePreset,
  CustomLookOverride,
  DeclarativeBoxInput,
  PatchBoxesInput,
  SceneSnapshot,
} from '../core/sceneSchema';
import type {
  WalkthroughCurveType,
  WalkthroughPresetId,
  WalkthroughRoute,
  WalkthroughWaypoint,
} from '../core/walkthrough';
import type { GLBExportOptions, GLBExportStats } from './glbExporter';

export interface StudioCreateSceneRequest {
  boxes: DeclarativeBoxInput[];
  subdivisions?: SceneSnapshot['subdivisions'];
  style?: string;
  lighting?: string;
  customLook?: CustomLookOverride;
  terrace?: boolean;
  awnings?: boolean;
  postFX?: boolean;
  sliceY?: number | null;
  walkthrough?: WalkthroughRoute | null;
  camera?: { pos: [number, number, number]; target: [number, number, number]; fov?: number };
  frameCamera?: boolean;
  resolveOverlaps?: boolean;
  allowFloating?: boolean;
  allowFineSize?: boolean;
}

export interface StudioSetWalkthroughRequest {
  preset?: WalkthroughPresetId;
  waypoints?: Array<WalkthroughWaypoint | [number, number, number]>;
  name?: string;
  speedMps?: number;
  eyeHeight?: number;
  fov?: number;
  closed?: boolean;
  lookAheadMeters?: number;
  curveType?: WalkthroughCurveType;
  action?: 'set' | 'play' | 'pause' | 'stop' | 'seek' | 'clear';
  seekTimeSec?: number;
}

export interface StudioExportVideoRequest extends StudioSetWalkthroughRequest {
  fps?: number;
  width?: number;
  height?: number;
  view?: 'pbr' | 'split';
  crf?: number;
  presetFfmpeg?: string;
  filename?: string;
  outputPath?: string;
  restoreCamera?: boolean;
}

export interface StudioWalkthroughStatus {
  ok: boolean;
  route: WalkthroughRoute | null;
  totalLengthMeters: number;
  durationSec: number;
  playing: boolean;
  currentTimeSec: number;
  errors?: string[];
  warnings?: string[];
}

export interface StudioExportVideoOutput {
  ok: boolean;
  filePath: string;
  bytes: number;
  frameCount: number;
  fps: number;
  durationSec: number;
  width: number;
  height: number;
  view: 'pbr' | 'split';
  routeName?: string;
  totalLengthMeters: number;
}

export interface StudioPatchBoxesRequest extends PatchBoxesInput {
  frameCamera?: boolean;
  resolveOverlaps?: boolean;
  allowFloating?: boolean;
  allowFineSize?: boolean;
}

export interface StudioScreenshotRequest {
  view?: 'pbr' | 'massing' | 'split';
  presetAngle?: CameraAnglePreset;
  angles?: CameraAnglePreset[];
  camera?: { pos: [number, number, number]; target: [number, number, number]; fov?: number };
  distanceMultiplier?: number;
  restoreCamera?: boolean;
  width?: number;
  height?: number;
  filename?: string;
}

export interface StudioExportGLBRequest extends GLBExportOptions {
  filename?: string;
  outputPath?: string;
}

export interface StudioScreenshotOutput {
  blob: Blob;
  width: number;
  height: number;
  nonEmpty: boolean;
  view: 'pbr' | 'massing' | 'split';
  angles: string[];
  camera: { pos: [number, number, number]; target: [number, number, number]; fov: number };
  bounds: SceneSnapshot['bounds'];
  metrics: SceneSnapshot['metrics'];
}

export interface StudioGLBOutput {
  buffer: ArrayBuffer;
  stats: GLBExportStats;
  bounds: SceneSnapshot['bounds'];
}

async function uploadArtifact(
  kind: 'screenshot' | 'model',
  data: Blob | ArrayBuffer,
  name?: string,
  outputPath?: string
): Promise<{ filePath: string; bytes: number }> {
  const params = new URLSearchParams({ kind });
  if (name) params.set('name', name);
  if (outputPath) params.set('outputPath', outputPath);

  const res = await fetch(`/__bridge/artifact?${params.toString()}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
    },
    body: data,
  });
  const json = (await res.json()) as {
    ok?: boolean;
    filePath?: string;
    bytes?: number;
    error?: string;
  };
  if (!res.ok || !json.ok || !json.filePath) {
    throw new Error(json.error ?? `Artifact upload failed (${res.status}).`);
  }
  return { filePath: json.filePath, bytes: json.bytes ?? 0 };
}

export class FacadeBridgeClient {
  private ws: WebSocket | null = null;
  private disposed = false;
  private reconnectDelay = 500;
  private reconnectTimer: number | null = null;
  private notifyTimer: number | null = null;
  private latestHello: {
    studioReady: boolean;
    gpuBackend: string | null;
    state: SceneSnapshot | null;
  } = {
    studioReady: false,
    gpuBackend: null,
    state: null,
  };
  private onStatusChange?: (connected: boolean) => void;

  constructor(onStatusChange?: (connected: boolean) => void) {
    this.onStatusChange = onStatusChange;
    this.connect();
  }

  private connect(): void {
    if (this.disposed) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/__bridge/ws`;

    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.addEventListener('open', () => {
        if (this.disposed || this.ws !== ws) {
          ws.close();
          return;
        }
        this.reconnectDelay = 500;
        this.onStatusChange?.(true);
        this.sendJson({
          type: 'hello',
          studioReady: this.latestHello.studioReady,
          gpuBackend: this.latestHello.gpuBackend,
          state: this.latestHello.state,
        });
      });

      ws.addEventListener('message', (ev) => {
        if (this.disposed || this.ws !== ws) return;
        void this.handleMessage(String(ev.data));
      });

      ws.addEventListener('close', () => {
        if (this.ws === ws) this.ws = null;
        this.onStatusChange?.(false);
        this.scheduleReconnect();
      });

      ws.addEventListener('error', () => {
        // Close event follows
      });
    } catch {
      this.onStatusChange?.(false);
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(3000, Math.round(this.reconnectDelay * 1.6));
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private sendJson(payload: unknown): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  public notifyState(
    studioReady: boolean,
    gpuBackend: string | null,
    state: SceneSnapshot | null
  ): void {
    this.latestHello = { studioReady, gpuBackend, state };
    if (this.disposed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.notifyTimer !== null) window.clearTimeout(this.notifyTimer);
    this.notifyTimer = window.setTimeout(() => {
      this.notifyTimer = null;
      this.sendJson({
        type: 'state_update',
        studioReady: this.latestHello.studioReady,
        gpuBackend: this.latestHello.gpuBackend,
        state: this.latestHello.state,
      });
    }, 150);
  }

  private async handleMessage(raw: string): Promise<void> {
    let msg: { type?: string; id?: string; method?: string; params?: Record<string, unknown> };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.type !== 'rpc' || !msg.id || !msg.method) return;

    const id = msg.id;
    const method = msg.method;
    const params = msg.params ?? {};

    try {
      const result = await this.dispatchRpc(method, params);
      this.sendJson({ type: 'rpc_result', id, ok: true, result });
    } catch (err) {
      this.sendJson({
        type: 'rpc_result',
        id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async dispatchRpc(
    method: string,
    params: Record<string, unknown>
  ): Promise<unknown> {
    const studio = window.__vcStudio;
    if (!studio) {
      throw new Error('Studio controller window.__vcStudio is not mounted yet.');
    }

    switch (method) {
      case 'get_state':
        return studio.getState();

      case 'create_scene':
        return await studio.createScene(params as unknown as StudioCreateSceneRequest);

      case 'patch_boxes':
        return await studio.patchBoxes(params as unknown as StudioPatchBoxesRequest);

      case 'select_preset': {
        const presetId = typeof params.presetId === 'string' ? params.presetId : '';
        return await studio.selectPresetAsync(presetId);
      }

      case 'set_style_and_toggles':
        return await studio.setStyleAndToggles(
          params as { style?: string; terrace?: boolean; awnings?: boolean; postFX?: boolean }
        );

      case 'set_lighting':
        return await studio.setLighting(
          params as {
            mood?: string;
            lighting?: string;
            customLook?: CustomLookOverride;
            resetCustomLook?: boolean;
          }
        );

      case 'set_camera': {
        if (typeof params.presetAngle === 'string') {
          const cam = studio.setCameraPreset(
            params.presetAngle as CameraAnglePreset,
            typeof params.distanceMultiplier === 'number' ? params.distanceMultiplier : 1.0,
            typeof params.fov === 'number' ? params.fov : undefined
          );
          return { ok: true, camera: cam };
        }
        if (Array.isArray(params.pos) && Array.isArray(params.target)) {
          studio.setCamera(
            params.pos as [number, number, number],
            params.target as [number, number, number],
            typeof params.fov === 'number' ? params.fov : undefined
          );
          return { ok: true, camera: studio.getCamera() };
        }
        if (typeof params.fov === 'number') {
          const cur = studio.getCamera();
          studio.setCamera(cur.pos, cur.target, params.fov);
          return { ok: true, camera: studio.getCamera() };
        }
        throw new Error('set_camera requires either presetAngle, [pos, target], or fov.');
      }

      case 'undo_redo': {
        const action = params.action === 'redo' ? 'redo' : 'undo';
        const steps = typeof params.steps === 'number' ? Math.max(1, Math.round(params.steps)) : 1;
        return action === 'redo' ? await studio.redo(steps) : await studio.undo(steps);
      }

      case 'set_floor_slice':
        return await studio.setSliceY(
          params as { sliceY?: number | null; story?: number | null; enabled?: boolean }
        );

      case 'set_walkthrough':
        return await studio.setWalkthrough(params as unknown as StudioSetWalkthroughRequest);

      case 'export_video':
        return await studio.exportVideo(params as unknown as StudioExportVideoRequest);

      case 'capture_screenshot': {
        const req = params as unknown as StudioScreenshotRequest;
        const shot = await studio.captureScreenshot(req);
        const defaultName =
          req.filename ||
          `shot-${shot.view}-${shot.angles.join('_') || 'current'}-${Date.now()}`;
        const uploaded = await uploadArtifact('screenshot', shot.blob, defaultName);
        return {
          ok: true,
          filePath: uploaded.filePath,
          bytes: uploaded.bytes,
          width: shot.width,
          height: shot.height,
          nonEmpty: shot.nonEmpty,
          view: shot.view,
          angles: shot.angles,
          camera: shot.camera,
          bounds: shot.bounds,
          metrics: shot.metrics,
        };
      }

      case 'export_glb': {
        const req = params as unknown as StudioExportGLBRequest;
        const exported = await studio.exportGLB(req);
        const defaultName = req.filename || `facade-${studio.getState().style}-${Date.now()}`;
        const uploaded = await uploadArtifact(
          'model',
          exported.buffer,
          defaultName,
          req.outputPath
        );
        return {
          ok: true,
          filePath: uploaded.filePath,
          bytes: uploaded.bytes,
          meshCount: exported.stats.meshCount,
          triangleCount: exported.stats.triangleCount,
          materialCount: exported.stats.materialCount,
          imageCount: exported.stats.imageCount,
          dedupedImagesSaved: exported.stats.dedupedImagesSaved,
          originalBytes: exported.stats.originalBytes,
          optimizedBytes: exported.stats.optimizedBytes,
          compressionRatio: exported.stats.compressionRatio,
          hierarchy: exported.stats.hierarchy,
          bounds: exported.bounds,
        };
      }

      default:
        throw new Error(`Unknown RPC method "${method}".`);
    }
  }

  public dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.notifyTimer !== null) {
      window.clearTimeout(this.notifyTimer);
      this.notifyTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}
