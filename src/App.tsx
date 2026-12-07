import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three/webgpu';
import {
  CustomLookOverride,
  DragPreviewInfo,
  FaceDir,
  FrontDir,
  InteriorType,
  LightingKey,
  MassingBox,
  MassingFace,
  MassingState,
  PlacementConfig,
  PlacementHoverInfo,
  SplitAxis,
  StyleKey,
  ToolMode,
  Vec3,
  WalkthroughRoute,
  WalkthroughSample,
} from './core/types';
import {
  compileWalkthroughRoute,
  generatePresetWalkthrough,
  normalizeWalkthroughRoute,
} from './core/walkthrough';
import {
  applyDeclarativePatch,
  applyExtrude,
  applyInsetFace,
  applySplitFace,
  computeExposedFaces,
  computeStateBounds,
  createMassingFromBoxes,
  findAutoPlacementBox,
  isSolidMassingBox,
} from './core/massingEngine';
import {
  CameraAnglePreset,
  DeclarativeBoxInput,
  SceneLotSummary,
  SceneSnapshot,
  ValidationIssue,
  computePresetCamera,
  normalizeLightingKey,
  normalizeStyleKey,
  rotateFrontDirCW,
  sanitizeCustomLook,
  storyToSliceY,
  validateMassingBoxes,
} from './core/sceneSchema';
import { Locale, useI18n } from './i18n';
import { MassingViewport } from './viewports/MassingViewport';
import {
  CapturedFrameResult,
  GPUBackendKind,
  StudioLoadSnapshot,
  WebGPUStudioViewport,
} from './viewports/WebGPUStudioViewport';
import { CameraSyncManager } from './viewports/CameraSync';
import { SplitPane } from './components/SplitPane';
import { TopBar } from './components/TopBar';
import { MassingToolbar } from './components/MassingToolbar';
import { RightControls } from './components/RightControls';
import { LoadingOverlay } from './components/LoadingOverlay';
import { ContactCard } from './components/ContactCard';
import { PROJECT_CONFIG, createProjectDriver } from './project/index';
import { exportContentRootToGLB, GLBExportOptions } from './bridge/glbExporter';
import {
  FacadeBridgeClient,
  StudioCreateSceneRequest,
  StudioExportVideoOutput,
  StudioExportVideoRequest,
  StudioGLBOutput,
  StudioPatchBoxesRequest,
  StudioScreenshotOutput,
  StudioScreenshotRequest,
  StudioSetWalkthroughRequest,
  StudioWalkthroughStatus,
} from './bridge/bridgeClient';

interface HistoryState {
  past: MassingState[];
  present: MassingState;
  future: MassingState[];
}

function findPrimaryFaceId(state: MassingState): string | null {
  const faces = computeExposedFaces(state).filter((f) => !f.locked);
  const tops = faces.filter((f) => f.dir === '+y');
  if (tops.length > 0) {
    tops.sort((a, b) => b.plane - a.plane);
    return tops[0].id;
  }
  return faces[0]?.id ?? null;
}

function toDeclarativeBoxes(boxes: MassingBox[]): DeclarativeBoxInput[] {
  return boxes.map((b) => ({
    id: b.id,
    min: b.min,
    max: b.max,
    lotId: b.lotId,
    style: b.style,
    kind: b.kind,
    signText: b.signText,
    signSubtitle: b.signSubtitle,
    interiorType: b.interiorType,
    frontDir: b.frontDir,
  }));
}

function pickFocusFaceForBox(
  state: MassingState,
  boxId: string,
  preferredDir: FaceDir = '+y'
): string | null {
  const exposed = computeExposedFaces(state).filter((f) => !f.locked && f.boxId === boxId);
  const sameDir = exposed.find((f) => f.dir === preferredDir);
  if (sameDir) return sameDir.id;
  const top = exposed.find((f) => f.dir === '+y');
  return top?.id ?? exposed[0]?.id ?? findPrimaryFaceId(state);
}

function settleReactRender(): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const fallback = window.setTimeout(finish, 90);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        window.clearTimeout(fallback);
        finish();
      });
    });
  });
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode screenshot canvas as PNG.'));
    }, 'image/png');
  });
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality = 0.92): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode video frame canvas as JPEG.'));
      },
      'image/jpeg',
      quality
    );
  });
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function drawTileLabel(
  ctx: CanvasRenderingContext2D,
  label: string,
  x: number,
  y: number
): void {
  ctx.save();
  ctx.font = '600 13px "JetBrains Mono", ui-monospace, monospace';
  const padX = 10;
  const textW = ctx.measureText(label).width;
  const pillW = textW + padX * 2;
  const pillH = 24;
  ctx.fillStyle = 'rgba(17, 17, 17, 0.84)';
  ctx.beginPath();
  ctx.roundRect(x + 12, y + 12, pillW, pillH, 6);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x + 12 + padX, y + 12 + pillH * 0.5 + 0.5);
  ctx.restore();
}

declare global {
  interface Window {
    __vcStudio?: {
      isReady: () => boolean;
      setCamera: (
        pos: [number, number, number],
        target: [number, number, number],
        fov?: number
      ) => void;
      getCamera: () => {
        pos: [number, number, number];
        target: [number, number, number];
        fov: number;
      };
      selectPreset: (id: string) => void;
      selectPresetAsync: (id: string) => Promise<{ ok: boolean; state: SceneSnapshot }>;
      selectStyle: (id: StyleKey) => void;
      selectLighting: (id: LightingKey) => void;
      setPostFX: (enabled: boolean) => void;
      setCaptureMode: (enabled: boolean) => void;
      setToggleA: (enabled: boolean) => void;
      setToggleB: (enabled: boolean) => void;
      setSliceY: (opts: {
        sliceY?: number | null;
        story?: number | null;
        enabled?: boolean;
      }) => Promise<{ ok: boolean; sliceY: number | null; state: SceneSnapshot }>;
      selectFaceByDir: (
        dir: FaceDir,
        mode?: 'largest' | 'highest' | 'lowest' | 'smallest' | 'center-lower',
        index?: number
      ) => boolean;
      previewExtrude: (delta: number, isSetback?: boolean) => void;
      commitExtrude: (delta: number, isSetback?: boolean) => void;
      splitSelected: (axis?: SplitAxis, ratio?: number) => void;
      insetSelected: () => void;
      resetCamera: () => void;
      getPresets: () => string[];
      getBounds: () => {
        minX: number;
        maxX: number;
        minY: number;
        maxY: number;
        minZ: number;
        maxZ: number;
      };
      getState: () => SceneSnapshot;
      createScene: (payload: StudioCreateSceneRequest) => Promise<{
        ok: boolean;
        errors?: ValidationIssue[];
        warnings: ValidationIssue[];
        state: SceneSnapshot;
      }>;
      patchBoxes: (payload: StudioPatchBoxesRequest) => Promise<{
        ok: boolean;
        touchedIds?: string[];
        errors?: ValidationIssue[];
        warnings: ValidationIssue[];
        state: SceneSnapshot;
      }>;
      setStyleAndToggles: (opts: {
        style?: string;
        terrace?: boolean;
        awnings?: boolean;
        postFX?: boolean;
      }) => Promise<{ ok: boolean; error?: string; state: SceneSnapshot }>;
      setLighting: (opts: {
        mood?: string;
        lighting?: string;
        customLook?: CustomLookOverride;
        resetCustomLook?: boolean;
      }) => Promise<{ ok: boolean; error?: string; state: SceneSnapshot }>;
      setCameraPreset: (
        angle: CameraAnglePreset,
        distanceMultiplier?: number,
        fov?: number
      ) => { pos: [number, number, number]; target: [number, number, number]; fov: number };
      undo: (steps?: number) => Promise<{ ok: boolean; moved: number; state: SceneSnapshot }>;
      redo: (steps?: number) => Promise<{ ok: boolean; moved: number; state: SceneSnapshot }>;
      captureScreenshot: (opts?: StudioScreenshotRequest) => Promise<StudioScreenshotOutput>;
      exportGLB: (opts?: GLBExportOptions) => Promise<StudioGLBOutput>;
      setWalkthrough: (req?: StudioSetWalkthroughRequest) => Promise<StudioWalkthroughStatus>;
      exportVideo: (req?: StudioExportVideoRequest) => Promise<StudioExportVideoOutput>;
      setLocale?: (locale: Locale) => void;
    };
  }
}

const DEFAULT_BUILDING_DRAFT: PlacementConfig = {
  kind: 'building',
  width: 10,
  depth: 7,
  height: 10.6,
  style: 'style-a',
  interiorType: 'cafe',
  signText: '',
  frontDir: '+z',
};

const DEFAULT_ROAD_DRAFT: PlacementConfig = {
  kind: 'road',
  width: 20,
  depth: 8,
  height: 0.14,
  style: 'style-a',
  interiorType: 'cafe',
  signText: '',
};

export const App: React.FC = () => {
  const { setLocale, t, tDir, formatDragLabel } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const config = PROJECT_CONFIG;
  const initialMassing = useMemo(() => createMassingFromBoxes(config.presets[0].boxes), [config]);

  const [history, setHistory] = useState<HistoryState>(() => ({
    past: [],
    present: initialMassing,
    future: [],
  }));
  const [selectedFaceId, setSelectedFaceId] = useState<string | null>(() =>
    findPrimaryFaceId(initialMassing)
  );
  const [hoveredFace, setHoveredFace] = useState<MassingFace | null>(null);
  const [dragInfo, setDragInfo] = useState<DragPreviewInfo | null>(null);
  const [activePreset, setActivePreset] = useState<string | null>(config.presets[0].id);

  const [toolMode, setToolMode] = useState<ToolMode>('extrude');
  const [splitAxis, setSplitAxis] = useState<SplitAxis>('auto');
  const [floorSnap, setFloorSnap] = useState<boolean>(true);
  const [moveWholeLot, setMoveWholeLot] = useState<boolean>(true);
  const [transformError, setTransformError] = useState<string | null>(null);
  const [placementConfig, setPlacementConfig] = useState<PlacementConfig>(DEFAULT_BUILDING_DRAFT);
  const [placementHover, setPlacementHover] = useState<PlacementHoverInfo | null>(null);
  const [placementError, setPlacementError] = useState<string | null>(null);

  const [style, setStyle] = useState<StyleKey>('style-a');
  const [lighting, setLighting] = useState<LightingKey>(config.defaultLighting);
  const [customLook, setCustomLook] = useState<CustomLookOverride>({});
  const [toggleA, setToggleA] = useState<boolean>(config.toggleA.defaultValue);
  const [toggleB, setToggleB] = useState<boolean>(config.toggleB.defaultValue);
  const [postFX, setPostFX] = useState<boolean>(true);
  const [sliceY, setSliceY] = useState<number | null>(null);
  const [cameraSync, setCameraSync] = useState<boolean>(true);
  const [bridgeConnected, setBridgeConnected] = useState<boolean>(false);
  const [exportingGlb, setExportingGlb] = useState<boolean>(false);
  const [walkthroughOpen, setWalkthroughOpen] = useState<boolean>(false);
  const [walkthroughRoute, setWalkthroughRoute] = useState<WalkthroughRoute | null>(null);
  const [walkthroughPlaying, setWalkthroughPlaying] = useState<boolean>(false);
  const [walkthroughTime, setWalkthroughTime] = useState<number>(0);
  const [exportingVideo, setExportingVideo] = useState<boolean>(false);
  const [videoProgress, setVideoProgress] = useState<{
    frame: number;
    totalFrames: number;
    phase: 'frames' | 'encoding';
  } | null>(null);
  const [gpuBackend, setGpuBackend] = useState<GPUBackendKind | null>(null);
  const [massingReady, setMassingReady] = useState<boolean>(false);
  const [loadSnapshot, setLoadSnapshot] = useState<StudioLoadSnapshot>({
    gpuReady: false,
    gpuBackend: null,
    texturesLoaded: 0,
    texturesTotal: 1,
    hdrisLoaded: 0,
    hdrisTotal: 3,
    currentAsset: 'Initializing WebGPU…',
    warmedUp: false,
  });

  const [previewState, setPreviewState] = useState<MassingState | null>(null);

  const leftHostRef = useRef<HTMLDivElement | null>(null);
  const rightHostRef = useRef<HTMLDivElement | null>(null);
  const massingVpRef = useRef<MassingViewport | null>(null);
  const studioVpRef = useRef<WebGPUStudioViewport | null>(null);
  const syncRef = useRef<CameraSyncManager | null>(null);
  const bridgeClientRef = useRef<FacadeBridgeClient | null>(null);

  const historyRef = useRef<HistoryState>(history);
  historyRef.current = history;
  const stateRef = useRef<MassingState>(history.present);
  stateRef.current = history.present;
  const selectedFaceIdRef = useRef<string | null>(selectedFaceId);
  selectedFaceIdRef.current = selectedFaceId;
  const activePresetRef = useRef<string | null>(activePreset);
  activePresetRef.current = activePreset;
  const styleRef = useRef<StyleKey>(style);
  styleRef.current = style;
  const lightingRef = useRef<LightingKey>(lighting);
  lightingRef.current = lighting;
  const customLookRef = useRef<CustomLookOverride>(customLook);
  customLookRef.current = customLook;
  const toggleARef = useRef<boolean>(toggleA);
  toggleARef.current = toggleA;
  const toggleBRef = useRef<boolean>(toggleB);
  toggleBRef.current = toggleB;
  const postFXRef = useRef<boolean>(postFX);
  postFXRef.current = postFX;
  const sliceYRef = useRef<number | null>(sliceY);
  sliceYRef.current = sliceY;
  const cameraSyncRef = useRef<boolean>(cameraSync);
  cameraSyncRef.current = cameraSync;
  const moveWholeLotRef = useRef<boolean>(moveWholeLot);
  moveWholeLotRef.current = moveWholeLot;
  const toolModeRef = useRef<ToolMode>(toolMode);
  toolModeRef.current = toolMode;
  const placementConfigRef = useRef<PlacementConfig>(placementConfig);
  placementConfigRef.current = placementConfig;
  const buildingDraftRef = useRef<PlacementConfig>(DEFAULT_BUILDING_DRAFT);
  const roadDraftRef = useRef<PlacementConfig>(DEFAULT_ROAD_DRAFT);
  const buildingStyleTouchedRef = useRef<boolean>(false);
  const gpuBackendRef = useRef<GPUBackendKind | null>(gpuBackend);
  gpuBackendRef.current = gpuBackend;
  const massingReadyRef = useRef<boolean>(massingReady);
  massingReadyRef.current = massingReady;
  const walkthroughRouteRef = useRef<WalkthroughRoute | null>(walkthroughRoute);
  walkthroughRouteRef.current = walkthroughRoute;
  const walkthroughPlayingRef = useRef<boolean>(walkthroughPlaying);
  walkthroughPlayingRef.current = walkthroughPlaying;
  const walkthroughTimeRef = useRef<number>(walkthroughTime);
  walkthroughTimeRef.current = walkthroughTime;
  const exportingVideoRef = useRef<boolean>(exportingVideo);
  exportingVideoRef.current = exportingVideo;
  const walkthroughSeekLockedRef = useRef<boolean>(false);

  const compiledWalkthrough = useMemo(() => {
    if (!walkthroughRoute || walkthroughRoute.waypoints.length < 2) return null;
    try {
      return compileWalkthroughRoute(walkthroughRoute);
    } catch {
      return null;
    }
  }, [walkthroughRoute]);
  const compiledWalkthroughRef = useRef(compiledWalkthrough);
  compiledWalkthroughRef.current = compiledWalkthrough;

  const commitState = useCallback(
    (next: MassingState, nextFocusFaceId: string | null, presetId: string | null = null) => {
      const cur = historyRef.current;
      const nextHistory: HistoryState = {
        past: [...cur.past.slice(-49), cur.present],
        present: next,
        future: [],
      };
      historyRef.current = nextHistory;
      stateRef.current = next;
      activePresetRef.current = presetId;
      setHistory(nextHistory);
      setActivePreset(presetId);
      setSelectedFaceId(nextFocusFaceId);
    },
    []
  );

  const handleCommitExtrude = useCallback(
    (face: MassingFace, distance: number, insetMargin: number) => {
      const res = applyExtrude(stateRef.current, face, distance, insetMargin, config.scale);
      if (res.state !== stateRef.current) {
        commitState(res.state, res.newFaceId, null);
      }
    },
    [commitState, config.scale]
  );

  const handleCommitSplit = useCallback(
    (face: MassingFace, axis: SplitAxis, ratio: number) => {
      const res = applySplitFace(stateRef.current, face, axis, ratio, config.scale);
      if (res.state !== stateRef.current) {
        commitState(res.state, res.newFaceId, null);
      }
    },
    [commitState, config.scale]
  );

  const handleCommitInset = useCallback(
    (face: MassingFace, margin: number) => {
      const res = applyInsetFace(stateRef.current, face, margin, config.scale);
      if (res.state !== stateRef.current) {
        commitState(res.state, res.newFaceId, null);
        setToolMode('extrude');
      }
    },
    [commitState, config.scale]
  );

  const handleAddWaypoint = useCallback((pt: [number, number, number]) => {
    const prev = walkthroughRouteRef.current;
    const nextRoute: WalkthroughRoute = prev
      ? {
          ...prev,
          waypoints: [...prev.waypoints, { id: `wp_${prev.waypoints.length + 1}`, pos: pt }],
        }
      : {
          name: 'Custom Path',
          speedMps: 3.0,
          eyeHeight: 1.65,
          fov: 45,
          closed: false,
          lookAheadMeters: 4.5,
          curveType: 'centripetal',
          waypoints: [{ id: 'wp_1', pos: pt }],
        };
    walkthroughRouteRef.current = nextRoute;
    setWalkthroughRoute(nextRoute);
    setWalkthroughOpen(true);
  }, []);

  const handleToolChange = useCallback((next: ToolMode) => {
    const curMode = toolModeRef.current;
    if (curMode === 'place_building') {
      buildingDraftRef.current = placementConfigRef.current;
    } else if (curMode === 'place_road') {
      roadDraftRef.current = placementConfigRef.current;
    }

    if (next === 'place_building') {
      const draft: PlacementConfig = {
        ...buildingDraftRef.current,
        style: buildingStyleTouchedRef.current ? buildingDraftRef.current.style : styleRef.current,
      };
      buildingDraftRef.current = draft;
      placementConfigRef.current = draft;
      setPlacementConfig(draft);
    } else if (next === 'place_road') {
      const draft = { ...roadDraftRef.current };
      placementConfigRef.current = draft;
      setPlacementConfig(draft);
    } else {
      setPlacementHover(null);
    }

    setPlacementError(null);
    toolModeRef.current = next;
    setToolMode(next);
  }, []);

  const handlePlacementConfigChange = useCallback((patch: Partial<PlacementConfig>) => {
    if (patch.style !== undefined) {
      buildingStyleTouchedRef.current = true;
    }
    const prev = placementConfigRef.current;
    const next: PlacementConfig = { ...prev, ...patch };
    if (toolModeRef.current === 'place_road' || next.kind === 'road' || next.kind === 'plaza') {
      roadDraftRef.current = next;
    } else {
      buildingDraftRef.current = next;
    }
    placementConfigRef.current = next;
    setPlacementConfig(next);
    setPlacementError(null);
  }, []);

  const handleRotatePlacement = useCallback(() => {
    const prev = placementConfigRef.current;
    const next: PlacementConfig = {
      ...prev,
      width: prev.depth,
      depth: prev.width,
      ...(prev.kind === 'building'
        ? { frontDir: rotateFrontDirCW(prev.frontDir, 1) }
        : {}),
    };
    if (toolModeRef.current === 'place_road' || next.kind === 'road' || next.kind === 'plaza') {
      roadDraftRef.current = next;
    } else {
      buildingDraftRef.current = next;
    }
    placementConfigRef.current = next;
    setPlacementConfig(next);
    setPlacementError(null);
  }, []);

  const handlePlaceBoxAt = useCallback(
    (bounds: { min: Vec3; max: Vec3 }) => {
      const cfg = placementConfigRef.current;
      const curState = stateRef.current;
      const existingIds = new Set(curState.boxes.map((b) => b.id));
      const existingLots = new Set(curState.boxes.map((b) => b.lotId).filter(Boolean));
      const prefix = cfg.kind === 'road' ? 'road' : cfg.kind === 'plaza' ? 'plaza' : 'bldg';
      let n = 1;
      while (existingIds.has(`${prefix}_${n}`) || existingLots.has(`lot-${prefix}-${n}`)) {
        n++;
      }
      const newId = `${prefix}_${n}`;
      const newLotId = `lot-${prefix}-${n}`;
      const trimmedSign = cfg.signText.trim().slice(0, 48);

      const newBox: DeclarativeBoxInput = {
        id: newId,
        min: bounds.min,
        max: bounds.max,
        lotId: newLotId,
        kind: cfg.kind,
        ...(cfg.kind === 'building'
          ? {
              style: cfg.style,
              interiorType: cfg.interiorType,
              ...(cfg.frontDir && cfg.frontDir !== '+z' ? { frontDir: cfg.frontDir } : {}),
              ...(trimmedSign ? { signText: trimmedSign } : {}),
            }
          : cfg.kind === 'plaza'
            ? { style: styleRef.current }
            : {}),
      };

      const patched = applyDeclarativePatch(curState, { upsert: [newBox] });
      if (patched.errors.length > 0) {
        setPlacementError(patched.errors[0]);
        return;
      }

      const validation = validateMassingBoxes(toDeclarativeBoxes(patched.state.boxes));
      if (!validation.valid) {
        setPlacementError(validation.errors[0]?.message ?? 'Invalid placement');
        return;
      }

      setPlacementError(null);
      setTransformError(null);
      const exposed = computeExposedFaces(patched.state);
      const newTopFace = exposed.find((f) => f.boxId === newId && f.dir === '+y' && !f.locked);
      commitState(patched.state, newTopFace?.id ?? findPrimaryFaceId(patched.state), null);
    },
    [commitState]
  );

  const handleMoveBoxes = useCallback(
    (boxIds: string[], delta: Vec3) => {
      if (boxIds.length === 0) return;
      const curState = stateRef.current;
      const patched = applyDeclarativePatch(curState, {
        translate: boxIds.map((id) => ({ id, delta })),
      });
      if (patched.errors.length > 0) {
        setTransformError(patched.errors[0]);
        return;
      }
      const validation = validateMassingBoxes(toDeclarativeBoxes(patched.state.boxes));
      if (!validation.valid) {
        const firstErr = validation.errors[0];
        setTransformError(
          firstErr?.code === 'OVERLAP'
            ? tRef.current('cad.transformOverlap')
            : firstErr?.code === 'OUT_OF_GRID_BOUNDS'
              ? tRef.current('cad.transformBounds')
              : firstErr?.message ?? 'Invalid move'
        );
        return;
      }
      setTransformError(null);
      const curFace = computeExposedFaces(curState).find((f) => f.id === selectedFaceIdRef.current);
      const anchorBoxId = boxIds.includes(curFace?.boxId ?? '') ? curFace!.boxId : boxIds[0];
      commitState(
        patched.state,
        pickFocusFaceForBox(patched.state, anchorBoxId, curFace?.dir ?? '+y'),
        null
      );
    },
    [commitState]
  );

  const handleAutoPlace = useCallback(() => {
    const cfg = placementConfigRef.current;
    const found = findAutoPlacementBox(
      stateRef.current,
      cfg.width,
      cfg.depth,
      cfg.height,
      cfg.kind
    );
    if (!found) {
      setPlacementError(tRef.current('place.noSpaceWarn'));
      return;
    }
    handlePlaceBoxAt(found);
  }, [handlePlaceBoxAt]);

  useEffect(() => {
    if (!leftHostRef.current || !rightHostRef.current) return;
    setMassingReady(false);

    const massingVp = new MassingViewport(leftHostRef.current, config.scale, {
      onReady: () => setMassingReady(true),
      onSelectFace: (face) => {
        setSelectedFaceId(face ? face.id : null);
        setTransformError(null);
      },
      onHoverFace: (face) => setHoveredFace(face),
      onPreviewState: (preview) => setPreviewState(preview),
      onDragInfo: (info) => setDragInfo(info),
      onCommitExtrude: handleCommitExtrude,
      onCommitSplit: handleCommitSplit,
      onCommitInset: handleCommitInset,
      onAddWaypoint: handleAddWaypoint,
      onPlaceBox: handlePlaceBoxAt,
      onPlacementHover: setPlacementHover,
      onMoveBoxes: handleMoveBoxes,
    });

    const studioVp = new WebGPUStudioViewport(
      rightHostRef.current,
      config,
      createProjectDriver,
      {
        onBackendReady: (b) => setGpuBackend(b),
        onLoadSnapshot: (s) => setLoadSnapshot(s),
      }
    );

    const sync = new CameraSyncManager(massingVp, studioVp, true);
    massingVpRef.current = massingVp;
    studioVpRef.current = studioVp;
    syncRef.current = sync;

    massingVp.setMassingState(stateRef.current, selectedFaceIdRef.current);
    massingVp.setPlacementConfig(placementConfigRef.current);
    massingVp.setMoveWholeLot(moveWholeLotRef.current);
    massingVp.setSliceY(sliceYRef.current);
    studioVp.setCustomLook(customLookRef.current, false);
    studioVp.applyLighting(lightingRef.current);
    studioVp.setPostFXEnabled(postFXRef.current);
    studioVp.updateContent(
      stateRef.current,
      styleRef.current,
      toggleARef.current,
      toggleBRef.current,
      sliceYRef.current
    );
    sync.setEnabled(cameraSyncRef.current);

    return () => {
      sync.dispose();
      massingVp.dispose();
      studioVp.dispose();
      syncRef.current = null;
      massingVpRef.current = null;
      studioVpRef.current = null;
    };
  }, [
    config,
    handleAddWaypoint,
    handleCommitExtrude,
    handleCommitInset,
    handleCommitSplit,
    handleMoveBoxes,
    handlePlaceBoxAt,
  ]);

  useEffect(() => {
    const vp = massingVpRef.current;
    if (!vp) return;
    vp.setWalkthroughEyeHeight(walkthroughRoute?.eyeHeight ?? 1.65);
    if (walkthroughRoute) {
      vp.setWalkthroughPath(
        walkthroughRoute.waypoints.map((w) => w.pos),
        compiledWalkthrough ? compiledWalkthrough.samplePoints : []
      );
    } else {
      vp.setWalkthroughPath([], []);
      vp.setWalkthroughCameraMarker(null, null);
    }
  }, [walkthroughRoute, compiledWalkthrough, massingReady]);

  const applyWalkthroughSample = useCallback((sample: WalkthroughSample) => {
    studioVpRef.current?.setWalkthroughPose(sample.pos, sample.target, sample.fov);
    massingVpRef.current?.setWalkthroughCameraMarker(sample.pos, sample.target);
    if (sample.hasSliceDirective && sample.sliceY !== sliceYRef.current) {
      sliceYRef.current = sample.sliceY;
      setSliceY(sample.sliceY);
    }
  }, []);

  useEffect(() => {
    if (!walkthroughPlaying || !compiledWalkthrough || exportingVideo) return;
    const studioVp = studioVpRef.current;
    if (!studioVp) return;

    syncRef.current?.setEnabled(false);
    studioVp.setWalkthroughControlLock(true);

    let rafId = 0;
    let lastTs = performance.now();
    let lastUiSync = 0;

    const step = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;
      const compiled = compiledWalkthroughRef.current;
      if (!compiled) {
        walkthroughPlayingRef.current = false;
        setWalkthroughPlaying(false);
        return;
      }

      let nextT = walkthroughTimeRef.current + dt;
      const dur = Math.max(0.001, compiled.durationSec);
      if (nextT >= dur) {
        if (compiled.route.closed) {
          nextT = nextT % dur;
        } else {
          nextT = dur;
          const s = compiled.sampleAtTime(nextT);
          applyWalkthroughSample(s);
          walkthroughTimeRef.current = nextT;
          setWalkthroughTime(nextT);
          walkthroughSeekLockedRef.current = true;
          walkthroughPlayingRef.current = false;
          setWalkthroughPlaying(false);
          return;
        }
      }

      const s = compiled.sampleAtTime(nextT);
      applyWalkthroughSample(s);
      walkthroughTimeRef.current = nextT;
      if (now - lastUiSync >= 66) {
        lastUiSync = now;
        setWalkthroughTime(nextT);
      }
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(rafId);
      if (!exportingVideoRef.current && !walkthroughSeekLockedRef.current) {
        studioVp.setWalkthroughControlLock(false);
        syncRef.current?.setEnabled(cameraSyncRef.current);
      }
    };
  }, [walkthroughPlaying, compiledWalkthrough, exportingVideo, applyWalkthroughSample]);

  useEffect(() => {
    massingVpRef.current?.setMassingState(history.present, selectedFaceId);
  }, [history.present, selectedFaceId]);

  useEffect(() => {
    massingVpRef.current?.setToolMode(toolMode);
  }, [toolMode]);
  useEffect(() => {
    massingVpRef.current?.setPlacementConfig(placementConfig);
  }, [placementConfig]);
  useEffect(() => {
    massingVpRef.current?.setMoveWholeLot(moveWholeLot);
  }, [moveWholeLot]);
  useEffect(() => {
    massingVpRef.current?.setSplitAxis(splitAxis);
  }, [splitAxis]);
  useEffect(() => {
    massingVpRef.current?.setFloorSnap(floorSnap);
  }, [floorSnap]);
  useEffect(() => {
    massingVpRef.current?.setSliceY(sliceY);
  }, [sliceY]);

  const activeState = previewState ?? history.present;
  useEffect(() => {
    studioVpRef.current?.updateContent(activeState, style, toggleA, toggleB, sliceY);
  }, [activeState, style, toggleA, toggleB, sliceY]);

  useEffect(() => {
    studioVpRef.current?.applyLighting(lighting);
  }, [lighting]);
  useEffect(() => {
    studioVpRef.current?.setPostFXEnabled(postFX);
  }, [postFX]);
  useEffect(() => {
    syncRef.current?.setEnabled(cameraSync);
  }, [cameraSync]);

  const exposedFaces = useMemo(() => computeExposedFaces(history.present), [history.present]);
  const selectedFace = useMemo(
    () => exposedFaces.find((f) => f.id === selectedFaceId && !f.locked) ?? null,
    [exposedFaces, selectedFaceId]
  );
  const selectedBox = useMemo(
    () => (selectedFace ? history.present.boxes.find((b) => b.id === selectedFace.boxId) ?? null : null),
    [history.present.boxes, selectedFace]
  );
  const selectedLotBoxCount = useMemo(() => {
    if (!selectedBox?.lotId) return 1;
    return history.present.boxes.filter((b) => b.lotId === selectedBox.lotId).length;
  }, [history.present.boxes, selectedBox]);

  const handleDeleteSelectedBox = useCallback(() => {
    const curState = stateRef.current;
    if (curState.boxes.length <= 1) return;
    const faceId = selectedFaceIdRef.current;
    if (!faceId) return;
    const face = computeExposedFaces(curState).find((f) => f.id === faceId && !f.locked);
    if (!face) return;

    const patched = applyDeclarativePatch(curState, { remove: [face.boxId] });
    if (patched.errors.length > 0 || patched.state.boxes.length === 0) return;

    const validation = validateMassingBoxes(toDeclarativeBoxes(patched.state.boxes));
    if (!validation.valid) return;

    setTransformError(null);
    commitState(patched.state, findPrimaryFaceId(patched.state), null);
  }, [commitState]);

  const handleNudgeSelected = useCallback(
    (dx: number, dz: number) => {
      const curState = stateRef.current;
      const face = computeExposedFaces(curState).find(
        (f) => f.id === selectedFaceIdRef.current && !f.locked
      );
      if (!face) return;
      const box = curState.boxes.find((b) => b.id === face.boxId);
      if (!box) return;
      const targetIds =
        moveWholeLotRef.current && box.lotId
          ? curState.boxes.filter((b) => b.lotId === box.lotId).map((b) => b.id)
          : [box.id];
      handleMoveBoxes(targetIds, [dx, 0, dz]);
    },
    [handleMoveBoxes]
  );

  const handleRotateSelected = useCallback(
    (degrees: 90 | 180 | 270 | -90) => {
      const curState = stateRef.current;
      const face = computeExposedFaces(curState).find(
        (f) => f.id === selectedFaceIdRef.current && !f.locked
      );
      if (!face) return;
      const box = curState.boxes.find((b) => b.id === face.boxId);
      if (!box) return;

      const op =
        moveWholeLotRef.current && box.lotId
          ? { lotId: box.lotId, degrees }
          : { id: box.id, degrees };
      const patched = applyDeclarativePatch(curState, { rotate: [op] });
      if (patched.errors.length > 0) {
        setTransformError(patched.errors[0]);
        return;
      }

      const validation = validateMassingBoxes(toDeclarativeBoxes(patched.state.boxes));
      if (!validation.valid) {
        const firstErr = validation.errors[0];
        setTransformError(
          firstErr?.code === 'OVERLAP'
            ? tRef.current('cad.transformOverlap')
            : firstErr?.code === 'OUT_OF_GRID_BOUNDS'
              ? tRef.current('cad.transformBounds')
              : firstErr?.message ?? 'Invalid rotation'
        );
        return;
      }

      setTransformError(null);
      commitState(
        patched.state,
        pickFocusFaceForBox(patched.state, box.id, face.dir),
        null
      );
    },
    [commitState]
  );

  const handleUpdateSelectedMeta = useCallback(
    (patch: {
      style?: string | null;
      interiorType?: InteriorType | null;
      frontDir?: FrontDir | null;
      signText?: string | null;
    }) => {
      const curState = stateRef.current;
      const face = computeExposedFaces(curState).find(
        (f) => f.id === selectedFaceIdRef.current && !f.locked
      );
      if (!face) return;
      const box = curState.boxes.find((b) => b.id === face.boxId);
      if (!box) return;

      const op =
        moveWholeLotRef.current && box.lotId
          ? { lotId: box.lotId, ...patch }
          : { id: box.id, ...patch };
      const patched = applyDeclarativePatch(curState, { updateMeta: [op] });
      if (patched.errors.length > 0) {
        setTransformError(patched.errors[0]);
        return;
      }

      const validation = validateMassingBoxes(toDeclarativeBoxes(patched.state.boxes));
      if (!validation.valid) {
        setTransformError(validation.errors[0]?.message ?? 'Invalid property update');
        return;
      }

      setTransformError(null);
      commitState(
        patched.state,
        pickFocusFaceForBox(patched.state, box.id, face.dir),
        null
      );
    },
    [commitState]
  );

  const metrics = useMemo(() => {
    const activeFaces = previewState ? computeExposedFaces(previewState) : exposedFaces;
    return config.computeMetrics(activeState, activeFaces.filter((f) => !f.locked).length);
  }, [activeState, exposedFaces, previewState, config]);

  const frameStateCamera = useCallback(
    (state: MassingState) => {
      const b = computeStateBounds(state);
      const { pos, target } = computePresetCamera(
        b,
        'hero',
        config.scale.defaultCamPos,
        config.scale.defaultCamTarget,
        1.0
      );
      syncRef.current?.resetBoth(new THREE.Vector3(...target), new THREE.Vector3(...pos));
    },
    [config.scale]
  );

  const handleSelectPreset = useCallback(
    (presetId: string) => {
      walkthroughSeekLockedRef.current = false;
      walkthroughPlayingRef.current = false;
      setWalkthroughPlaying(false);
      walkthroughTimeRef.current = 0;
      setWalkthroughTime(0);
      walkthroughRouteRef.current = null;
      setWalkthroughRoute(null);
      studioVpRef.current?.setWalkthroughControlLock(false);
      syncRef.current?.setEnabled(cameraSyncRef.current);

      const found = config.presets.find((p) => p.id === presetId) ?? config.presets[0];
      const next = createMassingFromBoxes(found.boxes);
      const nextSlice = found.defaultSliceY ?? null;
      sliceYRef.current = nextSlice;
      setSliceY(nextSlice);
      commitState(next, findPrimaryFaceId(next), found.id);
      if (found.defaultStyle) {
        styleRef.current = found.defaultStyle;
        setStyle(found.defaultStyle);
      }
      setPlacementHover(null);
      setPlacementError(null);
      setTransformError(null);
      toolModeRef.current = 'extrude';
      setToolMode('extrude');
      frameStateCamera(next);
    },
    [commitState, config.presets, frameStateCamera]
  );

  const handleResetCamera = useCallback(() => {
    walkthroughSeekLockedRef.current = false;
    walkthroughPlayingRef.current = false;
    setWalkthroughPlaying(false);
    studioVpRef.current?.setWalkthroughControlLock(false);
    syncRef.current?.setEnabled(cameraSyncRef.current);
    massingVpRef.current?.setWalkthroughCameraMarker(null, null);
    frameStateCamera(stateRef.current);
  }, [frameStateCamera]);

  const stepUndo = useCallback((steps = 1): number => {
    const cur = historyRef.current;
    const count = Math.min(Math.max(1, Math.round(steps)), cur.past.length);
    if (count === 0) return 0;
    const targetIdx = cur.past.length - count;
    const prev = cur.past[targetIdx];
    const undone = cur.past.slice(targetIdx + 1);
    const nextHistory: HistoryState = {
      past: cur.past.slice(0, targetIdx),
      present: prev,
      future: [...undone, cur.present, ...cur.future],
    };
    historyRef.current = nextHistory;
    stateRef.current = prev;
    activePresetRef.current = null;
    setHistory(nextHistory);
    setSelectedFaceId(findPrimaryFaceId(prev));
    setActivePreset(null);
    return count;
  }, []);

  const stepRedo = useCallback((steps = 1): number => {
    const cur = historyRef.current;
    const count = Math.min(Math.max(1, Math.round(steps)), cur.future.length);
    if (count === 0) return 0;
    const next = cur.future[count - 1];
    const movedPast = cur.future.slice(0, count - 1);
    const nextHistory: HistoryState = {
      past: [...cur.past, cur.present, ...movedPast].slice(-50),
      present: next,
      future: cur.future.slice(count),
    };
    historyRef.current = nextHistory;
    stateRef.current = next;
    activePresetRef.current = null;
    setHistory(nextHistory);
    setSelectedFaceId(findPrimaryFaceId(next));
    setActivePreset(null);
    return count;
  }, []);

  const handleUndo = useCallback(() => {
    stepUndo(1);
  }, [stepUndo]);

  const handleRedo = useCallback(() => {
    stepRedo(1);
  }, [stepRedo]);

  const buildStateSnapshot = useCallback((): SceneSnapshot => {
    const st = stateRef.current;
    const hist = historyRef.current;
    const curStyle = styleRef.current;
    const curLighting = lightingRef.current;
    const vp = studioVpRef.current;
    const bounds = computeStateBounds(st);
    const faces = computeExposedFaces(st);
    const liveMetrics = config.computeMetrics(st, faces.filter((f) => !f.locked).length);
    const styleOpt = config.styles.find((s) => s.id === curStyle);
    const lightOpt = config.lightingOptions.find((l) => l.id === curLighting);
    const camPos = vp ? vp.camera.position : new THREE.Vector3(...config.scale.defaultCamPos);
    const camTarget = vp ? vp.controls.target : new THREE.Vector3(...config.scale.defaultCamTarget);

    const lotBuckets = new Map<string, SceneLotSummary>();
    for (const b of st.boxes) {
      const key = b.lotId ?? b.style ?? '__default__';
      const existing = lotBuckets.get(key);
      const bKind = b.kind ?? 'building';
      const bStyle = b.style ?? curStyle;
      if (!existing) {
        lotBuckets.set(key, {
          lotId: key,
          style: bStyle,
          kind: bKind,
          boxCount: 1,
          ...(b.signText ? { signText: b.signText } : {}),
          ...(b.interiorType ? { interiorType: b.interiorType } : {}),
          ...(b.frontDir ? { frontDir: b.frontDir } : {}),
        });
      } else {
        existing.boxCount++;
        if (existing.kind === 'atrium_void' && bKind !== 'atrium_void') existing.kind = bKind;
        if (b.style) existing.style = b.style;
        if (!existing.signText && b.signText) existing.signText = b.signText;
        if (!existing.interiorType && b.interiorType) existing.interiorType = b.interiorType;
        if (!existing.frontDir && b.frontDir) existing.frontDir = b.frontDir;
      }
    }

    return {
      version: 1,
      ready: Boolean(massingReadyRef.current && vp?.isFullyWarmedUp()),
      gpuBackend: gpuBackendRef.current,
      activePreset: activePresetRef.current,
      presets: config.presets.map((p) => p.id),
      style: curStyle,
      styleLabel: styleOpt?.label ?? curStyle,
      lighting: curLighting,
      lightingLabel: lightOpt?.label ?? curLighting,
      customLook: { ...customLookRef.current },
      terrace: toggleARef.current,
      awnings: toggleBRef.current,
      postFX: postFXRef.current,
      sliceY: sliceYRef.current,
      camera: {
        pos: [
          Math.round(camPos.x * 1000) / 1000,
          Math.round(camPos.y * 1000) / 1000,
          Math.round(camPos.z * 1000) / 1000,
        ],
        target: [
          Math.round(camTarget.x * 1000) / 1000,
          Math.round(camTarget.y * 1000) / 1000,
          Math.round(camTarget.z * 1000) / 1000,
        ],
        fov: Math.round((vp?.camera.fov ?? config.scale.fov ?? 32) * 100) / 100,
      },
      bounds,
      metrics: liveMetrics,
      history: {
        canUndo: hist.past.length > 0,
        canRedo: hist.future.length > 0,
        undoCount: hist.past.length,
        redoCount: hist.future.length,
      },
      lots: Array.from(lotBuckets.values()),
      boxes: st.boxes.map((b) => ({
        id: b.id,
        min: [...b.min] as [number, number, number],
        max: [...b.max] as [number, number, number],
        size: [
          Math.round((b.max[0] - b.min[0]) * 1000) / 1000,
          Math.round((b.max[1] - b.min[1]) * 1000) / 1000,
          Math.round((b.max[2] - b.min[2]) * 1000) / 1000,
        ],
        createdStep: b.createdStep,
        ...(b.lotId ? { lotId: b.lotId } : {}),
        ...(b.style ? { style: b.style } : {}),
        ...(b.kind ? { kind: b.kind } : {}),
        ...(b.signText ? { signText: b.signText } : {}),
        ...(b.signSubtitle ? { signSubtitle: b.signSubtitle } : {}),
        ...(b.interiorType ? { interiorType: b.interiorType } : {}),
        ...(b.frontDir ? { frontDir: b.frontDir } : {}),
      })),
      subdivisions: st.subdivisions.map((s) => ({
        boxId: s.boxId,
        dir: s.dir,
        rects: s.rects.map((r) => ({ ...r })),
      })),
      ...(walkthroughRouteRef.current
        ? {
            walkthrough: {
              route: walkthroughRouteRef.current,
              totalLengthMeters: compiledWalkthroughRef.current?.totalLengthMeters ?? 0,
              durationSec: compiledWalkthroughRef.current?.durationSec ?? 0,
              playing: walkthroughPlayingRef.current,
              currentTimeSec: Math.round(walkthroughTimeRef.current * 1000) / 1000,
            },
          }
        : {}),
    };
  }, [config]);

  const applyWalkthroughAction = useCallback(
    async (req: StudioSetWalkthroughRequest = {}): Promise<StudioWalkthroughStatus> => {
      const action = req.action;
      if (action === 'clear') {
        walkthroughSeekLockedRef.current = false;
        walkthroughPlayingRef.current = false;
        setWalkthroughPlaying(false);
        walkthroughTimeRef.current = 0;
        setWalkthroughTime(0);
        walkthroughRouteRef.current = null;
        setWalkthroughRoute(null);
        studioVpRef.current?.setWalkthroughControlLock(false);
        syncRef.current?.setEnabled(cameraSyncRef.current);
        massingVpRef.current?.setWalkthroughCameraMarker(null, null);
        await settleReactRender();
        return {
          ok: true,
          route: null,
          totalLengthMeters: 0,
          durationSec: 0,
          playing: false,
          currentTimeSec: 0,
        };
      }

      let targetRoute: WalkthroughRoute | null = walkthroughRouteRef.current;
      let warnings: string[] = [];

      if (req.preset) {
        const bounds = computeStateBounds(stateRef.current);
        targetRoute = generatePresetWalkthrough(req.preset, bounds, {
          speedMps: req.speedMps,
          eyeHeight: req.eyeHeight,
          fov: req.fov,
          closed: req.closed,
        });
      } else if (req.waypoints) {
        const norm = normalizeWalkthroughRoute(req, req.eyeHeight ?? 1.65);
        if (!norm.ok || !norm.route) {
          return {
            ok: false,
            route: walkthroughRouteRef.current,
            totalLengthMeters: compiledWalkthroughRef.current?.totalLengthMeters ?? 0,
            durationSec: compiledWalkthroughRef.current?.durationSec ?? 0,
            playing: walkthroughPlayingRef.current,
            currentTimeSec: walkthroughTimeRef.current,
            errors: norm.errors,
            warnings: norm.warnings,
          };
        }
        targetRoute = norm.route;
        warnings = norm.warnings;
      } else if (
        targetRoute &&
        (req.speedMps !== undefined ||
          req.eyeHeight !== undefined ||
          req.fov !== undefined ||
          req.closed !== undefined ||
          req.lookAheadMeters !== undefined ||
          req.curveType !== undefined ||
          req.name !== undefined)
      ) {
        const norm = normalizeWalkthroughRoute({
          ...targetRoute,
          ...(req.name !== undefined ? { name: req.name } : {}),
          ...(req.speedMps !== undefined ? { speedMps: req.speedMps } : {}),
          ...(req.eyeHeight !== undefined ? { eyeHeight: req.eyeHeight } : {}),
          ...(req.fov !== undefined ? { fov: req.fov } : {}),
          ...(req.closed !== undefined ? { closed: req.closed } : {}),
          ...(req.lookAheadMeters !== undefined ? { lookAheadMeters: req.lookAheadMeters } : {}),
          ...(req.curveType !== undefined ? { curveType: req.curveType } : {}),
        });
        if (norm.ok && norm.route) {
          targetRoute = norm.route;
          warnings = norm.warnings;
        }
      } else if (!targetRoute && (action === 'play' || action === 'seek')) {
        const bounds = computeStateBounds(stateRef.current);
        targetRoute = generatePresetWalkthrough('street_stroll', bounds, {
          speedMps: req.speedMps,
          eyeHeight: req.eyeHeight,
          fov: req.fov,
          closed: req.closed,
        });
      }

      let compiled = compiledWalkthroughRef.current;
      if (targetRoute && targetRoute !== walkthroughRouteRef.current) {
        walkthroughRouteRef.current = targetRoute;
        setWalkthroughRoute(targetRoute);
        setWalkthroughOpen(true);
        compiled = targetRoute.waypoints.length >= 2 ? compileWalkthroughRoute(targetRoute) : null;
        compiledWalkthroughRef.current = compiled;
        if (!action || action === 'set') {
          walkthroughTimeRef.current = 0;
          setWalkthroughTime(0);
        }
      }

      if (action === 'stop') {
        walkthroughSeekLockedRef.current = false;
        walkthroughPlayingRef.current = false;
        setWalkthroughPlaying(false);
        walkthroughTimeRef.current = 0;
        setWalkthroughTime(0);
        studioVpRef.current?.setWalkthroughControlLock(false);
        syncRef.current?.setEnabled(cameraSyncRef.current);
        massingVpRef.current?.setWalkthroughCameraMarker(null, null);
      } else if (action === 'pause') {
        walkthroughSeekLockedRef.current = true;
        walkthroughPlayingRef.current = false;
        setWalkthroughPlaying(false);
      } else if (action === 'seek') {
        if (!compiled) {
          return {
            ok: false,
            route: targetRoute,
            totalLengthMeters: 0,
            durationSec: 0,
            playing: false,
            currentTimeSec: 0,
            errors: ['No valid walkthrough route (at least 2 waypoints required) to seek.'],
          };
        }
        walkthroughPlayingRef.current = false;
        setWalkthroughPlaying(false);
        walkthroughSeekLockedRef.current = true;
        syncRef.current?.setEnabled(false);
        studioVpRef.current?.setWalkthroughControlLock(true);
        const seekT = Math.max(0, Math.min(compiled.durationSec, req.seekTimeSec ?? 0));
        const sample = compiled.sampleAtTime(seekT);
        applyWalkthroughSample(sample);
        walkthroughTimeRef.current = seekT;
        setWalkthroughTime(seekT);
      } else if (action === 'play') {
        if (!compiled) {
          return {
            ok: false,
            route: targetRoute,
            totalLengthMeters: 0,
            durationSec: 0,
            playing: false,
            currentTimeSec: 0,
            errors: ['No valid walkthrough route (at least 2 waypoints required) to play.'],
          };
        }
        if (walkthroughTimeRef.current >= compiled.durationSec - 0.02) {
          walkthroughTimeRef.current = 0;
          setWalkthroughTime(0);
        }
        walkthroughSeekLockedRef.current = false;
        walkthroughPlayingRef.current = true;
        setWalkthroughPlaying(true);
      }

      await settleReactRender();
      return {
        ok: true,
        route: walkthroughRouteRef.current,
        totalLengthMeters: compiledWalkthroughRef.current?.totalLengthMeters ?? 0,
        durationSec: compiledWalkthroughRef.current?.durationSec ?? 0,
        playing: walkthroughPlayingRef.current,
        currentTimeSec: Math.round(walkthroughTimeRef.current * 1000) / 1000,
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    },
    [applyWalkthroughSample]
  );

  const exportVideoImpl = useCallback(
    async (opts: StudioExportVideoRequest = {}): Promise<StudioExportVideoOutput> => {
      const massingVp = massingVpRef.current;
      const studioVp = studioVpRef.current;
      if (!massingVp || !studioVp) {
        throw new Error('Viewports are not initialized yet.');
      }
      if (exportingVideoRef.current) {
        throw new Error('A video export is already in progress.');
      }

      if (opts.preset || opts.waypoints || opts.speedMps !== undefined || !compiledWalkthroughRef.current) {
        const res = await applyWalkthroughAction({
          preset: opts.preset,
          waypoints: opts.waypoints,
          name: opts.name,
          speedMps: opts.speedMps,
          eyeHeight: opts.eyeHeight,
          fov: opts.fov,
          closed: opts.closed,
          lookAheadMeters: opts.lookAheadMeters,
          curveType: opts.curveType,
          action: opts.waypoints || opts.preset ? 'set' : 'seek',
          seekTimeSec: 0,
        });
        if (!res.ok) {
          throw new Error(res.errors?.join('; ') || 'Invalid walkthrough route for video export.');
        }
      }

      const compiled = compiledWalkthroughRef.current;
      if (!compiled) {
        throw new Error('Cannot export video without a compiled walkthrough route (>= 2 waypoints).');
      }

      const fps = Math.min(60, Math.max(5, Math.round(opts.fps ?? 30)));
      const view: 'pbr' | 'split' = opts.view === 'split' ? 'split' : 'pbr';
      const defaultW = 1280;
      const defaultH = view === 'split' ? 480 : 720;
      const rawW = Math.min(2560, Math.max(320, Math.round(opts.width ?? defaultW)));
      const rawH = Math.min(1440, Math.max(240, Math.round(opts.height ?? defaultH)));
      const width = rawW - (rawW % 2);
      const height = rawH - (rawH % 2);
      const totalFrames = Math.max(2, Math.round(compiled.durationSec * fps));
      const restoreCamera = opts.restoreCamera !== false;

      const origCam = {
        pos: [studioVp.camera.position.x, studioVp.camera.position.y, studioVp.camera.position.z] as [
          number,
          number,
          number,
        ],
        target: [studioVp.controls.target.x, studioVp.controls.target.y, studioVp.controls.target.z] as [
          number,
          number,
          number,
        ],
        fov: studioVp.camera.fov,
      };
      const origSliceY = sliceYRef.current;
      const origMassDamping = massingVp.controls.enableDamping;
      const origStudioDamping = studioVp.controls.enableDamping;

      walkthroughPlayingRef.current = false;
      setWalkthroughPlaying(false);
      walkthroughSeekLockedRef.current = true;
      exportingVideoRef.current = true;
      setExportingVideo(true);
      setVideoProgress({ frame: 0, totalFrames, phase: 'frames' });

      const startRes = await fetch('/__bridge/video/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fps,
          width,
          height,
          crf: opts.crf ?? 19,
          preset: opts.presetFfmpeg ?? 'medium',
          filename: opts.filename,
          outputPath: opts.outputPath,
        }),
      });
      const startJson = (await startRes.json()) as { ok?: boolean; sessionId?: string; error?: string };
      if (!startRes.ok || !startJson.ok || !startJson.sessionId) {
        walkthroughSeekLockedRef.current = false;
        exportingVideoRef.current = false;
        setExportingVideo(false);
        setVideoProgress(null);
        throw new Error(startJson.error || 'Failed to initialize bridge video export session.');
      }
      const sessionId = startJson.sessionId;

      const splitCanvas = view === 'split' ? document.createElement('canvas') : null;
      if (splitCanvas) {
        splitCanvas.width = width;
        splitCanvas.height = height;
      }

      try {
        syncRef.current?.setEnabled(false);
        studioVp.setWalkthroughControlLock(true);
        massingVp.controls.enableDamping = false;
        studioVp.controls.enableDamping = false;
        if (view === 'split') {
          const halfW = Math.floor(width / 2);
          massingVp.setRenderSizeOverride(halfW, height);
          studioVp.setRenderSizeOverride(halfW, height);
        } else {
          studioVp.setRenderSizeOverride(width, height);
        }

        let activeSlice = sliceYRef.current;

        for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
          const t = Math.min(compiled.durationSec, frameIdx / fps);
          const sample = compiled.sampleAtTime(t);
          let settleFrames = frameIdx === 0 ? 2 : 1;

          if (sample.hasSliceDirective && sample.sliceY !== activeSlice) {
            activeSlice = sample.sliceY;
            sliceYRef.current = activeSlice;
            setSliceY(activeSlice);
            massingVp.setSliceY(activeSlice);
            studioVp.updateContent(
              stateRef.current,
              styleRef.current,
              toggleARef.current,
              toggleBRef.current,
              activeSlice
            );
            settleFrames = 2;
          }

          studioVp.setWalkthroughPose(sample.pos, sample.target, sample.fov);
          massingVp.setWalkthroughCameraMarker(sample.pos, sample.target);

          let frameCanvas: HTMLCanvasElement;
          if (view === 'split' && splitCanvas) {
            const halfW = Math.floor(width / 2);
            const [leftShot, rightShot] = await Promise.all([
              massingVp.captureFrame({ width: halfW, height, settleFrames: 1 }),
              studioVp.captureDeterministicFrame({ width: halfW, height, settleFrames, simDt: 1 / fps }),
            ]);
            const sCtx = splitCanvas.getContext('2d')!;
            sCtx.fillStyle = '#ffffff';
            sCtx.fillRect(0, 0, width, height);
            sCtx.drawImage(leftShot.canvas, 0, 0);
            sCtx.drawImage(rightShot.canvas, halfW, 0);
            sCtx.strokeStyle = 'rgba(17, 17, 17, 0.2)';
            sCtx.beginPath();
            sCtx.moveTo(halfW + 0.5, 0);
            sCtx.lineTo(halfW + 0.5, height);
            sCtx.stroke();
            drawTileLabel(sCtx, 'MASSING ROUTE', 0, 0);
            drawTileLabel(
              sCtx,
              `${sample.timeSec.toFixed(1)}s · ${sample.currentSpeedMps.toFixed(1)} m/s${
                activeSlice != null ? ` · Slice ${activeSlice.toFixed(1)}m` : ''
              }`,
              halfW,
              0
            );
            frameCanvas = splitCanvas;
          } else {
            const single = await studioVp.captureDeterministicFrame({
              width,
              height,
              settleFrames,
              simDt: 1 / fps,
            });
            frameCanvas = single.canvas;
          }

          const jpegBlob = await canvasToJpegBlob(frameCanvas, 0.92);
          const upRes = await fetch(
            `/__bridge/video/frame?sessionId=${encodeURIComponent(sessionId)}&index=${frameIdx}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/octet-stream' },
              body: jpegBlob,
            }
          );
          if (!upRes.ok) {
            const errJson = (await upRes.json().catch(() => ({}))) as { error?: string };
            throw new Error(errJson.error || `Failed uploading frame ${frameIdx}`);
          }

          if (frameIdx % 4 === 0 || frameIdx === totalFrames - 1) {
            setVideoProgress({ frame: frameIdx + 1, totalFrames, phase: 'frames' });
          }
        }

        setVideoProgress({ frame: totalFrames, totalFrames, phase: 'encoding' });
        const finRes = await fetch('/__bridge/video/finish', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId }),
        });
        const finJson = (await finRes.json()) as {
          ok?: boolean;
          filePath?: string;
          bytes?: number;
          frameCount?: number;
          fps?: number;
          durationSec?: number;
          width?: number;
          height?: number;
          error?: string;
        };
        if (!finRes.ok || !finJson.ok || !finJson.filePath) {
          throw new Error(finJson.error || 'FFmpeg MP4 encoding failed.');
        }

        return {
          ok: true,
          filePath: finJson.filePath,
          bytes: finJson.bytes ?? 0,
          frameCount: finJson.frameCount ?? totalFrames,
          fps: finJson.fps ?? fps,
          durationSec: finJson.durationSec ?? compiled.durationSec,
          width: finJson.width ?? width,
          height: finJson.height ?? height,
          view,
          routeName: compiled.route.name,
          totalLengthMeters: compiled.totalLengthMeters,
        };
      } catch (err) {
        await fetch('/__bridge/video/abort', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId }),
        }).catch(() => undefined);
        throw err;
      } finally {
        if (sliceYRef.current !== origSliceY) {
          sliceYRef.current = origSliceY;
          setSliceY(origSliceY);
          massingVp.setSliceY(origSliceY);
          studioVp.updateContent(
            stateRef.current,
            styleRef.current,
            toggleARef.current,
            toggleBRef.current,
            origSliceY
          );
        }
        studioVp.setRenderSizeOverride(null, null);
        massingVp.setRenderSizeOverride(null, null);
        walkthroughSeekLockedRef.current = false;
        studioVp.setWalkthroughControlLock(false);
        if (restoreCamera) {
          studioVp.setFov(origCam.fov);
          massingVp.setFov(origCam.fov);
          if (syncRef.current) {
            syncRef.current.resetBoth(
              new THREE.Vector3(...origCam.target),
              new THREE.Vector3(...origCam.pos)
            );
          } else {
            studioVp.camera.position.set(...origCam.pos);
            studioVp.controls.target.set(...origCam.target);
            studioVp.controls.update();
          }
          massingVp.setWalkthroughCameraMarker(null, null);
        }
        massingVp.controls.enableDamping = origMassDamping;
        studioVp.controls.enableDamping = origStudioDamping;
        syncRef.current?.setEnabled(cameraSyncRef.current);
        exportingVideoRef.current = false;
        setExportingVideo(false);
        setVideoProgress(null);
      }
    },
    [applyWalkthroughAction]
  );

  useEffect(() => {
    const applyCameraDirect = (
      pos: [number, number, number],
      target: [number, number, number],
      fov?: number
    ) => {
      walkthroughSeekLockedRef.current = false;
      walkthroughPlayingRef.current = false;
      setWalkthroughPlaying(false);
      studioVpRef.current?.setWalkthroughControlLock(false);
      syncRef.current?.setEnabled(cameraSyncRef.current);
      massingVpRef.current?.setWalkthroughCameraMarker(null, null);
      if (fov !== undefined) {
        studioVpRef.current?.setFov(fov);
        massingVpRef.current?.setFov(fov);
      }
      if (syncRef.current) {
        syncRef.current.resetBoth(new THREE.Vector3(...target), new THREE.Vector3(...pos));
      } else {
        studioVpRef.current?.camera.position.set(...pos);
        studioVpRef.current?.controls.target.set(...target);
        studioVpRef.current?.controls.update();
      }
    };

    const readCameraDirect = () => {
      const vp = studioVpRef.current;
      if (!vp) {
        return {
          pos: config.scale.defaultCamPos,
          target: config.scale.defaultCamTarget,
          fov: config.scale.fov ?? 32,
        };
      }
      const p = vp.camera.position;
      const t = vp.controls.target;
      return {
        pos: [p.x, p.y, p.z] as [number, number, number],
        target: [t.x, t.y, t.z] as [number, number, number],
        fov: vp.camera.fov,
      };
    };

    window.__vcStudio = {
      isReady: () => Boolean(massingReady && studioVpRef.current?.isFullyWarmedUp()),
      setCamera: (pos, target, fov) => applyCameraDirect(pos, target, fov),
      getCamera: () => readCameraDirect(),
      selectPreset: (id) => handleSelectPreset(id),
      selectPresetAsync: async (id) => {
        handleSelectPreset(id);
        await settleReactRender();
        return { ok: true, state: buildStateSnapshot() };
      },
      selectStyle: (id) => {
        styleRef.current = id;
        setStyle(id);
      },
      selectLighting: (id) => {
        lightingRef.current = id;
        setLighting(id);
      },
      setPostFX: (enabled) => {
        postFXRef.current = enabled;
        setPostFX(enabled);
      },
      setCaptureMode: (enabled) => {
        if (massingVpRef.current) massingVpRef.current.controls.enableDamping = !enabled;
        if (studioVpRef.current) studioVpRef.current.controls.enableDamping = !enabled;
      },
      setToggleA: (enabled) => {
        toggleARef.current = enabled;
        setToggleA(enabled);
      },
      setToggleB: (enabled) => {
        toggleBRef.current = enabled;
        setToggleB(enabled);
      },
      setSliceY: async (opts) => {
        let nextSlice: number | null = null;
        if (opts.enabled === false || opts.sliceY === null) {
          nextSlice = null;
        } else if (typeof opts.story === 'number' && Number.isFinite(opts.story)) {
          nextSlice = storyToSliceY(opts.story);
        } else if (typeof opts.sliceY === 'number' && Number.isFinite(opts.sliceY)) {
          nextSlice = Math.max(0.5, Math.min(80, Math.round(opts.sliceY * 1000) / 1000));
        }
        sliceYRef.current = nextSlice;
        setSliceY(nextSlice);
        await settleReactRender();
        return { ok: true, sliceY: nextSlice, state: buildStateSnapshot() };
      },
      selectFaceByDir: (dir, mode = 'largest', index = 0) => {
        const solidIds = new Set(stateRef.current.boxes.filter(isSolidMassingBox).map((b) => b.id));
        const unlocked = computeExposedFaces(stateRef.current).filter((f) => !f.locked && f.dir === dir);
        const solidFaces = unlocked.filter((f) => solidIds.has(f.boxId));
        let faces = solidFaces.length > 0 ? solidFaces : unlocked;
        if (faces.length === 0) return false;
        if (mode === 'center-lower') {
          const lower = faces.filter((f) => f.center[1] < 4.5);
          if (lower.length > 0) faces = lower;
          faces.sort(
            (a, b) =>
              b.width * b.height - a.width * a.height ||
              Math.abs(a.center[0]) - Math.abs(b.center[0])
          );
        } else if (mode === 'highest') {
          faces.sort((a, b) => b.center[1] - a.center[1] || b.width * b.height - a.width * a.height);
        } else if (mode === 'lowest') {
          faces.sort((a, b) => a.center[1] - b.center[1] || b.width * b.height - a.width * a.height);
        } else if (mode === 'smallest') {
          faces.sort((a, b) => a.width * a.height - b.width * b.height);
        } else {
          faces.sort((a, b) => b.width * b.height - a.width * a.height);
        }
        const picked = faces[Math.min(Math.max(0, index), faces.length - 1)];
        setSelectedFaceId(picked.id);
        return true;
      },
      previewExtrude: (delta, isSetback = false) => {
        const faces = computeExposedFaces(stateRef.current);
        const f = faces.find((x) => x.id === selectedFaceIdRef.current && !x.locked);
        if (!f) return;
        massingVpRef.current?.showProgrammaticDragPreview(f, delta, isSetback);
        const inset = isSetback && delta > 0 ? config.scale.defaultInset : 0;
        if (Math.abs(delta) >= config.scale.minBoxSize * 0.25) {
          const res = applyExtrude(stateRef.current, f, delta, inset, config.scale);
          setPreviewState(res.state);
        } else {
          setPreviewState(null);
        }
      },
      commitExtrude: (delta, isSetback = false) => {
        const faces = computeExposedFaces(stateRef.current);
        const f = faces.find((x) => x.id === selectedFaceIdRef.current && !x.locked);
        massingVpRef.current?.showProgrammaticDragPreview(null, 0, false);
        setPreviewState(null);
        if (!f) return;
        const inset = isSetback && delta > 0 ? config.scale.defaultInset : 0;
        handleCommitExtrude(f, delta, inset);
      },
      splitSelected: (axis = 'auto', ratio = 0.5) => {
        const faces = computeExposedFaces(stateRef.current);
        const f = faces.find((x) => x.id === selectedFaceIdRef.current && !x.locked);
        if (f) handleCommitSplit(f, axis, ratio);
      },
      insetSelected: () => {
        const faces = computeExposedFaces(stateRef.current);
        const f = faces.find((x) => x.id === selectedFaceIdRef.current && !x.locked);
        if (f) handleCommitInset(f, config.scale.defaultInset);
      },
      resetCamera: () => handleResetCamera(),
      getPresets: () => config.presets.map((p) => p.id),
      getBounds: () => computeStateBounds(stateRef.current),
      getState: () => buildStateSnapshot(),

      createScene: async (payload) => {
        const validation = validateMassingBoxes(payload.boxes, {
          resolveOverlaps: payload.resolveOverlaps,
          allowFloating: payload.allowFloating,
          allowFineSize: payload.allowFineSize,
        });
        if (!validation.valid) {
          return {
            ok: false,
            errors: validation.errors,
            warnings: validation.warnings,
            state: buildStateSnapshot(),
          };
        }

        if (payload.style !== undefined) {
          const normStyle = normalizeStyleKey(payload.style);
          if (!normStyle) {
            return {
              ok: false,
              errors: [
                {
                  code: 'INVALID_STYLE',
                  severity: 'error',
                  message: `Unknown style "${payload.style}". Expected paris | soho | tokyo | style-a | style-b | style-c.`,
                },
              ],
              warnings: validation.warnings,
              state: buildStateSnapshot(),
            };
          }
          styleRef.current = normStyle;
          setStyle(normStyle);
        }

        if (payload.lighting !== undefined) {
          const normLight = normalizeLightingKey(payload.lighting);
          if (!normLight) {
            return {
              ok: false,
              errors: [
                {
                  code: 'INVALID_LIGHTING',
                  severity: 'error',
                  message: `Unknown lighting mood "${payload.lighting}". Expected morning | apero | evening | mood-a | mood-b | mood-c.`,
                },
              ],
              warnings: validation.warnings,
              state: buildStateSnapshot(),
            };
          }
          lightingRef.current = normLight;
          setLighting(normLight);
        }

        if (payload.customLook !== undefined) {
          const appliedLook =
            studioVpRef.current?.setCustomLook(payload.customLook, false) ??
            sanitizeCustomLook(payload.customLook);
          customLookRef.current = appliedLook;
          setCustomLook(appliedLook);
        }

        if (typeof payload.terrace === 'boolean') {
          toggleARef.current = payload.terrace;
          setToggleA(payload.terrace);
        }
        if (typeof payload.awnings === 'boolean') {
          toggleBRef.current = payload.awnings;
          setToggleB(payload.awnings);
        }
        if (typeof payload.postFX === 'boolean') {
          postFXRef.current = payload.postFX;
          setPostFX(payload.postFX);
        }
        const nextSlice =
          payload.sliceY !== undefined ? (payload.sliceY ?? null) : null;
        sliceYRef.current = nextSlice;
        setSliceY(nextSlice);

        const nextState = createMassingFromBoxes(validation.normalizedBoxes, {
          resolveOverlaps: payload.resolveOverlaps,
        });
        if (Array.isArray(payload.subdivisions) && payload.subdivisions.length > 0) {
          const boxIds = new Set(nextState.boxes.map((b) => b.id));
          nextState.subdivisions = payload.subdivisions.filter((s) => boxIds.has(s.boxId));
        }

        setPreviewState(null);
        commitState(nextState, findPrimaryFaceId(nextState), null);

        if (payload.walkthrough !== undefined) {
          if (payload.walkthrough === null) {
            walkthroughRouteRef.current = null;
            setWalkthroughRoute(null);
          } else {
            const norm = normalizeWalkthroughRoute(payload.walkthrough);
            if (norm.ok && norm.route) {
              walkthroughRouteRef.current = norm.route;
              setWalkthroughRoute(norm.route);
            }
          }
          walkthroughTimeRef.current = 0;
          setWalkthroughTime(0);
        }

        if (payload.camera) {
          applyCameraDirect(payload.camera.pos, payload.camera.target, payload.camera.fov);
        } else if (payload.frameCamera !== false) {
          frameStateCamera(nextState);
        }

        await settleReactRender();
        return {
          ok: true,
          warnings: validation.warnings,
          state: buildStateSnapshot(),
        };
      },

      patchBoxes: async (payload) => {
        const patched = applyDeclarativePatch(stateRef.current, payload, {
          resolveOverlaps: payload.resolveOverlaps,
        });
        if (patched.errors.length > 0) {
          return {
            ok: false,
            errors: patched.errors.map((message) => ({
              code: 'PATCH_ERROR',
              severity: 'error',
              message,
            })),
            warnings: [],
            state: buildStateSnapshot(),
          };
        }

        const validation = validateMassingBoxes(toDeclarativeBoxes(patched.state.boxes), {
          resolveOverlaps: payload.resolveOverlaps,
          allowFloating: payload.allowFloating,
          allowFineSize: payload.allowFineSize,
        });
        if (!validation.valid) {
          return {
            ok: false,
            errors: validation.errors,
            warnings: validation.warnings,
            state: buildStateSnapshot(),
          };
        }

        setPreviewState(null);
        commitState(patched.state, findPrimaryFaceId(patched.state), null);
        if (payload.frameCamera === true) {
          frameStateCamera(patched.state);
        }
        await settleReactRender();
        return {
          ok: true,
          touchedIds: patched.touchedIds,
          warnings: validation.warnings,
          state: buildStateSnapshot(),
        };
      },

      setStyleAndToggles: async (opts) => {
        if (opts.style !== undefined) {
          const norm = normalizeStyleKey(opts.style);
          if (!norm) {
            return {
              ok: false,
              error: `Unknown style "${opts.style}". Expected paris | soho | tokyo | style-a | style-b | style-c.`,
              state: buildStateSnapshot(),
            };
          }
          styleRef.current = norm;
          setStyle(norm);
        }
        if (typeof opts.terrace === 'boolean') {
          toggleARef.current = opts.terrace;
          setToggleA(opts.terrace);
        }
        if (typeof opts.awnings === 'boolean') {
          toggleBRef.current = opts.awnings;
          setToggleB(opts.awnings);
        }
        if (typeof opts.postFX === 'boolean') {
          postFXRef.current = opts.postFX;
          setPostFX(opts.postFX);
        }
        await settleReactRender();
        return { ok: true, state: buildStateSnapshot() };
      },

      setLighting: async (opts) => {
        const rawMood = opts.mood ?? opts.lighting;
        if (rawMood !== undefined) {
          const norm = normalizeLightingKey(rawMood);
          if (!norm) {
            return {
              ok: false,
              error: `Unknown lighting mood "${rawMood}". Expected morning | apero | evening | mood-a | mood-b | mood-c.`,
              state: buildStateSnapshot(),
            };
          }
          lightingRef.current = norm;
          setLighting(norm);
        }
        if (opts.resetCustomLook) {
          const cleared = studioVpRef.current?.setCustomLook(null, false) ?? {};
          customLookRef.current = cleared;
          setCustomLook(cleared);
        } else if (opts.customLook !== undefined) {
          const merged =
            studioVpRef.current?.setCustomLook(opts.customLook, true) ??
            sanitizeCustomLook({ ...customLookRef.current, ...opts.customLook });
          customLookRef.current = merged;
          setCustomLook(merged);
        }
        await settleReactRender();
        return { ok: true, state: buildStateSnapshot() };
      },

      setCameraPreset: (angle, distanceMultiplier = 1.0, fov) => {
        const bounds = computeStateBounds(stateRef.current);
        const cam = computePresetCamera(
          bounds,
          angle,
          config.scale.defaultCamPos,
          config.scale.defaultCamTarget,
          distanceMultiplier
        );
        applyCameraDirect(cam.pos, cam.target, fov);
        return readCameraDirect();
      },

      undo: async (steps = 1) => {
        const moved = stepUndo(steps);
        await settleReactRender();
        return { ok: true, moved, state: buildStateSnapshot() };
      },

      redo: async (steps = 1) => {
        const moved = stepRedo(steps);
        await settleReactRender();
        return { ok: true, moved, state: buildStateSnapshot() };
      },

      captureScreenshot: async (opts = {}) => {
        const studioVp = studioVpRef.current;
        const massingVp = massingVpRef.current;
        if (!studioVp || !massingVp) {
          throw new Error('Viewports are not mounted yet.');
        }

        const view = opts.view ?? 'pbr';
        const restoreCamera = opts.restoreCamera !== false;
        const origCam = readCameraDirect();
        const origMassDamping = massingVp.controls.enableDamping;
        const origStudioDamping = studioVp.controls.enableDamping;
        const distMult = opts.distanceMultiplier ?? 1.0;

        massingVp.controls.enableDamping = false;
        studioVp.controls.enableDamping = false;

        try {
          const angles =
            opts.angles && opts.angles.length > 0 ? opts.angles.slice(0, 9) : null;

          if (angles) {
            const cols = angles.length <= 2 ? angles.length : Math.ceil(Math.sqrt(angles.length));
            const rows = Math.ceil(angles.length / cols);
            const totalW = Math.max(640, Math.min(3072, opts.width ?? cols * 640));
            const totalH = Math.max(480, Math.min(3072, opts.height ?? rows * 480));
            const tileW = Math.floor(totalW / cols);
            const tileH = Math.floor(totalH / rows);
            const bounds = computeStateBounds(stateRef.current);

            const sheet = document.createElement('canvas');
            sheet.width = tileW * cols;
            sheet.height = tileH * rows;
            const sCtx = sheet.getContext('2d')!;
            sCtx.fillStyle = customLookRef.current.backdropColor ?? '#ffffff';
            sCtx.fillRect(0, 0, sheet.width, sheet.height);

            let anyNonEmpty = false;
            for (let i = 0; i < angles.length; i++) {
              const angle = angles[i];
              const cam = computePresetCamera(
                bounds,
                angle,
                config.scale.defaultCamPos,
                config.scale.defaultCamTarget,
                distMult
              );
              applyCameraDirect(cam.pos, cam.target);
              const shot =
                view === 'massing'
                  ? await massingVp.captureFrame({ width: tileW, height: tileH, settleFrames: 2 })
                  : await studioVp.captureFrame({ width: tileW, height: tileH, settleFrames: 2 });
              if (shot.nonEmpty) anyNonEmpty = true;

              const col = i % cols;
              const row = Math.floor(i / cols);
              const ox = col * tileW;
              const oy = row * tileH;
              sCtx.drawImage(shot.canvas, ox, oy, tileW, tileH);
              drawTileLabel(sCtx, angle.toUpperCase(), ox, oy);
            }

            sCtx.strokeStyle = 'rgba(17, 17, 17, 0.14)';
            sCtx.lineWidth = 1;
            for (let c = 1; c < cols; c++) {
              sCtx.beginPath();
              sCtx.moveTo(c * tileW + 0.5, 0);
              sCtx.lineTo(c * tileW + 0.5, sheet.height);
              sCtx.stroke();
            }
            for (let r = 1; r < rows; r++) {
              sCtx.beginPath();
              sCtx.moveTo(0, r * tileH + 0.5);
              sCtx.lineTo(sheet.width, r * tileH + 0.5);
              sCtx.stroke();
            }

            const blob = await canvasToPngBlob(sheet);
            return {
              blob,
              width: sheet.width,
              height: sheet.height,
              nonEmpty: anyNonEmpty,
              view,
              angles,
              camera: readCameraDirect(),
              bounds,
              metrics: buildStateSnapshot().metrics,
            };
          }

          if (opts.camera) {
            applyCameraDirect(opts.camera.pos, opts.camera.target, opts.camera.fov);
          } else if (opts.presetAngle) {
            const bounds = computeStateBounds(stateRef.current);
            const cam = computePresetCamera(
              bounds,
              opts.presetAngle,
              config.scale.defaultCamPos,
              config.scale.defaultCamTarget,
              distMult
            );
            applyCameraDirect(cam.pos, cam.target);
          }

          if (view === 'split') {
            const totalW = Math.max(640, Math.min(3072, opts.width ?? 1440));
            const totalH = Math.max(360, Math.min(2160, opts.height ?? 540));
            const halfW = Math.floor(totalW / 2);
            const [leftShot, rightShot]: [CapturedFrameResult, CapturedFrameResult] =
              await Promise.all([
                massingVp.captureFrame({ width: halfW, height: totalH, settleFrames: 2 }),
                studioVp.captureFrame({ width: halfW, height: totalH, settleFrames: 2 }),
              ]);
            const merged = document.createElement('canvas');
            merged.width = halfW * 2;
            merged.height = totalH;
            const mCtx = merged.getContext('2d')!;
            mCtx.fillStyle = '#ffffff';
            mCtx.fillRect(0, 0, merged.width, merged.height);
            mCtx.drawImage(leftShot.canvas, 0, 0);
            mCtx.drawImage(rightShot.canvas, halfW, 0);
            mCtx.strokeStyle = 'rgba(17, 17, 17, 0.18)';
            mCtx.beginPath();
            mCtx.moveTo(halfW + 0.5, 0);
            mCtx.lineTo(halfW + 0.5, totalH);
            mCtx.stroke();
            drawTileLabel(mCtx, 'MASSING', 0, 0);
            drawTileLabel(mCtx, 'PROCEDURAL PBR', halfW, 0);

            const blob = await canvasToPngBlob(merged);
            return {
              blob,
              width: merged.width,
              height: merged.height,
              nonEmpty: leftShot.nonEmpty || rightShot.nonEmpty,
              view,
              angles: [opts.presetAngle ?? 'current'],
              camera: readCameraDirect(),
              bounds: computeStateBounds(stateRef.current),
              metrics: buildStateSnapshot().metrics,
            };
          }

          const single =
            view === 'massing'
              ? await massingVp.captureFrame({
                  width: opts.width,
                  height: opts.height,
                  settleFrames: 2,
                })
              : await studioVp.captureFrame({
                  width: opts.width,
                  height: opts.height,
                  settleFrames: 2,
                });

          const blob = await canvasToPngBlob(single.canvas);
          return {
            blob,
            width: single.width,
            height: single.height,
            nonEmpty: single.nonEmpty,
            view,
            angles: [opts.presetAngle ?? 'current'],
            camera: readCameraDirect(),
            bounds: computeStateBounds(stateRef.current),
            metrics: buildStateSnapshot().metrics,
          };
        } finally {
          if (restoreCamera && (opts.angles || opts.camera || opts.presetAngle)) {
            applyCameraDirect(origCam.pos, origCam.target, origCam.fov);
          }
          massingVp.controls.enableDamping = origMassDamping;
          studioVp.controls.enableDamping = origStudioDamping;
        }
      },

      exportGLB: async (opts = {}) => {
        const studioVp = studioVpRef.current;
        if (!studioVp) {
          throw new Error('Studio viewport is not mounted yet.');
        }
        const res = await exportContentRootToGLB(studioVp.getContentRoot(), opts);
        return {
          buffer: res.buffer,
          stats: res.stats,
          bounds: computeStateBounds(stateRef.current),
        };
      },
      setWalkthrough: async (req) => applyWalkthroughAction(req),
      exportVideo: async (req) => exportVideoImpl(req),
      setLocale: (loc) => setLocale(loc),
    };
    return () => {
      delete window.__vcStudio;
    };
  }, [
    config,
    massingReady,
    commitState,
    frameStateCamera,
    buildStateSnapshot,
    handleSelectPreset,
    handleCommitExtrude,
    handleCommitSplit,
    handleCommitInset,
    handleResetCamera,
    applyWalkthroughAction,
    exportVideoImpl,
    setLocale,
    stepUndo,
    stepRedo,
  ]);

  useEffect(() => {
    const client = new FacadeBridgeClient((connected) => setBridgeConnected(connected));
    bridgeClientRef.current = client;
    return () => {
      client.dispose();
      if (bridgeClientRef.current === client) {
        bridgeClientRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const ready = Boolean(massingReady && loadSnapshot.warmedUp);
    const snap = buildStateSnapshot();
    bridgeClientRef.current?.notifyState(ready, gpuBackend, snap);
  }, [
    massingReady,
    loadSnapshot.warmedUp,
    gpuBackend,
    history.present,
    style,
    lighting,
    customLook,
    toggleA,
    toggleB,
    postFX,
    sliceY,
    walkthroughRoute,
    walkthroughPlaying,
    buildStateSnapshot,
  ]);

  const handleQuickScreenshot = useCallback(async () => {
    const studio = window.__vcStudio;
    if (!studio) return;
    try {
      const shot = await studio.captureScreenshot({ view: 'pbr', restoreCamera: false });
      triggerDownload(shot.blob, `facade-${styleRef.current}-${Date.now()}.png`);
    } catch (err) {
      console.error('Screenshot capture failed:', err);
    }
  }, []);

  const handleExportGLB = useCallback(async () => {
    const studio = window.__vcStudio;
    if (!studio || exportingGlb) return;
    setExportingGlb(true);
    try {
      const res = await studio.exportGLB({
        maxTextureSize: 1024,
        textureFormat: 'jpeg',
        textureQuality: 0.84,
        groupByStory: true,
      });
      const blob = new Blob([res.buffer], { type: 'model/gltf-binary' });
      triggerDownload(blob, `facade-${styleRef.current}-${Date.now()}.glb`);
    } catch (err) {
      console.error('GLB export failed:', err);
    } finally {
      setExportingGlb(false);
    }
  }, [exportingGlb]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && key === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (key === 'e') handleToolChange('extrude');
      else if (key === 's') handleToolChange('setback');
      else if (key === 'k') handleToolChange('split');
      else if (key === 'i') handleToolChange('inset');
      else if (key === 'm') handleToolChange('move');
      else if (key === 'p') handleToolChange('path');
      else if (key === 'b') handleToolChange('place_building');
      else if (key === 'r') handleToolChange('place_road');
      else if (key === 'q') {
        if (toolModeRef.current === 'place_building' || toolModeRef.current === 'place_road') {
          handleRotatePlacement();
        }
      } else if (key === 'escape') {
        if (
          toolModeRef.current === 'place_building' ||
          toolModeRef.current === 'place_road' ||
          toolModeRef.current === 'move'
        ) {
          handleToolChange('extrude');
        }
      } else if (key === 'g') setFloorSnap((v) => !v);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRedo, handleRotatePlacement, handleToolChange, handleUndo]);

  const activeStyleAccent =
    config.styles.find((s) => s.id === style)?.accent ?? '#e2c08d';

  return (
    <div className="app-shell">
      <LoadingOverlay
        title={config.name}
        subtitle={t('app.subtitle')}
        massingReady={massingReady}
        snapshot={loadSnapshot}
      />

      <TopBar
        config={config}
        activePreset={activePreset}
        metrics={metrics}
        cameraSync={cameraSync}
        bridgeConnected={bridgeConnected}
        exportingGlb={exportingGlb}
        onSelectPreset={handleSelectPreset}
        onToggleCameraSync={() => setCameraSync((v) => !v)}
        onResetCamera={handleResetCamera}
        onQuickScreenshot={() => void handleQuickScreenshot()}
        onExportGLB={() => void handleExportGLB()}
      />

      <SplitPane
        left={
          <div className="viewport-pane">
            <div ref={leftHostRef} className="canvas-host" />
            <div className="viewport-header">
              <div className="view-badge">
                <span className="view-dot cad" />
                <span className="view-badge-title">{t('app.cadTitle')}</span>
                <span className="view-badge-sub">{t('app.cadSub')}</span>
              </div>
              {hoveredFace && !dragInfo && (
                <div className="hover-pill">
                  {tDir(hoveredFace.dir)} · {hoveredFace.width.toFixed(2)}×{hoveredFace.height.toFixed(2)}m
                </div>
              )}
            </div>

            <MassingToolbar
              scale={config.scale}
              styles={config.styles}
              globalStyle={style}
              toolMode={toolMode}
              splitAxis={splitAxis}
              floorSnap={floorSnap}
              canUndo={history.past.length > 0}
              canRedo={history.future.length > 0}
              selectedFace={selectedFace}
              selectedBox={selectedBox}
              selectedLotBoxCount={selectedLotBoxCount}
              moveWholeLot={moveWholeLot}
              transformError={transformError}
              canDeleteBox={history.present.boxes.length > 1}
              walkthroughCount={walkthroughRoute?.waypoints.length ?? 0}
              walkthroughEyeHeight={walkthroughRoute?.eyeHeight ?? 1.65}
              placementConfig={placementConfig}
              placementHover={placementHover}
              placementError={placementError}
              onToolChange={handleToolChange}
              onSplitAxisChange={setSplitAxis}
              onToggleFloorSnap={() => setFloorSnap((v) => !v)}
              onToggleMoveWholeLot={() => setMoveWholeLot((v) => !v)}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onResetBox={() => handleSelectPreset(config.presets[0].id)}
              onQuickExtrude={(dist, inset = 0) =>
                selectedFace && handleCommitExtrude(selectedFace, dist, inset)
              }
              onQuickSplit={() =>
                selectedFace && handleCommitSplit(selectedFace, splitAxis, 0.5)
              }
              onQuickInset={() =>
                selectedFace && handleCommitInset(selectedFace, config.scale.defaultInset)
              }
              onDeleteSelectedBox={handleDeleteSelectedBox}
              onNudgeSelected={handleNudgeSelected}
              onRotateSelected={handleRotateSelected}
              onUpdateSelectedMeta={handleUpdateSelectedMeta}
              onPlacementConfigChange={handlePlacementConfigChange}
              onRotatePlacement={handleRotatePlacement}
              onAutoPlace={handleAutoPlace}
              onPopWaypoint={() => {
                const prev = walkthroughRouteRef.current;
                if (!prev || prev.waypoints.length === 0) return;
                if (prev.waypoints.length <= 1) {
                  void applyWalkthroughAction({ action: 'clear' });
                } else {
                  setWalkthroughRoute({ ...prev, waypoints: prev.waypoints.slice(0, -1) });
                }
              }}
              onClearWalkthrough={() => void applyWalkthroughAction({ action: 'clear' })}
            />
          </div>
        }
        right={
          <div className="viewport-pane">
            <div ref={rightHostRef} className="canvas-host" />
            <div className="viewport-header">
              <div className="view-badge">
                <span className="view-dot pbr" />
                <span className="view-badge-title">{t('app.pbrTitle')}</span>
                <span className="view-badge-sub">{t('app.pbrSub')}</span>
              </div>
              <div className="right-status-pills">
                {gpuBackend && (
                  <div className={`status-pill ${gpuBackend === 'WebGPU' ? 'webgpu' : 'webgl'}`}>
                    <span className="status-dot" />
                    {gpuBackend}
                  </div>
                )}
              </div>
            </div>

            <RightControls
              config={config}
              style={style}
              lighting={lighting}
              postFX={postFX}
              toggleA={toggleA}
              toggleB={toggleB}
              sliceY={sliceY}
              maxHeight={computeStateBounds(activeState).maxY}
              walkthroughOpen={walkthroughOpen}
              walkthroughRoute={walkthroughRoute}
              walkthroughDuration={compiledWalkthrough?.durationSec ?? 0}
              walkthroughTime={walkthroughTime}
              walkthroughPlaying={walkthroughPlaying}
              exportingVideo={exportingVideo}
              videoProgress={videoProgress}
              onStyleChange={(s) => {
                styleRef.current = s;
                setStyle(s);
              }}
              onLightingChange={(l) => {
                lightingRef.current = l;
                setLighting(l);
              }}
              onTogglePostFX={() =>
                setPostFX((v) => {
                  postFXRef.current = !v;
                  return !v;
                })
              }
              onToggleA={() =>
                setToggleA((v) => {
                  toggleARef.current = !v;
                  return !v;
                })
              }
              onToggleB={() =>
                setToggleB((v) => {
                  toggleBRef.current = !v;
                  return !v;
                })
              }
              onSliceYChange={(val) => {
                sliceYRef.current = val;
                setSliceY(val);
              }}
              onToggleWalkthroughOpen={() => setWalkthroughOpen((v) => !v)}
              onSelectWalkthroughPreset={(preset) =>
                void applyWalkthroughAction({ preset, action: 'seek', seekTimeSec: 0 })
              }
              onWalkthroughPlayPause={() =>
                void applyWalkthroughAction({ action: walkthroughPlaying ? 'pause' : 'play' })
              }
              onWalkthroughStop={() => void applyWalkthroughAction({ action: 'stop' })}
              onWalkthroughSeek={(t) => void applyWalkthroughAction({ action: 'seek', seekTimeSec: t })}
              onWalkthroughSpeedChange={(spd) =>
                void applyWalkthroughAction({ speedMps: spd, action: 'set' })
              }
              onWalkthroughClosedToggle={() => {
                if (!walkthroughRouteRef.current) return;
                void applyWalkthroughAction({
                  closed: !walkthroughRouteRef.current.closed,
                  action: 'set',
                });
              }}
              onWalkthroughCaptureCamera={() => {
                const vp = studioVpRef.current;
                if (!vp) return;
                const pos: [number, number, number] = [
                  Math.round(vp.camera.position.x * 100) / 100,
                  Math.round(vp.camera.position.y * 100) / 100,
                  Math.round(vp.camera.position.z * 100) / 100,
                ];
                const target: [number, number, number] = [
                  Math.round(vp.controls.target.x * 100) / 100,
                  Math.round(vp.controls.target.y * 100) / 100,
                  Math.round(vp.controls.target.z * 100) / 100,
                ];
                const prev = walkthroughRouteRef.current;
                const nextRoute: WalkthroughRoute = prev
                  ? {
                      ...prev,
                      waypoints: [
                        ...prev.waypoints,
                        { id: `wp_${prev.waypoints.length + 1}`, pos, lookAt: target },
                      ],
                    }
                  : {
                      name: 'Camera Route',
                      speedMps: 3.0,
                      eyeHeight: 1.65,
                      fov: Math.round(vp.camera.fov),
                      closed: false,
                      lookAheadMeters: 4.5,
                      curveType: 'centripetal',
                      waypoints: [{ id: 'wp_1', pos, lookAt: target }],
                    };
                setWalkthroughRoute(nextRoute);
              }}
              onWalkthroughPopWaypoint={() => {
                const prev = walkthroughRouteRef.current;
                if (!prev || prev.waypoints.length === 0) return;
                if (prev.waypoints.length <= 1) {
                  void applyWalkthroughAction({ action: 'clear' });
                } else {
                  setWalkthroughRoute({ ...prev, waypoints: prev.waypoints.slice(0, -1) });
                }
              }}
              onWalkthroughClear={() => void applyWalkthroughAction({ action: 'clear' })}
              onExportVideo={() => void exportVideoImpl()}
            />

            <ContactCard
              accent={activeStyleAccent}
              repoSlug={config.repoSlug}
              ready={massingReady && loadSnapshot.warmedUp}
            />
          </div>
        }
      />

      {dragInfo && dragInfo.active && (
        <div
          className={`drag-tooltip ${dragInfo.isCarve ? 'carve' : dragInfo.isSetback ? 'setback' : ''}`}
          style={{ left: dragInfo.screenX, top: dragInfo.screenY }}
        >
          {formatDragLabel(dragInfo.label)}
        </div>
      )}
    </div>
  );
};
