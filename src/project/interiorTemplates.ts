import { InteriorType, StyleKey } from '../core/types';
import { BotanicalFoliageBatcher, FoliagePaletteKind } from '../building/geometryBatcher';
import { MaterialGeometryBatcher } from '../building/geometryBatcher';
import { ShopMatKey } from './materials';

export interface InteriorZoneRect {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

export function resolveFloorInteriorType(
  explicit: InteriorType | undefined,
  storyIndex: number,
  isMall: boolean
): InteriorType {
  if (explicit) return explicit;
  if (!isMall) return storyIndex === 0 ? 'cafe' : 'office';
  const mod = storyIndex % 4;
  if (mod === 0) return 'boutique';
  if (mod === 1) return 'bookstore';
  if (mod === 2) return 'food_court';
  return 'gallery';
}

function getFoliagePalette(style: StyleKey): FoliagePaletteKind {
  if (style === 'style-a' || style === 'style-e') return 'olive';
  if (style === 'style-b' || style === 'style-d') return 'emerald';
  return 'fern';
}

/**
 * Populates a floor zone or shop bay with detailed furniture/fixtures tailored to its InteriorType.
 */
export function buildTypedInteriorZone(
  b: MaterialGeometryBatcher<ShopMatKey>,
  foliage: BotanicalFoliageBatcher,
  rect: InteriorZoneRect,
  floorTop: number,
  storyH: number,
  sliceY: number | null,
  isSlicedTop: boolean,
  interiorType: InteriorType,
  style: StyleKey,
  seedOffset = 0
): number {
  const w = rect.x1 - rect.x0;
  const d = rect.z1 - rect.z0;
  if (w < 1.8 || d < 1.8 || storyH < 0.75) return 0;

  const cx = (rect.x0 + rect.x1) * 0.5;
  const cz = (rect.z0 + rect.z1) * 0.5;
  const ceilingClamp = isSlicedTop && sliceY != null ? sliceY - 0.06 : floorTop + storyH - 0.22;
  const clampY = (y: number) => Math.min(y, ceilingClamp);
  let tableCount = 0;

  if (interiorType === 'bookstore') {
    // Timber bookshelf aisles + colorful book rows + central wooden reading table with glowing lamps
    const aisleCount = w >= 6.0 ? 2 : 1;
    const shelfH = clampY(floorTop + 2.25);
    for (let a = 0; a < aisleCount; a++) {
      const sx = aisleCount === 1 ? rect.x0 + 1.15 : rect.x0 + 1.2 + a * (w - 2.4);
      const sd = Math.min(d - 1.4, 3.2);
      const sz0 = cz - sd * 0.5;
      const sz1 = cz + sd * 0.5;
      b.addBox('accentWood', sx - 0.22, floorTop, sz0, sx + 0.22, shelfH, sz1, 1.1);
      for (const lv of [0.48, 1.02, 1.56]) {
        const ly = floorTop + lv;
        if (ly + 0.28 >= ceilingClamp) break;
        b.addBox('counterTop', sx - 0.26, ly - 0.03, sz0 - 0.02, sx + 0.26, ly, sz1 + 0.02, 1.0);
        const bookN = Math.max(3, Math.floor(sd / 0.42));
        for (let k = 0; k < bookN; k++) {
          const bz = sz0 + 0.16 + ((sd - 0.32) * k) / Math.max(1, bookN - 1);
          const pick = (k + a + seedOffset) % 3;
          const bMat: ShopMatKey = pick === 0 ? 'chairAccent' : pick === 1 ? 'curtain' : 'bottleAmber';
          b.addBox(bMat, sx - 0.24, ly, bz - 0.12, sx + 0.24, clampY(ly + 0.26), bz + 0.12, 0.5);
        }
      }
    }

    // Center communal oak reading table + glowing brass library lamps
    const tblW = Math.min(w * 0.42, 2.6);
    const tblD = Math.min(d * 0.42, 1.35);
    b.addBeveledBox('counterWood', cx - tblW * 0.5, floorTop + 0.72, cz - tblD * 0.5, cx + tblW * 0.5, clampY(floorTop + 0.78), cz + tblD * 0.5, 0.015, 1.0);
    for (const lx of [cx - tblW * 0.34, cx + tblW * 0.34]) {
      b.addCylinder('brass', lx, floorTop, clampY(floorTop + 0.72), cz - tblD * 0.32, 0.035, 0.025, 8);
      if (floorTop + 1.18 < ceilingClamp) {
        b.addCylinder('brass', lx, floorTop + 0.78, floorTop + 1.08, cz, 0.02, 0.02, 8);
        b.addSphere('warmGlow', lx, floorTop + 1.12, cz, 0.09, 10, 8);
      }
    }
    tableCount += 2;
  } else if (interiorType === 'boutique') {
    // Luxury retail fashion & concept boutique: perimeter brass garment rails, illuminated center island, ottomans
    const railTop = clampY(floorTop + 1.62);
    if (w >= 2.8 && railTop > floorTop + 0.8) {
      for (const rz of [rect.z0 + 0.65, rect.z1 - 0.65]) {
        const rw = Math.min(w - 1.2, 3.4);
        const rx0 = cx - rw * 0.5;
        const rx1 = cx + rw * 0.5;
        b.addCylinder('brass', rx0, floorTop, railTop, rz, 0.022, 0.022, 8);
        b.addCylinder('brass', rx1, floorTop, railTop, rz, 0.022, 0.022, 8);
        b.addOrientedCylinder('brass', [rx0, railTop, rz], [rx1, railTop, rz], 0.022, 0.022, 8);
        const gCount = Math.max(3, Math.floor(rw / 0.38));
        for (let g = 0; g < gCount; g++) {
          const gx = rx0 + 0.25 + ((rw - 0.5) * g) / Math.max(1, gCount - 1);
          const gMat: ShopMatKey = g % 3 === 0 ? 'curtain' : g % 3 === 1 ? 'chairAccent' : 'iron';
          b.addBox(gMat, gx - 0.04, clampY(floorTop + 0.68), rz - 0.18, gx + 0.04, clampY(railTop - 0.06), rz + 0.18, 0.6);
        }
      }
    }

    // Center marble display plinth + backlit showcase vitrine
    const cw = Math.min(w * 0.44, 2.2);
    const cd = Math.min(d * 0.34, 1.05);
    b.addBox('counterWood', cx - cw * 0.5, floorTop, cz - cd * 0.5, cx + cw * 0.5, clampY(floorTop + 0.86), cz + cd * 0.5, 1.0);
    b.addBeveledBox('counterTop', cx - cw * 0.54, floorTop + 0.86, cz - cd * 0.54, cx + cw * 0.54, clampY(floorTop + 0.93), cz + cd * 0.54, 0.015, 1.0);
    b.addBox('warmGlow', cx - cw * 0.46, floorTop + 0.80, cz - cd * 0.46, cx + cw * 0.46, clampY(floorTop + 0.85), cz + cd * 0.46, 0.6);
    b.addCylinder('porcelain', cx - cw * 0.22, floorTop + 0.93, clampY(floorTop + 1.18), cz, 0.07, 0.09, 12);
    b.addCylinder('bottleAmber', cx + cw * 0.22, floorTop + 0.93, clampY(floorTop + 1.20), cz, 0.055, 0.04, 10);

    // Velvet try-on ottoman bench
    if (d >= 3.2) {
      b.addBeveledBox('chairAccent', cx - 0.55, floorTop, cz + cd * 0.85, cx + 0.55, clampY(floorTop + 0.44), cz + cd * 0.85 + 0.48, 0.04, 0.8);
      tableCount += 1;
    }
  } else if (interiorType === 'food_court') {
    // Open kitchen food-court counters along rear + illuminated menu fascia + dining table cluster
    const barZ = rect.z0 + 0.95;
    const barW = Math.min(w - 0.9, 4.4);
    b.addBox('counterWood', cx - barW * 0.5, floorTop, barZ - 0.36, cx + barW * 0.5, clampY(floorTop + 1.0), barZ + 0.36, 1.2);
    b.addBeveledBox('counterTop', cx - barW * 0.54, floorTop + 1.0, barZ - 0.4, cx + barW * 0.54, clampY(floorTop + 1.06), barZ + 0.42, 0.015, 1.2);
    b.addBox('warmGlow', cx - barW * 0.48, floorTop + 0.92, barZ + 0.35, cx + barW * 0.48, clampY(floorTop + 0.97), barZ + 0.40, 0.8);
    if (!isSlicedTop && floorTop + 2.55 < ceilingClamp) {
      // Kitchen exhaust canopy hood + glowing backlit menu board
      b.addBox('steel', cx - barW * 0.46, floorTop + 2.25, barZ - 0.55, cx + barW * 0.46, floorTop + 2.65, barZ + 0.25, 1.0);
      b.addBox('fasciaSign', cx - barW * 0.42, floorTop + 2.28, barZ + 0.25, cx + barW * 0.42, floorTop + 2.58, barZ + 0.30, 1.0);
    }

    // Dining tables grid in front of kitchen counter
    const cols = Math.max(1, Math.min(3, Math.floor((w - 0.8) / 1.95)));
    const rows = Math.max(1, Math.min(2, Math.floor((rect.z1 - barZ - 0.8) / 1.8)));
    for (let r = 0; r < rows; r++) {
      const tz = barZ + 1.45 + r * 1.75;
      if (tz > rect.z1 - 0.7) break;
      for (let c = 0; c < cols; c++) {
        const tx = cols === 1 ? cx : rect.x0 + 1.2 + ((w - 2.4) * c) / Math.max(1, cols - 1);
        b.addCylinder('iron', tx, floorTop, clampY(floorTop + 0.74), tz, 0.04, 0.04, 10);
        b.addCylinder('counterTop', tx, clampY(floorTop + 0.74), clampY(floorTop + 0.78), tz, 0.46, 0.46, 16);
        for (const chDx of [-0.54, 0.54]) {
          b.addBox('chairAccent', tx + chDx - 0.18, floorTop, tz - 0.18, tx + chDx + 0.18, clampY(floorTop + 0.45), tz + 0.18, 0.6);
        }
        tableCount++;
      }
    }
  } else if (interiorType === 'gallery') {
    // Art & Sculpture Gallery: museum partition wall + framed artwork + sculpture pedestals + gallery bench
    const partW = Math.min(w * 0.52, 3.2);
    const wallTop = clampY(floorTop + 2.65);
    b.addBox('interiorWall', cx - partW * 0.5, floorTop, cz - 0.10, cx + partW * 0.5, wallTop, cz + 0.10, 1.2);
    if (isSlicedTop && sliceY != null && wallTop >= sliceY - 0.12) {
      b.addBox('sectionCut', cx - partW * 0.5, sliceY - 0.05, cz - 0.11, cx + partW * 0.5, sliceY + 0.03, cz + 0.11, 1.0);
    }
    if (floorTop + 1.95 < ceilingClamp) {
      b.addBox('brass', cx - 0.65, floorTop + 1.05, cz + 0.10, cx + 0.65, floorTop + 1.95, cz + 0.14, 0.6);
      b.addBox('chairAccent', cx - 0.58, floorTop + 1.12, cz + 0.13, cx + 0.58, floorTop + 1.88, cz + 0.155, 0.6);
    }

    // Two sculptural display plinths flanking gallery aisle
    for (const px of [cx - Math.min(w * 0.28, 1.8), cx + Math.min(w * 0.28, 1.8)]) {
      const pz = cz + (d >= 4.0 ? 1.15 : 0.75);
      if (pz > rect.z1 - 0.5) continue;
      b.addBeveledBox('cornice', px - 0.34, floorTop, pz - 0.34, px + 0.34, clampY(floorTop + 0.96), pz + 0.34, 0.015, 1.0);
      b.addCylinder('brass', px, floorTop + 0.96, clampY(floorTop + 1.48), pz, 0.14, 0.06, 14);
      if (floorTop + 1.56 < ceilingClamp) {
        b.addSphere('porcelain', px, floorTop + 1.52, pz, 0.12, 12, 10);
      }
      tableCount++;
    }
    // Central gallery stone bench
    if (rect.z1 - cz >= 1.5) {
      b.addBeveledBox('cornice', cx - 0.9, floorTop, rect.z1 - 0.95, cx + 0.9, clampY(floorTop + 0.44), rect.z1 - 0.45, 0.02, 1.0);
    }
  } else if (interiorType === 'office') {
    // Collaborative design studio / office: workstation desk islands + black display monitors + glass conference room
    const deskW = Math.min(w * 0.48, 2.8);
    const deskD = Math.min(d * 0.34, 1.3);
    b.addBeveledBox('counterTop', cx - deskW * 0.5, floorTop + 0.72, cz - deskD * 0.5, cx + deskW * 0.5, clampY(floorTop + 0.77), cz + deskD * 0.5, 0.012, 1.0);
    for (const lx of [cx - deskW * 0.44, cx + deskW * 0.44]) {
      b.addBox('steel', lx - 0.03, floorTop, cz - deskD * 0.42, lx + 0.03, clampY(floorTop + 0.72), cz + deskD * 0.42, 0.6);
    }
    const seats = Math.max(2, Math.floor(deskW / 1.0));
    for (let i = 0; i < seats; i++) {
      const sx = cx - deskW * 0.36 + (deskW * 0.72 * i) / Math.max(1, seats - 1);
      // Dual-monitor slabs on desk
      b.addBox('iron', sx - 0.22, floorTop + 0.77, cz - 0.03, sx + 0.22, clampY(floorTop + 1.12), cz + 0.03, 0.5);
      // Ergonomic office chairs
      for (const chZ of [cz - deskD * 0.72, cz + deskD * 0.72]) {
        if (chZ < rect.z0 + 0.4 || chZ > rect.z1 - 0.4) continue;
        b.addCylinder('steel', sx, floorTop, clampY(floorTop + 0.46), chZ, 0.035, 0.035, 8);
        b.addBox('iron', sx - 0.20, floorTop + 0.44, chZ - 0.20, sx + 0.20, clampY(floorTop + 0.50), chZ + 0.20, 0.5);
        b.addBox('iron', sx - 0.18, floorTop + 0.50, chZ + (chZ > cz ? 0.14 : -0.18), sx + 0.18, clampY(floorTop + 0.92), chZ + (chZ > cz ? 0.18 : -0.14), 0.5);
      }
    }
    // Corner botanical studio plant
    if (w >= 3.2 && d >= 3.2) {
      foliage.addPottedPlant(rect.x0 + 0.65, floorTop, rect.z0 + 0.65, 0.42, 601 + seedOffset, getFoliagePalette(style));
    }
    tableCount += 2;
  } else {
    // 'cafe': artisanal lounge counter + round marble bistro cafe cluster
    const cw = Math.min(w * 0.46, 2.4);
    b.addBox('counterWood', cx - cw * 0.5, floorTop, rect.z0 + 0.55, cx + cw * 0.5, clampY(floorTop + 0.94), rect.z0 + 1.15, 1.1);
    b.addBeveledBox('counterTop', cx - cw * 0.54, floorTop + 0.94, rect.z0 + 0.50, cx + cw * 0.54, clampY(floorTop + 1.00), rect.z0 + 1.22, 0.015, 1.1);
    b.addBox('warmGlow', cx - cw * 0.44, floorTop + 0.88, rect.z0 + 1.13, cx + cw * 0.44, clampY(floorTop + 0.93), rect.z0 + 1.18, 0.8);

    const tSpots: [number, number][] =
      w >= 4.2 ? [[cx - 0.95, cz + 0.65], [cx + 0.95, cz + 0.65]] : [[cx, cz + 0.55]];
    for (const [tx, tz] of tSpots) {
      if (tz > rect.z1 - 0.6) continue;
      b.addCylinder('iron', tx, floorTop, clampY(floorTop + 0.72), tz, 0.04, 0.04, 10);
      b.addCylinder('counterTop', tx, clampY(floorTop + 0.72), clampY(floorTop + 0.76), tz, 0.40, 0.40, 14);
      for (const chDx of [-0.46, 0.46]) {
        b.addBox('chairAccent', tx + chDx - 0.16, floorTop, tz - 0.16, tx + chDx + 0.16, clampY(floorTop + 0.44), tz + 0.16, 0.6);
      }
      tableCount++;
    }
  }

  return tableCount;
}
