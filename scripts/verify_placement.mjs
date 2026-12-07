#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = mkdtempSync(join(tmpdir(), 'fc-verify-'));
const engineOut = join(tmpDir, 'massingEngine.mjs');
const schemaOut = join(tmpDir, 'sceneSchema.mjs');

try {
  execFileSync(
    join(ROOT, 'node_modules/.bin/esbuild'),
    [
      join(ROOT, 'src/core/massingEngine.ts'),
      '--bundle',
      '--format=esm',
      '--platform=node',
      `--outfile=${engineOut}`,
    ],
    { cwd: ROOT, stdio: 'pipe' }
  );
  execFileSync(
    join(ROOT, 'node_modules/.bin/esbuild'),
    [
      join(ROOT, 'src/core/sceneSchema.ts'),
      '--bundle',
      '--format=esm',
      '--platform=node',
      `--outfile=${schemaOut}`,
    ],
    { cwd: ROOT, stdio: 'pipe' }
  );

  const engine = await import(pathToFileURL(engineOut).href);
  const schema = await import(pathToFileURL(schemaOut).href);

  // 1. Validate snapPlacementFootprint magnetic snap & overlap rejection
  const parisState = engine.createMassingFromBoxes([
    { id: 'paris_1', min: [-5.5, 0, -3.5], max: [5.5, 7.2, 3.5] },
  ]);

  const snappedEast = engine.snapPlacementFootprint(
    parisState.boxes,
    11.0,
    0.0,
    10,
    7,
    10.6,
    1.0,
    1.2
  );
  assert.equal(snappedEast.valid, true, 'East placement should be valid');
  assert.deepEqual(snappedEast.min, [5.5, 0, -3.5], 'Should magnetically snap flush to east & Z edges');
  assert.deepEqual(snappedEast.max, [15.5, 10.6, 3.5]);

  const overlapped = engine.snapPlacementFootprint(
    parisState.boxes,
    0.0,
    0.0,
    10,
    7,
    10.6,
    1.0,
    1.2
  );
  assert.equal(overlapped.valid, false);
  assert.equal(overlapped.reason, 'overlap');

  const outOfHeightBounds = engine.snapPlacementFootprint(
    parisState.boxes,
    20,
    0,
    10,
    7,
    0.04,
    1.0,
    0
  );
  assert.equal(outOfHeightBounds.valid, false);
  assert.equal(outOfHeightBounds.reason, 'bounds');

  // 2. Validate findAutoPlacementBox on paris-cafe across building, road, road x2, plaza
  let cur = parisState;

  const autoBldg = engine.findAutoPlacementBox(cur, 10, 7, 10.6, 'building');
  assert.ok(autoBldg, 'Auto building placement should find a spot');
  cur = engine.applyDeclarativePatch(cur, {
    upsert: [
      {
        id: 'bldg_1',
        min: autoBldg.min,
        max: autoBldg.max,
        lotId: 'lot-bldg-1',
        style: 'style-c',
        interiorType: 'bookstore',
        signText: 'TOKYO BOOKS',
      },
    ],
  }).state;

  const autoRoad1 = engine.findAutoPlacementBox(cur, 20, 8, 0.14, 'road');
  assert.ok(autoRoad1, 'Auto road #1 placement should find a spot');
  cur = engine.applyDeclarativePatch(cur, {
    upsert: [{ id: 'road_1', min: autoRoad1.min, max: autoRoad1.max, lotId: 'lot-road-1', kind: 'road' }],
  }).state;

  const autoRoad2 = engine.findAutoPlacementBox(cur, 20, 8, 0.14, 'road');
  assert.ok(autoRoad2, 'Auto road #2 placement should extend flush from road #1');
  assert.equal(autoRoad2.min[0], autoRoad1.max[0], 'Second auto road should extend flush eastward');
  cur = engine.applyDeclarativePatch(cur, {
    upsert: [{ id: 'road_2', min: autoRoad2.min, max: autoRoad2.max, lotId: 'lot-road-2', kind: 'road' }],
  }).state;

  const autoPlaza = engine.findAutoPlacementBox(cur, 10, 10, 0.14, 'plaza');
  assert.ok(autoPlaza, 'Auto plaza placement should find a spot');
  cur = engine.applyDeclarativePatch(cur, {
    upsert: [{ id: 'plaza_1', min: autoPlaza.min, max: autoPlaza.max, lotId: 'lot-plaza-1', kind: 'plaza' }],
  }).state;

  const parisValidation = schema.validateMassingBoxes(cur.boxes);
  assert.equal(
    parisValidation.valid,
    true,
    `Combined auto-placed scene must be valid: ${JSON.stringify(parisValidation.errors)}`
  );

  // 3. Validate findAutoPlacementBox on a multi-lot district + atrium_void scene (sequentially)
  let districtCur = engine.createMassingFromBoxes([
    { id: 'avenue_main', min: [-36, 0, 15], max: [36, 0.14, 24], lotId: 'avenue', kind: 'road' },
    { id: 'west_mall', min: [-20, 0, -14], max: [20, 14.0, 10], lotId: 'galleria', kind: 'mall' },
    { id: 'mall_atrium', min: [-7, 0, -6], max: [7, 14.0, 4], lotId: 'galleria', kind: 'atrium_void' },
  ]);

  const distBldg = engine.findAutoPlacementBox(districtCur, 10, 7, 10.6, 'building');
  assert.ok(distBldg, 'District auto building placement should succeed');
  districtCur = engine.applyDeclarativePatch(districtCur, {
    upsert: [{ id: 'd_bldg', ...distBldg, lotId: 'lot-d-1', kind: 'building' }],
  }).state;

  const distRoad = engine.findAutoPlacementBox(districtCur, 20, 8, 0.14, 'road');
  assert.ok(distRoad, 'District auto road placement should succeed');
  districtCur = engine.applyDeclarativePatch(districtCur, {
    upsert: [{ id: 'd_road', ...distRoad, lotId: 'lot-d-r', kind: 'road' }],
  }).state;

  const distPlaza = engine.findAutoPlacementBox(districtCur, 10, 10, 0.14, 'plaza');
  assert.ok(distPlaza, 'District auto plaza placement should succeed');
  districtCur = engine.applyDeclarativePatch(districtCur, {
    upsert: [{ id: 'd_plaza', ...distPlaza, lotId: 'lot-d-p', kind: 'plaza' }],
  }).state;

  const distValid = schema.validateMassingBoxes(districtCur.boxes);
  assert.equal(
    distValid.valid,
    true,
    `District placements must validate cleanly: ${JSON.stringify(distValid.errors)}`
  );

  // 4. Validate exposed faces & applyExtrude metadata + road guards
  const testState = engine.createMassingFromBoxes([
    { id: 'road_a', min: [-10, 0, 5.5], max: [10, 0.14, 13.5], lotId: 'lot-road-a', kind: 'road' },
    {
      id: 'bldg_a',
      min: [12, 0, -3.5],
      max: [22, 10.6, 3.5],
      lotId: 'lot-bldg-a',
      style: 'style-c',
      interiorType: 'bookstore',
      signText: 'EAST BOOKS',
    },
    { id: 'void_a', min: [14, 0, -2], max: [18, 10.6, 2], lotId: 'lot-bldg-a', kind: 'atrium_void' },
  ]);

  const exposed = engine.computeExposedFaces(testState);
  const roadTop = exposed.find((f) => f.boxId === 'road_a' && f.dir === '+y');
  const roadEast = exposed.find((f) => f.boxId === 'road_a' && f.dir === '+x');
  const roadBottom = exposed.find((f) => f.boxId === 'road_a' && f.dir === '-y');
  assert.ok(roadTop && !roadTop.locked, 'Road +y should be selectable (unlocked)');
  assert.ok(roadEast && !roadEast.locked, 'Road +x should be selectable (unlocked)');
  assert.ok(!roadBottom || roadBottom.locked, 'Road -y at ground should stay locked');

  const voidUnlocked = exposed.filter((f) => f.boxId === 'void_a' && !f.locked);
  assert.equal(voidUnlocked.length, 0, 'atrium_void must keep all faces locked');

  // Vertical road extrude must be a no-op
  const vertRoadRes = engine.applyExtrude(testState, roadTop, 3.4, 0);
  assert.equal(vertRoadRes.state, testState, 'Vertical extrude on road +y must be blocked');

  // Horizontal road extrude must extend, merge, and preserve kind + lotId
  const horizRoadRes = engine.applyExtrude(testState, roadEast, 2.5, 0);
  const mergedRoad = horizRoadRes.state.boxes.find((b) => b.lotId === 'lot-road-a');
  assert.ok(mergedRoad, 'Extruded road must keep lotId');
  assert.equal(mergedRoad.kind, 'road');
  assert.deepEqual(mergedRoad.min, [-10, 0, 5.5]);
  assert.deepEqual(mergedRoad.max, [12.5, 0.14, 13.5]);

  // Building extrude must preserve style, lotId, interiorType, signText on extruded tier
  const bldgTop = exposed.find((f) => f.boxId === 'bldg_a' && f.dir === '+y');
  assert.ok(bldgTop && !bldgTop.locked);
  const bldgRes = engine.applyExtrude(horizRoadRes.state, bldgTop, 3.4, 1.0);
  const addedUpper = bldgRes.state.boxes.find((b) => b.min[1] >= 10.5);
  assert.ok(addedUpper, 'Setback extrude should create upper tier');
  assert.equal(addedUpper.lotId, 'lot-bldg-a');
  assert.equal(addedUpper.style, 'style-c');
  assert.equal(addedUpper.interiorType, 'bookstore');
  assert.equal(addedUpper.signText, 'EAST BOOKS');

  // 5. FrontDir normalization & CW rotation helpers + validation
  assert.equal(schema.normalizeFrontDir('south'), '+z');
  assert.equal(schema.normalizeFrontDir('NORTH'), '-z');
  assert.equal(schema.normalizeFrontDir('+x'), '+x');
  assert.equal(schema.normalizeFrontDir('west'), '-x');
  assert.equal(schema.normalizeFrontDir('diagonal'), null);

  assert.equal(schema.rotateFrontDirCW('+z', 1), '-x');
  assert.equal(schema.rotateFrontDirCW('+z', 2), '-z');
  assert.equal(schema.rotateFrontDirCW('+z', 3), '+x');
  assert.equal(schema.rotateFrontDirCW('+z', -1), '+x');

  const frontValid = schema.validateMassingBoxes([
    { id: 'f_ok', min: [-5, 0, -4], max: [5, 7.2, 4], frontDir: 'north' },
  ]);
  assert.equal(frontValid.valid, true);
  assert.equal(frontValid.normalizedBoxes[0].frontDir, '-z');

  const frontInvalid = schema.validateMassingBoxes([
    { id: 'f_bad', min: [-5, 0, -4], max: [5, 7.2, 4], frontDir: 'northeast' },
  ]);
  assert.equal(frontInvalid.valid, false);
  assert.equal(frontInvalid.errors[0]?.code, 'INVALID_FRONT_DIR');

  // 6. Patch rotate (180° flip preserving 20x8 footprint + 90° CW + multi-box terraced lot), translate by lotId, and updateMeta
  const lotState = engine.createMassingFromBoxes([
    {
      id: 'base',
      min: [-10, 0, -4],
      max: [10, 3.8, 4],
      lotId: 'lot-complex',
      style: 'style-a',
      interiorType: 'cafe',
      frontDir: '+z',
    },
    {
      id: 'upper_nw',
      min: [-10, 3.8, -4],
      max: [4, 7.2, 1],
      lotId: 'lot-complex',
      style: 'style-a',
      frontDir: '+z',
    },
    {
      id: 'hole',
      min: [-2, 0, -2],
      max: [2, 7.2, 2],
      lotId: 'lot-complex',
      kind: 'atrium_void',
    },
    {
      id: 'neighbor',
      min: [15, 0, -4],
      max: [25, 7.2, 4],
      lotId: 'lot-neighbor',
      style: 'style-b',
    },
  ]);

  // 180° flip of whole complex keeps exact 20x8 base footprint while mirroring upper_nw and flipping frontDir to -z
  const flipped180 = engine.applyDeclarativePatch(lotState, {
    rotate: [{ lotId: 'lot-complex', degrees: 180 }],
  });
  assert.equal(flipped180.errors.length, 0);
  const fBase = flipped180.state.boxes.find((b) => b.id === 'base');
  const fUpper = flipped180.state.boxes.find((b) => b.id === 'upper_nw');
  const fHole = flipped180.state.boxes.find((b) => b.id === 'hole');
  assert.deepEqual(fBase.min, [-10, 0, -4], '180° flip must preserve base 20x8 footprint');
  assert.deepEqual(fBase.max, [10, 3.8, 4]);
  assert.equal(fBase.frontDir, '-z', '180° flip must flip frontDir +z -> -z');
  assert.deepEqual(fUpper.min, [-4, 3.8, -1], '180° flip mirrors NW tier to SE');
  assert.deepEqual(fUpper.max, [10, 7.2, 4]);
  assert.equal(fUpper.frontDir, '-z');
  assert.equal(fHole.frontDir, undefined, 'atrium_void does not receive building frontDir');

  // 90° CW rotation swaps 20x8 base -> 8x20 and turns frontDir +z -> -x
  const rot90 = engine.applyDeclarativePatch(lotState, {
    rotate: [{ lotId: 'lot-complex', degrees: 90 }],
  });
  assert.equal(rot90.errors.length, 0);
  const rBase = rot90.state.boxes.find((b) => b.id === 'base');
  assert.deepEqual(rBase.min, [-4, 0, -10]);
  assert.deepEqual(rBase.max, [4, 3.8, 10]);
  assert.equal(rBase.frontDir, '-x');

  // translate by lotId shifts all member boxes cleanly
  const movedLot = engine.applyDeclarativePatch(flipped180.state, {
    translate: [{ lotId: 'lot-complex', delta: [-3, 0, 2] }],
  });
  assert.equal(movedLot.errors.length, 0);
  assert.deepEqual(movedLot.state.boxes.find((b) => b.id === 'base').min, [-13, 0, -2]);
  assert.deepEqual(movedLot.state.boxes.find((b) => b.id === 'upper_nw').min, [-7, 3.8, 1]);

  // updateMeta updates properties in place & allows clearing optional signText
  const metaRes = engine.applyDeclarativePatch(movedLot.state, {
    updateMeta: [
      {
        lotId: 'lot-complex',
        style: 'shanghai',
        interiorType: 'bookstore',
        frontDir: 'east',
        signText: '外滩书店',
      },
    ],
  });
  assert.equal(metaRes.errors.length, 0);
  const mBase = metaRes.state.boxes.find((b) => b.id === 'base');
  assert.equal(mBase.style, 'style-e');
  assert.equal(mBase.interiorType, 'bookstore');
  assert.equal(mBase.frontDir, '+x');
  assert.equal(mBase.signText, '外滩书店');

  const clearedSign = engine.applyDeclarativePatch(metaRes.state, {
    updateMeta: [{ lotId: 'lot-complex', signText: null }],
  });
  assert.equal(clearedSign.state.boxes.find((b) => b.id === 'base').signText, undefined);

  // 7. snapMoveDelta magnetic edge snap & overlap blocking
  const snapFlush = engine.snapMoveDelta(lotState.boxes, ['base', 'upper_nw', 'hole'], 4.3, 0.2, 1.0, 1.2);
  assert.equal(snapFlush.valid, true);
  assert.equal(snapFlush.dx, 5.0, 'Moving maxX=10 by ~4.3 should snap magnetically flush to neighbor minX=15 (dx=5)');
  assert.equal(snapFlush.dz, 0);

  const snapOverlap = engine.snapMoveDelta(lotState.boxes, ['base', 'upper_nw', 'hole'], 10.0, 0.0, 1.0, 0);
  assert.equal(snapOverlap.valid, false);
  assert.equal(snapOverlap.reason, 'overlap');

  console.log('ALL_PLACEMENT_UNIT_TESTS_PASSED');
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
