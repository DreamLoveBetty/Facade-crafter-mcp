import * as THREE from 'three/webgpu';
import {
  abs,
  clamp,
  dot,
  float,
  fract,
  length,
  max,
  mix,
  mrt,
  normalView,
  output,
  pass,
  renderOutput,
  screenUV,
  sin,
  smoothstep,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { ao } from 'three/examples/jsm/tsl/display/GTAONode.js';
import { denoise } from 'three/examples/jsm/tsl/display/DenoiseNode.js';
import {
  CustomLookOverride,
  DynamicLightOverride,
  GeneratedSceneResult,
  LightingKey,
  MassingState,
  ProjectConfig,
  StudioLook,
  StyleKey,
} from '../core/types';
import { sanitizeCustomLook } from '../core/sceneSchema';
import { TextureLoadProgress } from '../building/pbrHelpers';

export type GPUBackendKind = 'WebGPU' | 'WebGL2';

export interface StudioLoadSnapshot {
  gpuReady: boolean;
  gpuBackend: GPUBackendKind | null;
  texturesLoaded: number;
  texturesTotal: number;
  hdrisLoaded: number;
  hdrisTotal: number;
  currentAsset: string;
  warmedUp: boolean;
}

export interface ProjectSceneDriver {
  generate: (
    state: MassingState,
    style: StyleKey,
    lighting: LightingKey,
    toggleA: boolean,
    toggleB: boolean,
    lightOverrides?: DynamicLightOverride,
    sliceY?: number | null
  ) => GeneratedSceneResult;
  onLightingChange: (
    style: StyleKey,
    lighting: LightingKey,
    lightOverrides?: DynamicLightOverride
  ) => void;
  setEnvironmentMap: (envMap: THREE.Texture | null) => void;
  dispose: () => void;
}

export interface StudioViewportCallbacks {
  onBackendReady?: (backend: GPUBackendKind) => void;
  onLoadSnapshot?: (snapshot: StudioLoadSnapshot) => void;
}

export interface CaptureFrameOptions {
  width?: number;
  height?: number;
  settleFrames?: number;
}

export interface CapturedFrameResult {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  nonEmpty: boolean;
}

interface PendingCapture {
  framesRemaining: number;
  width?: number;
  height?: number;
  resolve: (res: CapturedFrameResult) => void;
  reject: (err: Error) => void;
  fallbackTimer?: number;
}

function dirFrom(azDeg: number, elDeg: number, out = new THREE.Vector3()): THREE.Vector3 {
  const a = (azDeg * Math.PI) / 180;
  const e = (elDeg * Math.PI) / 180;
  return out.set(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));
}

function sampleCanvasNonEmpty(
  canvas: HTMLCanvasElement,
  backdropHex: string
): boolean {
  const ctx = canvas.getContext('2d');
  if (!ctx || canvas.width === 0 || canvas.height === 0) return false;
  const bg = new THREE.Color(backdropHex);
  const bgR = Math.round(bg.r * 255);
  const bgG = Math.round(bg.g * 255);
  const bgB = Math.round(bg.b * 255);

  const stepX = Math.max(1, Math.floor(canvas.width / 24));
  const stepY = Math.max(1, Math.floor(canvas.height / 24));
  let diffSamples = 0;
  let totalSamples = 0;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let y = 0; y < canvas.height; y += stepY) {
    for (let x = 0; x < canvas.width; x += stepX) {
      const idx = (y * canvas.width + x) * 4;
      const diff =
        Math.abs(img[idx] - bgR) +
        Math.abs(img[idx + 1] - bgG) +
        Math.abs(img[idx + 2] - bgB);
      if (diff > 14) diffSamples++;
      totalSamples++;
    }
  }
  return totalSamples > 0 && diffSamples / totalSamples >= 0.008;
}

export function drawScaledFrameToCanvas(
  srcCanvas: HTMLCanvasElement,
  backdropHex: string,
  reqWidth?: number,
  reqHeight?: number
): { canvas: HTMLCanvasElement; width: number; height: number; nonEmpty: boolean } {
  const srcW = srcCanvas.width || 1;
  const srcH = srcCanvas.height || 1;

  let dstW = srcW;
  let dstH = srcH;
  if (reqWidth && reqHeight) {
    dstW = Math.max(64, Math.min(4096, Math.round(reqWidth)));
    dstH = Math.max(64, Math.min(4096, Math.round(reqHeight)));
  } else if (reqWidth) {
    dstW = Math.max(64, Math.min(4096, Math.round(reqWidth)));
    dstH = Math.max(64, Math.round(dstW * (srcH / srcW)));
  } else if (reqHeight) {
    dstH = Math.max(64, Math.min(4096, Math.round(reqHeight)));
    dstW = Math.max(64, Math.round(dstH * (srcW / srcH)));
  }

  const out = document.createElement('canvas');
  out.width = dstW;
  out.height = dstH;
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = backdropHex;
  ctx.fillRect(0, 0, dstW, dstH);

  // Aspect-fit preserve geometry without stretching
  const scale = Math.min(dstW / srcW, dstH / srcH);
  const drawW = Math.round(srcW * scale);
  const drawH = Math.round(srcH * scale);
  const dx = Math.round((dstW - drawW) * 0.5);
  const dy = Math.round((dstH - drawH) * 0.5);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(srcCanvas, dx, dy, drawW, drawH);

  const nonEmpty = sampleCanvasNonEmpty(out, backdropHex);
  return { canvas: out, width: dstW, height: dstH, nonEmpty };
}

export class WebGPUStudioViewport {
  public readonly camera: THREE.PerspectiveCamera;
  public readonly controls: OrbitControls;

  private container: HTMLElement;
  private config: ProjectConfig;
  private driver: ProjectSceneDriver;
  private renderer: THREE.WebGPURenderer;
  private scene: THREE.Scene;
  private callbacks: StudioViewportCallbacks;
  private rgbeLoader = new RGBELoader();
  private hdriCache = new Map<string, THREE.DataTexture>();

  private keyLight: THREE.DirectionalLight;
  private fillLight: THREE.DirectionalLight;
  private rimLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private uplights: THREE.SpotLight[] = [];

  private postProcessing: THREE.PostProcessing | null = null;
  private aoStrengthUniform = uniform(0.82);
  private gradeTime = uniform(0.0);
  private gradeContrast = uniform(1.07);
  private gradeSaturation = uniform(1.02);
  private gradeVignette = uniform(0.12);
  private gradeGrain = uniform(0.005);
  private gradeTemperature = uniform(0.0);
  private gradeShadowTint = uniform(new THREE.Color('#9aa0a8'));
  private gradeHighlightTint = uniform(new THREE.Color('#ffffff'));
  private gradeSplitTone = uniform(0.03);
  private gradeBackdropColor = uniform(new THREE.Color('#ffffff'));

  private postFXEnabled = true;
  private postFXFailed = false;

  private contentRoot = new THREE.Group();
  private currentBounds = new THREE.Box3();
  private currentTick?: (dt: number, elapsed: number) => void;
  private currentStyle: StyleKey = 'style-a';
  private currentLighting: LightingKey;
  private customLook: CustomLookOverride = {};
  private lastState: MassingState | null = null;
  private lastToggleA = true;
  private lastToggleB = true;
  private lastSliceY: number | null = null;

  private resizeObserver: ResizeObserver;
  private initialized = false;
  private disposed = false;
  private lastFrameTime = performance.now();
  private elapsed = 0;

  private loadState: StudioLoadSnapshot;
  private warmupFramesRemaining = 3;
  private warmupTimer: number | null = null;
  private pendingCaptures: PendingCapture[] = [];
  private walkthroughLocked = false;
  private savedCameraNear: number | null = null;
  private savedMaxPolarAngle: number | null = null;
  private manualSimDt: number | null = null;
  private renderSizeOverride: { width: number; height: number } | null = null;

  constructor(
    container: HTMLElement,
    config: ProjectConfig,
    createDriver: (onTexProgress: (p: TextureLoadProgress) => void) => ProjectSceneDriver,
    callbacks: StudioViewportCallbacks = {}
  ) {
    this.container = container;
    this.config = config;
    this.callbacks = callbacks;
    this.currentLighting = config.defaultLighting;

    const uniqueHdriUrls = Array.from(
      new Set(Object.values(config.lightingLooks).map((l) => l.hdriUrl))
    );

    this.loadState = {
      gpuReady: false,
      gpuBackend: null,
      texturesLoaded: 0,
      texturesTotal: 1,
      hdrisLoaded: 0,
      hdrisTotal: uniqueHdriUrls.length,
      currentAsset: 'Initializing WebGPU backend…',
      warmedUp: false,
    };

    const startLook = config.lightingLooks[this.currentLighting];
    this.scene = new THREE.Scene();
    this.scene.background = null;
    this.scene.fog = null;

    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(
      config.scale.fov ?? 32,
      w / h,
      Math.max(0.05, config.scale.minCamDist * 0.04),
      Math.max(800, config.scale.maxCamDist * 5)
    );
    this.camera.position.set(...config.scale.defaultCamPos);

    this.renderer = new THREE.WebGPURenderer({ antialias: true, alpha: true });
    this.renderer.setClearColor('#000000', 0);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = startLook.tone;
    this.renderer.toneMappingExposure = startLook.exposure;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.minDistance = config.scale.minCamDist;
    this.controls.maxDistance = config.scale.maxCamDist;
    this.controls.target.set(...config.scale.defaultCamTarget);
    this.controls.update();

    this.driver = createDriver((p) => {
      if (this.disposed) return;
      this.loadState.texturesLoaded = p.loaded;
      this.loadState.texturesTotal = Math.max(1, p.total);
      if (p.lastUrl) this.loadState.currentAsset = p.lastUrl;
      this.emitLoadSnapshot();
    });

    this.keyLight = new THREE.DirectionalLight('#fff8f0', 4.0);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.bias = -0.00025;
    this.keyLight.shadow.normalBias = Math.max(0.005, config.scale.gridSize * 0.0003);
    this.keyLight.shadow.radius = 2.2;

    this.fillLight = new THREE.DirectionalLight('#eef1f6', 0.35);
    this.rimLight = new THREE.DirectionalLight('#ffffff', 0.35);
    this.hemiLight = new THREE.HemisphereLight('#eceef0', '#c8c3ba', 0.65);

    for (let i = 0; i < 4; i++) {
      const u = new THREE.SpotLight('#ffc884', 0, config.scale.gridSize * 0.6, Math.PI / 3.5, 0.85, 1.4);
      u.visible = false;
      this.uplights.push(u);
      this.scene.add(u, u.target);
    }

    this.scene.add(this.keyLight, this.keyLight.target, this.fillLight, this.rimLight, this.hemiLight);
    this.scene.add(this.contentRoot);

    this.applyLighting(this.currentLighting);
    this.preloadHdris(uniqueHdriUrls);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    void this.renderer.init().then(() => {
      if (this.disposed) {
        this.renderer.dispose();
        return;
      }
      this.initialized = true;
      this.handleResize();
      this.setupPostProcessing();

      const isWebGPU = Boolean(
        (this.renderer.backend as unknown as { isWebGPUBackend?: boolean })?.isWebGPUBackend
      );
      const backend: GPUBackendKind = isWebGPU ? 'WebGPU' : 'WebGL2';
      this.loadState.gpuReady = true;
      this.loadState.gpuBackend = backend;
      this.callbacks.onBackendReady?.(backend);
      this.emitLoadSnapshot();
      this.renderer.setAnimationLoop(this.renderFrame);
      this.scheduleWarmupPump();
    });
  }

  private scheduleWarmupPump(): void {
    if (this.disposed || this.loadState.warmedUp || this.warmupTimer !== null) return;
    this.warmupTimer = window.setTimeout(() => {
      this.warmupTimer = null;
      if (this.disposed || this.loadState.warmedUp) return;
      this.renderFrame();
      if (!this.loadState.warmedUp) {
        this.scheduleWarmupPump();
      }
    }, 150);
  }

  private getEffectiveBackdropHex(): string {
    return this.customLook.backdropColor ?? '#ffffff';
  }

  private getEffectiveLook(): StudioLook {
    const base = this.config.lightingLooks[this.currentLighting];
    return {
      ...base,
      ...this.customLook,
    };
  }

  private getDynamicLightOverrides(): DynamicLightOverride | undefined {
    const { interiorLightIntensity, lampLightIntensity } = this.customLook;
    if (interiorLightIntensity === undefined && lampLightIntensity === undefined) {
      return undefined;
    }
    return { interiorLightIntensity, lampLightIntensity };
  }

  private setupPostProcessing(): void {
    try {
      const scenePass = pass(this.scene, this.camera);
      scenePass.setMRT(mrt({ output, normal: normalView }));
      const scenePassColor = scenePass.getTextureNode('output');
      const scenePassNormal = scenePass.getTextureNode('normal');
      const scenePassDepth = scenePass.getTextureNode('depth');

      const scaleFactor = Math.max(0.15, Math.min(1.5, this.config.scale.gridSize / 80));
      const aoPass = ao(scenePassDepth, scenePassNormal, this.camera);
      aoPass.resolutionScale = 0.5;
      aoPass.radius.value = 0.55 * scaleFactor;
      aoPass.distanceExponent.value = 1.4;
      aoPass.thickness.value = 1.4 * scaleFactor;
      aoPass.scale.value = 1.0;
      aoPass.samples.value = 16;

      const denoisePass = denoise(aoPass.getTextureNode(), scenePassDepth, scenePassNormal, this.camera);
      denoisePass.radius.value = 6;
      denoisePass.lumaPhi.value = 10;
      denoisePass.depthPhi.value = 2;
      denoisePass.normalPhi.value = 3;

      // Preserve exact MSAA silhouette & glass coverage while compositing over active backdrop
      const alpha = clamp(scenePassColor.a, float(0.0), float(1.0));
      const unpremulRGB = scenePassColor.rgb.div(max(alpha, float(0.0001)));

      const aoFactor = mix(float(1.0), denoisePass.r, this.aoStrengthUniform);
      const litWithAO = vec4(unpremulRGB.mul(aoFactor), float(1.0));
      const displayNode = renderOutput(litWithAO);

      const lumaCoeff = vec3(0.2126, 0.7152, 0.0722);
      const dir = screenUV.sub(vec2(0.5, 0.5));
      const wb = vec3(
        float(1.0).add(this.gradeTemperature.mul(0.35)),
        float(1.0).add(this.gradeTemperature.mul(0.05)),
        float(1.0).sub(this.gradeTemperature.mul(0.4))
      );
      const colWB = displayNode.rgb.mul(wb);
      const luma0 = dot(colWB, lumaCoeff);
      const toned = mix(this.gradeShadowTint, this.gradeHighlightTint, smoothstep(0.05, 0.75, luma0));
      const tonedLuma = max(dot(toned, lumaCoeff), float(0.001));
      const colSplit = mix(colWB, colWB.mul(toned).div(tonedLuma), this.gradeSplitTone);
      const colContrast = colSplit.sub(0.5).mul(this.gradeContrast).add(0.5);
      const luma1 = dot(colContrast, lumaCoeff);
      const colSat = mix(vec3(luma1), colContrast, this.gradeSaturation);
      const vig = smoothstep(0.35, 0.95, length(dir.mul(vec2(1.0, 0.8))).mul(1.25));
      const colVig = colSat.mul(float(1.0).sub(vig.mul(this.gradeVignette)));
      const grainSeed = screenUV.mul(1.7).add(fract(this.gradeTime.mul(7.13)));
      const grainNoise = fract(sin(dot(grainSeed, vec2(12.9898, 78.233))).mul(43758.5453)).sub(0.5);
      const midWeight = float(0.4).add(float(0.6).mul(float(1.0).sub(abs(luma1.sub(0.5)).mul(2.0))));
      const colGraded = clamp(colVig.add(grainNoise.mul(this.gradeGrain).mul(midWeight)), 0.0, 1.0);

      const finalRGB = mix(this.gradeBackdropColor, colGraded, alpha);

      const pp = new THREE.PostProcessing(this.renderer);
      pp.outputColorTransform = false;
      pp.outputNode = vec4(finalRGB, float(1.0));
      this.postProcessing = pp;
    } catch {
      this.postProcessing = null;
      this.postFXFailed = true;
    }
  }

  public setPostFXEnabled(enabled: boolean): void {
    this.postFXEnabled = enabled;
    this.aoStrengthUniform.value = enabled ? 0.82 : 0.0;
  }

  public setFov(fov: number): void {
    const clamped = Math.max(15, Math.min(85, fov));
    if (Math.abs(this.camera.fov - clamped) > 0.01) {
      this.camera.fov = clamped;
      this.camera.updateProjectionMatrix();
    }
  }

  public setWalkthroughControlLock(locked: boolean): void {
    if (this.walkthroughLocked === locked) return;
    this.walkthroughLocked = locked;
    if (locked) {
      this.savedCameraNear = this.camera.near;
      this.savedMaxPolarAngle = this.controls.maxPolarAngle;
      this.camera.near = 0.08;
      this.camera.updateProjectionMatrix();
      this.controls.enabled = false;
    } else {
      if (this.savedCameraNear !== null) {
        this.camera.near = this.savedCameraNear;
        this.camera.updateProjectionMatrix();
        this.savedCameraNear = null;
      }
      if (this.savedMaxPolarAngle !== null) {
        this.controls.maxPolarAngle = this.savedMaxPolarAngle;
        this.savedMaxPolarAngle = null;
      }
      this.controls.enabled = true;
    }
  }

  public setWalkthroughPose(
    pos: [number, number, number],
    target: [number, number, number],
    fov: number
  ): void {
    this.camera.position.set(pos[0], pos[1], pos[2]);
    this.setFov(fov);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(target[0], target[1], target[2]);
    this.controls.target.set(target[0], target[1], target[2]);
  }

  public async captureDeterministicFrame(
    opts: CaptureFrameOptions & { simDt?: number } = {}
  ): Promise<CapturedFrameResult> {
    if (typeof opts.simDt === 'number' && opts.simDt > 0) {
      this.manualSimDt = opts.simDt;
    }
    try {
      return await this.captureFrame({
        width: opts.width,
        height: opts.height,
        settleFrames: opts.settleFrames ?? 1,
      });
    } finally {
      this.manualSimDt = null;
    }
  }

  public setCustomLook(override: CustomLookOverride | null, merge = true): CustomLookOverride {
    if (!override) {
      this.customLook = {};
    } else {
      const clean = sanitizeCustomLook(override);
      this.customLook = merge ? { ...this.customLook, ...clean } : clean;
    }
    this.applyLighting(this.currentLighting);
    return { ...this.customLook };
  }

  public getCustomLook(): CustomLookOverride {
    return { ...this.customLook };
  }

  public getContentRoot(): THREE.Group {
    return this.contentRoot;
  }

  private emitLoadSnapshot(): void {
    this.callbacks.onLoadSnapshot?.({ ...this.loadState });
  }

  private preloadHdris(urls: string[]): void {
    let completed = 0;
    for (const url of urls) {
      this.rgbeLoader.load(
        url,
        (hdrTex) => {
          if (this.disposed) {
            hdrTex.dispose();
            return;
          }
          hdrTex.mapping = THREE.EquirectangularReflectionMapping;
          this.hdriCache.set(url, hdrTex);
          const curLook = this.config.lightingLooks[this.currentLighting];
          if (curLook.hdriUrl === url) {
            this.scene.environment = hdrTex;
            this.scene.background = null;
            this.driver.setEnvironmentMap(hdrTex);
          }
          completed++;
          this.loadState.hdrisLoaded = completed;
          this.loadState.currentAsset = url;
          this.emitLoadSnapshot();
        },
        undefined,
        () => {
          if (this.disposed) return;
          completed++;
          this.loadState.hdrisLoaded = completed;
          this.emitLoadSnapshot();
        }
      );
    }
  }

  public applyLighting(key: LightingKey): void {
    this.currentLighting = key;
    const L = this.getEffectiveLook();

    this.renderer.toneMapping = L.tone;
    this.renderer.toneMappingExposure = L.exposure;
    this.scene.environmentIntensity = L.envIntensity;
    this.scene.background = null;

    if (this.customLook.fogDensity && this.customLook.fogDensity > 0.0001) {
      this.scene.fog = new THREE.FogExp2(L.fogColor, this.customLook.fogDensity);
    } else {
      this.scene.fog = null;
    }

    const backdropHex = this.getEffectiveBackdropHex();
    const srgbBackdrop = new THREE.Color(backdropHex).convertLinearToSRGB();
    this.gradeBackdropColor.value.copy(srgbBackdrop);
    this.container.style.background = backdropHex;

    this.gradeContrast.value = L.contrast;
    this.gradeSaturation.value = L.saturation;
    this.gradeVignette.value = L.vignette;
    this.gradeGrain.value = L.grain;
    this.gradeTemperature.value = L.temperature;
    this.gradeShadowTint.value.set(L.shadowTint);
    this.gradeHighlightTint.value.set(L.highlightTint);
    this.gradeSplitTone.value = L.splitTone;

    const cached = this.hdriCache.get(L.hdriUrl);
    if (cached) {
      this.scene.environment = cached;
      this.driver.setEnvironmentMap(cached);
    }

    this.driver.onLightingChange(this.currentStyle, key, this.getDynamicLightOverrides());
    this.positionStudioLights();
  }

  private positionStudioLights(): void {
    const L = this.getEffectiveLook();
    const center = new THREE.Vector3(...this.config.scale.defaultCamTarget);
    const size = new THREE.Vector3(
      this.config.scale.gridSize * 0.2,
      this.config.scale.gridSize * 0.12,
      this.config.scale.gridSize * 0.2
    );
    if (!this.currentBounds.isEmpty()) {
      this.currentBounds.getCenter(center);
      this.currentBounds.getSize(size);
      center.y = Math.max(size.y * 0.42, 0.2);
    }

    const r = Math.max(1.5, 0.5 * Math.hypot(size.x, size.z, size.y));
    const dist = Math.max(r * 3.0, this.config.scale.gridSize * 0.35);

    this.keyLight.color.set(L.keyColor);
    this.keyLight.intensity = L.keyIntensity;
    this.keyLight.position.copy(center).addScaledVector(dirFrom(L.keyAzimuth, L.keyElevation), dist);
    this.keyLight.target.position.copy(center);
    this.keyLight.target.updateMatrixWorld();
    this.keyLight.shadow.radius = L.keySoftness;

    const reach = Math.min(110, Math.max(r * 1.5, 24));
    this.keyLight.shadow.normalBias = Math.min(0.12, Math.max(0.008, reach * 0.0008));
    const cam = this.keyLight.shadow.camera;
    cam.left = -reach;
    cam.right = reach;
    cam.top = reach;
    cam.bottom = -reach;
    cam.near = Math.max(dist - reach * 2.2, 0.2);
    cam.far = dist + reach * 2.6;
    cam.updateProjectionMatrix();

    this.fillLight.color.set(L.fillColor);
    this.fillLight.intensity = L.fillIntensity;
    this.fillLight.position.copy(center).addScaledVector(dirFrom(L.fillAzimuth, L.fillElevation), dist);

    this.rimLight.color.set(L.rimColor);
    this.rimLight.intensity = L.rimIntensity;
    this.rimLight.position.copy(center).addScaledVector(dirFrom(L.rimAzimuth, L.rimElevation), dist);

    this.hemiLight.color.set(L.skyColor);
    this.hemiLight.groundColor.set(L.groundColor);
    this.hemiLight.intensity = L.hemiIntensity;

    const hw = Math.max(1.2, size.x * 0.5);
    const hl = Math.max(1.2, size.z * 0.5);
    const pad = Math.max(0.9, r * 0.22);
    const spots: [number, number, number, number][] = [
      [center.x, center.z + hl + pad, center.x, center.z + hl * 0.6],
      [center.x, center.z - hl - pad, center.x, center.z - hl * 0.6],
      [center.x + hw + pad, center.z, center.x + hw * 0.6, center.z],
      [center.x - hw - pad, center.z, center.x - hw * 0.6, center.z],
    ];
    this.uplights.forEach((u, i) => {
      const [px, pz, tx, tz] = spots[i];
      u.position.set(px, Math.max(0.18, size.y * 0.08), pz);
      u.target.position.set(tx, Math.max(0.5, size.y * 0.6), tz);
      u.target.updateMatrixWorld();
      u.color.set(L.uplightColor);
      u.distance = Math.max(6, r * 3.5);
      u.intensity = L.uplights * Math.max(3.5, r * 1.4);
      u.visible = L.uplights > 0.001;
    });
  }

  public updateContent(
    state: MassingState,
    style: StyleKey,
    toggleA: boolean,
    toggleB: boolean,
    sliceY: number | null = null
  ): void {
    this.lastState = state;
    this.currentStyle = style;
    this.lastToggleA = toggleA;
    this.lastToggleB = toggleB;
    this.lastSliceY = sliceY;

    while (this.contentRoot.children.length > 0) {
      const child = this.contentRoot.children[0];
      this.contentRoot.remove(child);
      child.traverse((obj) => {
        if ((obj as THREE.Mesh).geometry && !obj.userData.sharedLotGeometry) {
          (obj as THREE.Mesh).geometry.dispose();
        }
      });
    }

    const overrides = this.getDynamicLightOverrides();
    this.driver.onLightingChange(style, this.currentLighting, overrides);
    const res = this.driver.generate(state, style, this.currentLighting, toggleA, toggleB, overrides, sliceY);
    this.contentRoot.add(res.group);
    this.currentBounds.copy(res.bounds);
    this.currentTick = res.onTick;

    // Guarantee explicit envMap on cached materials for Three r172 WebGPU
    const cachedHdri = this.hdriCache.get(this.config.lightingLooks[this.currentLighting].hdriUrl);
    if (cachedHdri) this.driver.setEnvironmentMap(cachedHdri);

    this.positionStudioLights();
  }

  public isFullyWarmedUp(): boolean {
    return this.loadState.warmedUp;
  }

  public captureFrame(opts: CaptureFrameOptions = {}): Promise<CapturedFrameResult> {
    if (this.disposed || !this.initialized) {
      return Promise.reject(new Error('Studio viewport is not initialized yet.'));
    }
    const settleFrames = Math.max(1, opts.settleFrames ?? 2);
    return new Promise<CapturedFrameResult>((resolve, reject) => {
      const entry: PendingCapture = {
        framesRemaining: settleFrames,
        width: opts.width,
        height: opts.height,
        resolve,
        reject,
      };
      // If browser tab is backgrounded (rAF throttled), drive renders explicitly via timer
      const tickFallback = () => {
        if (this.disposed || !this.pendingCaptures.includes(entry)) return;
        this.renderFrame();
        if (this.pendingCaptures.includes(entry)) {
          entry.fallbackTimer = window.setTimeout(tickFallback, 60);
        }
      };
      entry.fallbackTimer = window.setTimeout(tickFallback, 120);
      this.pendingCaptures.push(entry);
    });
  }

  public setRenderSizeOverride(width: number | null, height: number | null): void {
    if (width && height) {
      const w = Math.max(64, Math.round(width));
      const h = Math.max(64, Math.round(height));
      this.renderSizeOverride = { width: w, height: h };
      this.renderer.setPixelRatio(1);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h, false);
    } else {
      this.renderSizeOverride = null;
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      this.handleResize();
    }
  }

  private handleResize(): void {
    if (this.renderSizeOverride) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  private flushPendingCaptures(): void {
    if (this.pendingCaptures.length === 0) return;
    const backdropHex = this.getEffectiveBackdropHex();
    const remaining: PendingCapture[] = [];
    for (const cap of this.pendingCaptures) {
      cap.framesRemaining--;
      if (cap.framesRemaining > 0) {
        remaining.push(cap);
        continue;
      }
      if (cap.fallbackTimer !== undefined) {
        window.clearTimeout(cap.fallbackTimer);
      }
      try {
        const res = drawScaledFrameToCanvas(
          this.renderer.domElement,
          backdropHex,
          cap.width,
          cap.height
        );
        cap.resolve(res);
      } catch (err) {
        cap.reject(err instanceof Error ? err : new Error(String(err)));
      }
    }
    this.pendingCaptures = remaining;
  }

  private renderFrame = (): void => {
    if (this.disposed || !this.initialized) return;

    const now = performance.now();
    const dt =
      this.manualSimDt !== null
        ? this.manualSimDt
        : Math.min(0.1, (now - this.lastFrameTime) / 1000);
    this.lastFrameTime = now;
    if (this.manualSimDt !== null) {
      this.manualSimDt = 0;
    }
    this.elapsed += dt;
    this.gradeTime.value += dt;

    if (!this.walkthroughLocked) {
      this.controls.update();
    }
    this.currentTick?.(dt, this.elapsed);

    if (this.postProcessing && this.postFXEnabled && !this.postFXFailed) {
      try {
        this.postProcessing.render();
      } catch {
        this.postFXFailed = true;
        this.renderer.render(this.scene, this.camera);
      }
    } else {
      this.renderer.render(this.scene, this.camera);
    }

    this.flushPendingCaptures();

    if (
      !this.loadState.warmedUp &&
      this.loadState.gpuReady &&
      this.loadState.texturesLoaded >= this.loadState.texturesTotal &&
      this.loadState.hdrisLoaded >= this.loadState.hdrisTotal &&
      this.contentRoot.children.length > 0
    ) {
      this.warmupFramesRemaining--;
      if (this.warmupFramesRemaining <= 0) {
        this.loadState.warmedUp = true;
        this.loadState.currentAsset = 'Studio Ready';
        if (this.warmupTimer !== null) {
          window.clearTimeout(this.warmupTimer);
          this.warmupTimer = null;
        }
        this.emitLoadSnapshot();
      }
    }
    void this.lastState; void this.lastToggleA; void this.lastToggleB; void this.lastSliceY;
  };

  public dispose(): void {
    this.disposed = true;
    if (this.warmupTimer !== null) {
      window.clearTimeout(this.warmupTimer);
      this.warmupTimer = null;
    }
    for (const cap of this.pendingCaptures) {
      if (cap.fallbackTimer !== undefined) window.clearTimeout(cap.fallbackTimer);
      cap.reject(new Error('Studio viewport disposed before capture completed.'));
    }
    this.pendingCaptures = [];
    this.resizeObserver.disconnect();
    while (this.contentRoot.children.length > 0) {
      const child = this.contentRoot.children[0];
      this.contentRoot.remove(child);
      child.traverse((obj) => {
        if ((obj as THREE.Mesh).geometry && !obj.userData.sharedLotGeometry) {
          (obj as THREE.Mesh).geometry.dispose();
        }
      });
    }
    for (const tex of this.hdriCache.values()) tex.dispose();
    this.hdriCache.clear();
    this.driver.dispose();
    this.controls.dispose();
    this.postProcessing = null;
    if (this.initialized) {
      this.renderer.setAnimationLoop(null);
      this.renderer.dispose();
    }
    if (this.renderer.domElement.parentElement) {
      this.renderer.domElement.parentElement.removeChild(this.renderer.domElement);
    }
  }
}
