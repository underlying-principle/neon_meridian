/**
 * City layout — deterministic street graph, blocks, lots and district assignment.
 *
 * The city is a 1.5 km grid: avenues every 200 m (24 m wide), streets every 100 m
 * (14 m), plus alleys in the dense districts. Blocks are subdivided into frontage
 * lots so every building faces a street, which is what makes a city read as a city
 * instead of scattered boxes.
 */
import { Mulberry32, hashSeed } from '../utils/rng.ts';
import type { FacadeKind } from '../render/textures.ts';
import { terrainY } from './terrain.ts';
import { towerSolids, toWorld, type TowerSpec, type Box as TowerBox } from './tower.ts';

export type DistrictId = 'core' | 'midtown' | 'oldtown' | 'industrial' | 'waterfront';

export interface District {
  id: DistrictId;
  name: string;
  /** 0..1 — how much neon signage the district gets. */
  neon: number;
  height: [number, number];
  facade: FacadeKind[];
  accent: number;
  accent2: number;
  fog: number;
}

export const DISTRICTS: Record<DistrictId, District> = {
  core: {
    id: 'core', name: 'Meridian Core', neon: 1, height: [42, 150],
    facade: ['glass', 'office', 'glass', 'office'], accent: 0xff2fbe, accent2: 0x22e6ff, fog: 0.010,
  },
  midtown: {
    id: 'midtown', name: 'Midtown Strip', neon: 0.85, height: [22, 62],
    facade: ['office', 'residential', 'office', 'glass'], accent: 0x22e6ff, accent2: 0xffb020, fog: 0.013,
  },
  oldtown: {
    id: 'oldtown', name: 'Old Town Alleys', neon: 0.95, height: [10, 30],
    facade: ['residential', 'residential', 'industrial'], accent: 0xff7a1a, accent2: 0xff3355, fog: 0.019,
  },
  industrial: {
    id: 'industrial', name: 'Dock Yards', neon: 0.35, height: [7, 20],
    facade: ['industrial', 'industrial', 'office'], accent: 0x2bffa8, accent2: 0xffb020, fog: 0.016,
  },
  waterfront: {
    id: 'waterfront', name: 'Harbor Front', neon: 0.7, height: [18, 48],
    facade: ['glass', 'residential', 'office'], accent: 0x8a5cff, accent2: 0x22e6ff, fog: 0.012,
  },
};

/**
 * Road class. A real city is not one road repeated: the hierarchy is what makes a
 * street network read as planned rather than generated, and it is also the single
 * strongest cue for where you are (a six-lane boulevard with a planted median
 * feels nothing like a two-lane back street).
 */
export type RoadClass = 'boulevard' | 'avenue' | 'street' | 'lane' | 'alley';

export interface Road {
  axis: 'x' | 'z';
  /** World coordinate of the centreline on the perpendicular axis. */
  coord: number;
  klass: RoadClass;
  /** Kerb-to-kerb carriageway width, including the median. */
  width: number;
  /** Footway width on each side. */
  sidewalk: number;
  /** Retained for call sites that only care about "is this a big road". */
  avenue: boolean;
  /** Travel lanes per direction. */
  lanes: number;
  /** Width of one lane. */
  laneW: number;
  /** Raised central median width; 0 = painted centre line only. */
  median: number;
  /** Kerbside parking strip width each side; 0 = none. */
  parking: number;
  /** Marked cycle lane inside the parking strip. */
  bike: boolean;
  /** Posted limit in m/s — traffic AI obeys it. */
  limit: number;
}

/** Lateral offset from the centreline to the centre of lane `i` (0 = innermost). */
export function laneOffset(r: Road, i: number): number {
  return r.median / 2 + r.laneW * (i + 0.5);
}

/** How many lanes a class gets per direction. */
const CLASS_SPEC: Record<RoadClass, {
  lanes: number; laneW: number; median: number; parking: number;
  bike: boolean; sidewalk: number; limit: number;
}> = {
  boulevard: { lanes: 3, laneW: 3.45, median: 6.0, parking: 0, bike: false, sidewalk: 5.0, limit: 22 },
  avenue: { lanes: 2, laneW: 3.40, median: 0, parking: 2.4, bike: true, sidewalk: 3.9, limit: 17 },
  street: { lanes: 1, laneW: 3.30, median: 0, parking: 2.2, bike: false, sidewalk: 3.0, limit: 13 },
  lane: { lanes: 1, laneW: 3.10, median: 0, parking: 0, bike: false, sidewalk: 1.6, limit: 9 },
  alley: { lanes: 1, laneW: 2.90, median: 0, parking: 0, bike: false, sidewalk: 0.6, limit: 7 },
};

function makeRoad(axis: 'x' | 'z', coord: number, klass: RoadClass): Road {
  const spec = CLASS_SPEC[klass];
  const width = spec.median + spec.lanes * spec.laneW * 2 + spec.parking * 2;
  return {
    axis, coord, klass, width: +width.toFixed(2), sidewalk: spec.sidewalk,
    avenue: klass === 'boulevard' || klass === 'avenue',
    lanes: spec.lanes, laneW: spec.laneW, median: spec.median,
    parking: spec.parking, bike: spec.bike, limit: spec.limit,
  };
}

/**
 * How a building's mass is shaped. Plain boxes read as unbuilt placeholder art, so
 * each building picks one of these and the chunk builder gives it the matching
 * geometry — chamfered corners, a round tower, a stepped ziggurat, and so on.
 */
export type Massing = 'box' | 'chamfer' | 'round' | 'stepped' | 'slab';

export interface BuildingSpec {
  id: number;
  /** Footprint centre. */
  x: number; z: number;
  /** Ground height under the footprint centre (from terrainY). */
  baseY: number;
  w: number; d: number;
  h: number;
  /** Yaw, snapped to the street grid (0 or PI/2). */
  rot: number;
  district: DistrictId;
  facade: FacadeKind;
  massing: Massing;
  /** Projecting detail passes, chosen per building so neighbours differ. */
  detail: {
    /** Residential: balcony slabs with railings. */
    balconies: boolean;
    /** Glass/office: vertical pilasters up the facade. */
    fins: boolean;
    /** Projecting crown band at the top of each tier. */
    cornice: boolean;
    /** Projecting bay windows on the street face. */
    bay: boolean;
    /** Setback terrace with a railing at each tier break. */
    terrace: boolean;
  };
  /** Ground-floor shops on the street face. */
  storefront: boolean;
  /** Which local side faces the street: 0 = -z, 1 = +z, 2 = -x, 3 = +x. */
  face: 0 | 1 | 2 | 3;
  /** 1..3 stacked masses, tallest last (already baked into h). */
  tiers: { y: number; h: number; shrink: number }[];
  /** Neon boards on the street face. */
  signs: { y: number; side: -1 | 1; height: number; kind: number }[];
  /** Rooftop clutter flags. */
  roof: { antenna: boolean; tank: boolean; ac: number; billboard: boolean; beacon: boolean };
  /** Vertical neon edge strips on the corners. */
  edgeNeon: number;
}

export interface PropSpec {
  type: PropType;
  x: number; z: number; y: number;
  rot: number;
  scale: number;
  color?: number;
  /** For cables: second endpoint. */
  x2?: number; z2?: number;
  district: DistrictId;
}

export type PropType =
  | 'streetlight' | 'traffic_light' | 'bollard' | 'planter' | 'tree' | 'vending'
  | 'bin' | 'hydrant' | 'barrier' | 'sign_small' | 'cable' | 'steam' | 'bench'
  | 'cone' | 'scooter' | 'crate' | 'ac_unit' | 'pipe' | 'neon_ring'
  | 'bus_stop' | 'food_stall' | 'phone_booth' | 'parking_meter';

export interface Block {
  x0: number; z0: number; x1: number; z1: number;
  district: DistrictId;
}

export interface ChunkData {
  cx: number; cz: number;
  buildings: BuildingSpec[];
  props: PropSpec[];
  /**
   * Static collider boxes for hand-built structures (the enterable towers).
   * Landmarks previously had no physics at all — you could fly straight through
   * the spire and the arch.
   */
  structures: TowerBox[];
}

export interface CityLayout {
  seed: number;
  extent: number;
  chunkSize: number;
  roads: Road[];
  blocks: Block[];
  buildings: BuildingSpec[];
  props: PropSpec[];
  chunks: Map<string, ChunkData>;
  spawn: { x: number; z: number; yaw: number; y: number };
  /** Axis-aligned collider boxes (buildings + big props), for Rapier. */
  colliders: { x: number; z: number; hx: number; hz: number; h: number; rot: number }[];
  landmarks: { type: 'spire' | 'arch' | 'ring' | 'bridge' | 'garage' | 'tower'; x: number; z: number; h: number; rot: number; baseY: number }[];
  /** Enterable towers with working lifts. */
  towers: TowerSpec[];
}

export const CHUNK = 200;

export function chunkKey(cx: number, cz: number): string {
  return `${cx},${cz}`;
}

/** District from world position: a noisy radial ramp + a harbor band. */
function districtAt(x: number, z: number, rng: Mulberry32): DistrictId {
  const r = Math.hypot(x, z * 1.12);
  const n = (rng.nextFloat() - 0.5) * 90;
  if (z < -430) return 'waterfront';
  if (r + n < 210) return 'core';
  if (r + n < 400) return 'midtown';
  if (x < -250 && z > -100) return 'oldtown';
  if (z > 380 || x > 420) return 'industrial';
  return 'midtown';
}

/**
 * Choose a massing type. Tall towers get the shaped plans (chamfered, round,
 * stepped) because that is where the silhouette actually reads against the sky;
 * low warehouses stay rectangular so the dock yards still look industrial.
 */
function pickMassing(h: number, district: DistrictId, rng: Mulberry32): Massing {
  const r = rng.nextFloat();
  if (district === 'industrial') return r < 0.24 ? 'slab' : 'box';
  if (district === 'oldtown') return r < 0.20 ? 'chamfer' : 'box';
  if (district === 'core' || h > 55) {
    if (r < 0.30) return 'chamfer';
    if (r < 0.50) return 'round';
    if (r < 0.76) return 'stepped';
    return 'slab';
  }
  if (r < 0.20) return 'chamfer';
  if (r < 0.32) return 'round';
  if (r < 0.50) return 'stepped';
  return 'box';
}

export function generateLayout(seed = hashSeed('neon-meridian')): CityLayout {
  const rng = new Mulberry32(seed);
  const extent = 760;
  const roads: Road[] = [];
  const blocks: Block[] = [];

  // ---- Street graph -------------------------------------------------------
  // Three tiers on the main grid plus a dense low tier in Old Town, so a drive
  // crosses a planted boulevard, a shopping avenue, ordinary streets and, if you
  // turn off, alleys barely wide enough for two cars.
  for (let c = -700; c <= 700; c += 100) {
    const klass: RoadClass = c % 400 === 0 ? 'boulevard' : c % 200 === 0 ? 'avenue' : 'street';
    roads.push(makeRoad('z', c, klass));
    roads.push(makeRoad('x', c, klass));
  }
  // Half-block service lanes, then alleys, in the Old Town quarter only.
  for (let c = -680; c <= -260; c += 50) {
    if (c % 100 === 0) continue;
    roads.push(makeRoad('z', c, c % 100 === 50 && c % 200 === 50 ? 'lane' : 'alley'));
  }
  for (let c = 450; c <= 700; c += 50) {
    if (c % 100 === 0) continue;
    roads.push(makeRoad('x', c, 'lane'));
  }

  const roadAt = (axis: 'x' | 'z', coord: number) =>
    roads.find((r) => r.axis === axis && r.coord === coord);

  // ---- Blocks -------------------------------------------------------------
  const lines = [];
  for (let c = -700; c <= 700; c += 100) lines.push(c);
  for (let i = 0; i < lines.length - 1; i++) {
    for (let j = 0; j < lines.length - 1; j++) {
      const xa = lines[i]!, xb = lines[i + 1]!;
      const za = lines[j]!, zb = lines[j + 1]!;
      const rz = roadAt('z', xa)!; // vertical road at xa
      const rx = roadAt('x', za)!;
      const x0 = xa + rz.width / 2 + rz.sidewalk;
      const z0 = za + rx.width / 2 + rx.sidewalk;
      const rz2 = roadAt('z', xb)!;
      const rx2 = roadAt('x', zb)!;
      const x1 = xb - rz2.width / 2 - rz2.sidewalk;
      const z1 = zb - rx2.width / 2 - rx2.sidewalk;
      if (x1 - x0 < 18 || z1 - z0 < 18) continue;
      const cxm = (x0 + x1) / 2, czm = (z0 + z1) / 2;
      blocks.push({ x0, z0, x1, z1, district: districtAt(cxm, czm, rng) });
    }
  }

  // ---- Service stations ---------------------------------------------------
  // A forecourt needs an open lot: if the frontage rows are generated through it,
  // the canopy ends up inside a building and the whole thing is invisible. These
  // rectangles are carved out of the block frontage below.
  const SERVICE_LOTS: { x: number; z: number; hw: number; hd: number }[] = [
    { x: 126, z: 250, hw: 15, hd: 12 },
    { x: -374, z: -150, hw: 15, hd: 12 },
    { x: 474, z: -450, hw: 15, hd: 12 },
    { x: -126, z: 550, hw: 15, hd: 12 },
  ];
  // Enterable towers need a clear plot: a building intersecting the lobby would
  // seal the drive-in opening.
  const TOWER_LOTS: { x: number; z: number; hw: number; hd: number }[] = [
    { x: -74, z: 118, hw: 20, hd: 20 },
    { x: 96, z: 336, hw: 20, hd: 20 },
  ];
  const inServiceLot = (x: number, z: number, w: number, d: number): boolean =>
    SERVICE_LOTS.some((l) => Math.abs(x - l.x) < l.hw + w / 2 && Math.abs(z - l.z) < l.hd + d / 2)
    || TOWER_LOTS.some((l) => Math.abs(x - l.x) < l.hw + w / 2 && Math.abs(z - l.z) < l.hd + d / 2);

  // ---- Buildings ----------------------------------------------------------
  const buildings: BuildingSpec[] = [];
  let bid = 0;

  const pushBuilding = (
    x: number, z: number, w: number, d: number, h: number,
    face: 0 | 1 | 2 | 3, district: DistrictId,
  ) => {
    if (inServiceLot(x, z, w, d)) return;
    const dist = DISTRICTS[district];
    const facade = dist.facade[rng.nextInt(0, dist.facade.length - 1)]!;
    // Footprints are stored axis-aligned (w along x, d along z), so no rotation.
    const rot = 0;

    // Stacked tiers: a podium + shaft + crown gives a skyline silhouette.
    const tiers: BuildingSpec['tiers'] = [];
    if (h > 26 && rng.nextBool(0.55)) {
      // Tier breaks on storey lines too, or a setback slices a window row.
      const podium = Math.max(3.3, Math.round(Math.min(h * 0.28, 12) / 3.3)) * 3.3;
      tiers.push({ y: 0, h: podium, shrink: 0 });
      const mid = Math.max(podium + 3.3,
        Math.round((h * (0.45 + rng.nextFloat() * 0.15)) / 3.3) * 3.3);
      tiers.push({ y: podium, h: mid - podium, shrink: 0.06 + rng.nextFloat() * 0.05 });
      tiers.push({ y: mid, h: h - mid, shrink: 0.16 + rng.nextFloat() * 0.1 });
    } else {
      tiers.push({ y: 0, h, shrink: 0 });
    }

    const signs: BuildingSpec['signs'] = [];
    const signCount = dist.neon > 0.6 ? rng.nextInt(2, 5) : rng.nextInt(0, 3);
    for (let i = 0; i < signCount; i++) {
      signs.push({
        y: 4 + rng.nextFloat() * Math.min(h * 0.5, 26),
        side: rng.nextBool() ? -1 : 1,
        height: 3.2 + rng.nextFloat() * 4.2,
        kind: rng.nextInt(0, 15),
      });
    }

    buildings.push({
      id: bid++, x, z, w, d, h, rot, district, facade,
      baseY: terrainY(x, z),
      massing: pickMassing(h, district, rng),
      detail: {
        // Balconies belong on housing, fins on glass towers; cornices and terraces
        // are common enough to show up almost everywhere.
        balconies: facade === 'residential' && rng.nextBool(0.62),
        fins: (facade === 'glass' || facade === 'office') && h > 34 && rng.nextBool(0.55),
        cornice: rng.nextBool(0.5),
        bay: facade === 'residential' && rng.nextBool(0.42),
        terrace: tiers.length > 1 && rng.nextBool(0.55),
      },
      storefront: dist.neon > 0.45 && rng.nextBool(0.75),
      face,
      tiers,
      signs,
      roof: {
        antenna: rng.nextBool(h > 40 ? 0.5 : 0.2),
        tank: rng.nextBool(0.22),
        ac: rng.nextInt(0, 3),
        billboard: rng.nextBool(dist.neon > 0.7 ? 0.2 : 0.06),
        beacon: rng.nextBool(h > 60 ? 0.7 : 0.1),
      },
      edgeNeon: rng.nextBool(dist.neon > 0.5 ? 0.35 : 0.08) ? 1 : 0,
    });
  };

  for (const b of blocks) {
    const dist = DISTRICTS[b.district];
    const bw = b.x1 - b.x0, bd = b.z1 - b.z0;
    const maxDepth = Math.min(30, Math.max(12, Math.min(bw, bd) * 0.42));

    // Four frontages. Corners are inset so side rows never overlap.
    const rows: { face: 0 | 1 | 2 | 3; ax: number; az: number; len: number; dirX: number; dirZ: number }[] = [
      { face: 0, ax: b.x0, az: b.z0, len: bw, dirX: 1, dirZ: 0 },
      { face: 1, ax: b.x0, az: b.z1, len: bw, dirX: 1, dirZ: 0 },
      { face: 2, ax: b.x0, az: b.z0 + maxDepth, len: bd - maxDepth * 2, dirX: 0, dirZ: 1 },
      { face: 3, ax: b.x1, az: b.z0 + maxDepth, len: bd - maxDepth * 2, dirX: 0, dirZ: 1 },
    ];

    for (const row of rows) {
      if (row.len < 10) continue;
      let t = 1.5;
      while (t < row.len - 10) {
        const gap = rng.nextFloat() < 0.12 ? 2.5 + rng.nextFloat() * 5 : 0.6 + rng.nextFloat() * 1.4;
        const w = Math.min(row.len - t - 1.5, 7.5 + rng.nextFloat() * 11);
        if (w < 5.5) break;
        const hRange = dist.height;
        const tall = Math.pow(rng.nextFloat(), 1.7);
        // Whole storeys, so every floor line of the facade texture lands on a
        // real floor and the sills and ledges line up with the windows.
        const h = Math.max(3, Math.round((hRange[0] + tall * (hRange[1] - hRange[0])) / 3.3)) * 3.3;
        const depth = Math.min(maxDepth, 10 + rng.nextFloat() * 16);
        const along = t + w / 2;

        let x: number, z: number, bwid: number, bdep: number;
        if (row.face === 0) {
          x = row.ax + along; z = row.az + depth / 2; bwid = w; bdep = depth;
        } else if (row.face === 1) {
          x = row.ax + along; z = row.az - depth / 2; bwid = w; bdep = depth;
        } else if (row.face === 2) {
          x = row.ax + depth / 2; z = row.az + along; bwid = depth; bdep = w;
        } else {
          x = row.ax - depth / 2; z = row.az + along; bwid = depth; bdep = w;
        }
        pushBuilding(x, z, bwid, bdep, h, row.face, b.district);
        t += w + gap;
      }
    }
  }

  // ---- Landmarks ----------------------------------------------------------
  const landmarks: CityLayout['landmarks'] = [
    { type: 'spire', x: 0, z: -60, h: 235, rot: 0, baseY: terrainY(0, -60) },
    { type: 'arch', x: -120, z: 210, h: 26, rot: 0, baseY: terrainY(-120, 210) },
    { type: 'ring', x: 190, z: -210, h: 22, rot: 0, baseY: terrainY(190, -210) },
    { type: 'bridge', x: 300, z: 60, h: 14, rot: 0, baseY: terrainY(300, 60) },
    // Service stations: somewhere to aim for, and the only warm-white light in a
    // city that is otherwise all magenta and cyan.
    ...SERVICE_LOTS.map((l) => ({
      type: 'garage' as const, x: l.x, z: l.z, h: 5.2, rot: 0, baseY: terrainY(l.x, l.z),
    })),
    // Enterable towers: drive in at street level, take the lift, park on a floor.
    ...TOWER_LOTS.map((l) => ({
      type: 'tower' as const, x: l.x, z: l.z, h: 28.8, rot: 0, baseY: terrainY(l.x, l.z),
    })),
  ];

  const towers: TowerSpec[] = TOWER_LOTS.map((l) => ({
    x: l.x, z: l.z, baseY: terrainY(l.x, l.z),
  }));

  // ---- Props --------------------------------------------------------------
  const props: PropSpec[] = [];
  // Props keep their authored local heights (a cable at y = 9 is 9 m above its
  // pavement); the chunk builder lifts the whole prop onto the terrain.
  const pushProp = (p: PropSpec) => { props.push(p); };

  for (const r of roads) {
    const half = r.width / 2;
    const step = r.avenue ? 34 : 28;
    for (let t = -700; t <= 700; t += step) {
      const side = Math.round(t / step) % 2 === 0 ? 1 : -1;
      if (r.axis === 'z') {
        // Streetlights on the sidewalk.
        pushProp({
          type: 'streetlight', x: r.coord + side * (half + r.sidewalk * 0.55), z: t,
          y: 0, rot: side > 0 ? Math.PI : 0, scale: r.avenue ? 1.15 : 1,
          district: 'midtown',
        });
      } else {
        pushProp({
          type: 'streetlight', x: t, z: r.coord + side * (half + r.sidewalk * 0.55),
          y: 0, rot: side > 0 ? -Math.PI / 2 : Math.PI / 2, scale: r.avenue ? 1.15 : 1,
          district: 'midtown',
        });
      }
    }
  }

  // Footway life. A street is not just a carriageway with kerbs: it is bus
  // shelters, benches, bins, planters, meters and a food cart. These are placed
  // on the footway of every walkable road, alternating along the length so no two
  // stretches of pavement are furnished the same way.
  const FURNITURE: PropType[] = ['bench', 'bin', 'planter', 'hydrant', 'parking_meter'];
  for (const r of roads) {
    if (r.sidewalk < 1.6) continue;
    const half = r.width / 2;
    const walkOff = half + r.sidewalk * 0.55;
    for (let t = -700; t <= 700; t += 26) {
      const side: 1 | -1 = Math.round(t / 26) % 2 === 0 ? 1 : -1;
      const x = r.axis === 'z' ? r.coord + side * walkOff : t;
      const z = r.axis === 'z' ? t : r.coord + side * walkOff;
      const rot = r.axis === 'z' ? (side > 0 ? -Math.PI / 2 : Math.PI / 2) : (side > 0 ? 0 : Math.PI);
      const roll = rng.nextFloat();

      if (r.avenue && Math.abs(t) % 180 < 26 && roll < 0.55) {
        pushProp({ type: 'bus_stop', x, z, y: 0, rot, scale: 1, district: 'midtown' });
        continue;
      }
      if ((r.klass === 'street' || r.klass === 'avenue') && roll < 0.10) {
        pushProp({ type: 'food_stall', x, z, y: 0, rot, scale: 0.9 + rng.nextFloat() * 0.2, district: 'midtown' });
        continue;
      }
      if (roll < 0.14) {
        pushProp({ type: 'phone_booth', x, z, y: 0, rot, scale: 1, district: 'midtown' });
        continue;
      }
      if (roll < 0.62) {
        const kind = FURNITURE[rng.nextInt(0, FURNITURE.length - 1)]!;
        pushProp({ type: kind, x, z, y: 0, rot, scale: 0.9 + rng.nextFloat() * 0.25, district: 'midtown' });
      }
      if (r.parking > 0 && roll > 0.86) {
        pushProp({ type: 'parking_meter', x, z, y: 0, rot, scale: 1, district: 'midtown' });
      }
    }
  }

  // Intersection furniture + street clutter near buildings.
  for (const b of blocks) {
    const dist = DISTRICTS[b.district];
    // Bollards / vending / bins along the block edge.
    const edgeCount = Math.floor((b.x1 - b.x0) / 12);
    for (let i = 0; i < edgeCount; i++) {
      const x = b.x0 + 4 + i * 12 + rng.nextFloat() * 4;
      if (rng.nextFloat() < 0.45) {
        pushProp({
          type: 'vending', x, z: b.z0 + 1.1, y: 0, rot: 0, scale: 1,
          district: b.district,
        });
      }
      if (rng.nextFloat() < 0.5) {
        pushProp({
          type: 'bollard', x, z: b.z0 + 0.8, y: 0, rot: 0, scale: 1, district: b.district,
        });
      }
      if (rng.nextFloat() < 0.25) {
        pushProp({
          type: 'tree', x: x + 3, z: b.z0 + 1.8, y: 0, rot: rng.nextFloat() * 6.28,
          scale: 0.8 + rng.nextFloat() * 0.5, district: b.district,
        });
      }
    }
    // Cables across alleys (old town flavour).
    if (dist.neon > 0.8 && rng.nextBool(0.6)) {
      const n = rng.nextInt(1, 3);
      for (let i = 0; i < n; i++) {
        const zz = b.z0 + 10 + rng.nextFloat() * (b.z1 - b.z0 - 20);
        pushProp({
          type: 'cable', x: b.x0 - 1, z: zz, y: 7 + rng.nextFloat() * 4,
          rot: 0, scale: 1, x2: b.x1 + 1, z2: zz + (rng.nextFloat() - 0.5) * 6,
          district: b.district,
        });
      }
    }
  }

  // ---- Chunking -----------------------------------------------------------
  const chunks = new Map<string, ChunkData>();
  const chunkOf = (x: number, z: number): ChunkData => {
    const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
    const key = chunkKey(cx, cz);
    let c = chunks.get(key);
    if (!c) { c = { cx, cz, buildings: [], props: [], structures: [] }; chunks.set(key, c); }
    return c;
  };
  for (const b of buildings) chunkOf(b.x, b.z).buildings.push(b);
  for (const p of props) chunkOf(p.x, p.z).props.push(p);
  // A tower's colliders live in the chunk that owns its centre, so the structure
  // appears and disappears as one unit rather than half-loading.
  for (const tw of towers) {
    const c = chunkOf(tw.x, tw.z);
    for (const b of towerSolids()) c.structures.push(toWorld(b, tw));
  }

  // ---- Colliders ----------------------------------------------------------
  const colliders: CityLayout['colliders'] = [];
  for (const b of buildings) {
    colliders.push({ x: b.x, z: b.z, hx: b.w / 2, hz: b.d / 2, h: b.h, rot: b.rot });
  }

  // Spawn in the near-side lane of the central boulevard, not on its centreline:
  // x = 0 is inside the planted median, so the car would start buried in it.
  const spawnRoad = roads.find((r) => r.axis === 'z' && r.coord === 0)!;
  const spawnLat = laneOffset(spawnRoad, 0);
  return {
    seed, extent, chunkSize: CHUNK, roads, blocks, buildings, props, chunks, towers,
    // Travelling +z, the right-hand side of the road is -x.
    spawn: { x: -spawnLat, z: 150, yaw: 0, y: terrainY(-spawnLat, 150) },
    colliders, landmarks,
  };
}

/** Nearest road centreline (used to keep traffic and AI on the tarmac). */
export function nearestRoad(layout: CityLayout, x: number, z: number): Road {
  let best = layout.roads[0]!;
  let bd = Infinity;
  for (const r of layout.roads) {
    const d = r.axis === 'z' ? Math.abs(x - r.coord) : Math.abs(z - r.coord);
    if (d < bd) { bd = d; best = r; }
  }
  return best;
}
