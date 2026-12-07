import type { WalkthroughRoute } from './walkthrough.js';

export type SchemaVec3 = [number, number, number];
export type SchemaStyleKey = 'style-a' | 'style-b' | 'style-c' | 'style-d' | 'style-e' | 'style-f';
export type SchemaLightingKey = 'mood-a' | 'mood-b' | 'mood-c';
export type BoxKind = 'building' | 'mall' | 'atrium_void' | 'plaza' | 'road';
export type InteriorType = 'cafe' | 'bookstore' | 'boutique' | 'food_court' | 'gallery' | 'office';
export type FrontDir = '+z' | '-z' | '+x' | '-x';
export const FRONT_DIRS_CW: readonly FrontDir[] = ['+z', '-x', '-z', '+x'];

export type StyleAlias =
  | 'paris'
  | 'soho'
  | 'tokyo'
  | 'modern_glass'
  | 'shanghai'
  | 'neon_night'
  | 'style-a'
  | 'style-b'
  | 'style-c'
  | 'style-d'
  | 'style-e'
  | 'style-f';

export type LightingAlias =
  | 'morning'
  | 'apero'
  | 'apéro'
  | 'golden_hour'
  | 'evening'
  | 'night'
  | 'mood-a'
  | 'mood-b'
  | 'mood-c';

export type CameraAnglePreset =
  | 'hero'
  | 'front'
  | 'left'
  | 'right'
  | 'back'
  | 'top'
  | 'street_eye';

export interface DeclarativeBoxInput {
  id?: string;
  min: SchemaVec3;
  max: SchemaVec3;
  lotId?: string;
  style?: string;
  kind?: BoxKind | string;
  signText?: string;
  signSubtitle?: string;
  interiorType?: InteriorType | string;
  frontDir?: FrontDir | string;
}

export interface NormalizedBoxSpec {
  id: string;
  min: SchemaVec3;
  max: SchemaVec3;
  lotId?: string;
  style?: SchemaStyleKey;
  kind?: BoxKind;
  signText?: string;
  signSubtitle?: string;
  interiorType?: InteriorType;
  frontDir?: FrontDir;
}

export interface CustomLookOverride {
  exposure?: number;
  envIntensity?: number;
  keyColor?: string;
  keyIntensity?: number;
  keyAzimuth?: number;
  keyElevation?: number;
  keySoftness?: number;
  fillColor?: string;
  fillIntensity?: number;
  fillAzimuth?: number;
  fillElevation?: number;
  rimColor?: string;
  rimIntensity?: number;
  rimAzimuth?: number;
  rimElevation?: number;
  skyColor?: string;
  groundColor?: string;
  hemiIntensity?: number;
  uplightColor?: string;
  uplights?: number;
  backdropColor?: string;
  fogColor?: string;
  fogDensity?: number;
  contrast?: number;
  saturation?: number;
  vignette?: number;
  grain?: number;
  temperature?: number;
  shadowTint?: string;
  highlightTint?: string;
  splitTone?: number;
  interiorLightIntensity?: number;
  lampLightIntensity?: number;
}

export interface PatchTranslateOp {
  id?: string;
  lotId?: string;
  delta: SchemaVec3;
}

export interface PatchRotateOp {
  id?: string;
  lotId?: string;
  degrees: 90 | 180 | 270 | -90;
}

export interface PatchUpdateMetaOp {
  id?: string;
  lotId?: string;
  style?: string | null;
  interiorType?: InteriorType | string | null;
  signText?: string | null;
  signSubtitle?: string | null;
  frontDir?: FrontDir | string | null;
}

export interface PatchBoxesInput {
  upsert?: DeclarativeBoxInput[];
  remove?: string[];
  translate?: PatchTranslateOp[];
  rotate?: PatchRotateOp[];
  updateMeta?: PatchUpdateMetaOp[];
  resize?: { id: string; minDelta?: SchemaVec3; maxDelta?: SchemaVec3 }[];
  carve?: { min: SchemaVec3; max: SchemaVec3 }[];
}

export interface ValidationIssue {
  code: string;
  severity: 'error' | 'warning';
  boxIds?: string[];
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  normalizedBoxes: NormalizedBoxSpec[];
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export interface SceneBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface SceneBoxSnapshot {
  id: string;
  min: SchemaVec3;
  max: SchemaVec3;
  size: SchemaVec3;
  createdStep: number;
  lotId?: string;
  style?: SchemaStyleKey;
  kind?: BoxKind;
  signText?: string;
  signSubtitle?: string;
  interiorType?: InteriorType;
  frontDir?: FrontDir;
}

export interface SceneLotSummary {
  lotId: string;
  style: SchemaStyleKey;
  kind: BoxKind;
  boxCount: number;
  signText?: string;
  interiorType?: InteriorType;
  frontDir?: FrontDir;
}

export interface SceneSubdivisionSnapshot {
  boxId: string;
  dir: '+x' | '-x' | '+y' | '-y' | '+z' | '-z';
  rects: { u0: number; u1: number; v0: number; v1: number }[];
}

export interface SceneDocument {
  version: 1;
  boxes: NormalizedBoxSpec[];
  subdivisions?: SceneSubdivisionSnapshot[];
  style: SchemaStyleKey;
  lighting: SchemaLightingKey;
  customLook?: CustomLookOverride;
  terrace: boolean;
  awnings: boolean;
  postFX: boolean;
  sliceY?: number | null;
  camera?: {
    pos: SchemaVec3;
    target: SchemaVec3;
    fov?: number;
  };
}

export interface SceneSnapshot {
  version: 1;
  ready: boolean;
  gpuBackend: 'WebGPU' | 'WebGL2' | null;
  activePreset: string | null;
  presets: string[];
  style: SchemaStyleKey;
  styleLabel: string;
  lighting: SchemaLightingKey;
  lightingLabel: string;
  customLook: CustomLookOverride;
  terrace: boolean;
  awnings: boolean;
  postFX: boolean;
  sliceY: number | null;
  camera: {
    pos: SchemaVec3;
    target: SchemaVec3;
    fov: number;
  };
  bounds: SceneBounds;
  metrics: { label: string; value: string }[];
  history: {
    canUndo: boolean;
    canRedo: boolean;
    undoCount: number;
    redoCount: number;
  };
  lots: SceneLotSummary[];
  boxes: SceneBoxSnapshot[];
  subdivisions: SceneSubdivisionSnapshot[];
  walkthrough?: {
    route: WalkthroughRoute | null;
    totalLengthMeters: number;
    durationSec: number;
    playing: boolean;
    currentTimeSec: number;
  };
}

export const SCHEMA_EPS = 1e-4;
export const SCHEMA_GROUND_STORY_H = 3.8;
export const SCHEMA_UPPER_STORY_H = 3.4;
export const SCHEMA_MIN_BOX_SIZE = 1.4;
export const SCHEMA_FINE_MIN_BOX_SIZE = 0.5;
export const SCHEMA_GROUND_THIN_MIN_Y = 0.08;
export const SCHEMA_MAX_HALF_EXTENT = 120;
export const SCHEMA_MAX_HEIGHT = 80;
export const SCHEMA_MAX_BOXES = 256;

const BOX_ID_RE = /^[a-zA-Z0-9_-]{1,48}$/;
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

export function storyToSliceY(story: number): number {
  const s = Math.max(1, Math.round(story));
  return s <= 1 ? SCHEMA_GROUND_STORY_H : round3(SCHEMA_GROUND_STORY_H + (s - 1) * SCHEMA_UPPER_STORY_H);
}

export function normalizeBoxKind(input?: string): BoxKind | null {
  if (!input) return 'building';
  const k = input.trim().toLowerCase();
  if (k === 'building' || k === 'shop' || k === 'storefront') return 'building';
  if (k === 'mall' || k === 'galleria' || k === 'department_store') return 'mall';
  if (k === 'atrium_void' || k === 'atrium' || k === 'void') return 'atrium_void';
  if (k === 'plaza' || k === 'square' || k === 'courtyard') return 'plaza';
  if (k === 'road' || k === 'street' || k === 'avenue' || k === 'boulevard') return 'road';
  return null;
}

export function normalizeStyleKey(input?: string): SchemaStyleKey | null {
  if (!input) return null;
  const k = input.trim().toLowerCase();
  if (k === 'style-a' || k === 'paris' || k === 'paris-cafe' || k === 'haussmann') {
    return 'style-a';
  }
  if (k === 'style-b' || k === 'soho' || k === 'nyc' || k === 'brick') {
    return 'style-b';
  }
  if (k === 'style-c' || k === 'tokyo' || k === 'kissa' || k === 'timber') {
    return 'style-c';
  }
  if (k === 'style-d' || k === 'modern_glass' || k === 'modern-glass' || k === 'modern' || k === 'glass' || k === 'contemporary') {
    return 'style-d';
  }
  if (k === 'style-e' || k === 'shanghai' || k === 'shikumen' || k === 'bund' || k === 'arcade') {
    return 'style-e';
  }
  if (k === 'style-f' || k === 'neon_night' || k === 'neon-night' || k === 'neon' || k === 'cyberpunk' || k === 'shinjuku') {
    return 'style-f';
  }
  return null;
}

export function normalizeInteriorType(input?: string): InteriorType | null {
  if (!input) return null;
  const k = input.trim().toLowerCase();
  if (k === 'cafe' || k === 'coffee' || k === 'bistro' || k === 'bakery') return 'cafe';
  if (k === 'bookstore' || k === 'book' || k === 'books' || k === 'library') return 'bookstore';
  if (k === 'boutique' || k === 'fashion' || k === 'retail' || k === 'shop' || k === 'luxury') return 'boutique';
  if (k === 'food_court' || k === 'food-court' || k === 'dining' || k === 'restaurant' || k === 'food') return 'food_court';
  if (k === 'gallery' || k === 'art' || k === 'museum' || k === 'exhibition') return 'gallery';
  if (k === 'office' || k === 'studio' || k === 'workspace' || k === 'coworking') return 'office';
  return null;
}

export function normalizeFrontDir(input?: string): FrontDir | null {
  if (!input) return null;
  const k = input.trim().toLowerCase();
  if (k === '+z' || k === 'south' || k === 'front' || k === 's') return '+z';
  if (k === '-z' || k === 'north' || k === 'back' || k === 'n') return '-z';
  if (k === '+x' || k === 'east' || k === 'right' || k === 'e') return '+x';
  if (k === '-x' || k === 'west' || k === 'left' || k === 'w') return '-x';
  return null;
}

export function rotateFrontDirCW(dir: FrontDir | undefined, steps90: number): FrontDir {
  const cur = dir ?? '+z';
  const idx = FRONT_DIRS_CW.indexOf(cur);
  const normSteps = ((Math.round(steps90) % 4) + 4) % 4;
  return FRONT_DIRS_CW[(Math.max(0, idx) + normSteps) % 4];
}

export function normalizeLightingKey(input?: string): SchemaLightingKey | null {
  if (!input) return null;
  const k = input.trim().toLowerCase();
  if (k === 'mood-a' || k === 'morning' || k === 'day' || k === 'daylight') {
    return 'mood-a';
  }
  if (
    k === 'mood-b' ||
    k === 'apero' ||
    k === 'apéro' ||
    k === 'golden_hour' ||
    k === 'golden-hour' ||
    k === 'golden' ||
    k === 'sunset'
  ) {
    return 'mood-b';
  }
  if (
    k === 'mood-c' ||
    k === 'evening' ||
    k === 'night' ||
    k === 'twilight' ||
    k === 'blue_hour' ||
    k === 'blue-hour'
  ) {
    return 'mood-c';
  }
  return null;
}

const NUMERIC_LOOK_RANGES: Record<string, [number, number]> = {
  exposure: [0.2, 2.5],
  envIntensity: [0.0, 3.0],
  keyIntensity: [0.0, 12.0],
  keyAzimuth: [-180, 180],
  keyElevation: [2, 88],
  keySoftness: [0.2, 10.0],
  fillIntensity: [0.0, 6.0],
  fillAzimuth: [-180, 180],
  fillElevation: [0, 88],
  rimIntensity: [0.0, 6.0],
  rimAzimuth: [-180, 180],
  rimElevation: [0, 88],
  hemiIntensity: [0.0, 4.0],
  uplights: [0.0, 2.5],
  fogDensity: [0.0, 0.05],
  contrast: [0.5, 1.8],
  saturation: [0.0, 2.0],
  vignette: [0.0, 0.8],
  grain: [0.0, 0.06],
  temperature: [-0.6, 0.6],
  splitTone: [0.0, 0.6],
  interiorLightIntensity: [0.0, 15.0],
  lampLightIntensity: [0.0, 15.0],
};

const COLOR_LOOK_KEYS = new Set([
  'keyColor',
  'fillColor',
  'rimColor',
  'skyColor',
  'groundColor',
  'uplightColor',
  'backdropColor',
  'fogColor',
  'shadowTint',
  'highlightTint',
]);

export function sanitizeCustomLook(input?: Partial<CustomLookOverride> | null): CustomLookOverride {
  if (!input || typeof input !== 'object') return {};
  const out: CustomLookOverride = {};
  const src = input as Record<string, unknown>;

  for (const [k, [lo, hi]] of Object.entries(NUMERIC_LOOK_RANGES)) {
    const val = src[k];
    if (typeof val === 'number' && Number.isFinite(val)) {
      (out as Record<string, unknown>)[k] = round3(clamp(val, lo, hi));
    }
  }

  for (const k of COLOR_LOOK_KEYS) {
    const val = src[k];
    if (typeof val === 'string' && HEX_COLOR_RE.test(val.trim())) {
      (out as Record<string, unknown>)[k] = val.trim().toLowerCase();
    }
  }

  return out;
}

function overlap1D(a0: number, a1: number, b0: number, b1: number): number {
  return Math.min(a1, b1) - Math.max(a0, b0);
}

function boxesOverlap3D(a: NormalizedBoxSpec, b: NormalizedBoxSpec): boolean {
  return (
    overlap1D(a.min[0], a.max[0], b.min[0], b.max[0]) > SCHEMA_EPS &&
    overlap1D(a.min[1], a.max[1], b.min[1], b.max[1]) > SCHEMA_EPS &&
    overlap1D(a.min[2], a.max[2], b.min[2], b.max[2]) > SCHEMA_EPS
  );
}

function boxesTouchOrSupport(a: NormalizedBoxSpec, b: NormalizedBoxSpec): boolean {
  if (boxesOverlap3D(a, b)) return true;
  const tol = 0.025;
  const minContact = 0.02;

  const ox = overlap1D(a.min[0], a.max[0], b.min[0], b.max[0]);
  const oy = overlap1D(a.min[1], a.max[1], b.min[1], b.max[1]);
  const oz = overlap1D(a.min[2], a.max[2], b.min[2], b.max[2]);

  if (
    (Math.abs(a.min[1] - b.max[1]) <= tol || Math.abs(b.min[1] - a.max[1]) <= tol) &&
    ox >= minContact &&
    oz >= minContact
  ) {
    return true;
  }

  if (
    (Math.abs(a.min[0] - b.max[0]) <= tol || Math.abs(b.min[0] - a.max[0]) <= tol) &&
    oy >= minContact &&
    oz >= minContact
  ) {
    return true;
  }

  if (
    (Math.abs(a.min[2] - b.max[2]) <= tol || Math.abs(b.min[2] - a.max[2]) <= tol) &&
    oy >= minContact &&
    ox >= minContact
  ) {
    return true;
  }

  return false;
}

export function validateMassingBoxes(
  boxes: DeclarativeBoxInput[],
  opts?: {
    resolveOverlaps?: boolean;
    allowFloating?: boolean;
    allowFineSize?: boolean;
  }
): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const normalizedBoxes: NormalizedBoxSpec[] = [];

  if (!Array.isArray(boxes) || boxes.length === 0) {
    errors.push({
      code: 'EMPTY_BOXES',
      severity: 'error',
      message: 'At least 1 massing box is required.',
    });
    return { valid: false, normalizedBoxes, errors, warnings };
  }

  if (boxes.length > SCHEMA_MAX_BOXES) {
    errors.push({
      code: 'TOO_MANY_BOXES',
      severity: 'error',
      message: `Maximum ${SCHEMA_MAX_BOXES} boxes allowed; received ${boxes.length}.`,
    });
    return { valid: false, normalizedBoxes, errors, warnings };
  }

  const hardMinSize = opts?.allowFineSize ? SCHEMA_FINE_MIN_BOX_SIZE : SCHEMA_MIN_BOX_SIZE;
  const usedIds = new Set<string>();
  let autoIdx = 1;

  for (let i = 0; i < boxes.length; i++) {
    const raw = boxes[i];
    let id = raw?.id?.trim();
    if (!id) {
      while (usedIds.has(`box_${autoIdx}`)) autoIdx++;
      id = `box_${autoIdx++}`;
    } else if (!BOX_ID_RE.test(id)) {
      errors.push({
        code: 'INVALID_BOX_ID',
        severity: 'error',
        boxIds: [id],
        message: `Box[${i}] id "${id}" must match ${BOX_ID_RE.source} (no "|" or whitespace).`,
      });
      continue;
    }

    if (usedIds.has(id)) {
      errors.push({
        code: 'DUPLICATE_BOX_ID',
        severity: 'error',
        boxIds: [id],
        message: `Duplicate box id "${id}". Every box id must be unique.`,
      });
      continue;
    }
    usedIds.add(id);

    const kind = normalizeBoxKind(raw?.kind);
    if (!kind) {
      errors.push({
        code: 'INVALID_BOX_KIND',
        severity: 'error',
        boxIds: [id],
        message: `Box "${id}" has unknown kind "${raw?.kind}". Expected building | mall | atrium_void | plaza | road.`,
      });
      continue;
    }

    let lotId: string | undefined;
    if (raw?.lotId !== undefined) {
      const trimmedLot = raw.lotId.trim();
      if (trimmedLot && !BOX_ID_RE.test(trimmedLot)) {
        errors.push({
          code: 'INVALID_LOT_ID',
          severity: 'error',
          boxIds: [id],
          message: `Box "${id}" lotId "${trimmedLot}" must match ${BOX_ID_RE.source}.`,
        });
        continue;
      }
      if (trimmedLot) lotId = trimmedLot;
    }

    let boxStyle: SchemaStyleKey | undefined;
    if (raw?.style !== undefined) {
      const normStyle = normalizeStyleKey(raw.style);
      if (!normStyle) {
        errors.push({
          code: 'INVALID_BOX_STYLE',
          severity: 'error',
          boxIds: [id],
          message: `Box "${id}" has invalid style "${raw.style}". Expected paris | soho | tokyo | modern_glass | shanghai | neon_night | style-a..style-f.`,
        });
        continue;
      }
      boxStyle = normStyle;
    }

    let signText: string | undefined;
    if (typeof raw?.signText === 'string') {
      const cleaned = raw.signText.trim().slice(0, 48);
      if (cleaned) signText = cleaned;
    }

    let signSubtitle: string | undefined;
    if (typeof raw?.signSubtitle === 'string') {
      const cleaned = raw.signSubtitle.trim().slice(0, 64);
      if (cleaned) signSubtitle = cleaned;
    }

    let interiorType: InteriorType | undefined;
    if (raw?.interiorType !== undefined) {
      const normInterior = normalizeInteriorType(String(raw.interiorType));
      if (!normInterior) {
        errors.push({
          code: 'INVALID_INTERIOR_TYPE',
          severity: 'error',
          boxIds: [id],
          message: `Box "${id}" has unknown interiorType "${raw.interiorType}". Expected cafe | bookstore | boutique | food_court | gallery | office.`,
        });
        continue;
      }
      interiorType = normInterior;
    }

    let frontDir: FrontDir | undefined;
    if (raw?.frontDir !== undefined) {
      const cleaned = String(raw.frontDir).trim();
      if (cleaned) {
        const normFront = normalizeFrontDir(cleaned);
        if (!normFront) {
          errors.push({
            code: 'INVALID_FRONT_DIR',
            severity: 'error',
            boxIds: [id],
            message: `Box "${id}" has unknown frontDir "${raw.frontDir}". Expected +z | -z | +x | -x (or south | north | east | west).`,
          });
          continue;
        }
        frontDir = normFront;
      }
    }

    if (
      !raw ||
      !Array.isArray(raw.min) ||
      !Array.isArray(raw.max) ||
      raw.min.length !== 3 ||
      raw.max.length !== 3
    ) {
      errors.push({
        code: 'INVALID_BOUNDS',
        severity: 'error',
        boxIds: [id],
        message: `Box "${id}" must provide 3-element min and max coordinate arrays.`,
      });
      continue;
    }

    const min: SchemaVec3 = [round3(raw.min[0]), round3(raw.min[1]), round3(raw.min[2])];
    const max: SchemaVec3 = [round3(raw.max[0]), round3(raw.max[1]), round3(raw.max[2])];

    if ([...min, ...max].some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
      errors.push({
        code: 'NON_FINITE_COORD',
        severity: 'error',
        boxIds: [id],
        message: `Box "${id}" contains non-finite coordinates.`,
      });
      continue;
    }

    if (min[0] >= max[0] || min[1] >= max[1] || min[2] >= max[2]) {
      errors.push({
        code: 'INVERTED_BOUNDS',
        severity: 'error',
        boxIds: [id],
        message: `Box "${id}" requires min[axis] < max[axis] on all 3 axes (got min=${JSON.stringify(min)}, max=${JSON.stringify(max)}).`,
      });
      continue;
    }

    if (min[1] < -SCHEMA_EPS) {
      errors.push({
        code: 'BELOW_GROUND',
        severity: 'error',
        boxIds: [id],
        message: `Box "${id}" min.y (${min[1]}) must be >= 0.`,
      });
      continue;
    }
    if (min[1] < 0) min[1] = 0;

    if (
      min[0] < -SCHEMA_MAX_HALF_EXTENT ||
      max[0] > SCHEMA_MAX_HALF_EXTENT ||
      min[2] < -SCHEMA_MAX_HALF_EXTENT ||
      max[2] > SCHEMA_MAX_HALF_EXTENT ||
      max[1] > SCHEMA_MAX_HEIGHT
    ) {
      errors.push({
        code: 'OUT_OF_GRID_BOUNDS',
        severity: 'error',
        boxIds: [id],
        message: `Box "${id}" exceeds district limits (x/z in [${-SCHEMA_MAX_HALF_EXTENT}, ${SCHEMA_MAX_HALF_EXTENT}], y <= ${SCHEMA_MAX_HEIGHT}).`,
      });
      continue;
    }

    const sx = round3(max[0] - min[0]);
    const sy = round3(max[1] - min[1]);
    const sz = round3(max[2] - min[2]);
    const isGroundPad = kind === 'plaza' || kind === 'road';
    const minYExtent = isGroundPad ? SCHEMA_GROUND_THIN_MIN_Y : hardMinSize;

    if (isGroundPad && min[1] > 0.05) {
      errors.push({
        code: 'GROUND_PAD_FLOATING',
        severity: 'error',
        boxIds: [id],
        message: `Ground ${kind} box "${id}" must rest on ground (min.y <= 0.05m, got ${min[1]}m).`,
      });
      continue;
    }

    if (sx < hardMinSize - SCHEMA_EPS || sy < minYExtent - SCHEMA_EPS || sz < hardMinSize - SCHEMA_EPS) {
      errors.push({
        code: 'BOX_TOO_SMALL',
        severity: 'error',
        boxIds: [id],
        message: `Box "${id}" size [${sx}, ${sy}, ${sz}] is below minimum [${hardMinSize}, ${minYExtent}, ${hardMinSize}]m.`,
      });
      continue;
    }

    if (
      opts?.allowFineSize &&
      !isGroundPad &&
      (sx < SCHEMA_MIN_BOX_SIZE - SCHEMA_EPS ||
        sy < SCHEMA_MIN_BOX_SIZE - SCHEMA_EPS ||
        sz < SCHEMA_MIN_BOX_SIZE - SCHEMA_EPS)
    ) {
      warnings.push({
        code: 'SUB_MIN_EXTENT',
        severity: 'warning',
        boxIds: [id],
        message: `Box "${id}" has dimension < ${SCHEMA_MIN_BOX_SIZE}m ([${sx}, ${sy}, ${sz}]); fine storefront details may be tight.`,
      });
    }

    if ((kind === 'building' || kind === 'mall') && max[1] > SCHEMA_GROUND_STORY_H + 0.08) {
      const k = Math.round((max[1] - SCHEMA_GROUND_STORY_H) / SCHEMA_UPPER_STORY_H);
      const snappedY = round3(SCHEMA_GROUND_STORY_H + k * SCHEMA_UPPER_STORY_H);
      if (Math.abs(max[1] - snappedY) > 0.45) {
        warnings.push({
          code: 'STORY_HEIGHT_HINT',
          severity: 'warning',
          boxIds: [id],
          message: `Box "${id}" top y=${max[1]}m is off standard story cadence (nearest ${snappedY}m; 3.8m ground + 3.4m per upper story).`,
        });
      }
    }

    normalizedBoxes.push({
      id,
      min,
      max,
      ...(lotId ? { lotId } : {}),
      ...(boxStyle ? { style: boxStyle } : {}),
      ...(kind !== 'building' ? { kind } : {}),
      ...(signText ? { signText } : {}),
      ...(signSubtitle ? { signSubtitle } : {}),
      ...(interiorType ? { interiorType } : {}),
      ...(frontDir ? { frontDir } : {}),
    });
  }

  // Pairwise 3D overlap check (atrium_void is explicitly carved out of solids, so allow overlap!)
  for (let i = 0; i < normalizedBoxes.length; i++) {
    for (let j = i + 1; j < normalizedBoxes.length; j++) {
      const a = normalizedBoxes[i];
      const b = normalizedBoxes[j];
      const aKind = a.kind ?? 'building';
      const bKind = b.kind ?? 'building';
      if (aKind === 'atrium_void' || bKind === 'atrium_void') {
        continue;
      }
      if (boxesOverlap3D(a, b)) {
        const issue: ValidationIssue = {
          code: 'OVERLAP',
          severity: opts?.resolveOverlaps ? 'warning' : 'error',
          boxIds: [a.id, b.id],
          message: opts?.resolveOverlaps
            ? `Boxes "${a.id}" and "${b.id}" overlap in 3D and will be Boolean-split into disjoint volumes.`
            : `Boxes "${a.id}" and "${b.id}" overlap in 3D. Use non-overlapping coordinates or set resolveOverlaps=true.`,
        };
        if (opts?.resolveOverlaps) warnings.push(issue);
        else errors.push(issue);
      }
    }
  }

  // Grounding & structural connectivity BFS check
  if (normalizedBoxes.length > 0 && errors.length === 0) {
    const visited = new Set<number>();
    const queue: number[] = [];

    for (let i = 0; i < normalizedBoxes.length; i++) {
      if (normalizedBoxes[i].min[1] <= 0.05) {
        visited.add(i);
        queue.push(i);
      }
    }

    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (let j = 0; j < normalizedBoxes.length; j++) {
        if (visited.has(j)) continue;
        if (boxesTouchOrSupport(normalizedBoxes[cur], normalizedBoxes[j])) {
          visited.add(j);
          queue.push(j);
        }
      }
    }

    for (let i = 0; i < normalizedBoxes.length; i++) {
      if (!visited.has(i)) {
        const b = normalizedBoxes[i];
        const issue: ValidationIssue = {
          code: 'FLOATING_BOX',
          severity: opts?.allowFloating ? 'warning' : 'error',
          boxIds: [b.id],
          message: `Box "${b.id}" (min.y=${b.min[1]}m) is floating / disconnected from ground-supported massing.`,
        };
        if (opts?.allowFloating) warnings.push(issue);
        else errors.push(issue);
      }
    }
  }

  return {
    valid: errors.length === 0,
    normalizedBoxes,
    errors,
    warnings,
  };
}

export function computePresetCamera(
  bounds: SceneBounds,
  angle: CameraAnglePreset,
  defaultCamPos: SchemaVec3,
  defaultCamTarget: SchemaVec3,
  distanceMultiplier = 1.0
): { pos: SchemaVec3; target: SchemaVec3 } {
  const mult = clamp(Number.isFinite(distanceMultiplier) ? distanceMultiplier : 1.0, 0.35, 3.0);
  const cx = (bounds.minX + bounds.maxX) * 0.5;
  const cz = (bounds.minZ + bounds.maxZ) * 0.5;
  const spanX = Math.max(2.0, bounds.maxX - bounds.minX);
  const spanY = Math.max(2.0, bounds.maxY - bounds.minY + 2.0);
  const spanZ = Math.max(2.0, bounds.maxZ - bounds.minZ);
  const cy = bounds.minY + spanY * 0.44;
  const targetY = Math.max(defaultCamTarget[1] * 0.62, cy);
  const target: SchemaVec3 = [round3(cx), round3(targetY), round3(cz)];

  const radius = Math.hypot(Math.max(spanX, spanZ) * 0.56, spanY * 0.62);
  const dx = defaultCamPos[0] - defaultCamTarget[0];
  const dy = defaultCamPos[1] - defaultCamTarget[1];
  const dz = defaultCamPos[2] - defaultCamTarget[2];
  const baseDist = Math.hypot(dx, dy, dz) || 30;
  const dist = Math.max(baseDist * 0.84, radius * 3.15) * mult;

  if (angle === 'hero') {
    const nx = dx / baseDist;
    const ny = dy / baseDist;
    const nz = dz / baseDist;
    return {
      pos: [round3(cx + nx * dist), round3(targetY + ny * dist), round3(cz + nz * dist)],
      target,
    };
  }

  if (angle === 'front') {
    return {
      pos: [round3(cx), round3(targetY + spanY * 0.3 * mult), round3(bounds.maxZ + dist * 0.92)],
      target,
    };
  }

  if (angle === 'back') {
    return {
      pos: [round3(cx), round3(targetY + spanY * 0.35 * mult), round3(bounds.minZ - dist * 0.92)],
      target,
    };
  }

  if (angle === 'right') {
    return {
      pos: [round3(bounds.maxX + dist * 0.92), round3(targetY + spanY * 0.3 * mult), round3(cz)],
      target,
    };
  }

  if (angle === 'left') {
    return {
      pos: [round3(bounds.minX - dist * 0.92), round3(targetY + spanY * 0.3 * mult), round3(cz)],
      target,
    };
  }

  if (angle === 'top') {
    return {
      pos: [round3(cx), round3(targetY + dist * 1.05), round3(cz + dist * 0.26)],
      target,
    };
  }

  const eyeDist = Math.max(9.5, Math.min(28, Math.max(spanX, spanZ) * 0.65)) * mult;
  return {
    pos: [round3(cx + eyeDist * 0.42), 1.68, round3(bounds.maxZ + eyeDist * 0.82)],
    target: [round3(cx), round3(Math.min(3.2, Math.max(1.8, spanY * 0.24))), round3(cz)],
  };
}
