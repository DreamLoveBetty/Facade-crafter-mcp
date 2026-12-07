#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  normalizeLightingKey,
  normalizeStyleKey,
  sanitizeCustomLook,
  storyToSliceY,
  validateMassingBoxes,
} from '../src/core/sceneSchema.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Works both from dist-mcp/mcp/index.js and mcp/index.ts
function resolveProjectDir(): string {
  if (process.env.FACADE_PROJECT_DIR) {
    return path.resolve(process.env.FACADE_PROJECT_DIR);
  }
  const up1 = path.resolve(__dirname, '..');
  if (fs.existsSync(path.join(up1, 'package.json'))) return up1;
  return path.resolve(__dirname, '../..');
}

const PROJECT_DIR = resolveProjectDir();
let BRIDGE_URL = (process.env.FACADE_BRIDGE_URL ?? 'http://localhost:5188').replace(/\/+$/, '');
const STUDIO_BROWSER_URL = process.env.FACADE_STUDIO_URL ?? 'http://localhost:5188';

interface BridgeHealth {
  ok: boolean;
  connectedClients: number;
  studioReady: boolean;
  gpuBackend: string | null;
  projectDir: string;
  hasCachedState: boolean;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchBridgeHealth(): Promise<BridgeHealth | null> {
  const candidates = [BRIDGE_URL];
  if (BRIDGE_URL.includes('://localhost:')) {
    candidates.push(BRIDGE_URL.replace('://localhost:', '://127.0.0.1:'));
  } else if (BRIDGE_URL.includes('://127.0.0.1:')) {
    candidates.push(BRIDGE_URL.replace('://127.0.0.1:', '://localhost:'));
  }
  for (const base of candidates) {
    try {
      const res = await fetch(`${base}/__bridge/health`, {
        signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        BRIDGE_URL = base;
        return (await res.json()) as BridgeHealth;
      }
    } catch {
      // try next loopback host
    }
  }
  return null;
}

async function ensureViteRunning(): Promise<{ started: boolean; health: BridgeHealth }> {
  const existing = await fetchBridgeHealth();
  if (existing?.ok) {
    return { started: false, health: existing };
  }

  const viteBin = path.join(PROJECT_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(viteBin)) {
    throw new Error(`Vite binary not found at ${viteBin}. Run npm install in ${PROJECT_DIR}.`);
  }

  const bridgeDir = path.join(PROJECT_DIR, '.bridge');
  fs.mkdirSync(bridgeDir, { recursive: true });
  const logPath = path.join(bridgeDir, 'vite.log');
  const logFd = fs.openSync(logPath, 'a');

  try {
    const child = spawn(process.execPath, [viteBin], {
      cwd: PROJECT_DIR,
      detached: true,
      stdio: ['ignore', logFd, logFd],
      env: { ...process.env },
    });
    child.unref();
  } finally {
    fs.closeSync(logFd);
  }

  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    const h = await fetchBridgeHealth();
    if (h?.ok) {
      return { started: true, health: h };
    }
    await sleep(300);
  }

  throw new Error(
    `Timed out waiting for Vite Bridge at ${BRIDGE_URL}/__bridge/health. Inspect ${logPath}.`
  );
}

function openBrowserUrl(url: string): boolean {
  if (process.platform === 'darwin') {
    const chrome = spawnSync('open', ['-a', 'Google Chrome', url], { stdio: 'ignore' });
    if (chrome.status === 0) return true;
    const fallback = spawnSync('open', [url], { stdio: 'ignore' });
    return fallback.status === 0;
  }
  if (process.platform === 'linux') {
    const r = spawnSync('xdg-open', [url], { stdio: 'ignore' });
    return r.status === 0;
  }
  const r = spawnSync('cmd', ['/c', 'start', '', url], { stdio: 'ignore' });
  return r.status === 0;
}

async function callBridgeRpc<T = Record<string, unknown>>(
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 30000
): Promise<T> {
  const res = await fetch(`${BRIDGE_URL}/__bridge/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, params, timeoutMs }),
    signal: AbortSignal.timeout(timeoutMs + 5000),
  });
  const json = (await res.json()) as { ok?: boolean; result?: T; error?: string };
  if (!res.ok || !json.ok) {
    throw new Error(json.error ?? `Bridge RPC "${method}" failed (HTTP ${res.status}).`);
  }
  return json.result as T;
}

function textResult(data: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

const vec3Schema = z.tuple([z.number(), z.number(), z.number()]);

const walkthroughWaypointSchema = z.object({
  id: z.string().optional(),
  pos: vec3Schema.describe('[x, y, z] camera waypoint coordinates in meters.'),
  lookAt: vec3Schema.nullable().optional().describe('Optional fixed target [x, y, z] or null for forward tangent.'),
  speedMps: z.number().min(0.2).max(40).optional().describe('Per-waypoint speed in m/s.'),
  pauseSeconds: z.number().min(0).max(30).optional().describe('Pause dwell duration at this waypoint.'),
  fov: z.number().min(20).max(90).optional().describe('Optional FOV override at this waypoint.'),
  sliceY: z
    .number()
    .min(0.3)
    .max(80)
    .nullable()
    .optional()
    .describe('Optional horizontal floor cutaway elevation when arriving at this waypoint (or null for full exterior).'),
});

const walkthroughPresetEnum = z.enum([
  'street_stroll',
  'orbit_hero',
  'mall_atrium_dive',
  'floor_cutaway_tour',
]);

const vec3SchemaOrObject = z.union([vec3Schema, walkthroughWaypointSchema]);

const walkthroughRouteSchema = z.object({
  name: z.string().optional(),
  speedMps: z.number().min(0.2).max(40).optional(),
  eyeHeight: z.number().min(0.5).max(40).optional(),
  fov: z.number().min(20).max(90).optional(),
  closed: z.boolean().optional(),
  lookAheadMeters: z.number().min(0.5).max(25).optional(),
  curveType: z.enum(['centripetal', 'catmullrom', 'linear']).optional(),
  waypoints: z.array(vec3SchemaOrObject).min(2),
});

const boxSchema = z.object({
  id: z
    .string()
    .optional()
    .describe('Semantic ID (e.g. main_bistro, mall_core, atrium_hole). Alphanumeric, "_" or "-".'),
  min: vec3Schema.describe('[minX, minY, minZ] in meters. Ground is Y=0.'),
  max: vec3Schema.describe('[maxX, maxY, maxZ] in meters. Standard stories: 3.8, 7.2, 10.6, 14.0.'),
  lotId: z
    .string()
    .optional()
    .describe('Optional lot identifier grouping adjoining boxes into one cached parcel (e.g. lot-paris, galleria).'),
  style: z
    .string()
    .optional()
    .describe('Optional per-box architectural style override: paris | soho | tokyo | modern_glass | shanghai | neon_night (or style-a..style-f).'),
  kind: z
    .string()
    .optional()
    .describe('Semantic kind: building (default), mall (multi-floor interior), atrium_void (carves hollow mall court + escalators/skybridge/elevator/skylight), plaza (stone square + fountain), road (asphalt + crosswalks).'),
  signText: z
    .string()
    .optional()
    .describe('Custom signboard lettering rendered on fascia & blade signs (e.g. "MAISON LUMIÈRE" or "外滩茶馆 · SHANGHAI"). Supports CJK & Latin.'),
  signSubtitle: z
    .string()
    .optional()
    .describe('Optional smaller secondary fascia tagline beneath signText.'),
  interiorType: z
    .string()
    .optional()
    .describe('Multi-industry interior layout: cafe | bookstore | boutique | food_court | gallery | office.'),
  frontDir: z
    .string()
    .optional()
    .describe('Street-facing front direction for entrances, signs, awnings & interiors: +z (south, default) | -z (north) | +x (east) | -x (west).'),
});

const customLookSchema = z
  .object({
    exposure: z.number().optional().describe('Tone-mapping exposure (0.2..2.5)'),
    envIntensity: z.number().optional().describe('HDRI environment intensity (0..3)'),
    keyColor: z.string().optional().describe('Key light hex color, e.g. #ffb36b'),
    keyIntensity: z.number().optional().describe('Key light intensity (0..12)'),
    keyAzimuth: z.number().optional().describe('Key light azimuth degrees (-180..180)'),
    keyElevation: z.number().optional().describe('Key light elevation degrees (2..88)'),
    keySoftness: z.number().optional().describe('Shadow radius / softness (0.2..10)'),
    fillColor: z.string().optional().describe('Fill light hex color'),
    fillIntensity: z.number().optional().describe('Fill light intensity (0..6)'),
    fillAzimuth: z.number().optional(),
    fillElevation: z.number().optional(),
    rimColor: z.string().optional().describe('Rim light hex color'),
    rimIntensity: z.number().optional().describe('Rim light intensity (0..6)'),
    rimAzimuth: z.number().optional(),
    rimElevation: z.number().optional(),
    skyColor: z.string().optional().describe('Hemisphere sky hex color'),
    groundColor: z.string().optional().describe('Hemisphere ground hex color'),
    hemiIntensity: z.number().optional().describe('Hemisphere light intensity (0..4)'),
    uplightColor: z.string().optional().describe('Architectural uplight hex color'),
    uplights: z.number().optional().describe('Uplight multiplier (0..2.5)'),
    backdropColor: z.string().optional().describe('Viewport backdrop hex color (default #ffffff)'),
    fogColor: z.string().optional().describe('Atmospheric fog hex color'),
    fogDensity: z.number().optional().describe('Exponential fog density (0 disables, 0.004..0.025)'),
    contrast: z.number().optional().describe('Post-grade contrast (0.5..1.8)'),
    saturation: z.number().optional().describe('Post-grade saturation (0..2)'),
    vignette: z.number().optional().describe('Vignette strength (0..0.8)'),
    grain: z.number().optional().describe('Film grain strength (0..0.06)'),
    temperature: z.number().optional().describe('Color temperature shift (-0.6..0.6)'),
    shadowTint: z.string().optional().describe('Split-tone shadow hex tint'),
    highlightTint: z.string().optional().describe('Split-tone highlight hex tint'),
    splitTone: z.number().optional().describe('Split-tone blend amount (0..0.6)'),
    interiorLightIntensity: z.number().optional().describe('Override warm interior shop light intensity (0..15)'),
    lampLightIntensity: z.number().optional().describe('Override streetlamp point light intensity (0..15)'),
  })
  .describe('Optional fine-grained lighting, atmosphere, and color-grade overrides.');

const angleEnum = z.enum(['hero', 'front', 'left', 'right', 'back', 'top', 'street_eye']);

const server = new McpServer({
  name: 'facade-crafter',
  version: '1.0.0',
});

server.registerTool(
  'start_studio',
  {
    description:
      'Ensure the Facade Crafter Vite server + Bridge (port 5188) is running, optionally open Chrome to http://localhost:5188, and wait until WebGPU/WebGL2 assets are warmed up.',
    inputSchema: {
      open_browser: z
        .boolean()
        .optional()
        .describe('Open Chrome automatically if no browser tab is connected yet (default true).'),
      wait_for_ready: z
        .boolean()
        .optional()
        .describe('Wait until studioReady=true (default true).'),
      timeout_ms: z
        .number()
        .optional()
        .describe('Max milliseconds to wait for browser readiness (default 45000).'),
    },
  },
  async (args) => {
    try {
      const openBrowser = args.open_browser ?? true;
      const waitForReady = args.wait_for_ready ?? true;
      const timeoutMs = Math.max(2000, Math.min(120000, args.timeout_ms ?? 45000));

      const { started, health: initialHealth } = await ensureViteRunning();
      let browserOpened = false;
      if (openBrowser && initialHealth.connectedClients === 0) {
        browserOpened = openBrowserUrl(STUDIO_BROWSER_URL);
      }

      let latestHealth = initialHealth;
      if (waitForReady && !latestHealth.studioReady) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          await sleep(350);
          const h = await fetchBridgeHealth();
          if (h) {
            latestHealth = h;
            if (h.studioReady) break;
          }
        }
      }

      return textResult({
        ...latestHealth,
        serverStarted: started,
        browserOpened,
        studioUrl: STUDIO_BROWSER_URL,
        bridgeUrl: BRIDGE_URL,
      });
    } catch (err) {
      return textResult(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        true
      );
    }
  }
);

server.registerTool(
  'get_scene_state',
  {
    description:
      'Inspect the live Facade Crafter scene state: massing boxes (with semantic IDs, min/max, sizes), style, lighting, customLook, toggles, camera, bounds, metrics, and undo/redo history.',
    inputSchema: {},
  },
  async () => {
    try {
      const state = await callBridgeRpc('get_state', {}, 10000);
      return textResult(state);
    } catch (err) {
      return textResult(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        true
      );
    }
  }
);

server.registerTool(
  'create_scene',
  {
    description:
      'Replace the building massing declaratively from an array of 3D boxes (and optional style, lighting mood, customLook, terrace/awnings toggles, and camera). Validates geometry before applying and pushes cleanly onto the Undo stack.',
    inputSchema: {
      boxes: z
        .array(boxSchema)
        .min(1)
        .max(256)
        .describe('Massing, mall, atrium_void, plaza, or road boxes in meters (Y up, ground Y=0, X/Z in [-120, 120]).'),
      style: z
        .string()
        .optional()
        .describe('Architectural palette: paris, soho, tokyo, modern_glass, shanghai, neon_night (or style-a..style-f).'),
      lighting: z
        .string()
        .optional()
        .describe('Lighting mood: morning (mood-a), apero (mood-b), or evening (mood-c).'),
      customLook: customLookSchema.optional(),
      terrace: z.boolean().optional().describe('Show sidewalk tables, chalkboard, trees & streetlamps.'),
      awnings: z.boolean().optional().describe('Show striped canvas awnings & projecting blade signs.'),
      postFX: z.boolean().optional().describe('Enable WebGPU GTAO + film grade post-processing.'),
      sliceY: z
        .number()
        .nullable()
        .optional()
        .describe('Optional horizontal floor cutaway height in meters (e.g. 3.8 for 1F, 7.2 for 2F, or null for full exterior).'),
      walkthrough: walkthroughRouteSchema
        .nullable()
        .optional()
        .describe('Optional saved camera walkthrough trajectory route.'),
      frameCamera: z
        .boolean()
        .optional()
        .describe('Automatically re-frame camera onto new building bounds (default true).'),
      resolveOverlaps: z
        .boolean()
        .optional()
        .describe('If true, Boolean-split overlapping boxes instead of rejecting with OVERLAP error.'),
      allowFloating: z
        .boolean()
        .optional()
        .describe('If true, downgrade disconnected/floating box checks from error to warning.'),
      allowFineSize: z
        .boolean()
        .optional()
        .describe('If true, allow box dimensions down to 0.5m instead of 1.4m.'),
    },
  },
  async (args) => {
    try {
      const validation = validateMassingBoxes(args.boxes, {
        resolveOverlaps: args.resolveOverlaps,
        allowFloating: args.allowFloating,
        allowFineSize: args.allowFineSize,
      });
      if (!validation.valid) {
        return textResult(
          { ok: false, errors: validation.errors, warnings: validation.warnings },
          true
        );
      }

      if (args.style !== undefined && !normalizeStyleKey(args.style)) {
        return textResult(
          {
            ok: false,
            error: `Invalid style "${args.style}". Expected paris | soho | tokyo | modern_glass | shanghai | neon_night | style-a..style-f.`,
          },
          true
        );
      }
      if (args.lighting !== undefined && !normalizeLightingKey(args.lighting)) {
        return textResult(
          {
            ok: false,
            error: `Invalid lighting "${args.lighting}". Expected morning | apero | evening | mood-a | mood-b | mood-c.`,
          },
          true
        );
      }

      const payload: Record<string, unknown> = {
        boxes: validation.normalizedBoxes,
        style: args.style,
        lighting: args.lighting,
        customLook: args.customLook ? sanitizeCustomLook(args.customLook) : undefined,
        terrace: args.terrace,
        awnings: args.awnings,
        postFX: args.postFX,
        sliceY: args.sliceY,
        walkthrough: args.walkthrough,
        frameCamera: args.frameCamera,
        resolveOverlaps: args.resolveOverlaps,
        allowFloating: args.allowFloating,
        allowFineSize: args.allowFineSize,
      };

      const res = await callBridgeRpc<{ ok: boolean; errors?: unknown[] }>('create_scene', payload);
      return textResult(res, !res.ok);
    } catch (err) {
      return textResult(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        true
      );
    }
  }
);

server.registerTool(
  'patch_boxes',
  {
    description:
      'Incrementally modify existing massing boxes by semantic ID or lotId (upsert, remove, translate, rotate, updateMeta, resize, or Boolean carve) in a single atomic Undo step.',
    inputSchema: {
      upsert: z.array(boxSchema).optional().describe('Insert new boxes or replace boxes matching id.'),
      remove: z.array(z.string()).optional().describe('Box IDs to delete.'),
      translate: z
        .array(
          z.object({
            id: z.string().optional().describe('Target single box ID.'),
            lotId: z.string().optional().describe('Or target every box belonging to this lotId.'),
            delta: vec3Schema,
          })
        )
        .optional()
        .describe('Shift existing boxes or lots by [dx, dy, dz].'),
      rotate: z
        .array(
          z.object({
            id: z.string().optional().describe('Target single box ID.'),
            lotId: z.string().optional().describe('Or rotate every box in this lotId around the lot XZ center.'),
            degrees: z.union([z.literal(90), z.literal(180), z.literal(270), z.literal(-90)]).describe('Orthogonal rotation in degrees (clockwise when viewed from above).'),
          })
        )
        .optional()
        .describe('Rotate existing boxes or whole lots orthogonally by 90/180/270/-90 degrees, updating geometry & frontDir.'),
      updateMeta: z
        .array(
          z.object({
            id: z.string().optional().describe('Target single box ID.'),
            lotId: z.string().optional().describe('Or update metadata for all boxes in this lotId.'),
            style: z.string().nullable().optional().describe('New architectural style (paris..neon_night), or null/"" to clear.'),
            interiorType: z.string().nullable().optional().describe('New interior shop type (cafe | bookstore | boutique | food_court | gallery | office), or null/"" to clear.'),
            signText: z.string().nullable().optional().describe('New signboard lettering, or null/"" to clear.'),
            signSubtitle: z.string().nullable().optional().describe('New secondary tagline, or null/"" to clear.'),
            frontDir: z.string().nullable().optional().describe('New street-facing front (+z | -z | +x | -x), or null/"" to clear.'),
          })
        )
        .optional()
        .describe('Update per-box or per-lot style, interiorType, signage, or frontDir in place without changing coordinates.'),
      resize: z
        .array(
          z.object({
            id: z.string(),
            minDelta: vec3Schema.optional(),
            maxDelta: vec3Schema.optional(),
          })
        )
        .optional()
        .describe('Adjust min and/or max bounds of existing boxes.'),
      carve: z
        .array(
          z.object({
            min: vec3Schema,
            max: vec3Schema,
          })
        )
        .optional()
        .describe('Boolean-subtract these AABB volumes from the current massing (recesses, courtyards, corner cuts).'),
      frameCamera: z.boolean().optional().describe('Re-frame camera after patching (default false).'),
      resolveOverlaps: z.boolean().optional(),
      allowFloating: z.boolean().optional(),
      allowFineSize: z.boolean().optional(),
    },
  },
  async (args) => {
    try {
      const res = await callBridgeRpc<{ ok: boolean }>('patch_boxes', args as Record<string, unknown>);
      return textResult(res, !res.ok);
    } catch (err) {
      return textResult(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        true
      );
    }
  }
);

server.registerTool(
  'select_preset',
  {
    description: 'Load one of the built-in Facade Crafter architectural presets.',
    inputSchema: {
      presetId: z
        .enum(['paris-cafe', 'corner-bakery', 'tokyo-roastery', 'soho-row', 'grand-district', 'grand-mall', 'metro-mall'])
        .describe('Built-in preset identifier.'),
    },
  },
  async (args) => {
    try {
      const res = await callBridgeRpc('select_preset', { presetId: args.presetId });
      return textResult(res);
    } catch (err) {
      return textResult(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        true
      );
    }
  }
);

server.registerTool(
  'set_style_and_toggles',
  {
    description:
      'Switch architectural material style (paris | soho | tokyo | modern_glass | shanghai | neon_night) and toggle terrace furniture, awnings/blade signs, or GTAO post-processing.',
    inputSchema: {
      style: z
        .string()
        .optional()
        .describe('paris, soho, tokyo, modern_glass, shanghai, neon_night (or style-a..style-f).'),
      terrace: z.boolean().optional().describe('Toggle sidewalk bistro tables, trees, chalkboard & streetlamps.'),
      awnings: z.boolean().optional().describe('Toggle striped canvas awnings & projecting blade signs.'),
      postFX: z.boolean().optional().describe('Toggle WebGPU GTAO & film grading.'),
    },
  },
  async (args) => {
    try {
      if (args.style !== undefined && !normalizeStyleKey(args.style)) {
        return textResult(
          {
            ok: false,
            error: `Invalid style "${args.style}". Expected paris | soho | tokyo | modern_glass | shanghai | neon_night | style-a..style-f.`,
          },
          true
        );
      }
      const res = await callBridgeRpc<{ ok: boolean }>(
        'set_style_and_toggles',
        args as Record<string, unknown>
      );
      return textResult(res, !res.ok);
    } catch (err) {
      return textResult(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        true
      );
    }
  }
);

server.registerTool(
  'set_lighting',
  {
    description:
      'Switch base lighting mood (morning | apero | evening) and/or apply fine-grained customLook lighting, fog, backdrop, color-grading, and interior/streetlamp overrides.',
    inputSchema: {
      mood: z
        .string()
        .optional()
        .describe('Base HDRI/mood preset: morning (mood-a), apero (mood-b), or evening (mood-c).'),
      customLook: customLookSchema.optional(),
      resetCustomLook: z
        .boolean()
        .optional()
        .describe('Clear all previous customLook overrides back to the base mood defaults.'),
    },
  },
  async (args) => {
    try {
      if (args.mood !== undefined && !normalizeLightingKey(args.mood)) {
        return textResult(
          {
            ok: false,
            error: `Invalid mood "${args.mood}". Expected morning | apero | evening | mood-a | mood-b | mood-c.`,
          },
          true
        );
      }
      const payload = {
        mood: args.mood,
        customLook: args.customLook ? sanitizeCustomLook(args.customLook) : undefined,
        resetCustomLook: args.resetCustomLook,
      };
      const res = await callBridgeRpc<{ ok: boolean }>('set_lighting', payload);
      return textResult(res, !res.ok);
    } catch (err) {
      return textResult(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        true
      );
    }
  }
);

server.registerTool(
  'set_camera',
  {
    description:
      'Set the synchronized dual-viewport camera either by preset angle (hero, front, left, right, back, top, street_eye) or explicit [pos, target] coordinates.',
    inputSchema: {
      presetAngle: angleEnum.optional(),
      pos: vec3Schema.optional().describe('Explicit camera position [x, y, z].'),
      target: vec3Schema.optional().describe('Explicit look-at target [x, y, z].'),
      distanceMultiplier: z
        .number()
        .optional()
        .describe('Zoom scale factor for presetAngle (default 1.0; <1 zooms closer, >1 pulls back).'),
      fov: z.number().optional().describe('Perspective FOV in degrees (15..85, default 32).'),
    },
  },
  async (args) => {
    try {
      const res = await callBridgeRpc('set_camera', args as Record<string, unknown>);
      return textResult(res);
    } catch (err) {
      return textResult(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        true
      );
    }
  }
);

server.registerTool(
  'undo_redo',
  {
    description: 'Undo or redo massing edits cleanly.',
    inputSchema: {
      action: z.enum(['undo', 'redo']),
      steps: z.number().int().min(1).max(20).optional().describe('Number of history steps (default 1).'),
    },
  },
  async (args) => {
    try {
      const res = await callBridgeRpc('undo_redo', {
        action: args.action,
        steps: args.steps ?? 1,
      });
      return textResult(res);
    } catch (err) {
      return textResult(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        true
      );
    }
  }
);

server.registerTool(
  'set_floor_slice',
  {
    description:
      'Set or clear the horizontal architectural floor cutaway plane (sliceY) across both PBR and CAD viewports to inspect multi-floor mall interiors, retail counters, columns, and carved atrium escalators.',
    inputSchema: {
      sliceY: z
        .number()
        .nullable()
        .optional()
        .describe('Cutaway elevation in meters above Y=0 (e.g. 3.8, 7.2, 10.6), or null to restore full uncut view.'),
      story: z
        .number()
        .int()
        .min(1)
        .max(20)
        .optional()
        .describe('Convenience floor level index (1 -> 3.8m, 2 -> 7.2m, 3 -> 10.6m, 4 -> 14.0m).'),
      enabled: z
        .boolean()
        .optional()
        .describe('Set false to disable floor cutaway and restore the complete exterior roof.'),
    },
  },
  async (args) => {
    try {
      const payload: Record<string, unknown> = {
        enabled: args.enabled,
        story: args.story,
        sliceY:
          args.enabled === false
            ? null
            : args.story !== undefined
              ? storyToSliceY(args.story)
              : args.sliceY,
      };
      const res = await callBridgeRpc<{ ok: boolean }>('set_floor_slice', payload);
      return textResult(res, !res.ok);
    } catch (err) {
      return textResult(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        true
      );
    }
  }
);

server.registerTool(
  'get_screenshot',
  {
    description:
      'Capture a single screenshot (pbr, massing, or split) or a multi-angle labeled contact sheet PNG from the live WebGPU viewport, save it under exports/screenshots/, and return both metadata and the image for visual inspection.',
    inputSchema: {
      view: z
        .enum(['pbr', 'massing', 'split'])
        .optional()
        .describe('Viewport to capture (default pbr).'),
      presetAngle: angleEnum
        .optional()
        .describe('Optional camera preset angle for a single shot.'),
      angles: z
        .array(angleEnum)
        .min(1)
        .max(9)
        .optional()
        .describe('Capture multiple angles into one labeled contact sheet PNG, e.g. ["hero", "front", "right", "top"].'),
      camera: z
        .object({
          pos: vec3Schema,
          target: vec3Schema,
          fov: z.number().optional(),
        })
        .optional()
        .describe('Optional explicit temporary camera pose.'),
      distanceMultiplier: z.number().optional(),
      restoreCamera: z
        .boolean()
        .optional()
        .describe('Restore the user camera after capturing temporary angles (default true).'),
      width: z.number().int().min(320).max(3072).optional(),
      height: z.number().int().min(240).max(3072).optional(),
      filename: z.string().optional().describe('Optional output filename (without directory).'),
      includeImage: z
        .boolean()
        .optional()
        .describe('Embed PNG image block in MCP tool response (default true).'),
    },
  },
  async (args) => {
    try {
      const res = await callBridgeRpc<{
        ok: boolean;
        filePath: string;
        bytes: number;
        width: number;
        height: number;
        nonEmpty: boolean;
        view: string;
        angles: string[];
        camera: unknown;
        bounds: unknown;
        metrics: unknown;
      }>('capture_screenshot', args as Record<string, unknown>, 60000);

      if (!res.filePath || !fs.existsSync(res.filePath)) {
        return textResult(
          { ok: false, error: `Screenshot file missing on disk: ${res.filePath}` },
          true
        );
      }

      const buf = fs.readFileSync(res.filePath);
      const isPng =
        buf.length >= 8 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47;
      if (!isPng) {
        return textResult(
          { ok: false, error: `Captured file at ${res.filePath} is not a valid PNG.` },
          true
        );
      }

      const content: (
        | { type: 'text'; text: string }
        | { type: 'image'; data: string; mimeType: string }
      )[] = [{ type: 'text', text: JSON.stringify(res, null, 2) }];

      if (args.includeImage !== false) {
        content.push({
          type: 'image',
          data: buf.toString('base64'),
          mimeType: 'image/png',
        });
      }

      return {
        content,
        ...(!res.nonEmpty ? { isError: true } : {}),
      };
    } catch (err) {
      return textResult(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        true
      );
    }
  }
);

server.registerTool(
  'export_glb',
  {
    description:
      'Export the live detailed PBR scene (including buildings, interiors, signage, terrace, and foliage) as a compressed, lot/floor-hierarchical binary glTF 2.0 .glb file under exports/models/ (or outputPath).',
    inputSchema: {
      filename: z.string().optional().describe('Optional filename under exports/models/.'),
      outputPath: z.string().optional().describe('Optional absolute destination .glb path.'),
      maxTextureSize: z
        .number()
        .int()
        .min(128)
        .max(4096)
        .optional()
        .describe('Downscale textures larger than this pixel limit (default 1024).'),
      textureFormat: z
        .enum(['jpeg', 'png'])
        .optional()
        .describe('Texture encoding for opaque maps (default jpeg; alpha textures automatically preserve PNG).'),
      textureQuality: z
        .number()
        .min(0.1)
        .max(1.0)
        .optional()
        .describe('JPEG encoding quality from 0.1 to 1.0 (default 0.84).'),
      groupByStory: z
        .boolean()
        .optional()
        .describe('Group lot geometry hierarchically into Floor_1F, Floor_2F, ..., Roof nodes (default true).'),
      includeLights: z.boolean().optional().describe('Include Three.js point lights in GLB (default false).'),
    },
  },
  async (args) => {
    try {
      const res = await callBridgeRpc<{
        ok: boolean;
        filePath: string;
        bytes: number;
        meshCount: number;
        triangleCount: number;
        materialCount: number;
        imageCount: number;
        dedupedImagesSaved: number;
        originalBytes: number;
        optimizedBytes: number;
        compressionRatio: number;
        hierarchy: string[];
        bounds: unknown;
      }>('export_glb', args as Record<string, unknown>, 60000);

      if (!res.filePath || !fs.existsSync(res.filePath)) {
        return textResult(
          { ok: false, error: `Exported GLB missing on disk: ${res.filePath}` },
          true
        );
      }
      const stat = fs.statSync(res.filePath);
      const fd = fs.openSync(res.filePath, 'r');
      const header = Buffer.alloc(4);
      fs.readSync(fd, header, 0, 4, 0);
      fs.closeSync(fd);

      const magicValid =
        header[0] === 0x67 &&
        header[1] === 0x6c &&
        header[2] === 0x54 &&
        header[3] === 0x46;

      if (!magicValid || stat.size === 0) {
        return textResult(
          {
            ok: false,
            error: `Invalid GLB binary header or empty file at ${res.filePath} (size=${stat.size}).`,
          },
          true
        );
      }

      return textResult({
        ...res,
        verifiedBytesOnDisk: stat.size,
        validGlbHeader: true,
      });
    } catch (err) {
      return textResult(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        true
      );
    }
  }
);

server.registerTool(
  'set_walkthrough',
  {
    description:
      'Define, control, seek, play, pause, stop, or clear an indoor/outdoor constant-speed spline walkthrough route over user-specified waypoints (supporting per-waypoint speedMps, pauseSeconds, lookAt, fov, and sliceY floor transitions) or built-in camera presets.',
    inputSchema: {
      preset: walkthroughPresetEnum
        .optional()
        .describe('Built-in walkthrough generator preset (street_stroll, orbit_hero, mall_atrium_dive, floor_cutaway_tour).'),
      waypoints: z
        .array(vec3SchemaOrObject)
        .min(2)
        .optional()
        .describe('Ordered user-specified route waypoints (objects or [x,y,z] tuples).'),
      name: z.string().optional().describe('Optional route name.'),
      speedMps: z.number().min(0.2).max(40).optional().describe('Base traversal speed in meters/second (default 3.0 m/s).'),
      eyeHeight: z.number().min(0.5).max(40).optional().describe('Default camera eye elevation for interactive clicks/presets (default 1.65m).'),
      fov: z.number().min(20).max(90).optional().describe('Base camera field of view (default 42°).'),
      closed: z.boolean().optional().describe('Close spline back into a seamless loop (default false).'),
      lookAheadMeters: z.number().min(0.5).max(25).optional().describe('Forward look-ahead distance when lookAt is omitted (default 4.5m).'),
      curveType: z.enum(['centripetal', 'catmullrom', 'linear']).optional().describe('Spline interpolation mode (default centripetal).'),
      action: z
        .enum(['set', 'play', 'pause', 'stop', 'seek', 'clear'])
        .optional()
        .describe('Playback / state control action (default set).'),
      seekTimeSec: z.number().min(0).optional().describe('Target timestamp in seconds when action="seek".'),
    },
  },
  async (args) => {
    try {
      const res = await callBridgeRpc<{ ok: boolean }>('set_walkthrough', args as Record<string, unknown>, 30000);
      return textResult(res, !res.ok);
    } catch (err) {
      return textResult(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        true
      );
    }
  }
);

server.registerTool(
  'export_video',
  {
    description:
      'Deterministically render the active or inline walkthrough camera route frame-by-frame in WebGPU and encode a smooth H.264 MP4 movie under exports/videos/ (or outputPath) via local FFmpeg.',
    inputSchema: {
      preset: walkthroughPresetEnum.optional(),
      waypoints: z.array(vec3SchemaOrObject).min(2).optional(),
      name: z.string().optional(),
      speedMps: z.number().min(0.2).max(40).optional().describe('Override route speed in meters/second (e.g. 3.0).'),
      eyeHeight: z.number().min(0.5).max(40).optional(),
      fov: z.number().min(20).max(90).optional(),
      closed: z.boolean().optional(),
      lookAheadMeters: z.number().min(0.5).max(25).optional(),
      curveType: z.enum(['centripetal', 'catmullrom', 'linear']).optional(),
      fps: z.number().int().min(5).max(60).optional().describe('Video framerate (default 30 fps).'),
      width: z.number().int().min(320).max(2560).optional().describe('Video width in pixels (default 1280).'),
      height: z.number().int().min(240).max(1440).optional().describe('Video height in pixels (default 720 for pbr, 480 for split).'),
      view: z.enum(['pbr', 'split']).optional().describe('Render full WebGPU PBR or side-by-side Massing+PBR split video (default pbr).'),
      crf: z.number().int().min(0).max(51).optional().describe('FFmpeg x264 CRF quality (lower = higher quality, default 19).'),
      presetFfmpeg: z.string().optional().describe('FFmpeg encoding speed preset (default medium).'),
      filename: z.string().optional().describe('Optional filename under exports/videos/.'),
      outputPath: z.string().optional().describe('Optional absolute destination .mp4 path.'),
      restoreCamera: z.boolean().optional().describe('Restore initial viewport camera and sliceY after export (default true).'),
    },
  },
  async (args) => {
    try {
      const res = await callBridgeRpc<{
        ok: boolean;
        filePath: string;
        bytes: number;
        frameCount: number;
        fps: number;
        durationSec: number;
        width: number;
        height: number;
        view: string;
        routeName?: string;
        totalLengthMeters: number;
      }>('export_video', args as Record<string, unknown>, 300000);

      if (!res.filePath || !fs.existsSync(res.filePath)) {
        return textResult(
          { ok: false, error: `Exported MP4 missing on disk: ${res.filePath}` },
          true
        );
      }

      const stat = fs.statSync(res.filePath);
      const fd = fs.openSync(res.filePath, 'r');
      const header = Buffer.alloc(12);
      fs.readSync(fd, header, 0, 12, 0);
      fs.closeSync(fd);
      const ftyp = header.subarray(4, 8).toString('ascii');
      const validMp4Header = ftyp === 'ftyp' && stat.size > 0;

      if (!validMp4Header) {
        return textResult(
          {
            ok: false,
            error: `Invalid MP4 header ("${ftyp}") or empty file at ${res.filePath} (size=${stat.size}).`,
          },
          true
        );
      }

      return textResult({
        ...res,
        verifiedBytesOnDisk: stat.size,
        validMp4Header: true,
      });
    } catch (err) {
      return textResult(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        true
      );
    }
  }
);

server.registerTool(
  'save_or_load_scene',
  {
    description:
      'Persist or restore reusable declarative scene JSON files in scenes/<name>.json, or list saved scenes.',
    inputSchema: {
      action: z.enum(['save', 'load', 'list']),
      name: z.string().optional().describe('Scene name (required for save and load).'),
    },
  },
  async (args) => {
    try {
      if (args.action === 'list') {
        const res = await fetch(`${BRIDGE_URL}/__bridge/scenes`);
        const json = await res.json();
        return textResult(json, !res.ok);
      }
      if (!args.name?.trim()) {
        return textResult(
          { ok: false, error: '"name" is required for save and load actions.' },
          true
        );
      }
      const res = await fetch(`${BRIDGE_URL}/__bridge/scenes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: args.action, name: args.name }),
      });
      const json = (await res.json()) as { ok?: boolean };
      return textResult(json, !res.ok || !json.ok);
    } catch (err) {
      return textResult(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        true
      );
    }
  }
);

server.registerResource(
  'live-scene-state',
  'facade://state',
  {
    description: 'Current live or cached Facade Crafter declarative scene JSON snapshot.',
    mimeType: 'application/json',
  },
  async () => {
    try {
      const res = await fetch(`${BRIDGE_URL}/__bridge/state`, {
        signal: AbortSignal.timeout(5000),
      });
      const text = await res.text();
      return {
        contents: [{ uri: 'facade://state', mimeType: 'application/json', text }],
      };
    } catch (err) {
      return {
        contents: [
          {
            uri: 'facade://state',
            mimeType: 'application/json',
            text: JSON.stringify({
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            }),
          },
        ],
      };
    }
  }
);

server.registerResource(
  'architectural-guide',
  'facade://guide',
  {
    description: 'Coordinate conventions, story cadence, architectural styles, lighting moods, and validation rules.',
    mimeType: 'text/markdown',
  },
  async () => {
    const guide = [
      '# Facade Crafter Architectural Guide',
      '',
      '## Coordinate System & Scale',
      '- Units: meters. Y is up; ground level is `Y = 0`.',
      '- Primary street frontage faces `+Z`; east cross-street faces `+X`.',
      '- District grid limits: `X, Z in [-120, 120]` (`240m x 240m`), `Y in [0, 80]`, max `256` boxes.',
      '- Minimum building extent: `1.4m` (`0.5m` with `allowFineSize: true`). Thin `plaza`/`road` pads allow `minY >= 0.08m` (typical `[minX, 0, minZ] .. [maxX, 0.14, maxZ]`).',
      '- Story cadence: ground storefront = `3.8m`; each upper story = `3.4m` -> `3.8m (1F), 7.2m (2F), 10.6m (3F), 14.0m (4F), 17.4m (5F)`.',
      '- Horizontal bay rhythm: `1.5m` increments (e.g. widths `3.0m, 4.5m, 6.0m, 7.5m, 9.0m, 11.0m`).',
      '',
      '## Multi-Style Lots, Plazas, Roads & Malls',
      '- Per-box `lotId`: groups boxes into independent parcels with per-lot incremental geometry caching.',
      '- Per-box `style`: mix `paris` (`style-a`), `soho` (`style-b`), `tokyo` (`style-c`), `modern_glass` (`style-d`), `shanghai` (`style-e`), and `neon_night` (`style-f`) along one street.',
      '- Custom signage & interiors: set `signText` + `signSubtitle` (CJK or Latin) and `interiorType` (`cafe` | `bookstore` | `boutique` | `food_court` | `gallery` | `office`).',
      '- Per-box `frontDir`: `+z` (south, default), `-z` (north), `+x` (east), `-x` (west) controls which wall holds the main entrance, fascia sign, blade sign, sidewalk bistro seating & interior orientation.',
      '- `patch_boxes` incremental transforms: `translate` (`id` or `lotId`), `rotate` (`90 | 180 | 270 | -90` around box/lot XZ center updating `frontDir`), and `updateMeta` (`style`, `interiorType`, `frontDir`, `signText`, `signSubtitle`).',
      '- Per-box `kind`: `building` (default), `mall` (multi-story column grid + retail counters + seating), `atrium_void` (carves an open atrium court with ground water court, glass/brass balustrades, criss-cross escalators, and coffered skylight; overlaps enclosing mall solids cleanly), `plaza` (limestone square with TSL water fountain & trees), `road` (asphalt boulevard + lane markings/crosswalks).',
      '- Floor Cutaway (`set_floor_slice` / `sliceY`): slices both PBR and CAD viewports horizontally at `3.8m` (1F), `7.2m` (2F), `10.6m` (3F), etc., with dark architectural poché wall/column caps.',
      '- Walkthrough & Video (`set_walkthrough` / `export_video`): user-defined spline trajectories or built-in presets (`street_stroll`, `orbit_hero`, `mall_atrium_dive`, `floor_cutaway_tour`) with constant `m/s` speed, per-waypoint speed/pause/fov/sliceY transitions, CAD path preview, and deterministic H.264 MP4 export under `exports/videos/`.',
      '',
      '## Styles',
      '- `paris` (`style-a`): Lutetian limestone, deep emerald shopfront millwork, striped green/gold awning.',
      '- `soho` (`style-b`): Aged terracotta brick, dark cast-iron storefront, terracotta/charcoal awning.',
      '- `tokyo` (`style-c`): Pale plaster, warm cedar timber shopfront, noren curtains & navy awning.',
      '- `modern_glass` (`style-d`): Aluminum curtain wall, anodized bronze mullion glazing, solar fins.',
      '- `shanghai` (`style-e`): Heritage Bund brick, lacquered crimson teak shopfront, wrought-iron floral balconies.',
      '- `neon_night` (`style-f`): Dark cyberpunk facade, luminous cyan/magenta backlit neon fascia & vertical signage.',
      '',
      '## Lighting Moods',
      '- `morning` (`mood-a`): Crisp pale architectural daylight.',
      '- `apero` (`mood-b`): Warm late-afternoon golden sun with soft interior glow.',
      '- `evening` (`mood-c`): Blue-hour twilight with lit shop vitrines, blade signs & streetlamps.',
    ].join('\n');

    return {
      contents: [{ uri: 'facade://guide', mimeType: 'text/markdown', text: guide }],
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[facade-crafter-mcp] stdio server ready (bridge=${BRIDGE_URL})`);
}

main().catch((err) => {
  console.error('[facade-crafter-mcp] fatal error:', err);
  process.exit(1);
});
