type Vec3 = [number, number, number];

export type WalkthroughPresetId =
  | 'street_stroll'
  | 'orbit_hero'
  | 'mall_atrium_dive'
  | 'floor_cutaway_tour';

export type WalkthroughCurveType = 'centripetal' | 'catmullrom' | 'linear';

export interface WalkthroughWaypoint {
  id?: string;
  pos: Vec3;
  lookAt?: Vec3 | null;
  speedMps?: number;
  pauseSeconds?: number;
  fov?: number;
  sliceY?: number | null;
}

export interface WalkthroughRoute {
  name?: string;
  speedMps: number;
  eyeHeight: number;
  fov: number;
  closed: boolean;
  lookAheadMeters: number;
  curveType: WalkthroughCurveType;
  waypoints: WalkthroughWaypoint[];
}

export interface WalkthroughSample {
  timeSec: number;
  durationSec: number;
  progress: number;
  distanceMeters: number;
  totalLengthMeters: number;
  currentSpeedMps: number;
  segmentIndex: number;
  pos: Vec3;
  target: Vec3;
  fov: number;
  sliceY: number | null;
  hasSliceDirective: boolean;
  isPaused: boolean;
}

export interface CompiledWalkthrough {
  route: WalkthroughRoute;
  totalLengthMeters: number;
  durationSec: number;
  samplePoints: Vec3[];
  sampleAtTime: (timeSec: number) => WalkthroughSample;
}

export interface WalkthroughValidationResult {
  ok: boolean;
  route: WalkthroughRoute | null;
  errors: string[];
  warnings: string[];
}

export interface SceneBoundsLike {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

const STEPS_PER_SEGMENT = 48;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function smoothstep(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}

function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function evalCatmullRom(
  p0: Vec3,
  p1: Vec3,
  p2: Vec3,
  p3: Vec3,
  u: number,
  alpha: number
): Vec3 {
  const d12 = dist3(p1, p2);
  if (d12 < 1e-6) return [p1[0], p1[1], p1[2]];
  if (alpha <= 0) {
    // Standard uniform Catmull-Rom
    const t = clamp(u, 0, 1);
    const t2 = t * t;
    const t3 = t2 * t;
    return [
      0.5 *
        (2 * p1[0] +
          (-p0[0] + p2[0]) * t +
          (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
          (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
      0.5 *
        (2 * p1[1] +
          (-p0[1] + p2[1]) * t +
          (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
          (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
      0.5 *
        (2 * p1[2] +
          (-p0[2] + p2[2]) * t +
          (2 * p0[2] - 5 * p1[2] + 4 * p2[2] - p3[2]) * t2 +
          (-p0[2] + 3 * p1[2] - 3 * p2[2] + p3[2]) * t3),
    ];
  }

  // Barry-Goldman centripetal Catmull-Rom
  const t0 = 0;
  const t1 = t0 + Math.max(1e-4, Math.pow(dist3(p0, p1), alpha));
  const t2 = t1 + Math.max(1e-4, Math.pow(d12, alpha));
  const t3 = t2 + Math.max(1e-4, Math.pow(dist3(p2, p3), alpha));
  const t = t1 + clamp(u, 0, 1) * (t2 - t1);

  const mixKnot = (a: Vec3, b: Vec3, ta: number, tb: number): Vec3 => {
    const span = tb - ta;
    if (Math.abs(span) < 1e-6) return [a[0], a[1], a[2]];
    const w0 = (tb - t) / span;
    const w1 = (t - ta) / span;
    return [a[0] * w0 + b[0] * w1, a[1] * w0 + b[1] * w1, a[2] * w0 + b[2] * w1];
  };

  const a1 = mixKnot(p0, p1, t0, t1);
  const a2 = mixKnot(p1, p2, t1, t2);
  const a3 = mixKnot(p2, p3, t2, t3);
  const b1 = mixKnot(a1, a2, t0, t2);
  const b2 = mixKnot(a2, a3, t1, t3);
  return mixKnot(b1, b2, t1, t2);
}

function parseVec3(raw: unknown): Vec3 | null {
  if (!Array.isArray(raw) || raw.length !== 3) return null;
  const x = Number(raw[0]);
  const y = Number(raw[1]);
  const z = Number(raw[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return [round3(x), round3(y), round3(z)];
}

export function normalizeWalkthroughRoute(
  input: unknown,
  fallbackEyeHeight = 1.65
): WalkthroughValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!input || typeof input !== 'object') {
    return { ok: false, route: null, errors: ['Walkthrough route must be an object.'], warnings };
  }

  const obj = input as Record<string, unknown>;
  const rawWaypoints = Array.isArray(obj.waypoints)
    ? obj.waypoints
    : Array.isArray(obj.points)
      ? obj.points
      : null;

  if (!rawWaypoints || rawWaypoints.length < 2) {
    errors.push('Walkthrough route requires at least 2 waypoints.');
    return { ok: false, route: null, errors, warnings };
  }

  const rawSpeed = Number(obj.speedMps ?? obj.speed ?? 3.0);
  const speedMps = clamp(Number.isFinite(rawSpeed) ? rawSpeed : 3.0, 0.2, 40.0);
  if (Number.isFinite(rawSpeed) && (rawSpeed < 0.2 || rawSpeed > 40.0)) {
    warnings.push(`speedMps=${rawSpeed} clamped to [0.2, 40.0] m/s.`);
  }

  const rawEye = Number(obj.eyeHeight ?? obj.height ?? fallbackEyeHeight);
  const eyeHeight = clamp(Number.isFinite(rawEye) ? rawEye : fallbackEyeHeight, 0.5, 40.0);

  const rawFov = Number(obj.fov ?? 42);
  const fov = clamp(Number.isFinite(rawFov) ? rawFov : 42, 20, 90);

  const closed = Boolean(obj.closed);

  const rawLookAhead = Number(obj.lookAheadMeters ?? obj.lookAhead ?? 4.5);
  const lookAheadMeters = clamp(Number.isFinite(rawLookAhead) ? rawLookAhead : 4.5, 0.5, 25.0);

  const rawCurve = typeof obj.curveType === 'string' ? obj.curveType.toLowerCase() : 'centripetal';
  const curveType: WalkthroughCurveType =
    rawCurve === 'linear' || rawCurve === 'catmullrom' || rawCurve === 'centripetal'
      ? rawCurve
      : 'centripetal';

  const waypoints: WalkthroughWaypoint[] = [];
  for (let i = 0; i < rawWaypoints.length; i++) {
    const entry = rawWaypoints[i];
    if (Array.isArray(entry)) {
      const pos = parseVec3(entry);
      if (!pos) {
        errors.push(`Waypoint[${i}] tuple has invalid coordinates.`);
        continue;
      }
      waypoints.push({ id: `wp_${i + 1}`, pos });
      continue;
    }

    if (!entry || typeof entry !== 'object') {
      errors.push(`Waypoint[${i}] must be an object or [x, y, z] tuple.`);
      continue;
    }

    const wp = entry as Record<string, unknown>;
    const pos = parseVec3(wp.pos ?? wp.position);
    if (!pos) {
      errors.push(`Waypoint[${i}] is missing finite pos [x, y, z].`);
      continue;
    }

    const normWp: WalkthroughWaypoint = {
      id: typeof wp.id === 'string' && wp.id.trim() ? wp.id.trim() : `wp_${i + 1}`,
      pos,
    };

    if (wp.lookAt === null) {
      normWp.lookAt = null;
    } else if (wp.lookAt !== undefined) {
      const look = parseVec3(wp.lookAt);
      if (!look) {
        errors.push(`Waypoint[${i}] lookAt must be [x, y, z] or null.`);
        continue;
      }
      normWp.lookAt = look;
    }

    if (wp.speedMps !== undefined || wp.speed !== undefined) {
      const s = Number(wp.speedMps ?? wp.speed);
      if (!Number.isFinite(s)) {
        errors.push(`Waypoint[${i}] speedMps must be a finite number.`);
        continue;
      }
      normWp.speedMps = clamp(s, 0.2, 40.0);
    }

    if (wp.pauseSeconds !== undefined || wp.pause !== undefined) {
      const p = Number(wp.pauseSeconds ?? wp.pause);
      if (!Number.isFinite(p)) {
        errors.push(`Waypoint[${i}] pauseSeconds must be a finite number.`);
        continue;
      }
      normWp.pauseSeconds = clamp(p, 0, 30);
    }

    if (wp.fov !== undefined) {
      const f = Number(wp.fov);
      if (!Number.isFinite(f)) {
        errors.push(`Waypoint[${i}] fov must be a finite number.`);
        continue;
      }
      normWp.fov = clamp(f, 20, 90);
    }

    if (wp.sliceY === null) {
      normWp.sliceY = null;
    } else if (wp.sliceY !== undefined) {
      const sy = Number(wp.sliceY);
      if (!Number.isFinite(sy)) {
        errors.push(`Waypoint[${i}] sliceY must be a finite number or null.`);
        continue;
      }
      normWp.sliceY = round3(clamp(sy, 0.3, 80));
    }

    waypoints.push(normWp);
  }

  if (waypoints.length < 2) {
    errors.push('At least 2 valid waypoints are required after validation.');
  }

  if (errors.length > 0) {
    return { ok: false, route: null, errors, warnings };
  }

  return {
    ok: true,
    route: {
      ...(typeof obj.name === 'string' && obj.name.trim() ? { name: obj.name.trim() } : {}),
      speedMps,
      eyeHeight,
      fov,
      closed,
      lookAheadMeters,
      curveType,
      waypoints,
    },
    errors,
    warnings,
  };
}

interface TimelineNode {
  timeSec: number;
  distanceMeters: number;
  pos: Vec3;
  segmentIndex: number;
  speedMps: number;
  u: number;
  fov: number;
  lookAtA: Vec3 | null;
  lookAtB: Vec3 | null;
  sliceY: number | null;
  hasSliceDirective: boolean;
  isPaused: boolean;
}

export function compileWalkthroughRoute(route: WalkthroughRoute): CompiledWalkthrough {
  const n = route.waypoints.length;
  if (n < 2) {
    throw new Error('Cannot compile walkthrough route with fewer than 2 waypoints.');
  }

  const segCount = route.closed ? n : n - 1;
  const alpha = route.curveType === 'centripetal' ? 0.5 : route.curveType === 'catmullrom' ? 0 : -1;

  const getControlPoint = (idx: number): Vec3 => {
    if (route.closed) {
      return route.waypoints[((idx % n) + n) % n].pos;
    }
    if (idx < 0) {
      const p0 = route.waypoints[0].pos;
      const p1 = route.waypoints[1].pos;
      return [2 * p0[0] - p1[0], 2 * p0[1] - p1[1], 2 * p0[2] - p1[2]];
    }
    if (idx >= n) {
      const pn1 = route.waypoints[n - 1].pos;
      const pn2 = route.waypoints[n - 2].pos;
      return [2 * pn1[0] - pn2[0], 2 * pn1[1] - pn2[1], 2 * pn1[2] - pn2[2]];
    }
    return route.waypoints[idx].pos;
  };

  // Spatial arc-length polyline nodes
  const spatialNodes: { s: number; pos: Vec3 }[] = [];
  const timelines: TimelineNode[] = [];
  const samplePoints: Vec3[] = [];

  let totalS = 0;
  let totalT = 0;
  let activeSliceY: number | null = route.waypoints[0].sliceY ?? null;
  let hasSliceDirective = route.waypoints[0].sliceY !== undefined;

  const firstWp = route.waypoints[0];
  const firstPos: Vec3 = [firstWp.pos[0], firstWp.pos[1], firstWp.pos[2]];
  const firstSpeed = firstWp.speedMps ?? route.speedMps;
  const firstFov = firstWp.fov ?? route.fov;

  spatialNodes.push({ s: 0, pos: firstPos });
  samplePoints.push(firstPos);

  timelines.push({
    timeSec: 0,
    distanceMeters: 0,
    pos: firstPos,
    segmentIndex: 0,
    speedMps: (firstWp.pauseSeconds ?? 0) > 0 ? 0 : firstSpeed,
    u: 0,
    fov: firstFov,
    lookAtA: firstWp.lookAt ?? null,
    lookAtB: firstWp.lookAt ?? null,
    sliceY: activeSliceY,
    hasSliceDirective,
    isPaused: (firstWp.pauseSeconds ?? 0) > 0,
  });

  if ((firstWp.pauseSeconds ?? 0) > 0) {
    totalT += firstWp.pauseSeconds!;
    timelines.push({
      timeSec: totalT,
      distanceMeters: 0,
      pos: firstPos,
      segmentIndex: 0,
      speedMps: firstSpeed,
      u: 0,
      fov: firstFov,
      lookAtA: firstWp.lookAt ?? null,
      lookAtB: firstWp.lookAt ?? null,
      sliceY: activeSliceY,
      hasSliceDirective,
      isPaused: true,
    });
  }

  let prevPos = firstPos;

  for (let seg = 0; seg < segCount; seg++) {
    const nextIdx = route.closed ? (seg + 1) % n : seg + 1;
    const wpA = route.waypoints[seg];
    const wpB = route.waypoints[nextIdx];
    const p0 = getControlPoint(seg - 1);
    const p1 = getControlPoint(seg);
    const p2 = getControlPoint(seg + 1);
    const p3 = getControlPoint(seg + 2);

    const v0 = wpA.speedMps ?? route.speedMps;
    const v1 = wpB.speedMps ?? route.speedMps;
    const fov0 = wpA.fov ?? route.fov;
    const fov1 = wpB.fov ?? route.fov;

    for (let k = 1; k <= STEPS_PER_SEGMENT; k++) {
      const u = k / STEPS_PER_SEGMENT;
      const pos: Vec3 =
        alpha < 0 ? lerp3(p1, p2, u) : evalCatmullRom(p0, p1, p2, p3, u, alpha);
      const ds = dist3(prevPos, pos);
      const uMid = (k - 0.5) / STEPS_PER_SEGMENT;
      const vLocal = Math.max(0.05, v0 + (v1 - v0) * smoothstep(uMid));
      const dt = ds / vLocal;

      totalS += ds;
      totalT += dt;
      prevPos = pos;

      spatialNodes.push({ s: totalS, pos });
      if (k % 3 === 0 || k === STEPS_PER_SEGMENT) {
        samplePoints.push(pos);
      }

      const isEndOfSeg = k === STEPS_PER_SEGMENT;
      if (isEndOfSeg && wpB.sliceY !== undefined) {
        activeSliceY = wpB.sliceY;
        hasSliceDirective = true;
      }

      timelines.push({
        timeSec: totalT,
        distanceMeters: totalS,
        pos,
        segmentIndex: seg,
        speedMps: v0 + (v1 - v0) * smoothstep(u),
        u,
        fov: fov0 + (fov1 - fov0) * smoothstep(u),
        lookAtA: wpA.lookAt ?? null,
        lookAtB: wpB.lookAt ?? null,
        sliceY: activeSliceY,
        hasSliceDirective,
        isPaused: false,
      });
    }

    const pauseSec = wpB.pauseSeconds ?? 0;
    const shouldPauseAtEnd = (!route.closed || seg < segCount - 1) && pauseSec > 0;
    if (shouldPauseAtEnd) {
      totalT += pauseSec;
      timelines.push({
        timeSec: totalT,
        distanceMeters: totalS,
        pos: prevPos,
        segmentIndex: route.closed ? (seg + 1) % segCount : Math.min(seg + 1, segCount - 1),
        speedMps: 0,
        u: 0,
        fov: wpB.fov ?? route.fov,
        lookAtA: wpB.lookAt ?? null,
        lookAtB: wpB.lookAt ?? null,
        sliceY: activeSliceY,
        hasSliceDirective,
        isPaused: true,
      });
    }
  }

  const endTangent: Vec3 = (() => {
    if (spatialNodes.length < 2) return [0, 0, -1];
    const last = spatialNodes[spatialNodes.length - 1].pos;
    for (let i = spatialNodes.length - 2; i >= 0; i--) {
      const p = spatialNodes[i].pos;
      const d = dist3(p, last);
      if (d > 1e-4) {
        return [(last[0] - p[0]) / d, (last[1] - p[1]) / d, (last[2] - p[2]) / d];
      }
    }
    return [0, 0, -1];
  })();

  const sampleSpatialAtS = (sQuery: number): Vec3 => {
    if (totalS <= 1e-6) return firstPos;
    let s = sQuery;
    if (route.closed) {
      s = ((s % totalS) + totalS) % totalS;
    } else if (s > totalS) {
      const over = s - totalS;
      const endPos = spatialNodes[spatialNodes.length - 1].pos;
      return [
        endPos[0] + endTangent[0] * over,
        endPos[1] + endTangent[1] * over,
        endPos[2] + endTangent[2] * over,
      ];
    } else if (s <= 0) {
      return spatialNodes[0].pos;
    }

    let lo = 0;
    let hi = spatialNodes.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (spatialNodes[mid].s <= s) lo = mid;
      else hi = mid;
    }
    const a = spatialNodes[lo];
    const b = spatialNodes[hi];
    const span = b.s - a.s;
    if (span <= 1e-7) return a.pos;
    return lerp3(a.pos, b.pos, (s - a.s) / span);
  };

  const sampleAtTime = (rawTimeSec: number): WalkthroughSample => {
    const durationSec = Math.max(0.001, totalT);
    const timeSec = route.closed
      ? ((rawTimeSec % durationSec) + durationSec) % durationSec
      : clamp(rawTimeSec, 0, totalT);

    if (timelines.length === 1 || timeSec <= timelines[0].timeSec) {
      const n0 = timelines[0];
      const forward = sampleSpatialAtS(n0.distanceMeters + route.lookAheadMeters);
      return {
        timeSec,
        durationSec: totalT,
        progress: totalT > 0 ? timeSec / totalT : 1,
        distanceMeters: n0.distanceMeters,
        totalLengthMeters: totalS,
        currentSpeedMps: n0.isPaused ? 0 : n0.speedMps,
        segmentIndex: n0.segmentIndex,
        pos: n0.pos,
        target: n0.lookAtA ?? forward,
        fov: n0.fov,
        sliceY: n0.sliceY,
        hasSliceDirective: n0.hasSliceDirective,
        isPaused: n0.isPaused,
      };
    }

    const lastNode = timelines[timelines.length - 1];
    if (timeSec >= lastNode.timeSec) {
      const forward = sampleSpatialAtS(lastNode.distanceMeters + route.lookAheadMeters);
      return {
        timeSec,
        durationSec: totalT,
        progress: 1,
        distanceMeters: lastNode.distanceMeters,
        totalLengthMeters: totalS,
        currentSpeedMps: 0,
        segmentIndex: lastNode.segmentIndex,
        pos: lastNode.pos,
        target: lastNode.lookAtB ?? lastNode.lookAtA ?? forward,
        fov: lastNode.fov,
        sliceY: lastNode.sliceY,
        hasSliceDirective: lastNode.hasSliceDirective,
        isPaused: lastNode.isPaused,
      };
    }

    let lo = 0;
    let hi = timelines.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (timelines[mid].timeSec <= timeSec) lo = mid;
      else hi = mid;
    }

    const a = timelines[lo];
    const b = timelines[hi];
    const span = b.timeSec - a.timeSec;
    const f = span > 1e-7 ? (timeSec - a.timeSec) / span : 0;

    if (b.isPaused && a.distanceMeters === b.distanceMeters) {
      const forward = sampleSpatialAtS(a.distanceMeters + route.lookAheadMeters);
      return {
        timeSec,
        durationSec: totalT,
        progress: totalT > 0 ? timeSec / totalT : 1,
        distanceMeters: a.distanceMeters,
        totalLengthMeters: totalS,
        currentSpeedMps: 0,
        segmentIndex: a.segmentIndex,
        pos: a.pos,
        target: b.lookAtA ?? a.lookAtA ?? forward,
        fov: a.fov + (b.fov - a.fov) * f,
        sliceY: b.sliceY,
        hasSliceDirective: b.hasSliceDirective,
        isPaused: true,
      };
    }

    const pos = lerp3(a.pos, b.pos, f);
    const sNow = a.distanceMeters + (b.distanceMeters - a.distanceMeters) * f;
    const forward = sampleSpatialAtS(sNow + route.lookAheadMeters);
    const targetA = b.lookAtA ?? forward;
    const targetB = b.lookAtB ?? forward;
    const uInterp = a.segmentIndex === b.segmentIndex ? a.u + (b.u - a.u) * f : b.u * f;
    const target = lerp3(targetA, targetB, smoothstep(uInterp));

    return {
      timeSec,
      durationSec: totalT,
      progress: totalT > 0 ? timeSec / totalT : 1,
      distanceMeters: sNow,
      totalLengthMeters: totalS,
      currentSpeedMps: a.speedMps + (b.speedMps - a.speedMps) * f,
      segmentIndex: b.segmentIndex,
      pos,
      target,
      fov: a.fov + (b.fov - a.fov) * f,
      sliceY: a.sliceY,
      hasSliceDirective: a.hasSliceDirective,
      isPaused: false,
    };
  };

  return {
    route,
    totalLengthMeters: round3(totalS),
    durationSec: round3(totalT),
    samplePoints,
    sampleAtTime,
  };
}

export function generatePresetWalkthrough(
  presetId: WalkthroughPresetId,
  bounds: SceneBoundsLike,
  overrides: {
    speedMps?: number;
    eyeHeight?: number;
    fov?: number;
    closed?: boolean;
  } = {}
): WalkthroughRoute {
  const cx = round3((bounds.minX + bounds.maxX) * 0.5);
  const cy = round3((bounds.minY + bounds.maxY) * 0.5);
  const cz = round3((bounds.minZ + bounds.maxZ) * 0.5);
  const spanX = Math.max(8, bounds.maxX - bounds.minX);
  const spanZ = Math.max(8, bounds.maxZ - bounds.minZ);
  const maxDim = Math.max(spanX, spanZ, bounds.maxY);
  const eyeH = clamp(overrides.eyeHeight ?? 1.65, 0.8, 30);

  if (presetId === 'orbit_hero') {
    const rx = Math.max(11, spanX * 0.68);
    const rz = Math.max(11, spanZ * 0.72);
    const alt = clamp(bounds.maxY * 0.78 + 3.5, 6.5, 24);
    const centerLook: Vec3 = [cx, clamp(cy * 0.68, 1.5, 8.0), cz];
    const waypoints: WalkthroughWaypoint[] = [
      { id: 'orbit_sw', pos: [round3(cx - rx * 0.78), round3(alt), round3(cz + rz * 0.72)], lookAt: centerLook },
      { id: 'orbit_s', pos: [cx, round3(alt * 0.92), round3(cz + rz)], lookAt: centerLook },
      { id: 'orbit_se', pos: [round3(cx + rx * 0.78), round3(alt), round3(cz + rz * 0.72)], lookAt: centerLook },
      { id: 'orbit_ne', pos: [round3(cx + rx * 0.85), round3(alt * 1.1), round3(cz - rz * 0.62)], lookAt: centerLook },
      { id: 'orbit_nw', pos: [round3(cx - rx * 0.85), round3(alt * 1.1), round3(cz - rz * 0.62)], lookAt: centerLook },
    ];
    return {
      name: 'Orbit Hero',
      speedMps: clamp(overrides.speedMps ?? Math.max(4.5, maxDim * 0.18), 0.5, 40),
      eyeHeight: eyeH,
      fov: overrides.fov ?? 36,
      closed: overrides.closed ?? true,
      lookAheadMeters: 5.0,
      curveType: 'centripetal',
      waypoints,
    };
  }

  if (presetId === 'mall_atrium_dive') {
    const startZ = round3(bounds.maxZ + 6.5);
    const doorZ = round3(bounds.maxZ * 0.55 + cz * 0.45);
    const diveSlice = bounds.maxY > 5.0 ? 7.2 : null;
    const baseSpeed = overrides.speedMps ?? 3.6;
    const waypoints: WalkthroughWaypoint[] = [
      {
        id: 'plaza_approach',
        pos: [round3(cx - spanX * 0.25), round3(eyeH + 2.2), startZ],
        lookAt: [cx, 2.8, cz],
        speedMps: clamp(baseSpeed * 1.35, 1.2, 25),
        sliceY: null,
        fov: overrides.fov ?? 40,
      },
      {
        id: 'threshold_entry',
        pos: [cx, eyeH, doorZ],
        lookAt: [cx, 2.2, round3(cz - 3.5)],
        speedMps: clamp(baseSpeed * 0.75, 0.8, 12),
        fov: 46,
      },
      {
        id: 'atrium_center',
        pos: [cx, eyeH, round3(cz + 1.5)],
        lookAt: [round3(cx + 2.5), 4.6, round3(cz - 2.0)],
        speedMps: clamp(baseSpeed * 0.5, 0.5, 8),
        pauseSeconds: 0.7,
        sliceY: diveSlice,
        fov: 50,
      },
      {
        id: 'atrium_pan_east',
        pos: [round3(cx + spanX * 0.22), round3(eyeH + 4.8), round3(cz - 1.0)],
        lookAt: [round3(cx - spanX * 0.15), 2.5, cz],
        speedMps: clamp(baseSpeed * 0.7, 0.6, 12),
        fov: 44,
      },
    ];
    return {
      name: 'Mall Atrium Dive',
      speedMps: clamp(baseSpeed, 0.5, 40),
      eyeHeight: eyeH,
      fov: overrides.fov ?? 44,
      closed: overrides.closed ?? false,
      lookAheadMeters: 4.5,
      curveType: 'centripetal',
      waypoints,
    };
  }

  if (presetId === 'floor_cutaway_tour') {
    const r = Math.max(12, maxDim * 0.72);
    const camY = clamp(bounds.maxY * 0.85 + 8.0, 12, 30);
    const target: Vec3 = [cx, 2.4, cz];
    const baseSpeed = overrides.speedMps ?? 4.8;
    const waypoints: WalkthroughWaypoint[] = [
      {
        id: 'cut_full',
        pos: [round3(cx - r * 0.75), camY, round3(cz + r * 0.72)],
        lookAt: target,
        sliceY: null,
        pauseSeconds: 0.6,
      },
      ...(bounds.maxY > 10.2
        ? [
            {
              id: 'cut_3f',
              pos: [round3(cx - r * 0.25), round3(camY + 1.5), round3(cz + r * 0.88)] as Vec3,
              lookAt: target,
              sliceY: 10.6,
              pauseSeconds: 0.6,
            },
          ]
        : []),
      ...(bounds.maxY > 6.8
        ? [
            {
              id: 'cut_2f',
              pos: [round3(cx + r * 0.35), round3(camY + 1.2), round3(cz + r * 0.82)] as Vec3,
              lookAt: target,
              sliceY: 7.2,
              pauseSeconds: 0.7,
            },
          ]
        : []),
      {
        id: 'cut_1f',
        pos: [round3(cx + r * 0.78), round3(camY * 0.9), round3(cz + r * 0.62)],
        lookAt: target,
        sliceY: 3.8,
        pauseSeconds: 0.8,
      },
    ];
    return {
      name: 'Floor Cutaway Tour',
      speedMps: clamp(baseSpeed, 0.5, 40),
      eyeHeight: eyeH,
      fov: overrides.fov ?? 35,
      closed: overrides.closed ?? false,
      lookAheadMeters: 5.0,
      curveType: 'centripetal',
      waypoints,
    };
  }

  // Default: 'street_stroll'
  const strollZ = round3(bounds.maxZ + Math.min(5.5, Math.max(2.6, spanZ * 0.22)));
  const xStart = round3(bounds.minX - 2.0);
  const xMid = cx;
  const xEnd = round3(bounds.maxX + 2.5);
  const turnX = round3(bounds.maxX + Math.min(5.5, Math.max(3.2, spanX * 0.14)));
  const facadeZ = round3(bounds.maxZ - Math.min(3.5, spanZ * 0.2));
  const baseSpeed = overrides.speedMps ?? 2.8;

  const waypoints: WalkthroughWaypoint[] = [
    {
      id: 'street_west',
      pos: [xStart, eyeH, strollZ],
      lookAt: [round3(cx - spanX * 0.15), round3(eyeH + 0.9), facadeZ],
      speedMps: clamp(baseSpeed, 0.5, 25),
    },
    {
      id: 'street_center',
      pos: [xMid, eyeH, round3(strollZ + 0.6)],
      lookAt: [cx, round3(eyeH + 1.1), facadeZ],
      speedMps: clamp(baseSpeed * 0.85, 0.5, 20),
      pauseSeconds: 0.4,
    },
    {
      id: 'street_east',
      pos: [xEnd, eyeH, strollZ],
      lookAt: [round3(bounds.maxX - 1.0), round3(eyeH + 0.8), facadeZ],
      speedMps: clamp(baseSpeed, 0.5, 25),
    },
    {
      id: 'east_corner',
      pos: [turnX, round3(eyeH + 0.4), round3(cz + spanZ * 0.05)],
      lookAt: [cx, 3.2, cz],
      speedMps: clamp(baseSpeed * 0.95, 0.5, 25),
    },
  ];

  return {
    name: 'Street Stroll',
    speedMps: clamp(baseSpeed, 0.5, 40),
    eyeHeight: eyeH,
    fov: overrides.fov ?? 46,
    closed: overrides.closed ?? false,
    lookAheadMeters: 5.0,
    curveType: 'centripetal',
    waypoints,
  };
}
