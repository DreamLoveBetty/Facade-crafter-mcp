import {
  BoxKind,
  EPS,
  FaceDir,
  FaceSubdivision,
  FrontDir,
  InteriorType,
  MassingBox,
  MassingFace,
  MassingScaleConfig,
  MassingState,
  MovePreviewResult,
  PlacementHoverInfo,
  PlacementKind,
  Rect2D,
  SplitAxis,
  StyleKey,
  Vec3,
} from './types';
import {
  DeclarativeBoxInput,
  PatchBoxesInput,
  normalizeBoxKind,
  normalizeFrontDir,
  normalizeInteriorType,
  normalizeStyleKey,
  rotateFrontDirCW,
} from './sceneSchema';
import {
  dirToNormal,
  faceCenter3D,
  faceToCorners3D,
  mergeCoplanarRects2D,
  oppositeDir,
  rectsEqual,
  roundCoord,
  subtractRects2D,
} from './math2d';

let boxCounter = 1;
function nextBoxId(existingIds?: Set<string>): string {
  while (true) {
    const candidate = `box_${boxCounter++}`;
    if (!existingIds || !existingIds.has(candidate)) {
      existingIds?.add(candidate);
      return candidate;
    }
  }
}

function syncBoxCounter(boxes: { id: string }[]): void {
  for (const b of boxes) {
    const m = /^box_(\d+)$/.exec(b.id);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n >= boxCounter) {
        boxCounter = n + 1;
      }
    }
  }
}

const ALL_DIRS: FaceDir[] = ['+y', '-y', '+z', '-z', '+x', '-x'];

export function isSolidMassingBox(box: MassingBox): boolean {
  const k = box.kind ?? 'building';
  return k === 'building' || k === 'mall';
}

export interface CreateMassingBoxInput {
  id?: string;
  min: Vec3;
  max: Vec3;
  lotId?: string;
  style?: StyleKey | string;
  kind?: BoxKind | string;
  signText?: string;
  signSubtitle?: string;
  interiorType?: InteriorType | string;
  frontDir?: FrontDir | string;
}

export function createMassingFromBoxes(
  boxes: CreateMassingBoxInput[],
  opts?: { resolveOverlaps?: boolean }
): MassingState {
  boxCounter = 1;
  const usedIds = new Set<string>();
  const rawBoxes: MassingBox[] = boxes.map((b) => {
    const id = b.id && !usedIds.has(b.id) ? b.id : nextBoxId(usedIds);
    usedIds.add(id);
    const normStyle = typeof b.style === 'string' ? normalizeStyleKey(b.style) ?? undefined : undefined;
    const normKind = typeof b.kind === 'string' ? normalizeBoxKind(b.kind) ?? 'building' : 'building';
    const normSign = typeof b.signText === 'string' ? b.signText.trim().slice(0, 48) || undefined : undefined;
    const normSub = typeof b.signSubtitle === 'string' ? b.signSubtitle.trim().slice(0, 64) || undefined : undefined;
    const normInterior =
      typeof b.interiorType === 'string' ? normalizeInteriorType(b.interiorType) ?? undefined : undefined;
    const normFront =
      typeof b.frontDir === 'string' ? normalizeFrontDir(b.frontDir) ?? undefined : undefined;
    return {
      id,
      min: [roundCoord(b.min[0]), Math.max(0, roundCoord(b.min[1])), roundCoord(b.min[2])],
      max: [roundCoord(b.max[0]), roundCoord(b.max[1]), roundCoord(b.max[2])],
      createdStep: 0,
      ...(b.lotId ? { lotId: b.lotId } : {}),
      ...(normStyle ? { style: normStyle } : {}),
      ...(normKind !== 'building' ? { kind: normKind } : {}),
      ...(normSign ? { signText: normSign } : {}),
      ...(normSub ? { signSubtitle: normSub } : {}),
      ...(normInterior ? { interiorType: normInterior } : {}),
      ...(normFront ? { frontDir: normFront } : {}),
    };
  });
  syncBoxCounter(rawBoxes);

  let finalBoxes = rawBoxes;
  if (opts?.resolveOverlaps) {
    finalBoxes = [];
    for (const bx of rawBoxes) {
      if ((bx.kind ?? 'building') === 'atrium_void') {
        finalBoxes.push(bx);
      } else {
        finalBoxes = addDisjointBox(finalBoxes, bx, 0.04);
      }
    }
    syncBoxCounter(finalBoxes);
  }

  return {
    boxes: finalBoxes,
    subdivisions: [],
    step: 0,
  };
}

export function boxFacePlane(box: MassingBox, dir: FaceDir): number {
  switch (dir) {
    case '+x': return box.max[0];
    case '-x': return box.min[0];
    case '+y': return box.max[1];
    case '-y': return box.min[1];
    case '+z': return box.max[2];
    case '-z': return box.min[2];
  }
}

export function boxFaceRect(box: MassingBox, dir: FaceDir): Rect2D {
  switch (dir) {
    case '+z':
    case '-z':
      return { u0: box.min[0], u1: box.max[0], v0: box.min[1], v1: box.max[1] };
    case '+x':
    case '-x':
      return { u0: box.min[2], u1: box.max[2], v0: box.min[1], v1: box.max[1] };
    case '+y':
    case '-y':
      return { u0: box.min[0], u1: box.max[0], v0: box.min[2], v1: box.max[2] };
  }
}

function makeBoxFromFaceExtrude(
  dir: FaceDir,
  plane: number,
  rect: Rect2D,
  distance: number,
  createdStep: number,
  minSize = 0.04
): MassingBox | null {
  if (Math.abs(distance) < minSize) return null;

  const n = dirToNormal(dir);
  const wA = plane;
  let wB = roundCoord(plane + distance * (n[0] + n[1] + n[2]));

  if ((dir === '+y' || dir === '-y') && wB < 0) {
    wB = 0;
  }

  const wMin = roundCoord(Math.min(wA, wB));
  const wMax = roundCoord(Math.max(wA, wB));
  if (wMax - wMin < minSize) return null;

  let min: Vec3;
  let max: Vec3;
  switch (dir) {
    case '+z':
    case '-z':
      min = [roundCoord(rect.u0), Math.max(0, roundCoord(rect.v0)), wMin];
      max = [roundCoord(rect.u1), roundCoord(rect.v1), wMax];
      break;
    case '+x':
    case '-x':
      min = [wMin, Math.max(0, roundCoord(rect.v0)), roundCoord(rect.u0)];
      max = [wMax, roundCoord(rect.v1), roundCoord(rect.u1)];
      break;
    case '+y':
    case '-y':
      min = [roundCoord(rect.u0), Math.max(0, wMin), roundCoord(rect.v0)];
      max = [roundCoord(rect.u1), wMax, roundCoord(rect.v1)];
      break;
  }

  if (max[0] - min[0] < minSize || max[1] - min[1] < minSize || max[2] - min[2] < minSize) {
    return null;
  }

  return { id: nextBoxId(), min, max, createdStep };
}

function boxesOverlap3D(a: MassingBox, b: MassingBox): boolean {
  return (
    a.min[0] < b.max[0] - EPS &&
    a.max[0] > b.min[0] + EPS &&
    a.min[1] < b.max[1] - EPS &&
    a.max[1] > b.min[1] + EPS &&
    a.min[2] < b.max[2] - EPS &&
    a.max[2] > b.min[2] + EPS
  );
}

export function subtractBox3D(source: MassingBox, cutter: MassingBox, minSize = 0.04): MassingBox[] {
  if (!boxesOverlap3D(source, cutter)) return [source];

  const ix0 = Math.max(source.min[0], cutter.min[0]);
  const ix1 = Math.min(source.max[0], cutter.max[0]);
  const iy0 = Math.max(source.min[1], cutter.min[1]);
  const iy1 = Math.min(source.max[1], cutter.max[1]);
  const iz0 = Math.max(source.min[2], cutter.min[2]);
  const iz1 = Math.min(source.max[2], cutter.max[2]);

  const pieces: MassingBox[] = [];
  const pushPiece = (min: Vec3, max: Vec3) => {
    const rMin: Vec3 = [roundCoord(min[0]), roundCoord(min[1]), roundCoord(min[2])];
    const rMax: Vec3 = [roundCoord(max[0]), roundCoord(max[1]), roundCoord(max[2])];
    if (
      rMax[0] - rMin[0] >= minSize &&
      rMax[1] - rMin[1] >= minSize &&
      rMax[2] - rMin[2] >= minSize
    ) {
      pieces.push({
        id: nextBoxId(),
        min: rMin,
        max: rMax,
        createdStep: source.createdStep,
        ...(source.lotId ? { lotId: source.lotId } : {}),
        ...(source.style ? { style: source.style } : {}),
        ...(source.kind ? { kind: source.kind } : {}),
        ...(source.signText ? { signText: source.signText } : {}),
        ...(source.signSubtitle ? { signSubtitle: source.signSubtitle } : {}),
        ...(source.interiorType ? { interiorType: source.interiorType } : {}),
        ...(source.frontDir ? { frontDir: source.frontDir } : {}),
      });
    }
  };

  pushPiece([source.min[0], source.min[1], source.min[2]], [ix0, source.max[1], source.max[2]]);
  pushPiece([ix1, source.min[1], source.min[2]], [source.max[0], source.max[1], source.max[2]]);
  pushPiece([ix0, source.min[1], source.min[2]], [ix1, iy0, source.max[2]]);
  pushPiece([ix0, iy1, source.min[2]], [ix1, source.max[1], source.max[2]]);
  pushPiece([ix0, iy0, source.min[2]], [ix1, iy1, iz0]);
  pushPiece([ix0, iy0, iz1], [ix1, iy1, source.max[2]]);

  return pieces;
}

function addDisjointBox(existing: MassingBox[], newBox: MassingBox, minSize = 0.04): MassingBox[] {
  let fragments: MassingBox[] = [newBox];
  for (const ex of existing) {
    const next: MassingBox[] = [];
    for (const frag of fragments) {
      next.push(...subtractBox3D(frag, ex, minSize));
    }
    fragments = next;
    if (fragments.length === 0) break;
  }
  return [...existing, ...fragments];
}

function carveFromBoxes(
  existing: MassingBox[],
  cutter: MassingBox,
  minSize = 0.04,
  targetBoxId?: string
): MassingBox[] {
  const result: MassingBox[] = [];
  for (const b of existing) {
    if (!isSolidMassingBox(b) && b.id !== targetBoxId) {
      result.push(b);
    } else {
      result.push(...subtractBox3D(b, cutter, minSize));
    }
  }
  return result;
}

export function carveVoidsFromBoxes(solidBoxes: MassingBox[], voidBoxes: MassingBox[]): MassingBox[] {
  let current: MassingBox[] = solidBoxes.map((b) => ({
    ...b,
    min: [...b.min] as Vec3,
    max: [...b.max] as Vec3,
  }));
  for (const v of voidBoxes) {
    const next: MassingBox[] = [];
    for (const b of current) {
      next.push(...subtractBox3D(b, v, 0.04));
    }
    current = next;
  }
  return current;
}

function tryMergeAlignedPair(a: MassingBox, b: MassingBox): MassingBox | null {
  if (
    (a.lotId ?? '') !== (b.lotId ?? '') ||
    (a.style ?? '') !== (b.style ?? '') ||
    (a.kind ?? 'building') !== (b.kind ?? 'building') ||
    (a.signText ?? '') !== (b.signText ?? '') ||
    (a.signSubtitle ?? '') !== (b.signSubtitle ?? '') ||
    (a.interiorType ?? '') !== (b.interiorType ?? '') ||
    (a.frontDir ?? '') !== (b.frontDir ?? '')
  ) {
    return null;
  }
  const eq = (u: number, v: number) => Math.abs(u - v) < 0.015;
  const createdStep = Math.max(a.createdStep, b.createdStep);
  const meta = {
    ...(a.lotId ? { lotId: a.lotId } : {}),
    ...(a.style ? { style: a.style } : {}),
    ...(a.kind ? { kind: a.kind } : {}),
    ...(a.signText ? { signText: a.signText } : {}),
    ...(a.signSubtitle ? { signSubtitle: a.signSubtitle } : {}),
    ...(a.interiorType ? { interiorType: a.interiorType } : {}),
    ...(a.frontDir ? { frontDir: a.frontDir } : {}),
  };

  if (eq(a.min[0], b.min[0]) && eq(a.max[0], b.max[0]) && eq(a.min[2], b.min[2]) && eq(a.max[2], b.max[2])) {
    if (eq(a.max[1], b.min[1]) || eq(b.max[1], a.min[1])) {
      return {
        id: a.id,
        min: [a.min[0], roundCoord(Math.min(a.min[1], b.min[1])), a.min[2]],
        max: [a.max[0], roundCoord(Math.max(a.max[1], b.max[1])), a.max[2]],
        createdStep,
        ...meta,
      };
    }
  }
  if (eq(a.min[1], b.min[1]) && eq(a.max[1], b.max[1]) && eq(a.min[2], b.min[2]) && eq(a.max[2], b.max[2])) {
    if (eq(a.max[0], b.min[0]) || eq(b.max[0], a.min[0])) {
      return {
        id: a.id,
        min: [roundCoord(Math.min(a.min[0], b.min[0])), a.min[1], a.min[2]],
        max: [roundCoord(Math.max(a.max[0], b.max[0])), a.max[1], a.max[2]],
        createdStep,
        ...meta,
      };
    }
  }
  if (eq(a.min[0], b.min[0]) && eq(a.max[0], b.max[0]) && eq(a.min[1], b.min[1]) && eq(a.max[1], b.max[1])) {
    if (eq(a.max[2], b.min[2]) || eq(b.max[2], a.min[2])) {
      return {
        id: a.id,
        min: [a.min[0], a.min[1], roundCoord(Math.min(a.min[2], b.min[2]))],
        max: [a.max[0], a.max[1], roundCoord(Math.max(a.max[2], b.max[2]))],
        createdStep,
        ...meta,
      };
    }
  }
  return null;
}

function mergeTouchingAlignedBoxes(boxes: MassingBox[], protectedBoxIds: Set<string>): MassingBox[] {
  const list = boxes.map((b) => ({ ...b, min: [...b.min] as Vec3, max: [...b.max] as Vec3 }));
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < list.length && !changed; i++) {
      for (let j = i + 1; j < list.length && !changed; j++) {
        if (protectedBoxIds.has(list[i].id) || protectedBoxIds.has(list[j].id)) continue;
        const merged = tryMergeAlignedPair(list[i], list[j]);
        if (merged) {
          list[i] = merged;
          list.splice(j, 1);
          changed = true;
        }
      }
    }
  }
  return list;
}

function pruneSubdivisions(boxes: MassingBox[], subdivisions: FaceSubdivision[]): FaceSubdivision[] {
  const byId = new Map(boxes.map((b) => [b.id, b]));
  return subdivisions.filter((sub) => byId.has(sub.boxId) && sub.rects.length > 0);
}

export function computeExposedFacesForSubset(
  subsetBoxes: MassingBox[],
  allOccludingBoxes: MassingBox[],
  subdivisions: FaceSubdivision[] = []
): MassingFace[] {
  const faces: MassingFace[] = [];
  const subMap = new Map<string, Rect2D[]>();
  for (const sub of subdivisions) {
    subMap.set(`${sub.boxId}|${sub.dir}`, sub.rects);
  }

  for (const box of subsetBoxes) {
    const boxSolid = isSolidMassingBox(box);
    const isPad = box.kind === 'road' || box.kind === 'plaza';
    for (const dir of ALL_DIRS) {
      const plane = boxFacePlane(box, dir);
      const baseRect = boxFaceRect(box, dir);
      const opp = oppositeDir(dir);

      const occluders: Rect2D[] = [];
      if (boxSolid) {
        for (const other of allOccludingBoxes) {
          if (other.id === box.id || !isSolidMassingBox(other)) continue;
          const otherPlane = boxFacePlane(other, opp);
          if (Math.abs(otherPlane - plane) < 0.008) {
            occluders.push(boxFaceRect(other, opp));
          }
        }
      } else if (isPad && dir !== '+y' && dir !== '-y') {
        for (const other of allOccludingBoxes) {
          if (other.id === box.id || (other.kind ?? 'building') === 'atrium_void') continue;
          const otherPlane = boxFacePlane(other, opp);
          if (Math.abs(otherPlane - plane) < 0.008) {
            occluders.push(boxFaceRect(other, opp));
          }
        }
      }

      const customRects = subMap.get(`${box.id}|${dir}`);
      const candidateRects = customRects && customRects.length > 0 ? customRects : [baseRect];

      const visibleRects: Rect2D[] = [];
      for (const cr of candidateRects) {
        const pieces = subtractRects2D([cr], occluders);
        for (const p of pieces) {
          if (p.u1 - p.u0 > 0.03 && p.v1 - p.v0 > 0.03) {
            visibleRects.push(p);
          }
        }
      }

      const isGroundFace = (dir === '-y' && Math.abs(plane) < 0.015) || (!boxSolid && !isPad);
      visibleRects.forEach((rect, idx) => {
        const corners = faceToCorners3D(dir, plane, rect);
        const center = faceCenter3D(dir, plane, rect);
        const normal = dirToNormal(dir);
        faces.push({
          id: `${box.id}|${dir}|${idx}|${roundCoord(rect.u0)}_${roundCoord(rect.v0)}_${roundCoord(rect.u1)}_${roundCoord(rect.v1)}`,
          boxId: box.id,
          dir,
          plane,
          rect,
          normal,
          corners,
          center,
          width: roundCoord(rect.u1 - rect.u0),
          height: roundCoord(rect.v1 - rect.v0),
          locked: isGroundFace,
          createdStep: box.createdStep,
        });
      });
    }
  }

  return faces;
}

export function computeExposedFaces(state: MassingState): MassingFace[] {
  return computeExposedFacesForSubset(state.boxes, state.boxes, state.subdivisions);
}

export interface MergedExteriorPatch {
  dir: FaceDir;
  plane: number;
  rect: Rect2D;
}

export function computeMergedExteriorPatchesForSubset(
  subsetBoxes: MassingBox[],
  allOccludingBoxes: MassingBox[],
  subdivisions: FaceSubdivision[] = []
): MergedExteriorPatch[] {
  const faces = computeExposedFacesForSubset(subsetBoxes, allOccludingBoxes, subdivisions);
  const groups = new Map<string, { dir: FaceDir; plane: number; rects: Rect2D[] }>();

  for (const f of faces) {
    if (f.locked) continue;
    const key = `${f.dir}|${Math.round(f.plane * 100) / 100}`;
    let g = groups.get(key);
    if (!g) {
      g = { dir: f.dir, plane: f.plane, rects: [] };
      groups.set(key, g);
    }
    g.rects.push(f.rect);
  }

  const patches: MergedExteriorPatch[] = [];
  for (const g of groups.values()) {
    const merged = mergeCoplanarRects2D(g.rects);
    for (const r of merged) {
      patches.push({ dir: g.dir, plane: g.plane, rect: r });
    }
  }
  return patches;
}

export function computeMergedExteriorPatches(state: MassingState): MergedExteriorPatch[] {
  return computeMergedExteriorPatchesForSubset(state.boxes, state.boxes, state.subdivisions);
}

export function computeInsetRect(rect: Rect2D, margin: number, minInner = 0.25): Rect2D | null {
  const w = rect.u1 - rect.u0;
  const h = rect.v1 - rect.v0;
  const maxMargin = Math.min(w, h) * 0.42;
  const m = roundCoord(Math.min(margin, maxMargin));
  if (w - 2 * m < minInner || h - 2 * m < minInner) return null;
  return {
    u0: roundCoord(rect.u0 + m),
    u1: roundCoord(rect.u1 - m),
    v0: roundCoord(rect.v0 + m),
    v1: roundCoord(rect.v1 - m),
  };
}

export interface OperationResult {
  state: MassingState;
  newFaceId: string | null;
}

export function applyExtrude(
  state: MassingState,
  face: MassingFace,
  distance: number,
  insetMargin = 0,
  scale?: MassingScaleConfig
): OperationResult {
  const minSize = scale ? Math.min(0.05, scale.minBoxSize * 0.25) : 0.05;
  if (face.locked || Math.abs(distance) < minSize) {
    return { state, newFaceId: face.id };
  }

  const sourceBox = state.boxes.find((b) => b.id === face.boxId);
  const sourceKind = sourceBox?.kind ?? 'building';
  if ((sourceKind === 'road' || sourceKind === 'plaza') && (face.dir === '+y' || face.dir === '-y')) {
    return { state, newFaceId: face.id };
  }

  const step = state.step + 1;
  let targetRect = face.rect;

  if (insetMargin > 0.01 && distance > 0) {
    const inner = computeInsetRect(face.rect, insetMargin, scale ? scale.minBoxSize : 0.25);
    if (inner) targetRect = inner;
  }

  if (distance > 0) {
    const isDropToGround = face.dir === '-y' && face.plane - distance <= 0.03;
    const effectiveDist = isDropToGround ? face.plane : distance;
    const newBox = makeBoxFromFaceExtrude(face.dir, face.plane, targetRect, effectiveDist, step, minSize);
    if (!newBox) return { state, newFaceId: face.id };

    if (sourceBox) {
      if (sourceBox.lotId) newBox.lotId = sourceBox.lotId;
      if (sourceBox.style) newBox.style = sourceBox.style;
      if (sourceBox.kind && sourceBox.kind !== 'building') newBox.kind = sourceBox.kind;
      if (sourceBox.signText) newBox.signText = sourceBox.signText;
      if (sourceBox.signSubtitle) newBox.signSubtitle = sourceBox.signSubtitle;
      if (sourceBox.interiorType) newBox.interiorType = sourceBox.interiorType;
      if (sourceBox.frontDir) newBox.frontDir = sourceBox.frontDir;
    }

    let nextBoxes = addDisjointBox(state.boxes, newBox, minSize);
    const nextSubs = pruneSubdivisions(nextBoxes, state.subdivisions);
    const protectedIds = new Set(nextSubs.map((s) => s.boxId));

    if (isDropToGround || sourceKind === 'road' || sourceKind === 'plaza') {
      nextBoxes = mergeTouchingAlignedBoxes(nextBoxes, protectedIds);
    }

    const nextState: MassingState = {
      boxes: nextBoxes,
      subdivisions: pruneSubdivisions(nextBoxes, nextSubs),
      step,
    };

    const exposed = computeExposedFaces(nextState);
    if (isDropToGround) {
      const topFace = exposed.find(
        (f) => f.dir === '+y' && !f.locked && f.rect.u0 <= targetRect.u1 && f.rect.u1 >= targetRect.u0
      );
      return { state: nextState, newFaceId: topFace?.id ?? null };
    }

    const expectedPlane = boxFacePlane(newBox, face.dir);
    const followUp = exposed.find(
      (f) =>
        f.dir === face.dir &&
        Math.abs(f.plane - expectedPlane) < 0.02 &&
        rectsEqual(f.rect, targetRect, 0.04)
    );
    return { state: nextState, newFaceId: followUp?.id ?? null };
  } else {
    const cutter = makeBoxFromFaceExtrude(face.dir, face.plane, targetRect, distance, step, minSize);
    if (!cutter) return { state, newFaceId: face.id };

    const carved = carveFromBoxes(state.boxes, cutter, minSize, face.boxId);
    if (carved.length === 0) return { state, newFaceId: face.id };

    const nextSubs = pruneSubdivisions(carved, state.subdivisions);
    const nextState: MassingState = { boxes: carved, subdivisions: nextSubs, step };
    return { state: nextState, newFaceId: null };
  }
}

export function applySplitFace(
  state: MassingState,
  face: MassingFace,
  axis: SplitAxis,
  ratio = 0.5,
  scale?: MassingScaleConfig
): OperationResult {
  if (face.locked) return { state, newFaceId: face.id };

  const minPiece = scale ? Math.max(0.18, scale.minBoxSize * 0.7) : 0.4;
  const r = face.rect;
  const w = r.u1 - r.u0;
  const h = r.v1 - r.v0;
  const clampedRatio = Math.max(0.2, Math.min(0.8, ratio));

  let chosen: 'u' | 'v' | 'grid' = axis === 'auto' ? (w >= h ? 'u' : 'v') : axis;
  if (chosen === 'u' && w < minPiece * 2) chosen = 'v';
  if (chosen === 'v' && h < minPiece * 2) chosen = 'u';

  const newRects: Rect2D[] = [];
  if (chosen === 'grid' && w >= minPiece * 2 && h >= minPiece * 2) {
    const mu = roundCoord(r.u0 + w * 0.5);
    const mv = roundCoord(r.v0 + h * 0.5);
    newRects.push(
      { u0: r.u0, u1: mu, v0: r.v0, v1: mv },
      { u0: mu, u1: r.u1, v0: r.v0, v1: mv },
      { u0: r.u0, u1: mu, v0: mv, v1: r.v1 },
      { u0: mu, u1: r.u1, v0: mv, v1: r.v1 }
    );
  } else if (chosen === 'u' && w >= minPiece * 2) {
    const mu = roundCoord(r.u0 + w * clampedRatio);
    newRects.push(
      { u0: r.u0, u1: mu, v0: r.v0, v1: r.v1 },
      { u0: mu, u1: r.u1, v0: r.v0, v1: r.v1 }
    );
  } else if (h >= minPiece * 2) {
    const mv = roundCoord(r.v0 + h * clampedRatio);
    newRects.push(
      { u0: r.u0, u1: r.u1, v0: r.v0, v1: mv },
      { u0: r.u0, u1: r.u1, v0: mv, v1: r.v1 }
    );
  } else {
    return { state, newFaceId: face.id };
  }

  return replaceFaceSubdivisionRects(state, face, newRects, newRects[0]);
}

export function applyInsetFace(
  state: MassingState,
  face: MassingFace,
  margin: number,
  scale?: MassingScaleConfig
): OperationResult {
  if (face.locked) return { state, newFaceId: face.id };

  const r = face.rect;
  const inner = computeInsetRect(r, margin, scale ? scale.minBoxSize : 0.25);
  if (!inner) return { state, newFaceId: face.id };

  const borderAndInner: Rect2D[] = [
    inner,
    { u0: r.u0, u1: r.u1, v0: r.v0, v1: inner.v0 },
    { u0: r.u0, u1: r.u1, v0: inner.v1, v1: r.v1 },
    { u0: r.u0, u1: inner.u0, v0: inner.v0, v1: inner.v1 },
    { u0: inner.u1, u1: r.u1, v0: inner.v0, v1: inner.v1 },
  ].filter((p) => p.u1 - p.u0 > 0.03 && p.v1 - p.v0 > 0.03);

  return replaceFaceSubdivisionRects(state, face, borderAndInner, inner);
}

function replaceFaceSubdivisionRects(
  state: MassingState,
  face: MassingFace,
  replacements: Rect2D[],
  focusRect: Rect2D
): OperationResult {
  const parentBox = state.boxes.find((b) => b.id === face.boxId);
  if (!parentBox) return { state, newFaceId: face.id };

  const existingSub = state.subdivisions.find(
    (s) => s.boxId === face.boxId && s.dir === face.dir
  );
  const currentRects = existingSub ? existingSub.rects : [boxFaceRect(parentBox, face.dir)];

  const updatedRects: Rect2D[] = [];
  let replaced = false;
  for (const cr of currentRects) {
    if (!replaced && rectsEqual(cr, face.rect, 0.04)) {
      updatedRects.push(...replacements);
      replaced = true;
    } else {
      updatedRects.push(cr);
    }
  }
  if (!replaced) {
    const remaining: Rect2D[] = [];
    for (const cr of currentRects) {
      remaining.push(...subtractRects2D([cr], [face.rect]));
    }
    updatedRects.length = 0;
    updatedRects.push(...remaining, ...replacements);
  }

  const nextSubs = state.subdivisions.filter(
    (s) => !(s.boxId === face.boxId && s.dir === face.dir)
  );
  nextSubs.push({ boxId: face.boxId, dir: face.dir, rects: updatedRects });

  const nextState: MassingState = {
    boxes: state.boxes,
    subdivisions: nextSubs,
    step: state.step + 1,
  };

  const exposed = computeExposedFaces(nextState);
  const focusFace = exposed.find(
    (f) => f.boxId === face.boxId && f.dir === face.dir && rectsEqual(f.rect, focusRect, 0.04)
  );
  return { state: nextState, newFaceId: focusFace?.id ?? null };
}

export function computeStateBounds(state: MassingState): {
  minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number;
} {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const b of state.boxes) {
    minX = Math.min(minX, b.min[0]);
    maxX = Math.max(maxX, b.max[0]);
    minY = Math.min(minY, b.min[1]);
    maxY = Math.max(maxY, b.max[1]);
    minZ = Math.min(minZ, b.min[2]);
    maxZ = Math.max(maxZ, b.max[2]);
  }
  if (!Number.isFinite(minX)) return { minX: -1, maxX: 1, minY: 0, maxY: 1, minZ: -1, maxZ: 1 };
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

export interface DeclarativePatchResult {
  state: MassingState;
  touchedIds: string[];
  errors: string[];
}

export function applyDeclarativePatch(
  state: MassingState,
  patch: PatchBoxesInput,
  opts?: { resolveOverlaps?: boolean }
): DeclarativePatchResult {
  const step = state.step + 1;
  const errors: string[] = [];
  const touchedIds = new Set<string>();
  const modifiedSubIds = new Set<string>();

  let boxes: MassingBox[] = state.boxes.map((b) => ({
    ...b,
    min: [...b.min] as Vec3,
    max: [...b.max] as Vec3,
  }));
  syncBoxCounter(boxes);
  const existingIds = new Set(boxes.map((b) => b.id));

  if (patch.remove && patch.remove.length > 0) {
    const removeSet = new Set(patch.remove);
    for (const rid of removeSet) {
      if (!existingIds.has(rid)) {
        errors.push(`remove: box "${rid}" not found.`);
      } else {
        touchedIds.add(rid);
        modifiedSubIds.add(rid);
      }
    }
    boxes = boxes.filter((b) => !removeSet.has(b.id));
    existingIds.clear();
    for (const b of boxes) existingIds.add(b.id);
  }

  if (patch.upsert && patch.upsert.length > 0) {
    for (const raw of patch.upsert as DeclarativeBoxInput[]) {
      const id = raw.id?.trim() || nextBoxId(existingIds);
      existingIds.add(id);
      const prev = boxes.find((b) => b.id === id);
      let boxStyle = prev?.style;
      if (raw.style !== undefined) {
        const norm = normalizeStyleKey(raw.style);
        if (!norm) {
          errors.push(`upsert: box "${id}" has invalid style "${raw.style}".`);
          continue;
        }
        boxStyle = norm;
      }
      let boxKind = prev?.kind;
      if (raw.kind !== undefined) {
        const norm = normalizeBoxKind(raw.kind);
        if (!norm) {
          errors.push(`upsert: box "${id}" has invalid kind "${raw.kind}".`);
          continue;
        }
        boxKind = norm;
      }
      const boxLot = raw.lotId !== undefined ? (raw.lotId.trim() || undefined) : prev?.lotId;
      const boxSign =
        raw.signText !== undefined ? raw.signText.trim().slice(0, 48) || undefined : prev?.signText;
      const boxSub =
        raw.signSubtitle !== undefined
          ? raw.signSubtitle.trim().slice(0, 64) || undefined
          : prev?.signSubtitle;
      let boxInterior = prev?.interiorType;
      if (raw.interiorType !== undefined) {
        const normInt = normalizeInteriorType(String(raw.interiorType));
        if (!normInt) {
          errors.push(`upsert: box "${id}" has invalid interiorType "${raw.interiorType}".`);
          continue;
        }
        boxInterior = normInt;
      }
      let boxFront = prev?.frontDir;
      if (raw.frontDir !== undefined) {
        const cleaned = String(raw.frontDir).trim();
        if (!cleaned) {
          boxFront = undefined;
        } else {
          const normFront = normalizeFrontDir(cleaned);
          if (!normFront) {
            errors.push(`upsert: box "${id}" has invalid frontDir "${raw.frontDir}".`);
            continue;
          }
          boxFront = normFront;
        }
      }

      const nextBox: MassingBox = {
        id,
        min: [roundCoord(raw.min[0]), Math.max(0, roundCoord(raw.min[1])), roundCoord(raw.min[2])],
        max: [roundCoord(raw.max[0]), roundCoord(raw.max[1]), roundCoord(raw.max[2])],
        createdStep: step,
        ...(boxLot ? { lotId: boxLot } : {}),
        ...(boxStyle ? { style: boxStyle } : {}),
        ...(boxKind && boxKind !== 'building' ? { kind: boxKind } : {}),
        ...(boxSign ? { signText: boxSign } : {}),
        ...(boxSub ? { signSubtitle: boxSub } : {}),
        ...(boxInterior ? { interiorType: boxInterior } : {}),
        ...(boxFront ? { frontDir: boxFront } : {}),
      };
      const idx = boxes.findIndex((b) => b.id === id);
      if (idx >= 0) boxes[idx] = nextBox;
      else boxes.push(nextBox);
      touchedIds.add(id);
      modifiedSubIds.add(id);
    }
    syncBoxCounter(boxes);
  }

  const resolveTargetBoxes = (op: { id?: string; lotId?: string }, opName: string): MassingBox[] => {
    if (op.lotId !== undefined) {
      const trimmed = op.lotId.trim();
      const matched = boxes.filter((x) => x.lotId === trimmed);
      if (matched.length === 0) {
        errors.push(`${opName}: lot "${op.lotId}" not found.`);
      }
      return matched;
    }
    if (op.id !== undefined) {
      const b = boxes.find((x) => x.id === op.id);
      if (!b) {
        errors.push(`${opName}: box "${op.id}" not found.`);
        return [];
      }
      return [b];
    }
    errors.push(`${opName}: must provide "id" or "lotId".`);
    return [];
  };

  if (patch.translate && patch.translate.length > 0) {
    for (const op of patch.translate) {
      const targets = resolveTargetBoxes(op, 'translate');
      for (const b of targets) {
        b.min = [
          roundCoord(b.min[0] + op.delta[0]),
          Math.max(0, roundCoord(b.min[1] + op.delta[1])),
          roundCoord(b.min[2] + op.delta[2]),
        ];
        b.max = [
          roundCoord(b.max[0] + op.delta[0]),
          roundCoord(b.max[1] + op.delta[1]),
          roundCoord(b.max[2] + op.delta[2]),
        ];
        b.createdStep = step;
        touchedIds.add(b.id);
        modifiedSubIds.add(b.id);
      }
    }
  }

  if (patch.rotate && patch.rotate.length > 0) {
    for (const op of patch.rotate) {
      const targets = resolveTargetBoxes(op, 'rotate');
      if (targets.length === 0) continue;
      if (!Number.isFinite(op.degrees) || Math.abs(op.degrees % 90) > 1e-4) {
        errors.push(`rotate: degrees must be a multiple of 90 (got ${op.degrees}).`);
        continue;
      }
      const steps90 = ((Math.round(op.degrees / 90) % 4) + 4) % 4;
      if (steps90 === 0) continue;

      let gMinX = Infinity;
      let gMaxX = -Infinity;
      let gMinZ = Infinity;
      let gMaxZ = -Infinity;
      for (const b of targets) {
        gMinX = Math.min(gMinX, b.min[0]);
        gMaxX = Math.max(gMaxX, b.max[0]);
        gMinZ = Math.min(gMinZ, b.min[2]);
        gMaxZ = Math.max(gMaxZ, b.max[2]);
      }
      const cx = (gMinX + gMaxX) * 0.5;
      const cz = (gMinZ + gMaxZ) * 0.5;

      const rotXZ = (px: number, pz: number): [number, number] => {
        const dx = px - cx;
        const dz = pz - cz;
        if (steps90 === 1) return [cx - dz, cz + dx];
        if (steps90 === 2) return [cx - dx, cz - dz];
        return [cx + dz, cz - dx];
      };

      for (const b of targets) {
        const [ax, az] = rotXZ(b.min[0], b.min[2]);
        const [bx, bz] = rotXZ(b.max[0], b.max[2]);
        b.min = [roundCoord(Math.min(ax, bx)), b.min[1], roundCoord(Math.min(az, bz))];
        b.max = [roundCoord(Math.max(ax, bx)), b.max[1], roundCoord(Math.max(az, bz))];
        const k = b.kind ?? 'building';
        if (k === 'building' || k === 'mall') {
          b.frontDir = rotateFrontDirCW(b.frontDir, steps90);
        }
        b.createdStep = step;
        touchedIds.add(b.id);
        modifiedSubIds.add(b.id);
      }
    }
  }

  if (patch.updateMeta && patch.updateMeta.length > 0) {
    for (const op of patch.updateMeta) {
      const targets = resolveTargetBoxes(op, 'updateMeta');
      if (targets.length === 0) continue;

      let nextStyle: { clear: boolean; val?: StyleKey } | undefined;
      if (op.style !== undefined) {
        if (op.style === null || String(op.style).trim() === '') {
          nextStyle = { clear: true };
        } else {
          const norm = normalizeStyleKey(op.style);
          if (!norm) {
            errors.push(`updateMeta: invalid style "${op.style}".`);
            continue;
          }
          nextStyle = { clear: false, val: norm };
        }
      }

      let nextInterior: { clear: boolean; val?: InteriorType } | undefined;
      if (op.interiorType !== undefined) {
        if (op.interiorType === null || String(op.interiorType).trim() === '') {
          nextInterior = { clear: true };
        } else {
          const norm = normalizeInteriorType(String(op.interiorType));
          if (!norm) {
            errors.push(`updateMeta: invalid interiorType "${op.interiorType}".`);
            continue;
          }
          nextInterior = { clear: false, val: norm };
        }
      }

      let nextFront: { clear: boolean; val?: FrontDir } | undefined;
      if (op.frontDir !== undefined) {
        if (op.frontDir === null || String(op.frontDir).trim() === '') {
          nextFront = { clear: true };
        } else {
          const norm = normalizeFrontDir(String(op.frontDir));
          if (!norm) {
            errors.push(`updateMeta: invalid frontDir "${op.frontDir}".`);
            continue;
          }
          nextFront = { clear: false, val: norm };
        }
      }

      for (const b of targets) {
        if (nextStyle) {
          if (nextStyle.clear) delete b.style;
          else b.style = nextStyle.val;
        }
        if (nextInterior) {
          if (nextInterior.clear) delete b.interiorType;
          else b.interiorType = nextInterior.val;
        }
        if (nextFront) {
          if (nextFront.clear) delete b.frontDir;
          else b.frontDir = nextFront.val;
        }
        if (op.signText !== undefined) {
          const cleaned = op.signText === null ? '' : op.signText.trim().slice(0, 48);
          if (!cleaned) delete b.signText;
          else b.signText = cleaned;
        }
        if (op.signSubtitle !== undefined) {
          const cleaned = op.signSubtitle === null ? '' : op.signSubtitle.trim().slice(0, 64);
          if (!cleaned) delete b.signSubtitle;
          else b.signSubtitle = cleaned;
        }
        b.createdStep = step;
        touchedIds.add(b.id);
      }
    }
  }

  if (patch.resize && patch.resize.length > 0) {
    for (const op of patch.resize) {
      const b = boxes.find((x) => x.id === op.id);
      if (!b) {
        errors.push(`resize: box "${op.id}" not found.`);
        continue;
      }
      if (op.minDelta) {
        b.min = [
          roundCoord(b.min[0] + op.minDelta[0]),
          Math.max(0, roundCoord(b.min[1] + op.minDelta[1])),
          roundCoord(b.min[2] + op.minDelta[2]),
        ];
      }
      if (op.maxDelta) {
        b.max = [
          roundCoord(b.max[0] + op.maxDelta[0]),
          roundCoord(b.max[1] + op.maxDelta[1]),
          roundCoord(b.max[2] + op.maxDelta[2]),
        ];
      }
      b.createdStep = step;
      touchedIds.add(op.id);
      modifiedSubIds.add(op.id);
    }
  }

  if (patch.carve && patch.carve.length > 0) {
    for (const c of patch.carve) {
      const cMin: Vec3 = [
        roundCoord(Math.min(c.min[0], c.max[0])),
        Math.max(0, roundCoord(Math.min(c.min[1], c.max[1]))),
        roundCoord(Math.min(c.min[2], c.max[2])),
      ];
      const cMax: Vec3 = [
        roundCoord(Math.max(c.min[0], c.max[0])),
        roundCoord(Math.max(c.min[1], c.max[1])),
        roundCoord(Math.max(c.min[2], c.max[2])),
      ];
      const cutter: MassingBox = {
        id: '__carve__',
        min: cMin,
        max: cMax,
        createdStep: step,
      };
      const beforeIds = new Set(boxes.map((b) => b.id));
      boxes = carveFromBoxes(boxes, cutter, 0.04);
      const afterIds = new Set(boxes.map((b) => b.id));
      for (const id of beforeIds) {
        if (!afterIds.has(id)) modifiedSubIds.add(id);
      }
      for (const b of boxes) {
        if (!beforeIds.has(b.id)) touchedIds.add(b.id);
      }
    }
  }

  if (boxes.length === 0) {
    errors.push('Patch would leave 0 boxes; at least 1 box is required.');
    return { state, touchedIds: [], errors };
  }

  if (opts?.resolveOverlaps) {
    let disjoint: MassingBox[] = [];
    for (const b of boxes) {
      if ((b.kind ?? 'building') === 'atrium_void') {
        disjoint.push(b);
      } else {
        disjoint = addDisjointBox(disjoint, b, 0.04);
      }
    }
    boxes = disjoint;
    syncBoxCounter(boxes);
  }

  if (errors.length > 0) {
    return { state, touchedIds: Array.from(touchedIds), errors };
  }

  const keptSubs = state.subdivisions.filter((s) => !modifiedSubIds.has(s.boxId));
  const nextSubs = pruneSubdivisions(boxes, keptSubs);

  return {
    state: {
      boxes,
      subdivisions: nextSubs,
      step,
    },
    touchedIds: Array.from(touchedIds),
    errors: [],
  };
}

export function hasBoxOverlap3D(
  boxes: readonly MassingBox[],
  min: Vec3,
  max: Vec3,
  eps = 0.02
): boolean {
  for (const b of boxes) {
    if ((b.kind ?? 'building') === 'atrium_void') continue;
    if (
      min[0] < b.max[0] - eps &&
      max[0] > b.min[0] + eps &&
      min[1] < b.max[1] - eps &&
      max[1] > b.min[1] + eps &&
      min[2] < b.max[2] - eps &&
      max[2] > b.min[2] + eps
    ) {
      return true;
    }
  }
  return false;
}

export function snapPlacementFootprint(
  boxes: readonly MassingBox[],
  centerX: number,
  centerZ: number,
  width: number,
  depth: number,
  height: number,
  snapStep = 1.0,
  edgeSnapThreshold = 1.2
): PlacementHoverInfo {
  const step = Math.max(0.1, snapStep);
  const w = roundCoord(Math.max(0.5, width));
  const d = roundCoord(Math.max(0.5, depth));
  const h = roundCoord(height);

  let minX = Math.round((centerX - w * 0.5) / step) * step;
  let minZ = Math.round((centerZ - d * 0.5) / step) * step;

  if (edgeSnapThreshold > 0) {
    const xEdges: number[] = [];
    const zEdges: number[] = [];
    for (const b of boxes) {
      if ((b.kind ?? 'building') === 'atrium_void') continue;
      xEdges.push(b.min[0], b.max[0]);
      zEdges.push(b.min[2], b.max[2]);
    }

    let bestDx = Infinity;
    for (const ex of xEdges) {
      const dxMin = ex - minX;
      if (Math.abs(dxMin) <= edgeSnapThreshold && Math.abs(dxMin) < Math.abs(bestDx)) {
        bestDx = dxMin;
      }
      const dxMax = ex - (minX + w);
      if (Math.abs(dxMax) <= edgeSnapThreshold && Math.abs(dxMax) < Math.abs(bestDx)) {
        bestDx = dxMax;
      }
    }
    if (Number.isFinite(bestDx)) {
      minX += bestDx;
    }

    let bestDz = Infinity;
    for (const ez of zEdges) {
      const dzMin = ez - minZ;
      if (Math.abs(dzMin) <= edgeSnapThreshold && Math.abs(dzMin) < Math.abs(bestDz)) {
        bestDz = dzMin;
      }
      const dzMax = ez - (minZ + d);
      if (Math.abs(dzMax) <= edgeSnapThreshold && Math.abs(dzMax) < Math.abs(bestDz)) {
        bestDz = dzMax;
      }
    }
    if (Number.isFinite(bestDz)) {
      minZ += bestDz;
    }
  }

  if (w <= 240) {
    minX = Math.max(-120, Math.min(120 - w, minX));
  }
  if (d <= 240) {
    minZ = Math.max(-120, Math.min(120 - d, minZ));
  }

  const rMinX = roundCoord(minX);
  const rMinZ = roundCoord(minZ);
  const rMaxX = roundCoord(rMinX + w);
  const rMaxZ = roundCoord(rMinZ + d);

  const min: Vec3 = [rMinX, 0, rMinZ];
  const max: Vec3 = [rMaxX, h, rMaxZ];

  const inBounds =
    rMinX >= -120 &&
    rMaxX <= 120 &&
    rMinZ >= -120 &&
    rMaxZ <= 120 &&
    h >= 0.08 &&
    h <= 80;

  if (!inBounds) {
    return { min, max, valid: false, reason: 'bounds' };
  }

  if (hasBoxOverlap3D(boxes, min, max, 0.02)) {
    return { min, max, valid: false, reason: 'overlap' };
  }

  return { min, max, valid: true };
}

export function findAutoPlacementBox(
  state: MassingState,
  width: number,
  depth: number,
  height: number,
  kind: PlacementKind
): { min: Vec3; max: Vec3 } | null {
  const w = roundCoord(Math.max(0.5, width));
  const d = roundCoord(Math.max(0.5, depth));
  const h = roundCoord(height);
  if (h < 0.08 || h > 80 || w > 236 || d > 236) return null;

  const roundToHalf = (n: number) => Math.round(n * 2) / 2;

  const trySpot = (minX: number, minZ: number): { min: Vec3; max: Vec3 } | null => {
    const x0 = roundCoord(minX);
    const z0 = roundCoord(minZ);
    const x1 = roundCoord(x0 + w);
    const z1 = roundCoord(z0 + d);
    if (x0 < -118 || x1 > 118 || z0 < -118 || z1 > 118) return null;
    const min: Vec3 = [x0, 0, z0];
    const max: Vec3 = [x1, h, z1];
    if (hasBoxOverlap3D(state.boxes, min, max, 0.02)) return null;
    return { min, max };
  };

  const bounds = computeStateBounds(state);
  const midX = (bounds.minX + bounds.maxX) * 0.5;
  const midZ = (bounds.minZ + bounds.maxZ) * 0.5;

  if (kind === 'road') {
    const roadBoxes = state.boxes.filter((b) => (b.kind ?? 'building') === 'road');
    if (roadBoxes.length > 0) {
      const sorted = [...roadBoxes].sort(
        (a, b) => b.max[0] - a.max[0] || b.max[2] - a.max[2]
      );
      for (const r of sorted) {
        const candidates: [number, number][] = [
          [r.max[0], r.min[2]],
          [r.min[0] - w, r.min[2]],
          [r.min[0], r.max[2]],
          [r.min[0], r.min[2] - d],
        ];
        for (const [cx, cz] of candidates) {
          const hit = trySpot(cx, cz);
          if (hit) return hit;
        }
      }
    }
    const candidates: [number, number][] = [
      [roundToHalf(midX - w * 0.5), roundToHalf(bounds.maxZ + 2.0)],
      [roundToHalf(midX - w * 0.5), bounds.maxZ],
      [bounds.maxX + 2.0, roundToHalf(midZ - d * 0.5)],
      [bounds.minX - 2.0 - w, roundToHalf(midZ - d * 0.5)],
      [roundToHalf(midX - w * 0.5), bounds.minZ - 2.0 - d],
    ];
    for (const [cx, cz] of candidates) {
      const hit = trySpot(cx, cz);
      if (hit) return hit;
    }
  } else if (kind === 'plaza') {
    const candidates: [number, number][] = [
      [bounds.maxX, bounds.maxZ - d],
      [bounds.maxX, bounds.minZ],
      [roundToHalf(midX - w * 0.5), bounds.maxZ],
      [bounds.minX - w, bounds.maxZ - d],
      [roundToHalf(midX - w * 0.5), bounds.minZ - d],
    ];
    for (const [cx, cz] of candidates) {
      const hit = trySpot(cx, cz);
      if (hit) return hit;
    }
  } else {
    const solidBoxes = state.boxes.filter(isSolidMassingBox);
    const sb =
      solidBoxes.length > 0
        ? computeStateBounds({ boxes: solidBoxes, subdivisions: [], step: state.step })
        : bounds;
    const candidates: [number, number][] = [
      [sb.maxX + 1.5, sb.maxZ - d],
      [sb.maxX, sb.maxZ - d],
      [sb.minX - 1.5 - w, sb.maxZ - d],
      [sb.minX - w, sb.maxZ - d],
      [bounds.maxX + 1.5, sb.maxZ - d],
      [bounds.minX - 1.5 - w, sb.maxZ - d],
      [roundToHalf(midX - w * 0.5), bounds.minZ - 2.0 - d],
      [roundToHalf(midX - w * 0.5), bounds.maxZ + 2.0],
    ];
    for (const [cx, cz] of candidates) {
      const hit = trySpot(cx, cz);
      if (hit) return hit;
    }
  }

  const baseMinX = Math.round(midX - w * 0.5);
  const baseMinZ = Math.round(midZ - d * 0.5);
  for (let radius = 2; radius <= 100; radius += 2) {
    for (let dx = -radius; dx <= radius; dx += 2) {
      const top = trySpot(baseMinX + dx, baseMinZ + radius);
      if (top) return top;
      const bottom = trySpot(baseMinX + dx, baseMinZ - radius);
      if (bottom) return bottom;
    }
    for (let dz = -radius + 2; dz <= radius - 2; dz += 2) {
      const east = trySpot(baseMinX + radius, baseMinZ + dz);
      if (east) return east;
      const west = trySpot(baseMinX - radius, baseMinZ + dz);
      if (west) return west;
    }
  }

  return null;
}

export function snapMoveDelta(
  allBoxes: readonly MassingBox[],
  targetIds: readonly string[],
  rawDx: number,
  rawDz: number,
  snapStep = 1.0,
  edgeSnapThreshold = 1.2
): MovePreviewResult {
  const targetSet = new Set(targetIds);
  const moving = allBoxes.filter((b) => targetSet.has(b.id));
  const others = allBoxes.filter((b) => !targetSet.has(b.id));

  if (moving.length === 0) {
    return { dx: 0, dz: 0, valid: false, reason: 'bounds' };
  }

  const step = Math.max(0.1, snapStep);
  let dx = Math.round(rawDx / step) * step;
  let dz = Math.round(rawDz / step) * step;

  const movingBoundsSrc = moving.filter((b) => (b.kind ?? 'building') !== 'atrium_void');
  const boundPool = movingBoundsSrc.length > 0 ? movingBoundsSrc : moving;

  let mMinX = Infinity;
  let mMaxX = -Infinity;
  let mMinZ = Infinity;
  let mMaxZ = -Infinity;
  for (const b of boundPool) {
    mMinX = Math.min(mMinX, b.min[0]);
    mMaxX = Math.max(mMaxX, b.max[0]);
    mMinZ = Math.min(mMinZ, b.min[2]);
    mMaxZ = Math.max(mMaxZ, b.max[2]);
  }

  if (edgeSnapThreshold > 0 && others.length > 0) {
    const xEdges: number[] = [];
    const zEdges: number[] = [];
    for (const o of others) {
      if ((o.kind ?? 'building') === 'atrium_void') continue;
      xEdges.push(o.min[0], o.max[0]);
      zEdges.push(o.min[2], o.max[2]);
    }

    let bestSdx = Infinity;
    for (const ex of xEdges) {
      const sMin = ex - (mMinX + dx);
      if (Math.abs(sMin) <= edgeSnapThreshold && Math.abs(sMin) < Math.abs(bestSdx)) bestSdx = sMin;
      const sMax = ex - (mMaxX + dx);
      if (Math.abs(sMax) <= edgeSnapThreshold && Math.abs(sMax) < Math.abs(bestSdx)) bestSdx = sMax;
    }
    if (Number.isFinite(bestSdx)) dx += bestSdx;

    let bestSdz = Infinity;
    for (const ez of zEdges) {
      const sMin = ez - (mMinZ + dz);
      if (Math.abs(sMin) <= edgeSnapThreshold && Math.abs(sMin) < Math.abs(bestSdz)) bestSdz = sMin;
      const sMax = ez - (mMaxZ + dz);
      if (Math.abs(sMax) <= edgeSnapThreshold && Math.abs(sMax) < Math.abs(bestSdz)) bestSdz = sMax;
    }
    if (Number.isFinite(bestSdz)) dz += bestSdz;
  }

  const spanX = mMaxX - mMinX;
  const spanZ = mMaxZ - mMinZ;
  if (spanX <= 240) {
    dx = Math.max(-120 - mMinX, Math.min(120 - mMaxX, dx));
  }
  if (spanZ <= 240) {
    dz = Math.max(-120 - mMinZ, Math.min(120 - mMaxZ, dz));
  }

  dx = roundCoord(dx);
  dz = roundCoord(dz);

  for (const b of moving) {
    if (
      b.min[0] + dx < -120 ||
      b.max[0] + dx > 120 ||
      b.min[2] + dz < -120 ||
      b.max[2] + dz > 120
    ) {
      return { dx, dz, valid: false, reason: 'bounds' };
    }
  }

  for (const b of moving) {
    if ((b.kind ?? 'building') === 'atrium_void') continue;
    const shiftedMin: Vec3 = [roundCoord(b.min[0] + dx), b.min[1], roundCoord(b.min[2] + dz)];
    const shiftedMax: Vec3 = [roundCoord(b.max[0] + dx), b.max[1], roundCoord(b.max[2] + dz)];
    if (hasBoxOverlap3D(others, shiftedMin, shiftedMax, 0.02)) {
      return { dx, dz, valid: false, reason: 'overlap' };
    }
  }

  return { dx, dz, valid: true };
}
