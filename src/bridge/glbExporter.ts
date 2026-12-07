import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { SCHEMA_GROUND_STORY_H, SCHEMA_UPPER_STORY_H } from '../core/sceneSchema';

export interface GLBExportOptions {
  maxTextureSize?: number;
  includeLights?: boolean;
  textureFormat?: 'jpeg' | 'png';
  textureQuality?: number;
  groupByStory?: boolean;
}

export interface GLBExportStats {
  meshCount: number;
  triangleCount: number;
  materialCount: number;
  imageCount: number;
  dedupedImagesSaved: number;
  originalBytes: number;
  optimizedBytes: number;
  compressionRatio: number;
  hierarchy: string[];
}

export interface GLBExportResult {
  buffer: ArrayBuffer;
  stats: GLBExportStats;
}

const ROOF_MATERIAL_NAMES = new Set(['batch_roof', 'batch_mansardZinc']);

function isTextureReady(tex: THREE.Texture | null | undefined): tex is THREE.Texture {
  if (!tex || !tex.image) return false;
  const img = tex.image as { width?: number; height?: number; naturalWidth?: number; naturalHeight?: number };
  const w = img.naturalWidth ?? img.width ?? 0;
  const h = img.naturalHeight ?? img.height ?? 0;
  return w > 0 && h > 0;
}

function getTextureTransformSignature(tex: THREE.Texture): string {
  return [
    tex.wrapS,
    tex.wrapT,
    tex.repeat.x.toFixed(4),
    tex.repeat.y.toFixed(4),
    tex.offset.x.toFixed(4),
    tex.offset.y.toFixed(4),
    tex.center.x.toFixed(4),
    tex.center.y.toFixed(4),
    tex.rotation.toFixed(4),
    tex.colorSpace,
    tex.flipY ? 1 : 0,
  ].join('|');
}

function cloneTextureForExport(
  tex: THREE.Texture | null | undefined,
  maxTextureSize: number,
  textureCache: Map<THREE.Texture, THREE.Texture>,
  imageCache: Map<unknown, Map<string, THREE.Texture>>,
  disposables: { dispose: () => void }[]
): THREE.Texture | null {
  if (!isTextureReady(tex)) return null;
  const cached = textureCache.get(tex);
  if (cached) return cached;

  const sig = getTextureTransformSignature(tex);
  let byImage = imageCache.get(tex.image);
  if (!byImage) {
    byImage = new Map();
    imageCache.set(tex.image, byImage);
  }
  const reusable = byImage.get(sig);
  if (reusable) {
    textureCache.set(tex, reusable);
    return reusable;
  }

  const img = tex.image as CanvasImageSource & {
    width?: number;
    height?: number;
    naturalWidth?: number;
    naturalHeight?: number;
  };
  const srcW = img.naturalWidth ?? img.width ?? 0;
  const srcH = img.naturalHeight ?? img.height ?? 0;

  if (maxTextureSize > 0 && (srcW > maxTextureSize || srcH > maxTextureSize)) {
    const scale = maxTextureSize / Math.max(srcW, srcH);
    const dstW = Math.max(1, Math.round(srcW * scale));
    const dstH = Math.max(1, Math.round(srcH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = dstW;
    canvas.height = dstH;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(img, 0, 0, dstW, dstH);
      const resized = new THREE.CanvasTexture(canvas);
      resized.name = tex.name;
      resized.wrapS = tex.wrapS;
      resized.wrapT = tex.wrapT;
      resized.repeat.copy(tex.repeat);
      resized.offset.copy(tex.offset);
      resized.center.copy(tex.center);
      resized.rotation = tex.rotation;
      resized.colorSpace = tex.colorSpace;
      resized.flipY = tex.flipY;
      resized.channel = 0;
      resized.needsUpdate = true;
      textureCache.set(tex, resized);
      byImage.set(sig, resized);
      disposables.push(resized);
      return resized;
    }
  }

  if (tex.channel !== 0) {
    const normalized = tex.clone();
    normalized.channel = 0;
    normalized.needsUpdate = true;
    textureCache.set(tex, normalized);
    byImage.set(sig, normalized);
    disposables.push(normalized);
    return normalized;
  }

  textureCache.set(tex, tex);
  byImage.set(sig, tex);
  return tex;
}

function convertMaterialForGLB(
  rawMat: THREE.Material,
  maxTextureSize: number,
  materialCache: Map<THREE.Material, THREE.Material>,
  textureCache: Map<THREE.Texture, THREE.Texture>,
  imageCache: Map<unknown, Map<string, THREE.Texture>>,
  disposables: { dispose: () => void }[]
): THREE.Material {
  const cached = materialCache.get(rawMat);
  if (cached) return cached;

  const src = rawMat as unknown as {
    name?: string;
    color?: THREE.Color;
    roughness?: number;
    metalness?: number;
    emissive?: THREE.Color;
    emissiveIntensity?: number;
    side?: THREE.Side;
    alphaTest?: number;
    transparent?: boolean;
    opacity?: number;
    depthWrite?: boolean;
    vertexColors?: boolean;
    premultipliedAlpha?: boolean;
    opacityNode?: unknown;
    normalScale?: THREE.Vector2;
    aoMapIntensity?: number;
    map?: THREE.Texture | null;
    normalMap?: THREE.Texture | null;
    roughnessMap?: THREE.Texture | null;
    aoMap?: THREE.Texture | null;
    metalnessMap?: THREE.Texture | null;
    emissiveMap?: THREE.Texture | null;
    alphaMap?: THREE.Texture | null;
    colorNode?: unknown;
  };

  const isWaterShader = src.colorNode != null && src.opacityNode != null;
  const isFresnelGlass =
    !isWaterShader &&
    (src.opacityNode != null ||
      (Boolean(src.premultipliedAlpha) && Boolean(src.transparent) && (src.metalness ?? 0) > 0.9));

  const exportMat = new THREE.MeshStandardMaterial({
    name: src.name || undefined,
    color: isWaterShader
      ? new THREE.Color('#1b859a')
      : src.color
        ? src.color.clone()
        : new THREE.Color('#ffffff'),
    roughness: isWaterShader
      ? 0.08
      : isFresnelGlass
        ? 0.08
        : typeof src.roughness === 'number'
          ? src.roughness
          : 0.7,
    metalness: isWaterShader
      ? 0.12
      : isFresnelGlass
        ? 0.15
        : typeof src.metalness === 'number'
          ? src.metalness
          : 0.0,
    emissive: src.emissive ? src.emissive.clone() : new THREE.Color('#000000'),
    emissiveIntensity: typeof src.emissiveIntensity === 'number' ? src.emissiveIntensity : 1.0,
    side: src.side ?? THREE.FrontSide,
    alphaTest: typeof src.alphaTest === 'number' ? src.alphaTest : 0,
    transparent: isWaterShader || isFresnelGlass ? true : Boolean(src.transparent),
    opacity: isWaterShader ? 0.84 : isFresnelGlass ? 0.28 : typeof src.opacity === 'number' ? src.opacity : 1.0,
    depthWrite: isWaterShader || isFresnelGlass ? false : src.depthWrite ?? true,
    vertexColors: Boolean(src.vertexColors),
  });

  if (src.normalScale) {
    exportMat.normalScale.copy(src.normalScale);
  }
  if (typeof src.aoMapIntensity === 'number') {
    exportMat.aoMapIntensity = src.aoMapIntensity;
  }

  if (!isFresnelGlass && !isWaterShader) {
    exportMat.map = cloneTextureForExport(src.map, maxTextureSize, textureCache, imageCache, disposables);
    exportMat.normalMap = cloneTextureForExport(src.normalMap, maxTextureSize, textureCache, imageCache, disposables);
    exportMat.roughnessMap = cloneTextureForExport(
      src.roughnessMap,
      maxTextureSize,
      textureCache,
      imageCache,
      disposables
    );
    exportMat.aoMap = cloneTextureForExport(src.aoMap, maxTextureSize, textureCache, imageCache, disposables);
    exportMat.metalnessMap = cloneTextureForExport(
      src.metalnessMap,
      maxTextureSize,
      textureCache,
      imageCache,
      disposables
    );
    exportMat.emissiveMap = cloneTextureForExport(
      src.emissiveMap,
      maxTextureSize,
      textureCache,
      imageCache,
      disposables
    );
    exportMat.alphaMap = cloneTextureForExport(src.alphaMap, maxTextureSize, textureCache, imageCache, disposables);
  }

  materialCache.set(rawMat, exportMat);
  disposables.push(exportMat);
  return exportMat;
}

interface TriangleBucketData {
  triangles: [number, number, number][];
}

function buildGeometryFromTriangles(
  srcGeo: THREE.BufferGeometry,
  triangles: [number, number, number][]
): THREE.BufferGeometry {
  const posAttr = srcGeo.attributes.position as THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
  const normAttr = srcGeo.attributes.normal as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
  const uvAttr = srcGeo.attributes.uv as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
  const colAttr = srcGeo.attributes.color as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;

  const oldToNew = new Map<number, number>();
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const colItemSize = colAttr ? colAttr.itemSize : 3;

  const copyVertex = (oldIdx: number): number => {
    const existing = oldToNew.get(oldIdx);
    if (existing !== undefined) return existing;
    const newIdx = positions.length / 3;
    oldToNew.set(oldIdx, newIdx);
    positions.push(posAttr.getX(oldIdx), posAttr.getY(oldIdx), posAttr.getZ(oldIdx));
    if (normAttr) {
      normals.push(normAttr.getX(oldIdx), normAttr.getY(oldIdx), normAttr.getZ(oldIdx));
    }
    if (uvAttr) {
      uvs.push(uvAttr.getX(oldIdx), uvAttr.getY(oldIdx));
    }
    if (colAttr) {
      colors.push(colAttr.getX(oldIdx), colAttr.getY(oldIdx), colAttr.getZ(oldIdx));
      if (colItemSize === 4) {
        colors.push(colAttr.getW(oldIdx));
      }
    }
    return newIdx;
  };

  for (let t = 0; t < triangles.length; t++) {
    const tri = triangles[t];
    indices.push(copyVertex(tri[0]), copyVertex(tri[1]), copyVertex(tri[2]));
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  if (normAttr) {
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  }
  if (uvAttr) {
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  }
  if (colAttr) {
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, colItemSize));
  }

  const vertCount = positions.length / 3;
  const idxArray = vertCount <= 65534 ? new Uint16Array(indices) : new Uint32Array(indices);
  geo.setIndex(new THREE.BufferAttribute(idxArray, 1));
  geo.computeBoundingSphere();
  return geo;
}

function compactGeometryForExport(srcGeo: THREE.BufferGeometry): THREE.BufferGeometry {
  const posAttr = srcGeo.attributes.position as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
  if (!posAttr) return srcGeo.clone();

  // Fast path if already indexed and lacks uv1 and uses Uint16 when small enough
  const hasUv1 = Boolean(srcGeo.attributes.uv1);
  const vertCount = posAttr.count;
  const idx = srcGeo.index;
  const needsIdxCompact = !idx || (vertCount <= 65534 && !(idx.array instanceof Uint16Array));

  if (!hasUv1 && !needsIdxCompact && srcGeo.groups.length === 0) {
    return srcGeo;
  }

  if (srcGeo.groups.length > 0) {
    const cloned = srcGeo.clone();
    cloned.deleteAttribute('uv1');
    if (cloned.index && vertCount <= 65534 && !(cloned.index.array instanceof Uint16Array)) {
      cloned.setIndex(new THREE.BufferAttribute(new Uint16Array(cloned.index.array), 1));
    }
    return cloned;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', srcGeo.attributes.position.clone());
  if (srcGeo.attributes.normal) geo.setAttribute('normal', srcGeo.attributes.normal.clone());
  if (srcGeo.attributes.uv) geo.setAttribute('uv', srcGeo.attributes.uv.clone());
  if (srcGeo.attributes.color) geo.setAttribute('color', srcGeo.attributes.color.clone());

  if (idx) {
    const arr = idx.array;
    const nextArr = vertCount <= 65534 ? new Uint16Array(arr) : new Uint32Array(arr);
    geo.setIndex(new THREE.BufferAttribute(nextArr, 1));
  } else {
    const triCount = Math.floor(vertCount / 3);
    const seq = vertCount <= 65534 ? new Uint16Array(triCount * 3) : new Uint32Array(triCount * 3);
    for (let i = 0; i < seq.length; i++) seq[i] = i;
    geo.setIndex(new THREE.BufferAttribute(seq, 1));
  }
  geo.computeBoundingSphere();
  return geo;
}

function classifyTriangleStory(
  cy: number,
  meshName: string,
  topStoryCeilingY: number | null
): string {
  if (ROOF_MATERIAL_NAMES.has(meshName)) {
    return 'Roof';
  }
  if (topStoryCeilingY !== null && cy > topStoryCeilingY + 0.06) {
    return 'Roof';
  }
  if (cy <= SCHEMA_GROUND_STORY_H + 0.08) {
    return 'Floor_1F';
  }
  const floorIndex = 2 + Math.floor((cy - (SCHEMA_GROUND_STORY_H + 0.08)) / SCHEMA_UPPER_STORY_H);
  return `Floor_${floorIndex}F`;
}

function splitMeshByStory(
  srcMesh: THREE.Mesh,
  topStoryCeilingY: number | null
): Map<string, THREE.BufferGeometry> {
  const geo = srcMesh.geometry;
  const posAttr = geo.attributes.position as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
  const result = new Map<string, THREE.BufferGeometry>();
  if (!posAttr || posAttr.count === 0) return result;

  const yOffset = srcMesh.position.y;
  const buckets = new Map<string, TriangleBucketData>();
  const addTri = (ia: number, ib: number, ic: number) => {
    const cy = (posAttr.getY(ia) + posAttr.getY(ib) + posAttr.getY(ic)) / 3 + yOffset;
    const bucketName = classifyTriangleStory(cy, srcMesh.name, topStoryCeilingY);
    let bucket = buckets.get(bucketName);
    if (!bucket) {
      bucket = { triangles: [] };
      buckets.set(bucketName, bucket);
    }
    bucket.triangles.push([ia, ib, ic]);
  };

  if (geo.index) {
    const arr = geo.index.array;
    for (let i = 0; i + 2 < arr.length; i += 3) {
      addTri(arr[i], arr[i + 1], arr[i + 2]);
    }
  } else {
    for (let i = 0; i + 2 < posAttr.count; i += 3) {
      addTri(i, i + 1, i + 2);
    }
  }

  for (const [bucketName, data] of buckets.entries()) {
    result.set(bucketName, buildGeometryFromTriangles(geo, data.triangles));
  }
  return result;
}

function storyGroupOrderRank(name: string): number {
  const m = /^Floor_(\d+)F$/.exec(name);
  if (m) return Number(m[1]);
  if (name === 'Roof') return 10000;
  if (name === 'Foliage') return 10001;
  return 20000;
}

function estimateTopStoryCeilingY(lotObj: THREE.Object3D): number | null {
  if (lotObj.userData?.isCut === true) return null;
  if (typeof lotObj.userData?.topStoryCeilingY === 'number' && Number.isFinite(lotObj.userData.topStoryCeilingY)) {
    return lotObj.userData.topStoryCeilingY;
  }

  let maxNonRoofY = 0;
  for (const child of lotObj.children) {
    if (!(child as THREE.Mesh).isMesh) continue;
    if (ROOF_MATERIAL_NAMES.has(child.name)) continue;
    const pos = (child as THREE.Mesh).geometry.attributes.position;
    if (!pos) continue;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i) + child.position.y;
      if (y > maxNonRoofY) maxNonRoofY = y;
    }
  }
  if (maxNonRoofY <= SCHEMA_GROUND_STORY_H + 0.15) {
    return SCHEMA_GROUND_STORY_H;
  }
  const upperStories = Math.max(
    0,
    Math.round((maxNonRoofY - 0.65 - SCHEMA_GROUND_STORY_H) / SCHEMA_UPPER_STORY_H)
  );
  return SCHEMA_GROUND_STORY_H + upperStories * SCHEMA_UPPER_STORY_H;
}

function getTriangleCount(geo: THREE.BufferGeometry): number {
  if (geo.index) return Math.round(geo.index.count / 3);
  if (geo.attributes.position) return Math.round(geo.attributes.position.count / 3);
  return 0;
}

function collectHierarchySummary(exportRoot: THREE.Group): string[] {
  const paths: string[] = [];
  for (const child of exportRoot.children) {
    const hasDirectMeshes = child.children.some((c) => (c as THREE.Mesh).isMesh);
    const subGroups = child.children.filter((c) => c.children.length > 0 && !(c as THREE.Mesh).isMesh);
    if (hasDirectMeshes && child.name) {
      paths.push(child.name);
    }
    if (subGroups.length > 0) {
      for (const sg of subGroups) {
        paths.push(`${child.name || 'unnamed'}/${sg.name || 'unnamed'}`);
      }
    } else if (!hasDirectMeshes && child.name) {
      paths.push(child.name);
    }
  }
  return paths;
}

function canvasToBytes(canvas: HTMLCanvasElement, mimeType: 'image/jpeg' | 'image/png', quality?: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error(`Failed to encode image as ${mimeType}`));
          return;
        }
        blob
          .arrayBuffer()
          .then((buf) => resolve(new Uint8Array(buf)))
          .catch(reject);
      },
      mimeType,
      quality
    );
  });
}

async function computeContentHash(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    const copy = bytes.slice();
    const digest = await globalThis.crypto.subtle.digest('SHA-256', copy);
    const arr = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < arr.length; i++) {
      hex += arr[i].toString(16).padStart(2, '0');
    }
    return hex;
  }

  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ bytes[i], 0x85ebca6b) >>> 0;
  }
  return `fnv_${bytes.length}_${h1.toString(16)}_${h2.toString(16)}`;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

function collectMaxTexCoordIndex(gltf: Record<string, unknown>): number {
  let maxCoord = 0;
  const meshes = Array.isArray(gltf.meshes) ? (gltf.meshes as Array<Record<string, unknown>>) : [];
  for (const mesh of meshes) {
    const primitives = Array.isArray(mesh.primitives) ? (mesh.primitives as Array<Record<string, unknown>>) : [];
    for (const prim of primitives) {
      const attrs = (prim.attributes ?? {}) as Record<string, unknown>;
      for (const attrName of Object.keys(attrs)) {
        const m = /^TEXCOORD_(\d+)$/.exec(attrName);
        if (m) {
          const idx = Number(m[1]);
          if (idx > maxCoord) maxCoord = idx;
        }
      }
    }
  }
  return maxCoord;
}

function remapMaterialTextures(
  node: unknown,
  textureRemap: number[],
  maxTexCoordIndex: number,
  parentKey?: string
): void {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      remapMaterialTextures(node[i], textureRemap, maxTexCoordIndex, parentKey);
    }
    return;
  }
  if (!node || typeof node !== 'object') return;

  const obj = node as Record<string, unknown>;
  if (
    parentKey &&
    (parentKey.endsWith('Texture') || parentKey === 'texture') &&
    typeof obj.index === 'number' &&
    obj.index >= 0 &&
    obj.index < textureRemap.length
  ) {
    obj.index = textureRemap[obj.index];
    if (typeof obj.texCoord === 'number' && obj.texCoord > maxTexCoordIndex) {
      obj.texCoord = 0;
    }
    if (obj.texCoord === 0) {
      delete obj.texCoord;
    }
  }

  for (const [k, v] of Object.entries(obj)) {
    if (v && typeof v === 'object') {
      remapMaterialTextures(v, textureRemap, maxTexCoordIndex, k);
    }
  }
}

interface RepackStats {
  imageCount: number;
  dedupedImagesSaved: number;
  originalBytes: number;
  optimizedBytes: number;
}

async function repackOptimizeGLB(
  rawGlb: ArrayBuffer,
  opts: {
    maxTextureSize: number;
    textureFormat: 'jpeg' | 'png';
    textureQuality: number;
  }
): Promise<{ buffer: ArrayBuffer; stats: RepackStats }> {
  const originalBytes = rawGlb.byteLength;
  const view = new DataView(rawGlb);
  if (rawGlb.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) {
    throw new Error('Invalid glTF binary header prior to repack.');
  }

  let cursor = 12;
  let jsonChunkStr = '';
  let rawBinBytes = new Uint8Array(0);

  while (cursor + 8 <= rawGlb.byteLength) {
    const chunkLen = view.getUint32(cursor, true);
    const chunkType = view.getUint32(cursor + 4, true);
    const dataStart = cursor + 8;
    const dataEnd = Math.min(rawGlb.byteLength, dataStart + chunkLen);
    if (chunkType === 0x4e4f534a) {
      jsonChunkStr = new TextDecoder().decode(new Uint8Array(rawGlb, dataStart, dataEnd - dataStart));
    } else if (chunkType === 0x004e4942) {
      rawBinBytes = new Uint8Array(rawGlb, dataStart, dataEnd - dataStart);
    }
    cursor = dataStart + align4(chunkLen);
  }

  if (!jsonChunkStr) {
    throw new Error('Missing JSON chunk in exported GLB.');
  }

  const gltf = JSON.parse(jsonChunkStr) as Record<string, unknown>;
  const oldImages = Array.isArray(gltf.images) ? (gltf.images as Array<Record<string, unknown>>) : [];
  const oldTextures = Array.isArray(gltf.textures) ? (gltf.textures as Array<Record<string, unknown>>) : [];
  const oldBufferViews = Array.isArray(gltf.bufferViews)
    ? (gltf.bufferViews as Array<Record<string, unknown>>)
    : [];

  if (oldImages.length === 0 || oldBufferViews.length === 0) {
    return {
      buffer: rawGlb,
      stats: {
        imageCount: oldImages.length,
        dedupedImagesSaved: 0,
        originalBytes,
        optimizedBytes: rawGlb.byteLength,
      },
    };
  }

  const nonImageBvUsed = new Set<number>();
  const accessors = Array.isArray(gltf.accessors) ? (gltf.accessors as Array<Record<string, unknown>>) : [];
  for (const acc of accessors) {
    if (typeof acc.bufferView === 'number') nonImageBvUsed.add(acc.bufferView);
    const sparse = acc.sparse as Record<string, unknown> | undefined;
    if (sparse && typeof sparse === 'object') {
      const idxObj = sparse.indices as Record<string, unknown> | undefined;
      const valObj = sparse.values as Record<string, unknown> | undefined;
      if (idxObj && typeof idxObj.bufferView === 'number') nonImageBvUsed.add(idxObj.bufferView);
      if (valObj && typeof valObj.bufferView === 'number') nonImageBvUsed.add(valObj.bufferView);
    }
  }

  const imageBvUsed = new Set<number>();
  for (const imgDef of oldImages) {
    if (typeof imgDef.bufferView === 'number') imageBvUsed.add(imgDef.bufferView);
  }

  const newBinParts: Uint8Array[] = [];
  let binByteLen = 0;
  const appendBinAligned = (bytes: Uint8Array): number => {
    const alignedStart = align4(binByteLen);
    if (alignedStart > binByteLen) {
      newBinParts.push(new Uint8Array(alignedStart - binByteLen));
      binByteLen = alignedStart;
    }
    newBinParts.push(bytes);
    binByteLen += bytes.byteLength;
    return alignedStart;
  };

  const newBufferViews: Record<string, unknown>[] = [];
  const oldBvToNewBv = new Map<number, number>();

  for (let bvIdx = 0; bvIdx < oldBufferViews.length; bvIdx++) {
    if (imageBvUsed.has(bvIdx) && !nonImageBvUsed.has(bvIdx)) {
      continue;
    }
    const bv = oldBufferViews[bvIdx];
    const start = typeof bv.byteOffset === 'number' ? bv.byteOffset : 0;
    const len = typeof bv.byteLength === 'number' ? bv.byteLength : 0;
    const slice = rawBinBytes.subarray(start, Math.min(rawBinBytes.byteLength, start + len));
    const nextOffset = appendBinAligned(slice);
    const clonedBv: Record<string, unknown> = { ...bv, buffer: 0, byteOffset: nextOffset, byteLength: slice.byteLength };
    oldBvToNewBv.set(bvIdx, newBufferViews.length);
    newBufferViews.push(clonedBv);
  }

  for (const acc of accessors) {
    if (typeof acc.bufferView === 'number') {
      const mapped = oldBvToNewBv.get(acc.bufferView);
      if (mapped !== undefined) acc.bufferView = mapped;
    }
    const sparse = acc.sparse as Record<string, unknown> | undefined;
    if (sparse && typeof sparse === 'object') {
      const idxObj = sparse.indices as Record<string, unknown> | undefined;
      const valObj = sparse.values as Record<string, unknown> | undefined;
      if (idxObj && typeof idxObj.bufferView === 'number') {
        const mapped = oldBvToNewBv.get(idxObj.bufferView);
        if (mapped !== undefined) idxObj.bufferView = mapped;
      }
      if (valObj && typeof valObj.bufferView === 'number') {
        const mapped = oldBvToNewBv.get(valObj.bufferView);
        if (mapped !== undefined) valObj.bufferView = mapped;
      }
    }
  }

  // Re-encode and SHA-256 deduplicate images
  interface UniqueImageEntry {
    bytes: Uint8Array;
    mimeType: string;
    name?: string;
  }
  const uniqueImages: UniqueImageEntry[] = [];
  const hashBuckets = new Map<string, number[]>();
  const oldImageToUniqueIdx = new Array<number>(oldImages.length);

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  for (let i = 0; i < oldImages.length; i++) {
    const imgDef = oldImages[i];
    if (typeof imgDef.bufferView !== 'number' || imgDef.bufferView < 0 || imgDef.bufferView >= oldBufferViews.length) {
      oldImageToUniqueIdx[i] = uniqueImages.length;
      uniqueImages.push({
        bytes: new Uint8Array(0),
        mimeType: String(imgDef.mimeType || 'image/png'),
        name: typeof imgDef.name === 'string' ? imgDef.name : undefined,
      });
      continue;
    }

    const bv = oldBufferViews[imgDef.bufferView];
    const start = typeof bv.byteOffset === 'number' ? bv.byteOffset : 0;
    const len = typeof bv.byteLength === 'number' ? bv.byteLength : 0;
    const origBytes = rawBinBytes.subarray(start, Math.min(rawBinBytes.byteLength, start + len));
    const origMime = String(imgDef.mimeType || 'image/png');

    let finalBytes: Uint8Array = origBytes;
    let finalMime = origMime;

    if (ctx && typeof createImageBitmap === 'function' && origBytes.byteLength > 0) {
      let bitmap: ImageBitmap | null = null;
      try {
        bitmap = await createImageBitmap(new Blob([origBytes], { type: origMime }));
        const srcW = bitmap.width;
        const srcH = bitmap.height;
        const limit = opts.maxTextureSize > 0 ? opts.maxTextureSize : Math.max(srcW, srcH);
        const scale = srcW > limit || srcH > limit ? limit / Math.max(srcW, srcH) : 1;
        const dstW = Math.max(1, Math.round(srcW * scale));
        const dstH = Math.max(1, Math.round(srcH * scale));
        const resized = dstW !== srcW || dstH !== srcH;

        canvas.width = dstW;
        canvas.height = dstH;
        ctx.clearRect(0, 0, dstW, dstH);
        ctx.drawImage(bitmap, 0, 0, dstW, dstH);

        let hasAlpha = false;
        const rgba = ctx.getImageData(0, 0, dstW, dstH).data;
        for (let p = 3; p < rgba.length; p += 4) {
          if (rgba[p] < 252) {
            hasAlpha = true;
            break;
          }
        }

        if (!hasAlpha && opts.textureFormat === 'jpeg') {
          const jpegBytes = await canvasToBytes(canvas, 'image/jpeg', opts.textureQuality);
          if (resized) {
            const pngBytes = await canvasToBytes(canvas, 'image/png');
            if (jpegBytes.byteLength <= pngBytes.byteLength) {
              finalBytes = jpegBytes;
              finalMime = 'image/jpeg';
            } else {
              finalBytes = pngBytes;
              finalMime = 'image/png';
            }
          } else if (jpegBytes.byteLength < origBytes.byteLength) {
            finalBytes = jpegBytes;
            finalMime = 'image/jpeg';
          }
        } else if (resized) {
          const pngBytes = await canvasToBytes(canvas, 'image/png');
          if (pngBytes.byteLength < origBytes.byteLength || origMime !== 'image/png') {
            finalBytes = pngBytes;
            finalMime = 'image/png';
          }
        }
      } finally {
        bitmap?.close();
      }
    }

    const digest = await computeContentHash(finalBytes);
    const bucketKey = `${finalMime}|${digest}`;
    const candidates = hashBuckets.get(bucketKey);
    let matchedIdx = -1;
    if (candidates) {
      for (const cIdx of candidates) {
        if (bytesEqual(uniqueImages[cIdx].bytes, finalBytes)) {
          matchedIdx = cIdx;
          break;
        }
      }
    }

    if (matchedIdx >= 0) {
      oldImageToUniqueIdx[i] = matchedIdx;
    } else {
      const nextIdx = uniqueImages.length;
      uniqueImages.push({
        bytes: finalBytes,
        mimeType: finalMime,
        name: typeof imgDef.name === 'string' ? imgDef.name : undefined,
      });
      if (candidates) {
        candidates.push(nextIdx);
      } else {
        hashBuckets.set(bucketKey, [nextIdx]);
      }
      oldImageToUniqueIdx[i] = nextIdx;
    }
  }

  // Append unique images into new BIN + rebuild gltf.images
  const newImages: Record<string, unknown>[] = [];
  for (const imgEntry of uniqueImages) {
    if (imgEntry.bytes.byteLength === 0) {
      newImages.push({
        mimeType: imgEntry.mimeType,
        ...(imgEntry.name ? { name: imgEntry.name } : {}),
      });
      continue;
    }
    const byteOffset = appendBinAligned(imgEntry.bytes);
    const bvIdx = newBufferViews.length;
    newBufferViews.push({
      buffer: 0,
      byteOffset,
      byteLength: imgEntry.bytes.byteLength,
    });
    newImages.push({
      bufferView: bvIdx,
      mimeType: imgEntry.mimeType,
      ...(imgEntry.name ? { name: imgEntry.name } : {}),
    });
  }
  gltf.images = newImages;

  // Deduplicate textures referencing canonical image + sampler
  if (oldTextures.length > 0) {
    const newTextures: Record<string, unknown>[] = [];
    const textureKeyMap = new Map<string, number>();
    const oldTexToNewTex = new Array<number>(oldTextures.length);

    for (let t = 0; t < oldTextures.length; t++) {
      const texDef = oldTextures[t];
      const nextSource =
        typeof texDef.source === 'number' && texDef.source >= 0 && texDef.source < oldImageToUniqueIdx.length
          ? oldImageToUniqueIdx[texDef.source]
          : texDef.source;
      const key = JSON.stringify({
        source: nextSource ?? null,
        sampler: texDef.sampler ?? null,
        extensions: texDef.extensions ?? null,
      });
      const existing = textureKeyMap.get(key);
      if (existing !== undefined) {
        oldTexToNewTex[t] = existing;
      } else {
        const clonedTex: Record<string, unknown> = { ...texDef };
        if (typeof nextSource === 'number') {
          clonedTex.source = nextSource;
        }
        const idx = newTextures.length;
        newTextures.push(clonedTex);
        textureKeyMap.set(key, idx);
        oldTexToNewTex[t] = idx;
      }
    }
    gltf.textures = newTextures;

    const maxTexCoordIndex = collectMaxTexCoordIndex(gltf);
    if (Array.isArray(gltf.materials)) {
      remapMaterialTextures(gltf.materials, oldTexToNewTex, maxTexCoordIndex);
    }
  }

  gltf.bufferViews = newBufferViews;

  const alignedBinTotal = align4(binByteLen);
  if (alignedBinTotal > binByteLen) {
    newBinParts.push(new Uint8Array(alignedBinTotal - binByteLen));
    binByteLen = alignedBinTotal;
  }

  const finalBin = new Uint8Array(alignedBinTotal);
  let writePos = 0;
  for (const part of newBinParts) {
    finalBin.set(part, writePos);
    writePos += part.byteLength;
  }

  if (alignedBinTotal > 0) {
    gltf.buffers = [{ byteLength: alignedBinTotal }];
  } else {
    gltf.buffers = [];
  }

  const jsonBytesRaw = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonChunkLen = align4(jsonBytesRaw.byteLength);
  const binChunkTotal = alignedBinTotal > 0 ? 8 + alignedBinTotal : 0;
  const totalGlbBytes = 12 + 8 + jsonChunkLen + binChunkTotal;

  const outBuf = new ArrayBuffer(totalGlbBytes);
  const outView = new DataView(outBuf);
  const outBytes = new Uint8Array(outBuf);

  // Header
  outView.setUint32(0, 0x46546c67, true);
  outView.setUint32(4, 2, true);
  outView.setUint32(8, totalGlbBytes, true);

  // JSON chunk header + payload + space padding
  outView.setUint32(12, jsonChunkLen, true);
  outView.setUint32(16, 0x4e4f534a, true);
  outBytes.set(jsonBytesRaw, 20);
  for (let p = 20 + jsonBytesRaw.byteLength; p < 20 + jsonChunkLen; p++) {
    outBytes[p] = 0x20;
  }

  // BIN chunk
  if (alignedBinTotal > 0) {
    const binHeaderOffset = 20 + jsonChunkLen;
    outView.setUint32(binHeaderOffset, alignedBinTotal, true);
    outView.setUint32(binHeaderOffset + 4, 0x004e4942, true);
    outBytes.set(finalBin, binHeaderOffset + 8);
  }

  return {
    buffer: outBuf,
    stats: {
      imageCount: newImages.length,
      dedupedImagesSaved: Math.max(0, oldImages.length - newImages.length),
      originalBytes,
      optimizedBytes: totalGlbBytes,
    },
  };
}

export async function exportContentRootToGLB(
  contentRoot: THREE.Group,
  options: GLBExportOptions = {}
): Promise<GLBExportResult> {
  const maxTextureSize = options.maxTextureSize ?? 1024;
  const includeLights = options.includeLights ?? false;
  const textureFormat = options.textureFormat ?? 'jpeg';
  const textureQuality = Math.min(1, Math.max(0.1, options.textureQuality ?? 0.84));
  const groupByStory = options.groupByStory ?? true;

  const exportRoot = new THREE.Group();
  exportRoot.name = 'FacadeCrafterScene';

  const materialCache = new Map<THREE.Material, THREE.Material>();
  const textureCache = new Map<THREE.Texture, THREE.Texture>();
  const imageCache = new Map<unknown, Map<string, THREE.Texture>>();
  const disposables: { dispose: () => void }[] = [];

  let meshCount = 0;
  let triangleCount = 0;

  const convertMeshMaterial = (srcMat: THREE.Material | THREE.Material[]): THREE.Material | THREE.Material[] =>
    Array.isArray(srcMat)
      ? srcMat.map((m) =>
          convertMaterialForGLB(m, maxTextureSize, materialCache, textureCache, imageCache, disposables)
        )
      : convertMaterialForGLB(srcMat, maxTextureSize, materialCache, textureCache, imageCache, disposables);

  const addCompactedMesh = (srcMesh: THREE.Mesh, dstParent: THREE.Object3D, forcedName?: string): void => {
    const dstMat = convertMeshMaterial(srcMesh.material);
    const compactGeo = compactGeometryForExport(srcMesh.geometry);
    if (compactGeo !== srcMesh.geometry) disposables.push(compactGeo);
    const dstMesh = new THREE.Mesh(compactGeo, dstMat);
    dstMesh.name = forcedName || srcMesh.name || `mesh_${meshCount}`;
    dstMesh.position.copy(srcMesh.position);
    dstMesh.quaternion.copy(srcMesh.quaternion);
    dstMesh.scale.copy(srcMesh.scale);
    dstParent.add(dstMesh);
    meshCount++;
    triangleCount += getTriangleCount(compactGeo);
  };

  const cloneHierarchyNode = (
    srcObj: THREE.Object3D,
    dstParent: THREE.Object3D,
    insideLotGroup: boolean
  ): void => {
    const hasDirectMeshes = srcObj.children.some((c) => (c as THREE.Mesh).isMesh);
    const isTopLot =
      !insideLotGroup &&
      srcObj !== contentRoot &&
      hasDirectMeshes &&
      srcObj.name !== 'urban_ground' &&
      srcObj.name !== 'Foliage';

    const topStoryCeilingY = isTopLot && groupByStory ? estimateTopStoryCeilingY(srcObj) : null;
    const storyGroups = new Map<string, THREE.Group>();
    const ensureStoryGroup = (storyName: string): THREE.Group => {
      let sg = storyGroups.get(storyName);
      if (!sg) {
        sg = new THREE.Group();
        sg.name = storyName;
        storyGroups.set(storyName, sg);
      }
      return sg;
    };

    for (const child of srcObj.children) {
      if ((child as THREE.Light).isLight) {
        if (includeLights) {
          dstParent.add(child.clone(false));
        }
        continue;
      }

      if ((child as THREE.Mesh).isMesh) {
        const srcMesh = child as THREE.Mesh;
        if (
          isTopLot &&
          groupByStory &&
          !Array.isArray(srcMesh.material) &&
          srcMesh.geometry.groups.length === 0
        ) {
          const dstMat = convertMeshMaterial(srcMesh.material);
          const storyBuckets = splitMeshByStory(srcMesh, topStoryCeilingY);
          for (const [storyName, subGeo] of storyBuckets.entries()) {
            disposables.push(subGeo);
            const sg = ensureStoryGroup(storyName);
            const subMesh = new THREE.Mesh(subGeo, dstMat);
            subMesh.name = `${storyName}_${srcMesh.name || `mesh_${meshCount}`}`;
            subMesh.position.copy(srcMesh.position);
            subMesh.quaternion.copy(srcMesh.quaternion);
            subMesh.scale.copy(srcMesh.scale);
            sg.add(subMesh);
            meshCount++;
            triangleCount += getTriangleCount(subGeo);
          }
          continue;
        }

        addCompactedMesh(srcMesh, dstParent);
        continue;
      }

      if (child.children.length > 0) {
        const isIdentityWrapper =
          child.name === '' &&
          child.position.lengthSq() < 1e-12 &&
          Math.abs(child.quaternion.w - 1) < 1e-6 &&
          Math.abs(child.scale.x - 1) < 1e-6 &&
          Math.abs(child.scale.y - 1) < 1e-6 &&
          Math.abs(child.scale.z - 1) < 1e-6;
        if (isIdentityWrapper) {
          cloneHierarchyNode(child, dstParent, insideLotGroup);
        } else {
          const dstGroup = new THREE.Group();
          dstGroup.name = child.name;
          dstGroup.position.copy(child.position);
          dstGroup.quaternion.copy(child.quaternion);
          dstGroup.scale.copy(child.scale);
          dstParent.add(dstGroup);
          cloneHierarchyNode(child, dstGroup, isTopLot || insideLotGroup);
        }
      }
    }

    if (storyGroups.size > 0) {
      const sortedEntries = Array.from(storyGroups.entries()).sort(
        (a, b) => storyGroupOrderRank(a[0]) - storyGroupOrderRank(b[0])
      );
      const existingNonStory = dstParent.children.slice();
      dstParent.clear();
      for (const [, sg] of sortedEntries) {
        dstParent.add(sg);
      }
      for (const other of existingNonStory) {
        dstParent.add(other);
      }
    }
  };

  cloneHierarchyNode(contentRoot, exportRoot, false);

  if (meshCount === 0) {
    for (const d of disposables) d.dispose();
    throw new Error('Scene has no meshes to export.');
  }

  const hierarchy = collectHierarchySummary(exportRoot);

  try {
    const exporter = new GLTFExporter();
    const rawResult = await exporter.parseAsync(exportRoot, { binary: true });
    if (!(rawResult instanceof ArrayBuffer)) {
      throw new Error('GLTFExporter did not return a binary ArrayBuffer.');
    }

    const repacked = await repackOptimizeGLB(rawResult, {
      maxTextureSize,
      textureFormat,
      textureQuality,
    });

    const header = new Uint8Array(repacked.buffer, 0, Math.min(4, repacked.buffer.byteLength));
    if (
      header.length < 4 ||
      header[0] !== 0x67 ||
      header[1] !== 0x6c ||
      header[2] !== 0x54 ||
      header[3] !== 0x46
    ) {
      throw new Error('Generated buffer does not start with valid glTF magic header.');
    }

    const ratio =
      repacked.stats.originalBytes > 0
        ? Number((repacked.stats.optimizedBytes / repacked.stats.originalBytes).toFixed(4))
        : 1;

    return {
      buffer: repacked.buffer,
      stats: {
        meshCount,
        triangleCount,
        materialCount: materialCache.size,
        imageCount: repacked.stats.imageCount,
        dedupedImagesSaved: repacked.stats.dedupedImagesSaved,
        originalBytes: repacked.stats.originalBytes,
        optimizedBytes: repacked.stats.optimizedBytes,
        compressionRatio: ratio,
        hierarchy,
      },
    };
  } finally {
    for (const d of disposables) d.dispose();
  }
}
