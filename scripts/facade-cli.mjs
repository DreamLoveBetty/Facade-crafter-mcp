#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_DIR = path.resolve(process.env.FACADE_PROJECT_DIR || path.resolve(__dirname, '..'));
const BRIDGE_URL = (process.env.FACADE_BRIDGE_URL || 'http://localhost:5188').replace(/\/+$/, '');
const STUDIO_URL = process.env.FACADE_STUDIO_URL || 'http://localhost:5188';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readJsonInput(arg) {
  if (!arg) throw new Error('Missing JSON argument or @file path.');
  const raw = arg.startsWith('@') ? fs.readFileSync(arg.slice(1), 'utf8') : arg;
  return JSON.parse(raw);
}

async function health() {
  try {
    const res = await fetch(`${BRIDGE_URL}/__bridge/health`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function rpc(method, params = {}, timeoutMs = 30000) {
  const res = await fetch(`${BRIDGE_URL}/__bridge/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, params, timeoutMs }),
    signal: AbortSignal.timeout(timeoutMs + 5000),
  });
  const json = await res.json();
  if (!res.ok || !json.ok) {
    throw new Error(json.error || `RPC ${method} failed (HTTP ${res.status})`);
  }
  return json.result;
}

function parseFlags(args) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = args[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { positional, flags } = parseFlags(rest);

  if (!cmd || cmd === 'help' || cmd === '--help') {
    console.log(`Usage: node scripts/facade-cli.mjs <command> [args]
Commands:
  start [--no-browser] [--timeout 45000]
  health
  state
  create <json|@file.json>
  patch <json|@file.json>
  move [id] [--lot <lotId>] --delta dx,dy,dz
  rotate [id] [--lot <lotId>] [--deg 90|180|270|-90]
  set-box [id] [--lot <lotId>] [--style ...] [--interior ...] [--front +z|-z|+x|-x] [--sign "..."] [--subtitle "..."]
  preset <paris-cafe|corner-bakery|tokyo-roastery|soho-row|grand-district|grand-mall|metro-mall>
  style [--style paris|soho|tokyo|modern_glass|shanghai|neon_night] [--terrace true|false] [--awnings true|false] [--postfx true|false]
  slice <full|1f|2f|3f|4f|meters>
  lighting [--mood morning|apero|evening] [--look <json|@file>] [--reset]
  camera [--angle hero|front|left|right|back|top|street_eye] [--dist 1.0] [--fov 32] [--pos x,y,z --target x,y,z]
  screenshot [--view pbr|massing|split] [--angle hero] [--angles hero,front,right,top] [--filename name]
  walkthrough [--preset street_stroll|orbit_hero|mall_atrium_dive|floor_cutaway_tour] [--route @route.json] [--speed 3.0] [--action set|play|pause|stop|seek|clear] [--seek 2.0]
  export-video [--preset ...] [--route @route.json] [--speed 3.0] [--fps 30] [--width 1280] [--height 720] [--view pbr|split] [--filename tour.mp4] [--out /abs/path.mp4]
  export-glb [--filename name] [--out /abs/path.glb] [--max-tex 1024] [--format jpeg|png] [--quality 0.84] [--flat]
  undo [steps]
  redo [steps]
  save <name>
  load <name>
  scenes`);
    return;
  }

  if (cmd === 'health') {
    const h = await health();
    console.log(JSON.stringify(h || { ok: false, error: 'Bridge unreachable' }, null, 2));
    if (!h?.ok) process.exit(1);
    return;
  }

  if (cmd === 'start') {
    let h = await health();
    let started = false;
    if (!h?.ok) {
      const viteBin = path.join(PROJECT_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
      const bridgeDir = path.join(PROJECT_DIR, '.bridge');
      fs.mkdirSync(bridgeDir, { recursive: true });
      const logFd = fs.openSync(path.join(bridgeDir, 'vite.log'), 'a');
      const child = spawn(process.execPath, [viteBin], {
        cwd: PROJECT_DIR,
        detached: true,
        stdio: ['ignore', logFd, logFd],
      });
      child.unref();
      fs.closeSync(logFd);
      started = true;
      const deadline = Date.now() + 25000;
      while (Date.now() < deadline) {
        await sleep(300);
        h = await health();
        if (h?.ok) break;
      }
      if (!h?.ok) throw new Error('Timed out waiting for Vite server on 5188');
    }

    let browserOpened = false;
    if (!flags['no-browser'] && h.connectedClients === 0) {
      if (process.platform === 'darwin') {
        const c = spawnSync('open', ['-a', 'Google Chrome', STUDIO_URL], { stdio: 'ignore' });
        browserOpened = c.status === 0 || spawnSync('open', [STUDIO_URL], { stdio: 'ignore' }).status === 0;
      } else {
        browserOpened = spawnSync('xdg-open', [STUDIO_URL], { stdio: 'ignore' }).status === 0;
      }
    }

    const timeoutMs = Number(flags.timeout || 45000);
    const deadline = Date.now() + timeoutMs;
    while (!h.studioReady && Date.now() < deadline) {
      await sleep(350);
      const next = await health();
      if (next) h = next;
    }
    console.log(JSON.stringify({ ok: true, serverStarted: started, browserOpened, ...h }, null, 2));
    return;
  }

  if (cmd === 'state') {
    const res = await fetch(`${BRIDGE_URL}/__bridge/state`);
    console.log(JSON.stringify(await res.json(), null, 2));
    return;
  }

  if (cmd === 'create') {
    const payload = readJsonInput(positional[0]);
    console.log(JSON.stringify(await rpc('create_scene', payload), null, 2));
    return;
  }

  if (cmd === 'patch') {
    const payload = readJsonInput(positional[0]);
    console.log(JSON.stringify(await rpc('patch_boxes', payload), null, 2));
    return;
  }

  if (cmd === 'move') {
    const id = positional[0];
    const lotId = typeof flags.lot === 'string' ? flags.lot : undefined;
    if (!id && !lotId) throw new Error('move requires a box <id> or --lot <lotId>');
    if (typeof flags.delta !== 'string') throw new Error('move requires --delta dx,dy,dz');
    const parts = flags.delta.split(',').map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
      throw new Error(`Invalid --delta "${flags.delta}". Expected dx,dy,dz numbers.`);
    }
    const op = lotId ? { lotId, delta: parts } : { id, delta: parts };
    console.log(JSON.stringify(await rpc('patch_boxes', { translate: [op] }), null, 2));
    return;
  }

  if (cmd === 'rotate') {
    const id = positional[0];
    const lotId = typeof flags.lot === 'string' ? flags.lot : undefined;
    if (!id && !lotId) throw new Error('rotate requires a box <id> or --lot <lotId>');
    const degrees = flags.deg !== undefined ? Number(flags.deg) : 90;
    if (![90, 180, 270, -90].includes(degrees)) {
      throw new Error(`Invalid --deg "${flags.deg}". Expected 90 | 180 | 270 | -90.`);
    }
    const op = lotId ? { lotId, degrees } : { id, degrees };
    console.log(JSON.stringify(await rpc('patch_boxes', { rotate: [op] }), null, 2));
    return;
  }

  if (cmd === 'set-box') {
    const id = positional[0];
    const lotId = typeof flags.lot === 'string' ? flags.lot : undefined;
    if (!id && !lotId) throw new Error('set-box requires a box <id> or --lot <lotId>');
    const op = lotId ? { lotId } : { id };
    if (flags.style !== undefined) op.style = flags.style === '' ? null : flags.style;
    if (flags.interior !== undefined) op.interiorType = flags.interior === '' ? null : flags.interior;
    if (flags.front !== undefined) op.frontDir = flags.front === '' ? null : flags.front;
    if (flags.sign !== undefined) op.signText = flags.sign === '' ? null : flags.sign;
    if (flags.subtitle !== undefined) op.signSubtitle = flags.subtitle === '' ? null : flags.subtitle;
    console.log(JSON.stringify(await rpc('patch_boxes', { updateMeta: [op] }), null, 2));
    return;
  }

  if (cmd === 'preset') {
    const presetId = positional[0];
    if (!presetId) throw new Error('Missing presetId');
    console.log(JSON.stringify(await rpc('select_preset', { presetId }), null, 2));
    return;
  }

  if (cmd === 'slice') {
    const arg = (positional[0] || '').trim().toLowerCase();
    if (!arg) throw new Error('Missing slice value: use full, 1f..4f, or height in meters');
    let payload;
    if (arg === 'full' || arg === 'off' || arg === 'none' || arg === 'null') {
      payload = { enabled: false, sliceY: null };
    } else if (/^(\d+)f$/.test(arg)) {
      payload = { story: Number(arg.slice(0, -1)) };
    } else {
      const n = Number(arg);
      if (!Number.isFinite(n) || n <= 0) throw new Error(`Invalid slice elevation "${positional[0]}"`);
      payload = { sliceY: n };
    }
    console.log(JSON.stringify(await rpc('set_floor_slice', payload), null, 2));
    return;
  }

  if (cmd === 'style') {
    const payload = {};
    if (flags.style) payload.style = flags.style;
    if (flags.terrace !== undefined) payload.terrace = flags.terrace !== 'false';
    if (flags.awnings !== undefined) payload.awnings = flags.awnings !== 'false';
    if (flags.postfx !== undefined) payload.postFX = flags.postfx !== 'false';
    console.log(JSON.stringify(await rpc('set_style_and_toggles', payload), null, 2));
    return;
  }

  if (cmd === 'lighting') {
    const payload = {};
    if (flags.mood) payload.mood = flags.mood;
    if (flags.look) payload.customLook = readJsonInput(flags.look);
    if (flags.reset) payload.resetCustomLook = true;
    console.log(JSON.stringify(await rpc('set_lighting', payload), null, 2));
    return;
  }

  if (cmd === 'camera') {
    const payload = {};
    if (flags.angle) payload.presetAngle = flags.angle;
    if (flags.dist) payload.distanceMultiplier = Number(flags.dist);
    if (flags.fov) payload.fov = Number(flags.fov);
    if (flags.pos && flags.target) {
      payload.pos = String(flags.pos).split(',').map(Number);
      payload.target = String(flags.target).split(',').map(Number);
    }
    console.log(JSON.stringify(await rpc('set_camera', payload), null, 2));
    return;
  }

  if (cmd === 'screenshot') {
    const payload = {};
    if (flags.view) payload.view = flags.view;
    if (flags.angle) payload.presetAngle = flags.angle;
    if (flags.angles) payload.angles = String(flags.angles).split(',').map((s) => s.trim());
    if (flags.filename) payload.filename = flags.filename;
    if (flags.width) payload.width = Number(flags.width);
    if (flags.height) payload.height = Number(flags.height);
    if (flags.restore !== undefined) payload.restoreCamera = flags.restore !== 'false';
    console.log(JSON.stringify(await rpc('capture_screenshot', payload, 60000), null, 2));
    return;
  }

  if (cmd === 'walkthrough') {
    let payload = {};
    if (flags.route) payload = readJsonInput(flags.route);
    if (flags.preset) payload.preset = flags.preset;
    if (flags.speed) payload.speedMps = Number(flags.speed);
    if (flags.eye) payload.eyeHeight = Number(flags.eye);
    if (flags.fov) payload.fov = Number(flags.fov);
    if (flags.closed !== undefined) payload.closed = flags.closed !== 'false';
    if (flags.action) payload.action = flags.action;
    if (flags.seek !== undefined) payload.seekTimeSec = Number(flags.seek);
    console.log(JSON.stringify(await rpc('set_walkthrough', payload, 30000), null, 2));
    return;
  }

  if (cmd === 'export-video') {
    let payload = {};
    if (flags.route) payload = readJsonInput(flags.route);
    if (flags.preset) payload.preset = flags.preset;
    if (flags.speed) payload.speedMps = Number(flags.speed);
    if (flags.fps) payload.fps = Number(flags.fps);
    if (flags.width) payload.width = Number(flags.width);
    if (flags.height) payload.height = Number(flags.height);
    if (flags.view) payload.view = flags.view;
    if (flags.crf) payload.crf = Number(flags.crf);
    if (flags.filename) payload.filename = flags.filename;
    if (flags.out) payload.outputPath = flags.out;
    if (flags.restore !== undefined) payload.restoreCamera = flags.restore !== 'false';
    console.log(JSON.stringify(await rpc('export_video', payload, 300000), null, 2));
    return;
  }

  if (cmd === 'export-glb') {
    const payload = {};
    if (flags.filename) payload.filename = flags.filename;
    if (flags.out) payload.outputPath = flags.out;
    if (flags['max-tex']) payload.maxTextureSize = Number(flags['max-tex']);
    if (flags.format) payload.textureFormat = flags.format;
    if (flags.quality) payload.textureQuality = Number(flags.quality);
    if (flags.flat) payload.groupByStory = false;
    console.log(JSON.stringify(await rpc('export_glb', payload, 60000), null, 2));
    return;
  }

  if (cmd === 'undo' || cmd === 'redo') {
    const steps = positional[0] ? Number(positional[0]) : 1;
    console.log(JSON.stringify(await rpc('undo_redo', { action: cmd, steps }), null, 2));
    return;
  }

  if (cmd === 'scenes') {
    const res = await fetch(`${BRIDGE_URL}/__bridge/scenes`);
    console.log(JSON.stringify(await res.json(), null, 2));
    return;
  }

  if (cmd === 'save' || cmd === 'load') {
    const name = positional[0];
    if (!name) throw new Error(`Missing scene name for ${cmd}`);
    const res = await fetch(`${BRIDGE_URL}/__bridge/scenes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: cmd, name }),
    });
    console.log(JSON.stringify(await res.json(), null, 2));
    return;
  }

  throw new Error(`Unknown command "${cmd}". Run with --help.`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
