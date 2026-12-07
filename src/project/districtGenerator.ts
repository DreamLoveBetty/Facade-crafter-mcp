import * as THREE from 'three/webgpu';
import {
  BoxKind,
  FrontDir,
  InteriorType,
  LightingKey,
  MassingBox,
  MassingState,
  StyleKey,
} from '../core/types';
import { rotateFrontDirCW } from '../core/sceneSchema';
import {
  carveVoidsFromBoxes,
  computeMergedExteriorPatchesForSubset,
  computeStateBounds,
  MergedExteriorPatch,
} from '../core/massingEngine';
import {
  BotanicalFoliageBatcher,
  FoliagePaletteKind,
  MaterialGeometryBatcher,
} from '../building/geometryBatcher';
import { ShopfrontMaterials, ShopMatKey } from './materials';
import {
  addBistroTableSet,
  addChalkboardEasel,
  addPottedLaurel,
  addProjectingBladeSign,
  addVintageStreetlamp,
  buildGroundInterior,
  buildGroundStorefront,
  buildRoofPatch,
  buildSoffitPatch,
  buildUpperFacade,
  classifyFacadeEnd,
  DynamicShopLight,
  EntranceSpot,
  FacadeFrame,
  generateShopfrontScene,
  GROUND_STORY_H,
  hasOverheadCantilever,
  PlacedCircle,
  pointInsideAnyBox,
  pointNearAnyGroundBox,
  ShopfrontBuildResult,
  UPPER_STORY_H,
  VerticalPatch,
} from './generator';
import {
  buildTypedInteriorZone,
  resolveFloorInteriorType,
} from './interiorTemplates';

export interface LightSpec {
  color: string;
  intensity: number;
  distance: number;
  decay: number;
  pos: [number, number, number];
  kind: 'interior' | 'lamp';
}

export interface CachedLotEntry {
  key: string;
  meshGroup: THREE.Group;
  lightSpecs: LightSpec[];
  stories: number;
  vitrines: number;
  tables: number;
}

export interface DistrictGenerateOptions {
  sliceY?: number | null;
  lotCache?: Map<string, CachedLotEntry>;
}

interface Box2D {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

interface ClippedFragment {
  box: MassingBox;
  origMaxY: number;
  isCut: boolean;
}

const MAX_INTERIOR_LIGHTS = 6;
const MAX_LAMP_LIGHTS = 6;
const LIGHT_MIN_SPACING = 5.5;

export function resolveStyleKey(raw: string | undefined, fallback: StyleKey): StyleKey {
  if (!raw) return fallback;
  const k = raw.trim().toLowerCase();
  if (k === 'paris' || k === 'style-a') return 'style-a';
  if (k === 'soho' || k === 'style-b') return 'style-b';
  if (k === 'tokyo' || k === 'style-c') return 'style-c';
  if (k === 'modern_glass' || k === 'modern-glass' || k === 'modern' || k === 'glass' || k === 'style-d') return 'style-d';
  if (k === 'shanghai' || k === 'shikumen' || k === 'bund' || k === 'style-e') return 'style-e';
  if (k === 'neon_night' || k === 'neon-night' || k === 'neon' || k === 'cyberpunk' || k === 'style-f') return 'style-f';
  return fallback;
}

function getBoxKind(b: MassingBox): BoxKind {
  return b.kind ?? 'building';
}

function toLightSpecs(lights: DynamicShopLight[]): LightSpec[] {
  return lights.map((dl) => {
    const col = dl.light.color;
    return {
      color: `#${col.getHexString()}`,
      intensity: dl.light.intensity,
      distance: dl.light.distance,
      decay: dl.light.decay,
      pos: [dl.light.position.x, dl.light.position.y, dl.light.position.z],
      kind: dl.kind,
    };
  });
}

function markSharedLotMeshes(group: THREE.Object3D): void {
  group.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      obj.userData.sharedLotGeometry = true;
    }
  });
}

export function disposeCachedLotEntry(entry: CachedLotEntry): void {
  entry.meshGroup.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry) {
      mesh.geometry.dispose();
    }
  });
}

function hashBoxes(boxes: readonly MassingBox[]): string {
  return boxes
    .map(
      (b) =>
        `${b.id}:${b.min.map((n) => n.toFixed(2)).join(',')}:${b.max.map((n) => n.toFixed(2)).join(',')}:${
          b.lotId ?? ''
        }:${b.style ?? ''}:${b.kind ?? ''}:${b.signText ?? ''}:${b.signSubtitle ?? ''}:${b.interiorType ?? ''}:${
          b.frontDir ?? ''
        }`
    )
    .sort()
    .join('|');
}

function pointInsideVoidBoxes(voids: readonly MassingBox[], x: number, y: number, z: number, pad = 0.04): boolean {
  for (const v of voids) {
    if (
      x >= v.min[0] - pad &&
      x <= v.max[0] + pad &&
      y >= v.min[1] - pad &&
      y <= v.max[1] + pad &&
      z >= v.min[2] - pad &&
      z <= v.max[2] + pad
    ) {
      return true;
    }
  }
  return false;
}

function pointInsideAny2D(rects: readonly Box2D[], x: number, z: number, pad = 0): boolean {
  for (const r of rects) {
    if (x >= r.x0 - pad && x <= r.x1 + pad && z >= r.z0 - pad && z <= r.z1 + pad) {
      return true;
    }
  }
  return false;
}

function rectsOverlap2D(a: Box2D, b: Box2D, pad = 0): boolean {
  return a.x0 < b.x1 + pad && a.x1 > b.x0 - pad && a.z0 < b.z1 + pad && a.z1 > b.z0 - pad;
}

function subtractRects2D(base: Box2D, cutters: readonly Box2D[], minSide = 0.35): Box2D[] {
  let rects: Box2D[] = [base];
  for (const c of cutters) {
    const next: Box2D[] = [];
    for (const r of rects) {
      if (!rectsOverlap2D(r, c, -0.01)) {
        next.push(r);
        continue;
      }
      const ix0 = Math.max(r.x0, c.x0);
      const ix1 = Math.min(r.x1, c.x1);
      const iz0 = Math.max(r.z0, c.z0);
      const iz1 = Math.min(r.z1, c.z1);
      if (ix0 - r.x0 >= minSide) next.push({ x0: r.x0, z0: r.z0, x1: ix0, z1: r.z1 });
      if (r.x1 - ix1 >= minSide) next.push({ x0: ix1, z0: r.z0, x1: r.x1, z1: r.z1 });
      if (iz0 - r.z0 >= minSide) next.push({ x0: ix0, z0: r.z0, x1: ix1, z1: iz0 });
      if (r.z1 - iz1 >= minSide) next.push({ x0: ix0, z0: iz1, x1: ix1, z1: r.z1 });
    }
    rects = next;
    if (rects.length === 0) break;
  }
  return rects;
}

function addSectionCutRimForPatch(
  b: MaterialGeometryBatcher<ShopMatKey>,
  frame: FacadeFrame,
  v0: number,
  sliceY: number
): void {
  const linerBottom = Math.max(v0, sliceY - 3.3);
  const rimBot = Math.max(v0, sliceY - 0.055);
  const rimTop = sliceY + 0.038;
  // Interior backing liner prevents seeing hollow wall backfaces when sliced open
  if (rimBot - linerBottom > 0.1) {
    frame.addBox(b, 'interiorWall', 0, linerBottom, -0.34, frame.width, rimBot, -0.06, 1.4);
  }
  // Bold dark architectural poché section cut cap along top cut edge
  frame.addBox(b, 'sectionCut', 0, rimBot, -0.35, frame.width, rimTop, 0.035, 1.0);
}

/**
 * Atrium-facing interior gallery wall inside a carved shopping mall void.
 * Replaces outdoor awnings/signs with slim bronze-framed shop vitrines and balustrades.
 */
function buildAtriumGalleryWall(
  b: MaterialGeometryBatcher<ShopMatKey>,
  frame: FacadeFrame,
  v0: number,
  v1: number,
  style: StyleKey,
  sliceY: number | null
): number {
  const W = frame.width;
  if (W < 0.8 || v1 - v0 < 0.4) return 0;

  let vitrines = 0;
  let curY = v0;
  let levelIdx = v0 < 0.15 ? 0 : 1 + Math.round((v0 - GROUND_STORY_H) / UPPER_STORY_H);

  while (curY < v1 - 0.12) {
    const targetNext = levelIdx === 0 ? GROUND_STORY_H : GROUND_STORY_H + levelIdx * UPPER_STORY_H;
    const nextY = Math.min(v1, Math.max(curY + 0.4, targetNext));
    const storyH = nextY - curY;
    const isCutTop = sliceY != null && Math.abs(nextY - sliceY) < 0.08;

    // Slab spandrel fascia band at floor level
    const spandrelH = Math.min(0.28, storyH * 0.3);
    frame.addBox(b, 'cornice', 0, curY, -0.18, W, curY + spandrelH, 0.04, 1.4);
    frame.addBox(b, 'brass', 0, curY + spandrelH, -0.04, W, curY + spandrelH + 0.035, 0.05, 1.0);

    // Warm sunlit upper ceiling soffit / transom beam (omit when sliced open on top floor)
    if (!isCutTop && storyH > 1.8) {
      frame.addBox(b, 'cornice', 0, nextY - 0.24, -0.22, W, nextY, 0.03, 1.4);
      frame.addBox(b, 'warmGlow', 0.2, nextY - 0.26, -0.18, W - 0.2, nextY - 0.23, -0.05, 1.0);
    }

    // Framed shopfront bays along the interior atrium edge
    if (storyH >= 1.2 && W >= 1.8) {
      const bayCount = Math.max(1, Math.round(W / 3.6));
      const bayW = W / bayCount;
      const gBot = curY + spandrelH + 0.04;
      const gTop = Math.max(gBot + 0.4, nextY - (isCutTop ? 0.12 : 0.28));

      for (let i = 0; i <= bayCount; i++) {
        const sx = i * bayW;
        const p0 = Math.max(0, sx - 0.11);
        const p1 = Math.min(W, sx + 0.11);
        frame.addBox(b, style === 'style-c' ? 'accentWood' : 'upperWall', p0, gBot, -0.22, p1, gTop, 0.02, 1.2);
        frame.addBox(b, 'brass', Math.max(0, sx - 0.03), gBot, 0.01, Math.min(W, sx + 0.03), gTop, 0.045, 1.0);
      }

      for (let i = 0; i < bayCount; i++) {
        const b0 = i * bayW + 0.14;
        const b1 = (i + 1) * bayW - 0.14;
        if (b1 - b0 < 0.8) continue;
        // Transparent atrium gallery glazing + open central shop portal (no opaque blocking panels in walkway!)
        const portalW = Math.min((b1 - b0) * 0.48, 1.8);
        const midS = (b0 + b1) * 0.5;
        if (b1 - b0 > 2.2) {
          frame.addBox(b, 'vitrineGlass', b0, gBot, -0.02, midS - portalW * 0.5, gTop, 0.01, 1.0);
          frame.addBox(b, 'vitrineGlass', midS + portalW * 0.5, gBot, -0.02, b1, gTop, 0.01, 1.0);
          frame.addBox(b, 'brass', midS - portalW * 0.5 - 0.02, gBot, -0.03, midS - portalW * 0.5 + 0.02, gTop, 0.03, 1.0);
          frame.addBox(b, 'brass', midS + portalW * 0.5 - 0.02, gBot, -0.03, midS + portalW * 0.5 + 0.02, gTop, 0.03, 1.0);
        } else {
          frame.addBox(b, 'vitrineGlass', b0, gBot, -0.02, b1, gTop, 0.01, 1.0);
        }
        vitrines++;
      }
    }

    if (isCutTop && sliceY != null) {
      frame.addBox(b, 'sectionCut', 0, Math.max(curY, sliceY - 0.055), -0.24, W, sliceY + 0.038, 0.04, 1.0);
    }

    curY = nextY;
    levelIdx++;
  }

  return vitrines;
}

/**
 * Multi-floor mall retail plates, structural columns, boutique demising walls, counters,
 * seating islands, and sliced section caps.
 */
function buildMallFloorLevels(
  b: MaterialGeometryBatcher<ShopMatKey>,
  foliage: BotanicalFoliageBatcher,
  clippedSolids: readonly ClippedFragment[],
  allBoxes: MassingBox[],
  voids: readonly MassingBox[],
  style: StyleKey,
  sliceY: number | null,
  dynamicLights: DynamicShopLight[],
  explicitInterior?: InteriorType
): number {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  let maxClippedY = 0;

  for (const frag of clippedSolids) {
    minX = Math.min(minX, frag.box.min[0]);
    minZ = Math.min(minZ, frag.box.min[2]);
    maxX = Math.max(maxX, frag.box.max[0]);
    maxZ = Math.max(maxZ, frag.box.max[2]);
    maxClippedY = Math.max(maxClippedY, frag.box.max[1]);
  }
  if (!Number.isFinite(minX) || maxClippedY < 1.2) return 0;

  const isInsideMallSlice = (x: number, y: number, z: number, pad = 0.0): boolean => {
    for (const frag of clippedSolids) {
      if (
        x >= frag.box.min[0] - pad &&
        x <= frag.box.max[0] + pad &&
        y >= frag.box.min[1] - 0.05 &&
        y <= frag.box.max[1] + 0.05 &&
        z >= frag.box.min[2] - pad &&
        z <= frag.box.max[2] + pad
      ) {
        return true;
      }
    }
    return false;
  };

  let seatingTables = 0;
  const maxStories = Math.min(12, Math.ceil(Math.max(0.1, maxClippedY - 0.2) / UPPER_STORY_H) + 1);

  for (let s = 0; s < maxStories; s++) {
    const storyBase = s === 0 ? 0 : GROUND_STORY_H + (s - 1) * UPPER_STORY_H;
    const storyGridTop = s === 0 ? GROUND_STORY_H : GROUND_STORY_H + s * UPPER_STORY_H;
    if (storyBase >= maxClippedY - 0.35) break;

    const effectiveTop = Math.min(maxClippedY, storyGridTop);
    const storyH = effectiveTop - storyBase;
    if (storyH < 0.65) break;

    const isSlicedTopStory =
      sliceY != null &&
      effectiveTop >= sliceY - 0.12 &&
      clippedSolids.some((f) => f.isCut && f.box.max[1] >= sliceY - 0.15);

    const floorBottom = s === 0 ? 0.008 : storyBase - 0.12;
    const floorTop = s === 0 ? 0.055 : storyBase + 0.055;
    const colTop = isSlicedTopStory && sliceY != null ? sliceY : effectiveTop - 0.14;

    // 1. Floor slabs across every solid mall fragment covering this story
    for (const frag of clippedSolids) {
      if (frag.box.min[1] > storyBase + 0.25 || frag.box.max[1] < storyBase + 0.5) continue;
      const fx0 = frag.box.min[0] + (pointInsideAnyBox(allBoxes, frag.box.min[0] - 0.08, storyBase + 1.0, (frag.box.min[2] + frag.box.max[2]) * 0.5, 0) ? 0.01 : 0.28);
      const fx1 = frag.box.max[0] - (pointInsideAnyBox(allBoxes, frag.box.max[0] + 0.08, storyBase + 1.0, (frag.box.min[2] + frag.box.max[2]) * 0.5, 0) ? 0.01 : 0.28);
      const fz0 = frag.box.min[2] + (pointInsideAnyBox(allBoxes, (frag.box.min[0] + frag.box.max[0]) * 0.5, storyBase + 1.0, frag.box.min[2] - 0.08, 0) ? 0.01 : 0.28);
      const fz1 = frag.box.max[2] - (pointInsideAnyBox(allBoxes, (frag.box.min[0] + frag.box.max[0]) * 0.5, storyBase + 1.0, frag.box.max[2] + 0.08, 0) ? 0.01 : 0.28);
      if (fx1 - fx0 < 0.6 || fz1 - fz0 < 0.6) continue;

      b.addBox('interiorFloor', fx0, floorBottom, fz0, fx1, floorTop, fz1, 1.8);

      // Ceiling slab only if this floor is NOT sliced open at the top AND not topped by upper fragment already placing floor above
      if (!isSlicedTopStory && frag.box.max[1] > storyGridTop + 0.25) {
        b.addBox('interiorCeiling', fx0, storyGridTop - 0.16, fz0, fx1, storyGridTop - 0.12, fz1, 2.0);
      }
    }

    // 2. Structural Column Grid (5.2m spacing, clear of outer walls and atrium voids)
    const spanX = maxX - minX;
    const spanZ = maxZ - minZ;
    const colsX = Math.max(2, Math.round(spanX / 5.2));
    const colsZ = Math.max(2, Math.round(spanZ / 5.2));
    for (let ix = 1; ix < colsX; ix++) {
      const cx = minX + (spanX * ix) / colsX;
      for (let iz = 1; iz < colsZ; iz++) {
        const cz = minZ + (spanZ * iz) / colsZ;
        if (!isInsideMallSlice(cx, storyBase + 0.8, cz, -1.0)) continue;
        if (pointInsideVoidBoxes(voids, cx, storyBase + 0.8, cz, 0.35)) continue;

        const rCol = 0.24;
        const cTopBody = isSlicedTopStory ? colTop - 0.045 : colTop;
        b.addCylinder('cornice', cx, floorTop, Math.min(floorTop + 0.28, cTopBody), cz, rCol + 0.05, rCol + 0.02, 12);
        if (cTopBody > floorTop + 0.32) {
          b.addCylinder(
            style === 'style-c' ? 'accentWood' : 'upperWall',
            cx,
            floorTop + 0.28,
            cTopBody,
            cz,
            rCol,
            rCol * 0.96,
            12
          );
        }
        if (isSlicedTopStory && sliceY != null) {
          b.addCylinder('sectionCut', cx, Math.max(floorTop + 0.05, sliceY - 0.055), sliceY + 0.03, cz, rCol + 0.015, rCol + 0.015, 12);
        }
      }
    }

    // 3. Boutique Perimeter Partitions & Multi-Industry Retail Zones (boutique / bookstore / food_court / gallery / office)
    const bayStep = 5.4;
    const wallH = isSlicedTopStory ? Math.min(2.65, Math.max(0.9, storyH - 0.15)) : Math.min(2.9, storyH - 0.3);
    const storyInterior = resolveFloorInteriorType(explicitInterior, s, true);
    let bayCounter = 0;

    for (let x = minX + bayStep; x <= maxX - bayStep; x += bayStep) {
      for (const zLine of [minZ + 3.0, maxZ - 3.0]) {
        const zWall0 = zLine < (minZ + maxZ) * 0.5 ? minZ + 0.4 : zLine - 1.6;
        const zWall1 = zLine < (minZ + maxZ) * 0.5 ? zLine + 1.4 : maxZ - 0.4;
        if (
          isInsideMallSlice(x, storyBase + 0.8, (zWall0 + zWall1) * 0.5, -0.4) &&
          !pointInsideVoidBoxes(voids, x, storyBase + 0.8, (zWall0 + zWall1) * 0.5, 0.5)
        ) {
          const pTop = isSlicedTopStory && sliceY != null ? Math.min(floorTop + wallH, sliceY - 0.04) : floorTop + wallH;
          b.addBox('interiorWall', x - 0.09, floorTop, zWall0, x + 0.09, pTop, zWall1, 1.4);
          if (isSlicedTopStory && sliceY != null && wallH >= storyH - 0.35) {
            b.addBox('sectionCut', x - 0.1, sliceY - 0.05, zWall0, x + 0.1, sliceY + 0.028, zWall1, 1.0);
          }
        }
        const bayCx = x - bayStep * 0.5;
        if (
          isInsideMallSlice(bayCx, storyBase + 0.8, zLine, -1.0) &&
          !pointInsideVoidBoxes(voids, bayCx, storyBase + 0.8, zLine, 1.2)
        ) {
          const rZ0 = zLine < (minZ + maxZ) * 0.5 ? minZ + 0.45 : zLine - 1.8;
          const rZ1 = zLine < (minZ + maxZ) * 0.5 ? zLine + 1.8 : maxZ - 0.45;
          seatingTables += buildTypedInteriorZone(
            b,
            foliage,
            { x0: x - bayStep + 0.35, x1: x - 0.35, z0: rZ0, z1: rZ1 },
            floorTop,
            storyH,
            sliceY,
            isSlicedTopStory,
            storyInterior,
            style,
            s * 31 + bayCounter++ * 17
          );
        }
      }
    }

    // East & West end wing boutiques
    for (let z = minZ + bayStep; z <= maxZ - bayStep; z += bayStep) {
      for (const xLine of [minX + 3.0, maxX - 3.0]) {
        const bayCz = z - bayStep * 0.5;
        if (
          isInsideMallSlice(xLine, storyBase + 0.8, bayCz, -1.0) &&
          !pointInsideVoidBoxes(voids, xLine, storyBase + 0.8, bayCz, 1.2)
        ) {
          const rX0 = xLine < (minX + maxX) * 0.5 ? minX + 0.45 : xLine - 1.8;
          const rX1 = xLine < (minX + maxX) * 0.5 ? xLine + 1.8 : maxX - 0.45;
          seatingTables += buildTypedInteriorZone(
            b,
            foliage,
            { x0: rX0, x1: rX1, z0: z - bayStep + 0.35, z1: z - 0.35 },
            floorTop,
            storyH,
            sliceY,
            isSlicedTopStory,
            storyInterior,
            style,
            s * 43 + bayCounter++ * 19
          );
        }
      }
    }

    // Subtle interior point light on ground & sliced floor levels
    if (s === 0 || isSlicedTopStory) {
      const cx = (minX + maxX) * 0.5;
      const cz = (minZ + maxZ) * 0.5;
      const l = new THREE.PointLight('#ffdca8', 0.45, 16, 1.6);
      l.position.set(cx, Math.min(effectiveTop - 0.35, storyBase + 2.7), cz);
      dynamicLights.push({ light: l, kind: 'interior' });
    }

    // Small ground botanical planter trees flanking mall floor if s === 0
    if (s === 0) {
      const cornerSpots: [number, number][] = [
        [minX + 2.2, maxZ - 2.2],
        [maxX - 2.2, maxZ - 2.2],
      ];
      const palette: FoliagePaletteKind =
        style === 'style-a' ? 'olive' : style === 'style-b' ? 'emerald' : 'fern';
      for (const [px, pz] of cornerSpots) {
        if (isInsideMallSlice(px, 0.5, pz, -0.5) && !pointInsideVoidBoxes(voids, px, 0.5, pz, 0.6)) {
          addPottedLaurel(b, foliage, px, floorTop, pz, Math.round(px * 13 + pz * 7), palette);
        }
      }
    }
  }

  return seatingTables;
}

/**
 * Multi-story atrium interior: ground plaza fountain + ficus trees + bistro tables,
 * upper-floor frameless glass balustrades, criss-cross escalators, and roof skylight.
 */
function buildAtriumFeatures(
  b: MaterialGeometryBatcher<ShopMatKey>,
  foliage: BotanicalFoliageBatcher,
  voids: readonly MassingBox[],
  allClippedSolids: MassingBox[],
  style: StyleKey,
  sliceY: number | null
): number {
  let tables = 0;

  for (let vIdx = 0; vIdx < voids.length; vIdx++) {
    const v = voids[vIdx];
    const ax0 = v.min[0];
    const ax1 = v.max[0];
    const az0 = v.min[2];
    const az1 = v.max[2];
    const aw = ax1 - ax0;
    const ad = az1 - az0;
    const ay0 = v.min[1];
    const ay1 = v.max[1];
    const aTop = sliceY != null ? Math.min(ay1, sliceY) : ay1;
    if (aw < 1.5 || ad < 1.5 || aTop <= ay0 + 0.25) continue;

    const acx = (ax0 + ax1) * 0.5;
    const acz = (az0 + az1) * 0.5;

    // 1. Ground-floor sunlit atrium court paving & reflecting fountain
    if (ay0 < 0.2) {
      b.addBox('sidewalk', ax0 - 0.05, 0.004, az0 - 0.05, ax1 + 0.05, 0.055, az1 + 0.05, 1.3);

      // Center reflecting pool + sculpture plinth when atrium >= 5m wide
      if (aw >= 5.0 && ad >= 4.5 && aTop > 0.6) {
        const poolW = Math.min(aw * 0.36, 4.4);
        const poolD = Math.min(ad * 0.32, 3.2);
        b.addBeveledBox('curb', acx - poolW * 0.5, 0.055, acz - poolD * 0.5, acx + poolW * 0.5, 0.38, acz + poolD * 0.5, 0.02, 1.2);
        b.addBox('iron', acx - poolW * 0.44, 0.06, acz - poolD * 0.44, acx + poolW * 0.44, 0.24, acz + poolD * 0.44, 1.0);
        b.addBox('water', acx - poolW * 0.43, 0.26, acz - poolD * 0.43, acx + poolW * 0.43, 0.33, acz + poolD * 0.43, 1.2);
        b.addCylinder('cornice', acx, 0.22, 0.72, acz, 0.34, 0.28, 14);
        b.addCylinder('brass', acx, 0.72, 1.05, acz, 0.08, 0.04, 12);
      }

      // Atrium cafe seating islands & olive/ficus trees
      if (aw >= 6.0 && ad >= 5.5) {
        const treeSpots: [number, number][] = [
          [ax0 + 1.35, az0 + 1.35],
          [ax1 - 1.35, az0 + 1.35],
          [ax0 + 1.35, az1 - 1.35],
          [ax1 - 1.35, az1 - 1.35],
        ];
        treeSpots.forEach(([tx, tz], ti) => {
          b.addBeveledBox('curb', tx - 0.52, 0.055, tz - 0.52, tx + 0.52, 0.22, tz + 0.52, 0.018, 1.0);
          b.addBox('soil', tx - 0.44, 0.08, tz - 0.44, tx + 0.44, 0.20, tz + 0.44, 0.6);
          foliage.addArchitecturalTree(tx, 0.16, tz, 0.62, 910 + vIdx * 37 + ti * 13, 'emerald');
        });

        for (const ox of [-aw * 0.28, aw * 0.28]) {
          addBistroTableSet(b, acx + ox, 0.055, acz + (ad > 8 ? 2.1 : 1.4), 0.15, style, false);
          tables++;
        }
      }
    }

    // 2. Upper-floor frameless glass & brass atrium balustrades along void edges
    const storiesCount = Math.ceil(Math.max(0, aTop - GROUND_STORY_H) / UPPER_STORY_H);
    for (let s = 1; s <= storiesCount; s++) {
      const fy = GROUND_STORY_H + (s - 1) * UPPER_STORY_H + 0.055;
      if (fy >= aTop - 0.2) break;
      const railH = Math.min(1.04, aTop - fy);
      if (railH < 0.25) break;
      const ry0 = fy;
      const ry1 = fy + railH;

      // Perimeter fascia rim + glass railing
      const checkSolid = (x: number, z: number) => pointInsideAnyBox(allClippedSolids, x, fy + 0.2, z, 0.05);

      if (checkSolid(acx, az0 - 0.3)) {
        b.addBox('vitrineGlass', ax0, ry0, az0 + 0.02, ax1, ry1 - 0.04, az0 + 0.055, 1.0);
        b.addBox('brass', ax0, ry1 - 0.045, az0 + 0.01, ax1, ry1, az0 + 0.075, 1.0);
      }
      if (checkSolid(acx, az1 + 0.3)) {
        b.addBox('vitrineGlass', ax0, ry0, az1 - 0.055, ax1, ry1 - 0.04, az1 - 0.02, 1.0);
        b.addBox('brass', ax0, ry1 - 0.045, az1 - 0.075, ax1, ry1, az1 - 0.01, 1.0);
      }
      if (checkSolid(ax0 - 0.3, acz)) {
        b.addBox('vitrineGlass', ax0 + 0.02, ry0, az0, ax0 + 0.055, ry1 - 0.04, az1, 1.0);
        b.addBox('brass', ax0 + 0.01, ry1 - 0.045, az0, ax0 + 0.075, ry1, az1, 1.0);
      }
      if (checkSolid(ax1 + 0.3, acz)) {
        b.addBox('vitrineGlass', ax1 - 0.055, ry0, az0, ax1 - 0.02, ry1 - 0.04, az1, 1.0);
        b.addBox('brass', ax1 - 0.075, ry1 - 0.045, az0, ax1 - 0.01, ry1, az1, 1.0);
      }
    }

    // 3. Criss-Cross Escalators spanning inside spacious multi-story atriums
    if (aw >= 6.5 && ad >= 6.0 && ay1 > GROUND_STORY_H + 1.0) {
      const escFloors = Math.min(3, Math.ceil((aTop - 0.2) / UPPER_STORY_H));
      for (let ef = 0; ef < escFloors; ef++) {
        const yStart = ef === 0 ? 0.055 : GROUND_STORY_H + (ef - 1) * UPPER_STORY_H + 0.055;
        const yEndRaw = GROUND_STORY_H + ef * UPPER_STORY_H + 0.055;
        if (yStart >= aTop - 0.25) break;
        const dirSign = ef % 2 === 0 ? 1 : -1;
        const escSpan = Math.min(aw * 0.56, 7.6);
        const xStart = acx - dirSign * (escSpan * 0.5);
        const xEnd = acx + dirSign * (escSpan * 0.5);
        const ez = acz + (ef % 2 === 0 ? -1.45 : 1.45);
        const steps = 16;
        const clipMaxY = sliceY ?? Infinity;

        for (let st = 0; st < steps; st++) {
          const t0 = st / steps;
          const t1 = (st + 1) / steps;
          const sy0 = yStart + (yEndRaw - yStart) * t0;
          const sy1 = yStart + (yEndRaw - yStart) * t1;
          if (sy0 >= clipMaxY - 0.02) break;
          const sx0 = xStart + (xEnd - xStart) * t0;
          const sx1 = xStart + (xEnd - xStart) * t1;
          const clampedTop = Math.min(sy1 + 0.06, clipMaxY);

          // Metallic step tread & underside truss
          b.addBox('steel', Math.min(sx0, sx1), Math.max(yStart, sy0 - 0.24), ez - 0.52, Math.max(sx0, sx1), clampedTop, ez + 0.52, 1.0);
          // Stepped tempered glass escalator balustrades
          const bTop = Math.min(sy1 + 0.88, clipMaxY);
          b.addBox('vitrineGlass', Math.min(sx0, sx1), clampedTop, ez - 0.54, Math.max(sx0, sx1), bTop, ez - 0.49, 1.0);
          b.addBox('vitrineGlass', Math.min(sx0, sx1), clampedTop, ez + 0.49, Math.max(sx0, sx1), bTop, ez + 0.54, 1.0);
          b.addBox('iron', Math.min(sx0, sx1), bTop - 0.06, ez - 0.56, Math.max(sx0, sx1), bTop + 0.02, ez - 0.47, 1.0);
          b.addBox('iron', Math.min(sx0, sx1), bTop - 0.06, ez + 0.47, Math.max(sx0, sx1), bTop + 0.02, ez + 0.56, 1.0);
        }
      }
    }

    // Upper-story skybridge linking North & South galleries (clear of central escalators!)
      if (aw >= 11 && ad >= 6.0 && aTop > GROUND_STORY_H + 0.5) {
        const brX0 = acx + Math.max(3.6, aw * 0.29);
        const brX1 = brX0 + 1.85;
        if (brX1 <= ax1 - 1.0) {
          for (let sb = 1; sb <= storiesCount; sb++) {
            const by = GROUND_STORY_H + (sb - 1) * UPPER_STORY_H;
            if (by + 0.2 >= aTop - 0.15) break;
            b.addBox('steel', brX0 - 0.08, by - 0.16, az0, brX1 + 0.08, by + 0.02, az1, 1.0);
            b.addBox('interiorFloor', brX0, by + 0.02, az0, brX1, by + 0.06, az1, 1.2);
            const rTop = Math.min(by + 1.06, aTop);
            if (rTop > by + 0.25) {
              b.addBox('vitrineGlass', brX0 + 0.02, by + 0.06, az0, brX0 + 0.055, rTop - 0.04, az1, 1.0);
              b.addBox('brass', brX0 + 0.01, rTop - 0.045, az0, brX0 + 0.075, rTop, az1, 1.0);
              b.addBox('vitrineGlass', brX1 - 0.055, by + 0.06, az0, brX1 - 0.02, rTop - 0.04, az1, 1.0);
              b.addBox('brass', brX1 - 0.075, rTop - 0.045, az0, brX1 - 0.01, rTop, az1, 1.0);
            }
          }
        }
      }

      // Panoramic glass elevator shaft on far-west edge of atrium (clear of escalators!)
      if (aw >= 11 && ad >= 5.5 && aTop > GROUND_STORY_H + 1.2) {
        const ex0 = ax0 + 0.85;
        const ex1 = ex0 + 1.65;
        const ez0 = acz - 0.85;
        const ez1 = acz + 0.85;
        const shaftTop = aTop - 0.05;
        for (const px of [ex0, ex1]) {
          for (const pz of [ez0, ez1]) {
            b.addBox('steel', px - 0.05, ay0, pz - 0.05, px + 0.05, shaftTop, pz + 0.05, 0.8);
          }
        }
        b.addBox('vitrineGlass', ex0 + 0.05, ay0 + 0.1, ez0, ex1 - 0.05, shaftTop, ez0 + 0.03, 1.0);
        b.addBox('vitrineGlass', ex0 + 0.05, ay0 + 0.1, ez1 - 0.03, ex1 - 0.05, shaftTop, ez1, 1.0);
        const cabBot = Math.min(Math.max(0.25, aTop - 2.9), 2.8);
        const cabTop = Math.min(cabBot + 2.35, shaftTop);
        if (cabTop - cabBot > 0.6) {
          b.addBox('brass', ex0 + 0.12, cabBot, ez0 + 0.12, ex1 - 0.12, cabBot + 0.12, ez1 - 0.12, 0.8);
          b.addBox('warmGlow', ex0 + 0.25, cabTop - 0.08, ez0 + 0.25, ex1 - 0.25, cabTop, ez1 - 0.25, 0.6);
        }
      }

    // 4. Coffered Glass Skylight Roof (ONLY rendered when unsliced / skylight plane is visible!)
    if (sliceY == null || ay1 <= sliceY + 0.05) {
      const skyY = ay1;
      // Perimeter skylight steel & brass curb frame
      b.addBox('iron', ax0 - 0.16, skyY - 0.14, az0 - 0.16, ax1 + 0.16, skyY + 0.18, az0 + 0.16, 1.0);
      b.addBox('iron', ax0 - 0.16, skyY - 0.14, az1 - 0.16, ax1 + 0.16, skyY + 0.18, az1 + 0.16, 1.0);
      b.addBox('iron', ax0 - 0.16, skyY - 0.14, az0, ax0 + 0.16, skyY + 0.18, az1, 1.0);
      b.addBox('iron', ax1 - 0.16, skyY - 0.14, az0, ax1 + 0.16, skyY + 0.18, az1, 1.0);

      // Coffered glass roof grid
      b.addBox('upperGlass', ax0 + 0.12, skyY + 0.02, az0 + 0.12, ax1 - 0.12, skyY + 0.09, az1 - 0.12, 2.0);
      const ribsX = Math.max(2, Math.round(aw / 2.2));
      for (let rx = 1; rx < ribsX; rx++) {
        const px = ax0 + (aw * rx) / ribsX;
        b.addBox('steel', px - 0.045, skyY - 0.06, az0, px + 0.045, skyY + 0.14, az1, 1.0);
      }
      const ribsZ = Math.max(2, Math.round(ad / 2.2));
      for (let rz = 1; rz < ribsZ; rz++) {
        const pz = az0 + (ad * rz) / ribsZ;
        b.addBox('brass', ax0, skyY - 0.04, pz - 0.035, ax1, skyY + 0.12, pz + 0.035, 1.0);
      }
    }
  }

  return tables;
}

/**
 * Sliced upper-floor plates & partition rooms inside regular multi-story buildings.
 */
function buildSlicedBuildingUpperFloors(
  b: MaterialGeometryBatcher<ShopMatKey>,
  foliage: BotanicalFoliageBatcher,
  clippedSolids: readonly ClippedFragment[],
  style: StyleKey,
  sliceY: number,
  explicitInterior?: InteriorType
): void {
  if (sliceY <= GROUND_STORY_H + 0.15) return;

  for (const frag of clippedSolids) {
    const bx0 = frag.box.min[0] + 0.28;
    const bx1 = frag.box.max[0] - 0.28;
    const bz0 = frag.box.min[2] + 0.28;
    const bz1 = frag.box.max[2] - 0.28;
    if (bx1 - bx0 < 1.2 || bz1 - bz0 < 1.2) continue;

    const levels = Math.ceil((frag.box.max[1] - GROUND_STORY_H) / UPPER_STORY_H);
    for (let s = 1; s <= levels; s++) {
      const floorBase = GROUND_STORY_H + (s - 1) * UPPER_STORY_H;
      if (floorBase >= frag.box.max[1] - 0.25) break;
      if (floorBase < frag.box.min[1] - 0.1) continue;

      const floorTop = floorBase + 0.06;
      const storyTop = Math.min(frag.box.max[1], GROUND_STORY_H + s * UPPER_STORY_H);
      const storyH = Math.max(0.5, storyTop - floorTop);
      const isTopCutFloor = frag.isCut && storyTop >= sliceY - 0.12;

      b.addBox('interiorFloor', bx0, floorBase - 0.10, bz0, bx1, floorTop, bz1, 1.5);
      if (!isTopCutFloor && frag.box.max[1] > storyTop + 0.2) {
        b.addBox('interiorCeiling', bx0, storyTop - 0.14, bz0, bx1, storyTop - 0.10, bz1, 1.8);
      }

      if (isTopCutFloor && sliceY - floorTop > 0.5) {
        const floorType = resolveFloorInteriorType(explicitInterior, s, false);
        buildTypedInteriorZone(
          b,
          foliage,
          { x0: bx0, x1: bx1, z0: bz0, z1: bz1 },
          floorTop,
          storyH,
          sliceY,
          true,
          floorType,
          style,
          s * 19
        );
      }
    }
  }
}

/**
 * Renders urban roads, civic plazas with water fountains & foliage, and perimeter sidewalks.
 */
function buildUrbanGroundGroup(
  state: MassingState,
  globalStyle: StyleKey,
  showTerrace: boolean,
  materials: ShopfrontMaterials,
  solidBoxes: readonly MassingBox[],
  entrances: readonly EntranceSpot[],
  frontPatches: readonly { vp: VerticalPatch; style: StyleKey; isPrimaryStreet: boolean }[],
  lightSpecs: LightSpec[]
): THREE.Group {
  const b = new MaterialGeometryBatcher<ShopMatKey>();
  const foliage = new BotanicalFoliageBatcher();
  const urbanLights: DynamicShopLight[] = [];

  const roadBoxes = state.boxes.filter((bx) => getBoxKind(bx) === 'road');
  const plazaBoxes = state.boxes.filter((bx) => getBoxKind(bx) === 'plaza');

  const roadRects: Box2D[] = roadBoxes.map((r) => ({ x0: r.min[0], z0: r.min[2], x1: r.max[0], z1: r.max[2] }));
  const plazaRects: Box2D[] = plazaBoxes.map((p) => ({ x0: p.min[0], z0: p.min[2], x1: p.max[0], z1: p.max[2] }));
  const nonWalkableRects: Box2D[] = [...roadRects, ...plazaRects];

  const placed: PlacedCircle[] = [];
  const reserve = (x: number, z: number, r: number) => placed.push({ x, z, r });
  const canPlaceProp = (x: number, z: number, r: number, wallClear = 0.75): boolean => {
    if (pointNearAnyGroundBox(solidBoxes as MassingBox[], x, z, wallClear)) return false;
    if (pointInsideAny2D(roadRects, x, z, r + 0.25)) return false;
    for (const p of placed) {
      if (Math.hypot(x - p.x, z - p.z) < r + p.r) return false;
    }
    return true;
  };

  // 1. Roads with asphalt deck, crisp dashed lane lines, and pedestrian zebra crosswalks
  for (const r of roadBoxes) {
    const x0 = r.min[0];
    const z0 = r.min[2];
    const x1 = r.max[0];
    const z1 = r.max[2];
    const w = x1 - x0;
    const d = z1 - z0;
    b.addBeveledBox('street', x0, -0.28, z0, x1, -0.145, z1, 0.02, 5.0);

    const cwY0 = -0.144;
    const cwY1 = -0.135;
    if (w >= d && w >= 6) {
      // East-West avenue
      const midZ = (z0 + z1) * 0.5;
      for (let x = x0 + 1.2; x + 2.0 <= x1 - 1.2; x += 4.2) {
        b.addBox('crosswalk', x, cwY0, midZ - 0.075, x + 2.1, cwY1, midZ + 0.075, 1.0);
      }
      if (d >= 4.0 && w >= 12.0) {
        for (const cx of [x0 + 2.2, x1 - 4.2]) {
          for (let sz = z0 + 0.7; sz + 0.45 <= z1 - 0.7; sz += 0.9) {
            b.addBox('crosswalk', cx, cwY0, sz, cx + 2.0, cwY1, sz + 0.42, 1.0);
          }
        }
      }
    } else if (d > w && d >= 6) {
      // North-South cross street
      const midX = (x0 + x1) * 0.5;
      for (let z = z0 + 1.2; z + 2.0 <= z1 - 1.2; z += 4.2) {
        b.addBox('crosswalk', midX - 0.075, cwY0, z, midX + 0.075, cwY1, z + 2.1, 1.0);
      }
      if (w >= 4.0 && d >= 12.0) {
        for (const cz of [z0 + 2.2, z1 - 4.2]) {
          for (let sx = x0 + 0.7; sx + 0.45 <= x1 - 0.7; sx += 0.9) {
            b.addBox('crosswalk', sx, cwY0, cz, sx + 0.42, cwY1, cz + 2.0, 1.0);
          }
        }
      }
    }
  }

  // 2. Civic Plazas with granite coping, botanical grove, streetlamps, and animated TSL water fountains
  for (let pIdx = 0; pIdx < plazaBoxes.length; pIdx++) {
    const p = plazaBoxes[pIdx];
    const x0 = p.min[0];
    const z0 = p.min[2];
    const x1 = p.max[0];
    const z1 = p.max[2];
    const w = x1 - x0;
    const d = z1 - z0;
    const plStyle = resolveStyleKey(p.style, globalStyle);
    const palette: FoliagePaletteKind = plStyle === 'style-a' ? 'olive' : plStyle === 'style-b' ? 'emerald' : 'fern';

    b.addBox('sidewalk', x0, -0.14, z0, x1, -0.002, z1, 1.2);
    const curbW = 0.22;
    b.addBeveledBox('curb', x0 - curbW, -0.15, z1, x1 + curbW, 0.018, z1 + curbW, 0.018, 1.2);
    b.addBeveledBox('curb', x0 - curbW, -0.15, z0 - curbW, x1 + curbW, 0.018, z0, 0.018, 1.2);
    b.addBeveledBox('curb', x1, -0.15, z0, x1 + curbW, 0.018, z1, 0.018, 1.2);
    b.addBeveledBox('curb', x0 - curbW, -0.15, z0, x0, 0.018, z1, 0.018, 1.2);

    const cx = (x0 + x1) * 0.5;
    const cz = (z0 + z1) * 0.5;

    // Animated Water Fountain Pool centerpiece when plaza is roomy
    if (w >= 7.5 && d >= 7.5) {
      const fW = Math.min(w * 0.42, 6.2);
      const fD = Math.min(d * 0.42, 5.2);
      b.addBeveledBox('curb', cx - fW * 0.5, -0.002, cz - fD * 0.5, cx + fW * 0.5, 0.42, cz + fD * 0.5, 0.025, 1.2);
      b.addBox('iron', cx - fW * 0.44, 0.02, cz - fD * 0.44, cx + fW * 0.44, 0.22, cz + fD * 0.44, 1.0);
      b.addBox('water', cx - fW * 0.43, 0.24, cz - fD * 0.43, cx + fW * 0.43, 0.34, cz + fD * 0.43, 1.4);

      // Multi-tiered stone & brass fountain spout
      b.addCylinder('cornice', cx, 0.20, 0.85, cz, 0.52, 0.44, 16);
      b.addCylinder('cornice', cx, 0.85, 1.02, cz, 0.88, 0.96, 16);
      b.addCylinder('water', cx, 1.01, 1.04, cz, 0.78, 0.78, 16);
      b.addCylinder('cornice', cx, 1.02, 1.56, cz, 0.24, 0.18, 14);
      b.addCylinder('brass', cx, 1.56, 1.88, cz, 0.09, 0.035, 12);
      reserve(cx, cz, Math.max(fW, fD) * 0.55 + 0.4);
    }

    if (showTerrace) {
      // Corner plaza trees & vintage streetlamps
      const inset = Math.min(2.1, Math.min(w, d) * 0.18);
      const corners: [number, number][] = [
        [x0 + inset, z1 - inset],
        [x1 - inset, z1 - inset],
        [x0 + inset, z0 + inset],
        [x1 - inset, z0 + inset],
      ];
      corners.forEach(([tx, tz], ci) => {
        if (Math.hypot(tx - cx, tz - cz) > 2.8 && canPlaceProp(tx, tz, 0.7, 0.9)) {
          b.addBeveledBox('curb', tx - 0.58, -0.002, tz - 0.58, tx + 0.58, 0.18, tz + 0.58, 0.02, 1.0);
          b.addBox('soil', tx - 0.5, 0.04, tz - 0.5, tx + 0.5, 0.16, tz + 0.5, 0.6);
          foliage.addArchitecturalTree(tx, 0.1, tz, 0.78, 410 + pIdx * 51 + ci * 17, palette);
          reserve(tx, tz, 1.1);
        }
      });

      const lampPairs: [number, number][] = [
        [cx - Math.min(w * 0.34, 4.5), z1 - 0.7],
        [cx + Math.min(w * 0.34, 4.5), z1 - 0.7],
      ];
      for (const [lx, lz] of lampPairs) {
        if (canPlaceProp(lx, lz, 0.4, 0.8)) {
          addVintageStreetlamp(b, lx, -0.002, lz, plStyle, urbanLights);
          reserve(lx, lz, 0.6);
        }
      }
    }
  }

  // 3. Sidewalks framing solid building / mall footprints (clipped strictly clear of roads & plazas)
  const bounds = computeStateBounds({ boxes: solidBoxes as MassingBox[], subdivisions: [], step: 1 });
  const groundSolids = solidBoxes.filter((s) => s.min[1] < 0.25);
  const sidewalkRects: Box2D[] = [];
  if (groundSolids.length > 0) {
    const padX = roadBoxes.length === 0 && plazaBoxes.length === 0 ? 3.4 : 2.8;
    const padZ = roadBoxes.length === 0 && plazaBoxes.length === 0 ? 4.2 : 3.2;

    for (const s of groundSolids) {
      const fd: FrontDir = s.frontDir ?? '+z';
      const rawSw: Box2D = {
        x0: s.min[0] - (fd === '-x' ? padZ : fd === '+x' ? 2.0 : padX),
        z0: s.min[2] - (fd === '-z' ? padZ : fd === '+z' ? 2.0 : padX),
        x1: s.max[0] + (fd === '+x' ? padZ : fd === '-x' ? 2.0 : padX),
        z1: s.max[2] + (fd === '+z' ? padZ : fd === '-z' ? 2.0 : padX),
      };
      const carvedSw = subtractRects2D(rawSw, nonWalkableRects, 0.35);
      for (const piece of carvedSw) {
        b.addBox('sidewalk', piece.x0, -0.14, piece.z0, piece.x1, -0.004, piece.z1, 1.15);
        sidewalkRects.push(piece);
      }
    }

    // Add outer perimeter curbs around district street footprint when explicit road/plaza boxes exist,
    // or full compact model street plinth when none exist.
    if (roadBoxes.length === 0 && plazaBoxes.length === 0) {
      const swMinX = bounds.minX - 3.2;
      const swMaxX = bounds.maxX + 3.6;
      const swMinZ = bounds.minZ - 2.2;
      const swMaxZ = bounds.maxZ + 4.2;
      const curbW = 0.22;
      b.addBox('sidewalk', swMinX, -0.14, swMinZ, swMaxX, -0.004, swMaxZ, 1.15);
      b.addBeveledBox('curb', swMinX - curbW, -0.15, swMaxZ, swMaxX + curbW, 0.012, swMaxZ + curbW, 0.018, 1.2);
      b.addBeveledBox('curb', swMinX - curbW, -0.15, swMinZ - curbW, swMaxX + curbW, 0.012, swMinZ, 0.018, 1.2);
      b.addBeveledBox('curb', swMaxX, -0.15, swMinZ, swMaxX + curbW, 0.012, swMaxZ, 0.018, 1.2);
      b.addBeveledBox('curb', swMinX - curbW, -0.15, swMinZ, swMinX, 0.012, swMaxZ, 0.018, 1.2);
      sidewalkRects.push({ x0: swMinX, z0: swMinZ, x1: swMaxX, z1: swMaxZ });
      const stMinX = swMinX - 1.4;
      const stMaxX = swMaxX + 4.8;
      const stMinZ = swMinZ - 1.4;
      const stMaxZ = swMaxZ + 5.6;
      b.addBeveledBox('street', stMinX, -0.28, stMinZ, stMaxX, -0.145, stMaxZ, 0.025, 5.0);
    } else {
      // Curbs along road borders touching sidewalks
      const curbW = 0.2;
      for (const sw of sidewalkRects) {
        b.addBeveledBox('curb', sw.x0, -0.15, sw.z1, sw.x1, 0.01, sw.z1 + curbW, 0.016, 1.2);
        b.addBeveledBox('curb', sw.x0, -0.15, sw.z0 - curbW, sw.x1, 0.01, sw.z0, 0.016, 1.2);
      }
    }
  }

  // 4. Terrace Bistro Tables, Entrances, Laurels & Streetlamps along street-facing storefronts
  if (showTerrace && sidewalkRects.length > 0) {
    const canPlaceOnWalk = (x: number, z: number, r: number, wallClear = 0.72): boolean => {
      if (!canPlaceProp(x, z, r, wallClear)) return false;
      return pointInsideAny2D(sidewalkRects, x, z, -(r + 0.2));
    };

    let placedEasel = false;
    entrances.forEach((ent, eIdx) => {
      reserve(ent.x + ent.ox * 1.15, ent.z + ent.oz * 1.15, 0.9);
      for (const side of [-1, 1]) {
        const px = ent.x + ent.ox * 0.42 + ent.rx * side * 1.05;
        const pz = ent.z + ent.oz * 0.42 + ent.rz * side * 1.05;
        if (canPlaceOnWalk(px, pz, 0.34, 0.25)) {
          addPottedLaurel(b, foliage, px, -0.004, pz, 311 + eIdx * 43 + side * 17, 'olive');
          reserve(px, pz, 0.44);
        }
      }
      if (!placedEasel && (Math.abs(ent.oz) > 0.5 || Math.abs(ent.ox) > 0.5)) {
        const ex = ent.x + ent.ox * 1.45 + ent.rx * 1.2;
        const ez = ent.z + ent.oz * 1.45 + ent.rz * 1.2;
        if (canPlaceOnWalk(ex, ez, 0.42, 0.5)) {
          addChalkboardEasel(b, ex, -0.004, ez, Math.atan2(ent.ox, ent.oz) - 0.35);
          reserve(ex, ez, 0.55);
          placedEasel = true;
        }
      }
    });

    for (const { vp, style, isPrimaryStreet } of frontPatches) {
      if (!isPrimaryStreet) continue;
      const frame = new FacadeFrame(vp.dir, vp.plane, vp.u0, vp.u1);
      if (frame.width < 2.2) continue;

      const baseAngle =
        frame.dir === '+z'
          ? 0
          : frame.dir === '-z'
            ? Math.PI
            : frame.dir === '+x'
              ? Math.PI * 0.5
              : -Math.PI * 0.5;
      const count = Math.max(1, Math.floor(frame.width / 3.2));
      for (let i = 0; i < count; i++) {
        const sPos = 1.1 + ((frame.width - 2.2) * (i + 0.5)) / count;
        const pt = frame.pt(sPos, -0.004, 1.55);
        if (canPlaceOnWalk(pt[0], pt[2], 0.88, 1.0)) {
          const facing = baseAngle + 0.08 * (i % 2 === 0 ? 1 : -1);
          addBistroTableSet(b, pt[0], -0.004, pt[2], facing, style, true);
          reserve(pt[0], pt[2], 0.98);
        }
      }

      if (frame.width >= 6.0) {
        const lpt = frame.pt(0.75, -0.004, 2.25);
        if (canPlaceOnWalk(lpt[0], lpt[2], 0.38, 0.85)) {
          addVintageStreetlamp(b, lpt[0], -0.004, lpt[2], style, urbanLights);
          reserve(lpt[0], lpt[2], 0.55);
        }
      }
    }
  }

  const group = b.buildMeshes(materials.getStyleSet(globalStyle), {
    transparentKeys: ['vitrineGlass', 'upperGlass', 'water'],
    nonShadowKeys: ['street', 'crosswalk', 'warmGlow', 'lampGlobe', 'upperRoomWarm', 'upperRoomDim', 'curtain', 'water'],
  });
  group.add(foliage.buildGroup(materials.barkMat, materials.foliageMat));
  markSharedLotMeshes(group);

  lightSpecs.push(...toLightSpecs(urbanLights));
  return group;
}

/**
 * Unified Multi-Style District + Shopping Mall Floor Cutaway generator.
 * - Preserves 100% legacy visual output when single-style building without sliceY/lots/roads/plazas.
 * - Supports per-lot style ('paris' / 'soho' / 'tokyo'), civic plazas with TSL animated water fountains,
 *   roads, multi-floor mall retail interiors + carved atrium voids + horizontal sliceY cutaways.
 */
export function generateDistrictScene(
  state: MassingState,
  globalStyle: StyleKey,
  lighting: LightingKey,
  showTerrace: boolean,
  showAwnings: boolean,
  materials: ShopfrontMaterials,
  options: DistrictGenerateOptions = {}
): ShopfrontBuildResult {
  const sliceY =
    typeof options.sliceY === 'number' && Number.isFinite(options.sliceY) && options.sliceY > 0.25
      ? options.sliceY
      : null;
  const lotCache = options.lotCache;

  const isLegacySingleLot =
    sliceY == null &&
    globalStyle !== 'style-d' &&
    globalStyle !== 'style-e' &&
    globalStyle !== 'style-f' &&
    state.boxes.every(
      (b) =>
        (!b.kind || b.kind === 'building') &&
        !b.lotId &&
        !b.signText &&
        !b.signSubtitle &&
        !b.interiorType &&
        (!b.frontDir || b.frontDir === '+z') &&
        (!b.style || resolveStyleKey(b.style, globalStyle) === globalStyle)
    );

  if (isLegacySingleLot) {
    return generateShopfrontScene(state, globalStyle, lighting, showTerrace, showAwnings, materials);
  }

  const roadAndPlazaBoxes = state.boxes.filter((b) => getBoxKind(b) === 'road' || getBoxKind(b) === 'plaza');
  const atriumVoids = state.boxes.filter((b) => getBoxKind(b) === 'atrium_void');
  const rawSolidBoxes = state.boxes.filter((b) => {
    const k = getBoxKind(b);
    return k === 'building' || k === 'mall';
  });

  // 1. Carve atrium voids per lot and apply horizontal floor cutaway clipping
  const clippedFragments: ClippedFragment[] = [];
  for (const solid of rawSolidBoxes) {
    const origMaxY = solid.max[1];
    // Carve colliding atrium voids out of this solid box
    const matchingVoids = atriumVoids.filter(
      (v) =>
        (!v.lotId || !solid.lotId || v.lotId === solid.lotId) &&
        v.min[0] < solid.max[0] - 0.02 &&
        v.max[0] > solid.min[0] + 0.02 &&
        v.min[1] < solid.max[1] - 0.02 &&
        v.max[1] > solid.min[1] + 0.02 &&
        v.min[2] < solid.max[2] - 0.02 &&
        v.max[2] > solid.min[2] + 0.02
    );

    const carved = matchingVoids.length > 0 ? carveVoidsFromBoxes([solid], matchingVoids) : [solid];
    for (const frag of carved) {
      if (sliceY != null) {
        if (frag.min[1] >= sliceY - 0.05) continue;
        const clippedMaxY = Math.min(frag.max[1], sliceY);
        if (clippedMaxY - frag.min[1] < 0.2) continue;
        clippedFragments.push({
          box: {
            ...frag,
            min: [...frag.min] as [number, number, number],
            max: [frag.max[0], clippedMaxY, frag.max[2]],
          },
          origMaxY,
          isCut: origMaxY > sliceY + 0.05,
        });
      } else {
        clippedFragments.push({
          box: frag,
          origMaxY,
          isCut: false,
        });
      }
    }
  }

  const allClippedSolids = clippedFragments.map((f) => f.box);

  // 2. Partition fragments into per-lot build buckets
  const lotBuckets = new Map<string, ClippedFragment[]>();
  for (const frag of clippedFragments) {
    const b = frag.box;
    const key = b.lotId
      ? `lot:${b.lotId}`
      : b.style
        ? `style:${resolveStyleKey(b.style, globalStyle)}`
        : 'lot:__default__';
    let list = lotBuckets.get(key);
    if (!list) {
      list = [];
      lotBuckets.set(key, list);
    }
    list.push(frag);
  }

  const rootGroup = new THREE.Group();
  const collectedLightSpecs: LightSpec[] = [];
  const frontStreetPatches: { vp: VerticalPatch; style: StyleKey; isPrimaryStreet: boolean }[] = [];
  const allEntrances: EntranceSpot[] = [];

  let totalVitrines = 0;
  let totalTables = 0;
  let maxTopY = 0;
  const usedCacheKeys = new Set<string>();

  for (const [lotKey, fragments] of lotBuckets.entries()) {
    const lotBoxes = fragments.map((f) => f.box);
    const lotStyle = resolveStyleKey(lotBoxes.find((b) => b.style)?.style, globalStyle);
    const lotSignText = lotBoxes.find((b) => b.signText)?.signText;
    const lotSignSubtitle = lotBoxes.find((b) => b.signSubtitle)?.signSubtitle;
    const lotInteriorType = lotBoxes.find((b) => b.interiorType)?.interiorType;
    const lotFrontDir: FrontDir = lotBoxes.find((b) => b.frontDir)?.frontDir ?? '+z';
    const lotSideDir: FrontDir = rotateFrontDirCW(lotFrontDir, 3);
    const isMallLot = lotBoxes.some((b) => getBoxKind(b) === 'mall');
    const lotOrigIds = new Set(lotBoxes.map((b) => b.id));

    const lotBounds = computeStateBounds({ boxes: lotBoxes, subdivisions: [], step: 1 });
    maxTopY = Math.max(maxTopY, lotBounds.maxY);

    // Adjacent neighboring solids within 1.0m affect party-wall occlusion and corner classification
    const neighbors = allClippedSolids.filter(
      (b) =>
        !lotOrigIds.has(b.id) &&
        b.max[0] >= lotBounds.minX - 1.0 &&
        b.min[0] <= lotBounds.maxX + 1.0 &&
        b.max[2] >= lotBounds.minZ - 1.0 &&
        b.min[2] <= lotBounds.maxZ + 1.0
    );

    const touchingVoids = atriumVoids.filter(
      (v) =>
        v.max[0] >= lotBounds.minX - 0.5 &&
        v.min[0] <= lotBounds.maxX + 0.5 &&
        v.max[2] >= lotBounds.minZ - 0.5 &&
        v.min[2] <= lotBounds.maxZ + 0.5
    );

    const cacheKey = `${lotKey}|st:${lotStyle}|sig:${lotSignText ?? ''}|sub:${lotSignSubtitle ?? ''}|int:${
      lotInteriorType ?? ''
    }|fd:${lotFrontDir}|mall:${isMallLot ? 1 : 0}|t:${showTerrace ? 1 : 0}|a:${showAwnings ? 1 : 0}|s:${
      sliceY == null ? 'full' : sliceY.toFixed(2)
    }|b:${hashBoxes(lotBoxes)}|cut:${fragments.map((f) => `${f.origMaxY.toFixed(2)}`).join(',')}|v:${hashBoxes(
      touchingVoids
    )}|n:${hashBoxes(neighbors)}`;

    usedCacheKeys.add(cacheKey);
    const cached = lotCache?.get(cacheKey);

    // Track exterior street-facing patches and entrances for urban framing regardless of lot geometry cache hit
    const lotSubs = state.subdivisions.filter((s) => lotOrigIds.has(s.boxId));
    const patches = computeMergedExteriorPatchesForSubset(lotBoxes, allClippedSolids, lotSubs);
    const groundStreetPatches = patches.filter(
      (p) =>
        p.dir !== '+y' &&
        p.dir !== '-y' &&
        p.rect.v0 < 0.15 &&
        p.rect.v1 >= 2.2
    );
    for (const gp of groundStreetPatches) {
      if (gp.dir === '+y' || gp.dir === '-y') continue;
      const vp: VerticalPatch = { dir: gp.dir, plane: gp.plane, u0: gp.rect.u0, u1: gp.rect.u1, v0: gp.rect.v0, v1: gp.rect.v1 };
      const frame = new FacadeFrame(vp.dir, vp.plane, vp.u0, vp.u1);
      const midPt = frame.pt(frame.width * 0.5, (vp.v0 + vp.v1) * 0.5, 0.35);
      if (!pointInsideVoidBoxes(touchingVoids, midPt[0], midPt[1], midPt[2], 0.05)) {
        const isPrimaryStreet = gp.dir === lotFrontDir || gp.dir === lotSideDir;
        frontStreetPatches.push({ vp, style: lotStyle, isPrimaryStreet });
        if (isPrimaryStreet) {
          const ePt = frame.pt(frame.width * 0.5, 0, 0);
          allEntrances.push({
            x: ePt[0],
            z: ePt[2],
            ox: frame.ox,
            oz: frame.oz,
            rx: frame.rx,
            rz: frame.rz,
          });
        }
      }
    }

    if (cached) {
      const cloned = cached.meshGroup.clone(true);
      markSharedLotMeshes(cloned);
      rootGroup.add(cloned);
      collectedLightSpecs.push(...cached.lightSpecs);
      totalVitrines += cached.vitrines;
      totalTables += cached.tables;
      continue;
    }

    // Build fresh geometry batch for this lot
    const batcher = new MaterialGeometryBatcher<ShopMatKey>();
    const foliage = new BotanicalFoliageBatcher();
    const localLights: DynamicShopLight[] = [];
    const roofPatches: MergedExteriorPatch[] = [];
    const exteriorVerticals: VerticalPatch[] = [];
    const atriumVerticals: VerticalPatch[] = [];
    const arcadeColumns: [number, number][] = [];

    for (const p of patches) {
      if (p.dir === '+y') {
        roofPatches.push(p);
      } else if (p.dir === '-y') {
        buildSoffitPatch(batcher, p, allClippedSolids, arcadeColumns);
      } else {
        const vp: VerticalPatch = {
          dir: p.dir,
          plane: p.plane,
          u0: p.rect.u0,
          u1: p.rect.u1,
          v0: p.rect.v0,
          v1: p.rect.v1,
        };
        const frame = new FacadeFrame(vp.dir, vp.plane, vp.u0, vp.u1);
        const testPt = frame.pt(frame.width * 0.5, (vp.v0 + vp.v1) * 0.5, 0.3);
        if (touchingVoids.length > 0 && pointInsideVoidBoxes(touchingVoids, testPt[0], testPt[1], testPt[2], 0.06)) {
          atriumVerticals.push(vp);
        } else {
          exteriorVerticals.push(vp);
        }
      }
    }

    // Roof patches: omit roof assembly on planes that were sliced open by sliceY
    const uncutRoofs = roofPatches.filter((rp) => {
      if (sliceY == null) return true;
      if (Math.abs(rp.plane - sliceY) > 0.08) return true;
      const midX = (rp.rect.u0 + rp.rect.u1) * 0.5;
      const midZ = (rp.rect.v0 + rp.rect.v1) * 0.5;
      const matching = fragments.find(
        (f) =>
          midX >= f.box.min[0] - 0.1 &&
          midX <= f.box.max[0] + 0.1 &&
          midZ >= f.box.min[2] - 0.1 &&
          midZ <= f.box.max[2] + 0.1 &&
          Math.abs(f.box.max[1] - rp.plane) < 0.1
      );
      return !(matching?.isCut ?? true);
    });

    const maxRoofY = uncutRoofs.reduce((acc, r) => Math.max(acc, r.plane), 0);
    const sortedRoofs = [...uncutRoofs].sort((a, b) => {
      const topDiff = (Math.abs(b.plane - maxRoofY) < 0.2 ? 1 : 0) - (Math.abs(a.plane - maxRoofY) < 0.2 ? 1 : 0);
      if (topDiff !== 0) return topDiff;
      return (b.rect.u1 - b.rect.u0) * (b.rect.v1 - b.rect.v0) - (a.rect.u1 - a.rect.u0) * (a.rect.v1 - a.rect.v0);
    });
    sortedRoofs.forEach((rp, idx) => {
      const isTopmost = Math.abs(rp.plane - maxRoofY) < 0.25;
      buildRoofPatch(batcher, rp, allClippedSolids, lotStyle, idx === 0, isTopmost);
    });

    // Determine best street signage patches per lot
    const gPatches = exteriorVerticals.filter((vp) => vp.v0 < 0.15 && vp.v1 >= 2.2);
    let bestFront: VerticalPatch | null = null;
    let bestSide: VerticalPatch | null = null;
    for (const gp of gPatches) {
      const gw = gp.u1 - gp.u0;
      if (gp.dir === lotFrontDir && (!bestFront || gw > bestFront.u1 - bestFront.u0)) bestFront = gp;
      if (gp.dir === lotSideDir && (!bestSide || gw > bestSide.u1 - bestSide.u0)) bestSide = gp;
    }

    const lotEntrances: EntranceSpot[] = [];
    let lotVitrines = 0;
    let lotBladeSigns = 0;

    for (const vp of exteriorVerticals) {
      const frame = new FacadeFrame(vp.dir, vp.plane, vp.u0, vp.u1);
      const isWallCut =
        sliceY != null &&
        Math.abs(vp.v1 - sliceY) < 0.08 &&
        fragments.some(
          (f) =>
            f.isCut &&
            Math.abs(f.box.max[1] - vp.v1) < 0.1 &&
            frame.width > 0.1
        );

      if (vp.v0 < 0.15 && vp.v1 >= 2.2) {
        const shopTop = Math.min(vp.v1, GROUND_STORY_H);
        const allowSign =
          vp === bestFront ||
          vp === bestSide ||
          (vp.dir === lotFrontDir && vp.u1 - vp.u0 >= 4.2);

        lotVitrines += buildGroundStorefront(
          batcher,
          frame,
          vp.v0,
          shopTop,
          lotStyle,
          showAwnings,
          allClippedSolids,
          lotEntrances,
          allowSign,
          isWallCut && sliceY != null && sliceY <= GROUND_STORY_H + 0.2,
          lotFrontDir,
          lotSideDir
        );

        if (
          showAwnings &&
          lotBladeSigns < 2 &&
          (vp === bestFront || vp === bestSide) &&
          frame.width >= 2.5 &&
          shopTop >= 3.2
        ) {
          const ySign = shopTop - 0.54;
          const rEnd = classifyFacadeEnd(frame, 'right', shopTop * 0.5, allClippedSolids);
          const lEnd = classifyFacadeEnd(frame, 'left', shopTop * 0.5, allClippedSolids);
          const rClear = rEnd === 'convex' && !hasOverheadCantilever(frame, frame.width - 0.6, frame.width, shopTop, allClippedSolids);
          const lClear = lEnd === 'convex' && !hasOverheadCantilever(frame, 0, 0.6, shopTop, allClippedSolids);

          if (rClear && vp === bestFront) {
            addProjectingBladeSign(batcher, frame, frame.width - 0.2, ySign, lotStyle);
            lotBladeSigns++;
          } else if (lClear && vp === bestFront) {
            addProjectingBladeSign(batcher, frame, 0.2, ySign, lotStyle);
            lotBladeSigns++;
          } else if (rClear && vp === bestSide && frame.width >= 5.0) {
            addProjectingBladeSign(batcher, frame, frame.width - 0.24, ySign, lotStyle);
            lotBladeSigns++;
          }
        }

        if (vp.v1 > shopTop + 0.15) {
          buildUpperFacade(batcher, foliage, frame, shopTop, vp.v1, lotStyle, allClippedSolids);
        }
      } else if (vp.v1 - vp.v0 >= 0.4) {
        buildUpperFacade(batcher, foliage, frame, vp.v0, vp.v1, lotStyle, allClippedSolids);
      }

      if (isWallCut && sliceY != null) {
        addSectionCutRimForPatch(batcher, frame, vp.v0, sliceY);
      }
    }

    // Interior atrium gallery walls
    for (const avp of atriumVerticals) {
      const aframe = new FacadeFrame(avp.dir, avp.plane, avp.u0, avp.u1);
      lotVitrines += buildAtriumGalleryWall(batcher, aframe, avp.v0, avp.v1, lotStyle, sliceY);
    }

    // Interiors: Mall multi-floor layout & atrium OR Building ground + upper sliced interiors
    let lotTables = 0;
    if (isMallLot) {
      lotTables += buildMallFloorLevels(
        batcher,
        foliage,
        fragments,
        allClippedSolids,
        touchingVoids,
        lotStyle,
        sliceY,
        localLights,
        lotInteriorType
      );
      if (touchingVoids.length > 0) {
        lotTables += buildAtriumFeatures(batcher, foliage, touchingVoids, allClippedSolids, lotStyle, sliceY);
      }
    } else {
      for (const frag of fragments) {
        const omitGroundCeiling = sliceY != null && frag.isCut && sliceY <= GROUND_STORY_H + 0.15;
        const bxInt = frag.box.interiorType ?? lotInteriorType;
        if (bxInt && bxInt !== 'cafe') {
          if (frag.box.min[1] < 0.15 && Math.min(frag.box.max[1], GROUND_STORY_H) >= 2.2) {
            const x0 = frag.box.min[0] + 0.28;
            const x1 = frag.box.max[0] - 0.28;
            const z0 = frag.box.min[2] + 0.28;
            const z1 = frag.box.max[2] - 0.28;
            const floorTop = 0.045;
            const shopTop = Math.min(frag.box.max[1], GROUND_STORY_H);
            batcher.addBox('interiorFloor', x0, 0.008, z0, x1, floorTop, z1, 1.5);
            if (!omitGroundCeiling) {
              batcher.addBox('interiorCeiling', x0, shopTop - 0.16, z0, x1, shopTop - 0.04, z1, 2.0);
            }
            lotTables += buildTypedInteriorZone(
              batcher,
              foliage,
              { x0, x1, z0, z1 },
              floorTop,
              shopTop - floorTop,
              sliceY,
              omitGroundCeiling,
              bxInt,
              lotStyle,
              7
            );
          }
        } else {
          lotTables += buildGroundInterior(
            batcher,
            frag.box,
            allClippedSolids,
            lotStyle,
            localLights,
            omitGroundCeiling,
            frag.box.frontDir ?? lotFrontDir
          );
        }
      }
      if (sliceY != null) {
        buildSlicedBuildingUpperFloors(batcher, foliage, fragments, lotStyle, sliceY, lotInteriorType);
      }
    }

    const meshGroup = batcher.buildMeshes(materials.getStyleSetForLot(lotStyle, lotSignText, lotSignSubtitle), {
      transparentKeys: ['vitrineGlass', 'upperGlass', 'water'],
      nonShadowKeys: ['street', 'crosswalk', 'warmGlow', 'lampGlobe', 'upperRoomWarm', 'upperRoomDim', 'curtain', 'water'],
    });
    meshGroup.name = lotKey.replace(/[^a-zA-Z0-9_-]/g, '_');
    meshGroup.add(foliage.buildGroup(materials.barkMat, materials.foliageMat));
    markSharedLotMeshes(meshGroup);

    const lightSpecs = toLightSpecs(localLights);
    const stories = Math.max(1, 1 + Math.round(Math.max(0, lotBounds.maxY - GROUND_STORY_H) / UPPER_STORY_H));
    const hasCut = fragments.some((f) => f.isCut);
    meshGroup.userData.isCut = hasCut;
    meshGroup.userData.topStoryCeilingY = hasCut
      ? null
      : stories === 1
        ? GROUND_STORY_H
        : GROUND_STORY_H + (stories - 1) * UPPER_STORY_H;

    if (lotCache) {
      lotCache.set(cacheKey, {
        key: cacheKey,
        meshGroup,
        lightSpecs,
        stories,
        vitrines: lotVitrines,
        tables: lotTables,
      });
      const cloned = meshGroup.clone(true);
      markSharedLotMeshes(cloned);
      rootGroup.add(cloned);
    } else {
      rootGroup.add(meshGroup);
    }

    collectedLightSpecs.push(...lightSpecs);
    totalVitrines += lotVitrines;
    totalTables += lotTables;
  }

  // 3. Build urban ground, roads, plazas & sidewalks (cached separately)
  const urbanCacheKey = `__urban__|st:${globalStyle}|t:${showTerrace ? 1 : 0}|rp:${hashBoxes(roadAndPlazaBoxes)}|sb:${hashBoxes(
    rawSolidBoxes
  )}|fp:${frontStreetPatches.length}`;
  usedCacheKeys.add(urbanCacheKey);

  const cachedUrban = lotCache?.get(urbanCacheKey);
  if (cachedUrban) {
    const cloned = cachedUrban.meshGroup.clone(true);
    markSharedLotMeshes(cloned);
    rootGroup.add(cloned);
    collectedLightSpecs.push(...cachedUrban.lightSpecs);
  } else {
    const urbanLights: LightSpec[] = [];
    const urbanGroup = buildUrbanGroundGroup(
      state,
      globalStyle,
      showTerrace,
      materials,
      allClippedSolids,
      allEntrances,
      frontStreetPatches,
      urbanLights
    );
    urbanGroup.name = 'urban_ground';
    if (lotCache) {
      lotCache.set(urbanCacheKey, {
        key: urbanCacheKey,
        meshGroup: urbanGroup,
        lightSpecs: urbanLights,
        stories: 0,
        vitrines: 0,
        tables: 0,
      });
      const cloned = urbanGroup.clone(true);
      markSharedLotMeshes(cloned);
      rootGroup.add(cloned);
    } else {
      rootGroup.add(urbanGroup);
    }
    collectedLightSpecs.push(...urbanLights);
  }

  // 4. Evict stale lot cache entries cleanly (old meshes already detached before generate() runs)
  if (lotCache) {
    for (const [k, entry] of lotCache.entries()) {
      if (!usedCacheKeys.has(k)) {
        disposeCachedLotEntry(entry);
        lotCache.delete(k);
      }
    }
  }

  // 5. Enforce global PointLight budget & spatial distribution
  const dynamicLights: DynamicShopLight[] = [];
  const placedLightPos: { pos: [number, number, number]; kind: 'interior' | 'lamp' }[] = [];
  let interiorCount = 0;
  let lampCount = 0;

  for (const spec of collectedLightSpecs) {
    if (spec.kind === 'interior' && interiorCount >= MAX_INTERIOR_LIGHTS) continue;
    if (spec.kind === 'lamp' && lampCount >= MAX_LAMP_LIGHTS) continue;
    const tooClose = placedLightPos.some(
      (p) =>
        p.kind === spec.kind &&
        Math.hypot(p.pos[0] - spec.pos[0], p.pos[2] - spec.pos[2]) < LIGHT_MIN_SPACING
    );
    if (tooClose) continue;

    const ptLight = new THREE.PointLight(spec.color, spec.intensity, spec.distance, spec.decay);
    ptLight.position.set(spec.pos[0], spec.pos[1], spec.pos[2]);
    rootGroup.add(ptLight);
    dynamicLights.push({ light: ptLight, kind: spec.kind });
    placedLightPos.push({ pos: spec.pos, kind: spec.kind });
    if (spec.kind === 'interior') interiorCount++;
    else lampCount++;
  }

  const allBoxesBounds = computeStateBounds({ boxes: state.boxes, subdivisions: [], step: 1 });
  const pad = roadAndPlazaBoxes.length > 0 ? 1.5 : 4.2;
  const sceneBounds = new THREE.Box3(
    new THREE.Vector3(allBoxesBounds.minX - pad, -0.25, allBoxesBounds.minZ - pad),
    new THREE.Vector3(allBoxesBounds.maxX + pad, Math.max(maxTopY, allBoxesBounds.maxY) + 1.5, allBoxesBounds.maxZ + pad)
  );

  const stories = Math.max(1, 1 + Math.round(Math.max(0, maxTopY - GROUND_STORY_H) / UPPER_STORY_H));
  return {
    group: rootGroup,
    bounds: sceneBounds,
    dynamicLights,
    stats: {
      stories,
      vitrines: Math.max(1, totalVitrines),
      tables: Math.max(1, totalTables),
    },
  };
}
