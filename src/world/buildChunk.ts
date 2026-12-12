/**
 * Chunk geometry. Builds one 200 m tile of city into ~12 merged meshes:
 * asphalt, sidewalks, markings, building shells, four facade families,
 * shopfronts, signage, three prop batches and the ground light pools.
 *
 * Everything is deterministic from the layout, so a chunk can be rebuilt or
 * cached without visual drift.
 */
import * as THREE from 'three';
import { MeshBuilder, C, F } from './builder.ts';
import type { CityLayout, ChunkData, BuildingSpec, Massing, Road, PropSpec } from './layout.ts';
import { laneOffset } from './layout.ts';
import { CHUNK } from './layout.ts';
import type { CityMaterials } from './materials.ts';
import type { TextureBundle, SignMeta } from '../render/textures.ts';
import { addProp } from './props.ts';
import { buildShopfront, buildRoofKit, addLightCone } from './kit.ts';
import { BREAKABLE } from './breakables.ts';
import { towerSolids, towerLining, towerBands, towerEntrance } from './tower.ts';
import { buildVehicleGeometry, VEHICLES } from '../game/trafficMesh.ts';
import { Mulberry32 } from '../utils/rng.ts';
import { REFLECT_LAYER } from '../render/reflection.ts';
import { terrainY } from './terrain.ts';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const UP = new THREE.Vector3(0, 1, 0);

/** Ground height, sampled by every piece of street geometry. */
const TY = terrainY;

/** Intervals of [a,b] that are outside every gap. */
function outsideGaps(a: number, b: number, gaps: [number, number][]): [number, number][] {
  let segs: [number, number][] = [[a, b]];
  for (const [g0, g1] of gaps) {
    const next: [number, number][] = [];
    for (const [s0, s1] of segs) {
      if (g1 <= s0 || g0 >= s1) { next.push([s0, s1]); continue; }
      if (g0 > s0) next.push([s0, g0]);
      if (g1 < s1) next.push([g1, s1]);
    }
    segs = next;
  }
  return segs.filter(([s0, s1]) => s1 - s0 > 0.4);
}

/** Asphalt draped over the terrain, subdivided so it never cuts through a slope. */
function addAsphalt(b: MeshBuilder, x0: number, z0: number, x1: number, z1: number, yOff = 0): void {
  b.terrainQuad(
    (x0 + x1) / 2, (z0 + z1) / 2, x1 - x0, z1 - z0, yOff, TY,
    { cell: 4, tileU: 7, tileV: 7 },
  );
}

/**
 * Vertical strip standing on the terrain, used for kerb faces. Without it a raised
 * pavement is a floating slab wherever the street is on a grade.
 */
function addCurbStrip(
  b: MeshBuilder, x0: number, z0: number, x1: number, z1: number,
  height: number, outX: number, outZ: number,
): void {
  const len = Math.hypot(x1 - x0, z1 - z0);
  if (len < 0.2) return;
  const n = Math.max(1, Math.ceil(len / 4));
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const nrm = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    const t0 = i / n, t1 = (i + 1) / n;
    const ax = x0 + (x1 - x0) * t0, az = z0 + (z1 - z0) * t0;
    const bx = x0 + (x1 - x0) * t1, bz = z0 + (z1 - z0) * t1;
    const ay = TY(ax, az), by = TY(bx, bz);
    // Candidate winding A(bottom) -> B(bottom) -> B(top) -> A(top).
    ab.set(bx - ax, 0, bz - az);
    ac.set(bx - ax, height + (by - ay), bz - az);
    nrm.crossVectors(ab, ac);
    const facing = nrm.x * outX + nrm.z * outZ >= 0;
    const normal = V(outX, 0, outZ);
    if (facing) {
      b.quad(V(ax, ay, az), V(bx, by, bz), V(bx, by + height, bz), V(ax, ay + height, az),
        [0, 0], [1, 0], [1, 1], [0, 1], undefined, normal);
    } else {
      b.quad(V(ax, ay + height, az), V(bx, by + height, bz), V(bx, by, bz), V(ax, ay, az),
        [0, 1], [1, 1], [1, 0], [0, 0], undefined, normal);
    }
  }
}

/**
 * Raised pavement. `roadX` / `roadZ` is the unit direction from the pavement toward
 * the carriageway, so the kerb face lands on the right edge.
 */
function addSidewalk(
  b: MeshBuilder, x0: number, z0: number, x1: number, z1: number,
  roadX: number, roadZ: number,
): void {
  const w = x1 - x0, d = z1 - z0;
  if (w <= 0.05 || d <= 0.05) return;
  const H = 0.16;
  b.terrainQuad((x0 + x1) / 2, (z0 + z1) / 2, w, d, H, TY, { cell: 3, tileU: 3, tileV: 3 });
  if (w > d) {
    // Strip runs along X: kerb on whichever Z edge faces the road.
    const zc = roadZ > 0 ? z1 : z0;
    addCurbStrip(b, x0, zc, x1, zc, H, 0, roadZ);
  } else {
    const xc = roadX > 0 ? x1 : x0;
    addCurbStrip(b, xc, z0, xc, z1, H, roadX, 0);
  }
}

/** Dashed centre / lane lines along a road, laid on the terrain. */
/**
 * Parked cars are baked into the chunk batch rather than instanced at runtime:
 * they never move, so they cost zero draw calls and are culled with the tile.
 * The geometry is built once at module load and stamped with a per-car tint.
 */
const PARKED_GEO = ['sedan', 'hatch', 'van'] as const;
const PARKED_GEOMETRY = PARKED_GEO.map((k) => buildVehicleGeometry(k, 6, false));
const PARKED_TINTS = [
  0xb6bcc8, 0x8d94a2, 0x3a4150, 0x6d2a36, 0x24424e, 0x4a4f5a, 0x2d4433,
  0xc9a227, 0x7a4a2a, 0x2a2440, 0xd8dce4, 0x1a1e28,
];

/**
 * Footprint of each parked model, for the two-box stand-in. A chunk holds
 * about seventy parked cars; at 250 triangles each they were the single largest
 * thing in the frame, for objects that are dark shapes at the kerb.
 */
const PARKED_DIMS = PARKED_GEO.map((k) => {
  const st = VEHICLES[k].stations;
  const mid = st[Math.floor(st.length / 2)]!;
  return {
    len: st[st.length - 1]!.z - st[0]!.z,
    halfW: Math.max(...st.map((s) => s.w)),
    roof: mid.glass > 0 ? mid.y1 * 0.97 : mid.y1,
  };
});
const PARKED_GLASS = new THREE.Color(0.05, 0.06, 0.08);
const PAINT_WHITE = new THREE.Color(0.90, 0.91, 0.94);
const PAINT_YELLOW = new THREE.Color(0.95, 0.68, 0.16);

/**
 * Road markings for one class of road.
 *
 * Every class paints differently, because that is what tells you where you are:
 * a boulevard has a planted median and three lanes a side, an avenue has a double
 * yellow centre and marked cycle lanes, a back street has nothing but a centre
 * line and parking ticks. Paint is drawn with per-vertex colour so the same
 * material carries both white and yellow without a second draw call.
 */
function addLaneMarks(b: MeshBuilder, r: Road, a: number, c: number): void {
  const axis = r.axis;
  const coord = r.coord;
  const yOff = 0.03;
  const W = 0.14;
  const dash = 3.4, gap = 4.6;

  const strip = (off: number, width: number, colour: THREE.Color, dashed: boolean): void => {
    if (dashed) {
      for (let p = a; p < c; p += dash + gap) {
        const p1 = Math.min(c, p + dash);
        if (p1 - p < 0.5) continue;
        if (axis === 'z') b.terrainQuad(coord + off, (p + p1) / 2, width, p1 - p, yOff, TY, { cell: 999, color: colour });
        else b.terrainQuad((p + p1) / 2, coord + off, p1 - p, width, yOff, TY, { cell: 999, color: colour });
      }
      return;
    }
    if (axis === 'z') b.terrainQuad(coord + off, (a + c) / 2, width, c - a, yOff, TY, { cell: 999, color: colour });
    else b.terrainQuad((a + c) / 2, coord + off, c - a, width, yOff, TY, { cell: 999, color: colour });
  };

  // Centre treatment: a raised median replaces the paint entirely.
  if (r.median <= 0) {
    if (r.lanes >= 1) {
      strip(-0.17, W, PAINT_YELLOW, false);
      strip(0.17, W, PAINT_YELLOW, false);
    }
  }

  for (let side = -1; side <= 1; side += 2) {
    for (let i = 1; i < r.lanes; i++) {
      strip(side * laneOffset(r, i), W, PAINT_WHITE, true);
    }
    // Kerbside edge line.
    strip(side * (r.width / 2 - 0.30), 0.16, PAINT_WHITE, false);
    if (r.parking > 0) {
      const inner = r.width / 2 - r.parking;
      const outer = r.width / 2 - 0.30;
      // Bay separators: short ticks across the parking strip every 6 m.
      const mid = (inner + outer) / 2;
      const span = outer - inner;
      for (let p = a + 2; p < c - 1; p += 6) {
        if (axis === 'z') b.terrainQuad(coord + side * mid, p, span, 0.12, yOff, TY, { cell: 999, color: PAINT_WHITE });
        else b.terrainQuad(p, coord + side * mid, 0.12, span, yOff, TY, { cell: 999, color: PAINT_WHITE });
      }
      if (r.bike) strip(side * (inner - 0.05), 0.12, PAINT_WHITE, false);
    }
  }
}

/**
 * Stamp parked cars into the kerbside parking strip.
 *
 * This is the cheapest density in the whole scene: a real street is lined with
 * stationary cars, and because they are baked into the chunk's prop batch they
 * cost no draw calls at all. Bays are 8 m apart with a third left empty so the
 * row reads as parked rather than as a train.
 */
function addParkedCars(
  b: MeshBuilder, lo: MeshBuilder, r: Road, a: number, c: number, axis: 'x' | 'z', rng: Mulberry32,
): void {
  if (r.parking <= 0.5) return;
  const offset = r.width / 2 - r.parking / 2 - 0.15;
  const mat = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const posV = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1);
  const tint = new THREE.Color();

  for (const side of [-1, 1]) {
    for (let p = a + 4; p < c - 4; p += 8) {
      if (rng.nextFloat() < 0.52) continue;
      const gi = rng.nextInt(0, PARKED_GEOMETRY.length - 1);
      const geo = PARKED_GEOMETRY[gi]!;
      // Nose toward the kerb direction of travel; a few face the other way.
      const flip = rng.nextBool() ? 0 : Math.PI;
      const yaw = axis === 'z' ? flip : flip + Math.PI / 2;
      const x = axis === 'z' ? r.coord + side * offset : p;
      const z = axis === 'z' ? p : r.coord + side * offset;
      posV.set(x, TY(x, z), z);
      quat.setFromAxisAngle(UP, yaw);
      mat.compose(posV, quat, one);
      tint.setHex(PARKED_TINTS[rng.nextInt(0, PARKED_TINTS.length - 1)]!);
      b.yOffset = 0;
      b.addTinted(geo, mat, tint);
      // The stand-in the far chunks draw instead: body and greenhouse, same
      // footprint and paint, so the swap at 70 m is a change of sharpness.
      const d = PARKED_DIMS[gi]!;
      lo.yOffset = posV.y;
      lo.box(x, (0.22 + 0.9) / 2, z, d.halfW * 2, 0.9 - 0.22, d.len, yaw, tint);
      lo.box(x, (0.9 + d.roof) / 2, z, d.halfW * 1.74, d.roof - 0.9, d.len * 0.5, yaw, PARKED_GLASS);
      lo.yOffset = 0;
    }
  }
}

/**
 * Raised planted median. Drawn as a low paving slab with kerb faces so the
 * carriageways read as two separated roads, which is most of what makes a
 * boulevard look like a boulevard from the driver's seat.
 */
const MEDIAN_SOIL = new THREE.Color(0x1d2a1c);
const MEDIAN_KERB = new THREE.Color(0x4a4e55);

function addMedian(
  surface: MeshBuilder, kerb: MeshBuilder, r: Road, a: number, c: number, axis: 'x' | 'z',
): void {
  if (r.median <= 0) return;
  const h = 0.16;
  const half = r.median / 2;
  const coord = r.coord;
  // Vertex-coloured soil rather than a tiled map: a 6 m strip with a 2.6 m tile
  // repeat aliases into white noise at the grazing angles a driver sees it from.
  if (axis === 'z') {
    surface.terrainQuad(coord, (a + c) / 2, r.median, c - a, h, TY, { cell: 6, color: MEDIAN_SOIL });
    kerb.terrainQuad(coord - half + 0.14, (a + c) / 2, 0.28, c - a, h + 0.01, TY, { cell: 6, color: MEDIAN_KERB });
    kerb.terrainQuad(coord + half - 0.14, (a + c) / 2, 0.28, c - a, h + 0.01, TY, { cell: 6, color: MEDIAN_KERB });
    addCurbStrip(kerb, coord - half, a, coord - half, c, h, 1, 0);
    addCurbStrip(kerb, coord + half, a, coord + half, c, h, -1, 0);
  } else {
    surface.terrainQuad((a + c) / 2, coord, c - a, r.median, h, TY, { cell: 6, color: MEDIAN_SOIL });
    kerb.terrainQuad((a + c) / 2, coord - half + 0.14, c - a, 0.28, h + 0.01, TY, { cell: 6, color: MEDIAN_KERB });
    kerb.terrainQuad((a + c) / 2, coord + half - 0.14, c - a, 0.28, h + 0.01, TY, { cell: 6, color: MEDIAN_KERB });
    addCurbStrip(kerb, a, coord - half, c, coord - half, h, 0, 1);
    addCurbStrip(kerb, a, coord + half, c, coord + half, h, 0, -1);
  }
}

function addCrosswalk(b: MeshBuilder, x: number, z: number, along: 'x' | 'z', width: number): void {
  const n = 7;
  const span = width - 1.4;
  const yOff = 0.035;
  for (let i = 0; i < n; i++) {
    const o = -span / 2 + (i + 0.5) * (span / n);
    if (along === 'x') {
      b.terrainQuad(x, z + o, 3.2, 0.48, yOff, TY, { cell: 999 });
    } else {
      b.terrainQuad(x + o, z, 0.48, 3.2, yOff, TY, { cell: 999 });
    }
  }
}

// ---------------------------------------------------------------------------
// Buildings
// ---------------------------------------------------------------------------

type PlanKind = 'rect' | 'chamfer' | 'round';

/** One wall of a building plan: base edge A -> B, outward normal, direction. */
interface Wall {
  ax: number; az: number; bx: number; bz: number;
  nx: number; nz: number;
  dx: number; dz: number;
  len: number;
}

/** One horizontal band of a building: a plate of a given plan at a given height. */
interface Band {
  y: number; h: number; w: number; d: number; plan: PlanKind;
}

const MASSING_PLAN: Record<Massing, PlanKind> = {
  box: 'rect',
  chamfer: 'chamfer',
  round: 'round',
  stepped: 'rect',
  slab: 'rect',
};

// Two scratch rings: a band needs its own walls while the band below is still
// referenced for ledges and terrace railings.
const WALLS_A: Wall[] = [];
const WALLS_B: Wall[] = [];

/**
 * Turn a plan shape into its wall ring.
 *
 * Polygons are wound counter-clockwise in the XZ plane, so the outward normal of
 * an edge A -> B is simply `(dz, -dx)` normalised. Deriving it rather than listing
 * four special cases keeps the chamfered diagonals and the faceted circle correct
 * for free, and there is exactly one place to get the sign wrong.
 */
function planWalls(
  out: Wall[], kind: PlanKind, x: number, z: number, w: number, d: number, chamfer: number,
): Wall[] {
  out.length = 0;
  const hw = w / 2, hd = d / 2;
  const push = (ax: number, az: number, bx: number, bz: number): void => {
    const ex = bx - ax, ez = bz - az;
    const len = Math.hypot(ex, ez);
    if (len < 0.06) return;
    out.push({
      ax, az, bx, bz,
      dx: ex / len, dz: ez / len,
      nx: ez / len, nz: -ex / len,
      len,
    });
  };

  if (kind === 'round') {
    // Enough segments that the facets vanish at driving speed, few enough that a
    // 30 m tower does not spend a thousand triangles on its silhouette.
    const r = Math.min(hw, hd);
    const seg = Math.max(14, Math.min(30, Math.round(r * 2.4)));
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2;
      const a1 = ((i + 1) / seg) * Math.PI * 2;
      push(x + Math.cos(a0) * r, z + Math.sin(a0) * r,
        x + Math.cos(a1) * r, z + Math.sin(a1) * r);
    }
    return out;
  }

  if (kind === 'chamfer') {
    const c = Math.min(chamfer, Math.min(hw, hd) * 0.46);
    const p: [number, number][] = [
      [x - hw + c, z - hd], [x + hw - c, z - hd],
      [x + hw, z - hd + c], [x + hw, z + hd - c],
      [x + hw - c, z + hd], [x - hw + c, z + hd],
      [x - hw, z + hd - c], [x - hw, z - hd + c],
    ];
    for (let i = 0; i < 8; i++) {
      const a = p[i]!, b = p[(i + 1) % 8]!;
      push(a[0], a[1], b[0], b[1]);
    }
    return out;
  }

  push(x - hw, z - hd, x + hw, z - hd);
  push(x + hw, z - hd, x + hw, z + hd);
  push(x + hw, z + hd, x - hw, z + hd);
  push(x - hw, z + hd, x - hw, z - hd);
  return out;
}

/** Wall whose outward normal best matches the street direction. */
function streetWall(walls: Wall[], nx: number, nz: number): Wall | null {
  let best: Wall | null = null;
  let bestDot = 0.2;
  for (const w of walls) {
    const dot = w.nx * nx + w.nz * nz;
    if (dot > bestDot) { bestDot = dot; best = w; }
  }
  return best;
}

/**
 * Vertical stack of the building.
 *
 * The tiers give the podium / shaft / crown silhouette; the massing then reshapes
 * it — a cylindrical shaft over a rectangular podium, or a crown of progressively
 * smaller plates. Everything below is expressed as horizontal bands, so the
 * geometry loop only ever has to deal with one shape.
 */
function buildingBands(spec: BuildingSpec): Band[] {
  const massing = spec.massing;
  const plan = MASSING_PLAN[massing];
  const bands: Band[] = [];
  for (let i = 0; i < spec.tiers.length; i++) {
    const tier = spec.tiers[i]!;
    const shrink = tier.shrink * Math.min(spec.w, spec.d);
    bands.push({
      y: tier.y, h: tier.h,
      w: Math.max(3.5, spec.w - shrink * 2),
      d: Math.max(3.5, spec.d - shrink * 2),
      plan: 'rect',
    });
  }

  if (massing === 'stepped') {
    // Split the top plate into three setback steps. A ziggurat crown reads
    // against the sky far better than a flat roof at the same triangle cost.
    const last = bands[bands.length - 1]!;
    if (last.h > 7.5) {
      const n = 3;
      const step = Math.min(last.w, last.d) * 0.058;
      const sub: Band[] = [];
      let w = last.w, d = last.d;
      for (let i = 0; i < n; i++) {
        sub.push({ y: last.y + (last.h * i) / n, h: last.h / n, w, d, plan: 'rect' });
        w = Math.max(3.5, w - step);
        d = Math.max(3.5, d - step);
      }
      bands.splice(bands.length - 1, 1, ...sub);
    }
  }

  if (plan === 'round') {
    // A cylinder needs a rectangular base: the shopfront, awning, fascia ribbon
    // and blade signs are all authored against a flat wall.
    const baseH = Math.min(spec.h - 3, Math.max(4.6, Math.min(spec.h * 0.42, 15)));
    const next: Band[] = [];
    for (const b of bands) {
      const top = b.y + b.h;
      if (top <= baseH + 0.01) { next.push({ ...b, plan: 'rect' }); continue; }
      if (b.y < baseH - 0.01) {
        next.push({ y: b.y, h: baseH - b.y, w: b.w, d: b.d, plan: 'rect' });
        next.push({ y: baseH, h: top - baseH, w: b.w, d: b.d, plan: 'round' });
      } else {
        next.push({ ...b, plan: 'round' });
      }
    }
    bands.length = 0;
    for (const b of next) bands.push(b);
  }

  return bands;
}

/** Textured facade panel for one wall, front face on the outside. */
function wallFacade(
  b: MeshBuilder, wall: Wall, y0: number, y1: number,
  u0: number, u1: number, v0: number, v1: number,
): void {
  b.quad(
    V(wall.bx, y0, wall.bz), V(wall.ax, y0, wall.az),
    V(wall.ax, y1, wall.az), V(wall.bx, y1, wall.bz),
    [u1, v0], [u0, v0], [u0, v1], [u1, v1],
    undefined, V(wall.nx, 0, wall.nz),
  );
}

/** Horizontal plate covering a convex plan, fanned from its centre. */
function planCap(
  b: MeshBuilder, walls: Wall[], cx: number, cz: number, y: number, color: THREE.Color,
): void {
  const up = V(0, 1, 0);
  for (const w of walls) {
    b.tri(V(w.bx, y, w.bz), V(w.ax, y, w.az), V(cx, y, cz), color, up);
  }
}

/** Box running the whole length of a wall, projecting `depth` out from it. */
function wallBand(
  b: MeshBuilder, wall: Wall, y: number, h: number, depth: number, color: THREE.Color, faces = 0,
): void {
  const rot = Math.atan2(wall.dz, wall.dx);
  const mx = (wall.ax + wall.bx) / 2 + wall.nx * (depth / 2);
  const mz = (wall.az + wall.bz) / 2 + wall.nz * (depth / 2);
  b.box(mx, y, mz, wall.len + depth * 0.5, h, depth, rot, color, 2.5, true, faces);
}

/**
 * Flat emissive quad lying in a wall plane, `out` metres proud of it. Two
 * triangles, so a building can carry dozens of these for the price of one box —
 * which is what makes architectural neon affordable.
 */
function wallStrip(
  b: MeshBuilder, wall: Wall, along: number, y: number, h: number, w: number,
  color: THREE.Color, out = 0.07,
): void {
  const mx = (wall.ax + wall.bx) / 2 + wall.dx * along + wall.nx * out;
  const mz = (wall.az + wall.bz) / 2 + wall.dz * along + wall.nz * out;
  const hw = w / 2;
  const ax = mx - wall.dx * hw, az = mz - wall.dz * hw;
  const bx = mx + wall.dx * hw, bz = mz + wall.dz * hw;
  b.quad(
    V(bx, y, bz), V(ax, y, az), V(ax, y + h, az), V(bx, y + h, bz),
    [1, 0], [0, 0], [0, 1], [1, 1],
    color, V(wall.nx, 0, wall.nz),
  );
}

/** Vertical pilasters up a wall — the strong vertical grain of a tower. */
function wallFins(
  b: MeshBuilder, wall: Wall, y0: number, y1: number, spacing: number, color: THREE.Color,
): void {
  const n = Math.max(2, Math.round(wall.len / spacing));
  const rot = Math.atan2(wall.dz, wall.dx);
  const depth = 0.34;
  const cy = (y0 + y1) / 2;
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * wall.len;
    b.box(
      wall.ax + wall.dx * t + wall.nx * (depth / 2), cy,
      wall.az + wall.dz * t + wall.nz * (depth / 2),
      0.4, y1 - y0, depth, rot, color, 3,
    );
  }
}

/** One storey of the facade textures; sills and bays are placed on its lines. */
const FLOOR_M = 3.3;

/** Street furniture that is under a couple of metres and only drawn near the car. */
const SMALL_PROPS = new Set([
  'bollard', 'parking_meter', 'vending', 'bin', 'hydrant', 'bench', 'sign_small', 'planter',
  'cone', 'scooter', 'crate', 'ac_unit', 'pipe',
]);

/**
 * Window mullions on the bay lines of the street wall. The wall's texture runs
 * from `u0` to `u0 + len / tile`, and a bay ends wherever that is a whole
 * number, so the relief lands on the seams that are already painted there.
 */
function wallMullions(
  b: MeshBuilder, wall: Wall, u0: number, tileW: number, y0: number, y1: number, color: THREE.Color,
): void {
  const rot = Math.atan2(wall.dz, wall.dx);
  const depth = 0.13;
  const cy = (y0 + y1) / 2;
  const first = Math.ceil(u0 + 0.02), last = Math.floor(u0 + wall.len / tileW - 0.02);
  for (let k = first; k <= last; k++) {
    const t = (k - u0) * tileW;
    if (t < 0.3 || t > wall.len - 0.3) continue;
    b.box(
      wall.ax + wall.dx * t + wall.nx * (depth / 2), cy,
      wall.az + wall.dz * t + wall.nz * (depth / 2),
      0.13, y1 - y0, depth, rot, color, 3, true, F.ZN | F.XP | F.XN,
    );
  }
}

/** Balcony slabs with railings, one per floor, on the street wall. */
function wallBalconies(
  b: MeshBuilder, wall: Wall, y0: number, y1: number, color: THREE.Color,
): void {
  const rot = Math.atan2(wall.dz, wall.dx);
  const depth = 1.1;
  const wdt = Math.min(wall.len * 0.52, 4.6);
  const mx = (wall.ax + wall.bx) / 2 + wall.nx * (depth / 2);
  const mz = (wall.az + wall.bz) / 2 + wall.nz * (depth / 2);
  const rail = new THREE.Color(0x14161b);
  // One slab per floor line of the facade texture, not a row that drifts
  // against it; the rails are a top bar and a low panel, so light gets through.
  for (let fy = Math.floor(y0 / FLOOR_M) + 1; fy * FLOOR_M < y1 - 1.4; fy++) {
    const y = fy * FLOOR_M - 0.02;
    b.box(mx, y, mz, wdt, 0.16, depth, rot, color, 2);
    b.box(mx + wall.nx * (depth / 2 - 0.05), y + 1.0, mz + wall.nz * (depth / 2 - 0.05),
      wdt, 0.05, 0.07, rot, rail, 2);
    b.box(mx + wall.nx * (depth / 2 - 0.05), y + 0.3, mz + wall.nz * (depth / 2 - 0.05),
      wdt, 0.42, 0.05, rot, rail, 2);
  }
}

/** Projecting bay windows on alternate floors, each centred on its window row. */
function wallBays(
  b: MeshBuilder, wall: Wall, y0: number, y1: number,
): void {
  const rot = Math.atan2(wall.dz, wall.dx);
  const depth = 0.85;
  const wdt = Math.min(wall.len * 0.34, 3.0);
  const mx = (wall.ax + wall.bx) / 2 + wall.nx * (depth / 2);
  const mz = (wall.az + wall.bz) / 2 + wall.nz * (depth / 2);
  const frame = new THREE.Color(0x2b2f38);
  for (let fy = Math.floor(y0 / FLOOR_M) + 1; fy * FLOOR_M + 2.9 < y1; fy += 2) {
    const y = fy * FLOOR_M;
    b.box(mx, y + 1.8, mz, wdt, 2.1, depth, rot, frame, 2);
    b.box(mx, y + 0.68, mz, wdt + 0.12, 0.1, depth + 0.1, rot, C.concrete, 2);
  }
}

/** Cell UV rect inside an atlas region (canvas textures are flipped on upload). */
function cellUV(meta: SignMeta, col: number, row: number): {
  u0: number; u1: number; v0: number; v1: number;
} {
  return {
    u0: meta.u0 + (col / meta.cols) * meta.uw,
    u1: meta.u0 + ((col + 1) / meta.cols) * meta.uw,
    v1: meta.v0 + meta.vh * (1 - row / meta.rows),
    v0: meta.v0 + meta.vh * (1 - (row + 1) / meta.rows),
  };
}

function addSignBoard(
  b: MeshBuilder, meta: SignMeta, spec: BuildingSpec,
  face: 0 | 1 | 2 | 3, side: number, y: number, height: number, kind: number,
  colorBoost: number,
): void {
  const { u0, u1, v0, v1 } = cellUV(meta, kind % meta.cols, Math.floor(kind / meta.cols) % meta.rows);
  const depth = 1.25;
  const y0 = y, y1 = y + height;
  const tint = new THREE.Color(colorBoost, colorBoost, colorBoost);

  if (face === 0 || face === 1) {
    const out = face === 0 ? -1 : 1;
    const zWall = spec.z + out * spec.d / 2;
    const cx = spec.x + side * spec.w * 0.33;
    const cz = zWall + out * depth * 0.55;
    const hx = 0.09, hz = depth / 2;
    // Two faces (both sides of the board) + dark rim. Each face is lit from its
    // own side, so the lettering runs left-to-right on both.
    b.quad(V(cx - hx, y0, cz + hz), V(cx - hx, y0, cz - hz), V(cx - hx, y1, cz - hz), V(cx - hx, y1, cz + hz),
      [u1, v0], [u0, v0], [u0, v1], [u1, v1], tint, V(-1, 0, 0));
    b.quad(V(cx + hx, y0, cz - hz), V(cx + hx, y0, cz + hz), V(cx + hx, y1, cz + hz), V(cx + hx, y1, cz - hz),
      [u1, v0], [u0, v0], [u0, v1], [u1, v1], tint, V(1, 0, 0));
    // Bracket.
    b.box(cx, (y0 + y1) / 2, zWall + out * 0.18, 0.1, 0.1, 0.5, 0, C.metalDark);
  } else {
    const out = face === 2 ? -1 : 1;
    const xWall = spec.x + out * spec.w / 2;
    const cz = spec.z + side * spec.d * 0.33;
    const cx = xWall + out * depth * 0.55;
    const hz = 0.09, hx = depth / 2;
    b.quad(V(cx - hx, y0, cz + hz), V(cx + hx, y0, cz + hz), V(cx + hx, y1, cz + hz), V(cx - hx, y1, cz + hz),
      [u0, v0], [u1, v0], [u1, v1], [u0, v1], tint, V(0, 0, 1));
    b.quad(V(cx + hx, y0, cz - hz), V(cx - hx, y0, cz - hz), V(cx - hx, y1, cz - hz), V(cx + hx, y1, cz - hz),
      [u0, v0], [u1, v0], [u1, v1], [u0, v1], tint, V(0, 0, -1));
    b.box(xWall + out * 0.18, (y0 + y1) / 2, cz, 0.5, 0.1, 0.1, 0, C.metalDark);
  }
}

/**
 * Flush-mounted sign on the street-facing wall. Unlike a blade sign (which sticks
 * out perpendicular and vanishes when you look down the street) this reads at the
 * glancing angles you actually get while driving, so it is the main source of
 * colour on the corridor walls.
 */
function addWallSign(
  b: MeshBuilder, meta: SignMeta, spec: BuildingSpec,
  along: number, y: number, w: number, h: number, kind: number,
): void {
  const { u0, u1, v0, v1 } = cellUV(meta, kind % meta.cols, Math.floor(kind / meta.cols) % meta.rows);
  const out = 0.14;
  const y1 = y + h;
  const hw = w / 2;

  if (spec.face === 0 || spec.face === 1) {
    const sgn = spec.face === 0 ? -1 : 1;
    const z = spec.z + sgn * (spec.d / 2 + out);
    if (spec.face === 0) {
      b.quad(V(along + hw, y, z), V(along - hw, y, z),
        V(along - hw, y1, z), V(along + hw, y1, z),
        [u1, v0], [u0, v0], [u0, v1], [u1, v1], undefined, V(0, 0, -1));
    } else {
      b.quad(V(along - hw, y, z), V(along + hw, y, z),
        V(along + hw, y1, z), V(along - hw, y1, z),
        [u0, v0], [u1, v0], [u1, v1], [u0, v1], undefined, V(0, 0, 1));
    }
  } else {
    const sgn = spec.face === 2 ? -1 : 1;
    const x = spec.x + sgn * (spec.w / 2 + out);
    if (spec.face === 2) {
      b.quad(V(x, y, along - hw), V(x, y, along + hw),
        V(x, y1, along + hw), V(x, y1, along - hw),
        [u0, v0], [u1, v0], [u1, v1], [u0, v1], undefined, V(-1, 0, 0));
    } else {
      b.quad(V(x, y, along + hw), V(x, y, along - hw),
        V(x, y1, along - hw), V(x, y1, along + hw),
        [u1, v0], [u0, v0], [u0, v1], [u1, v1], undefined, V(1, 0, 0));
    }
  }
}

/** Neon palette used for architectural strips, in linear-ish RGB triples. */
const NEON_STRIPS: [number, number, number][] = [
  [1.9, 0.45, 2.4],  // magenta
  [0.35, 1.7, 2.4],  // cyan
  [2.4, 1.15, 0.30], // amber
  [2.3, 0.35, 0.55], // hot red
  [0.45, 2.1, 1.10], // mint
  [1.35, 0.55, 2.5], // violet
];

/**
 * Emit a flat quad lying in an axis-aligned wall plane, `out` metres proud of the
 * masonry. `along` is an X coordinate for faces 0/1 and a Z coordinate for faces
 * 2/3. Used by the shopfront band and sign halos, which are always on the
 * rectangular base of a building.
 */
function wallPlaneQuad(
  b: MeshBuilder, spec: BuildingSpec, along: number, y: number, h: number, w: number,
  color: THREE.Color, out = 0.07,
): void {
  const y1 = y + h;
  const hw = w / 2;
  if (spec.face === 0 || spec.face === 1) {
    const sgn = spec.face === 0 ? -1 : 1;
    const z = spec.z + sgn * (spec.d / 2 + out);
    if (spec.face === 0) {
      b.quad(V(along + hw, y, z), V(along - hw, y, z),
        V(along - hw, y1, z), V(along + hw, y1, z),
        [0, 0], [1, 0], [1, 1], [0, 1], color, V(0, 0, -1));
    } else {
      b.quad(V(along - hw, y, z), V(along + hw, y, z),
        V(along + hw, y1, z), V(along - hw, y1, z),
        [0, 0], [1, 0], [1, 1], [0, 1], color, V(0, 0, 1));
    }
  } else {
    const sgn = spec.face === 2 ? -1 : 1;
    const x = spec.x + sgn * (spec.w / 2 + out);
    if (spec.face === 2) {
      b.quad(V(x, y, along - hw), V(x, y, along + hw),
        V(x, y1, along + hw), V(x, y1, along - hw),
        [0, 0], [1, 0], [1, 1], [0, 1], color, V(-1, 0, 0));
    } else {
      b.quad(V(x, y, along + hw), V(x, y, along - hw),
        V(x, y1, along - hw), V(x, y1, along + hw),
        [1, 0], [0, 0], [0, 1], [1, 1], color, V(1, 0, 0));
    }
  }
}

function buildBuilding(
  spec: BuildingSpec,
  body: MeshBuilder,
  near: MeshBuilder,
  facades: Record<string, MeshBuilder>,
  interior: MeshBuilder,
  glass: MeshBuilder,
  signs: MeshBuilder,
  emissive: MeshBuilder,
  tex: TextureBundle,
): void {
  const rng = new Mulberry32(spec.id * 2654435761 + 12345);
  const fb = facades[spec.facade]!;
  const ft = tex.facades[spec.facade];
  // Start on a floor slab, not in the middle of a storey: the ground floor of
  // the texture has to sit exactly between the pavement and the first sill.
  const vOff = Math.floor(((spec.id * 0.61) % 1) * 6) / 6;
  const frontLen = spec.face < 2 ? spec.w : spec.d;
  const alongAt = (off: number) => (spec.face < 2 ? spec.x + off : spec.z + off);

  // Chamfered plans lose their corners, so the shopfront and signs have to stop
  // short of them or the glass would hang in mid-air past the masonry.
  const chamfer = Math.min(spec.w, spec.d) * 0.22;
  const streetSpan = spec.massing === 'chamfer'
    ? Math.max(6, frontLen - chamfer * 2)
    : frontLen;

  // Unit normal of the street-facing side, used to pick which wall gets detail.
  const streetNX = spec.face === 2 ? -1 : spec.face === 3 ? 1 : 0;
  const streetNZ = spec.face === 0 ? -1 : spec.face === 1 ? 1 : 0;

  // Plinth: grounds the building and hides the sidewalk seam.
  body.box(spec.x, 0.3, spec.z, spec.w + 0.5, 0.6, spec.d + 0.5, 0, C.concreteDark, 2.2);

  const bands = buildingBands(spec);
  // UV cursor runs continuously around the ring so window bays never restart
  // mid-facade at a corner, and it is chosen so the street wall's bays start
  // exactly on a seam: the mullions below are placed on those seams.
  let u = ((spec.id * 0.37) % 1) * 3;
  const base0 = bands[0]!;
  const baseStreet = streetWall(
    planWalls(WALLS_A, base0.plan, spec.x, spec.z, base0.w, base0.d, chamfer), streetNX, streetNZ,
  );
  if (baseStreet) {
    let before = 0;
    for (const w of WALLS_A) {
      if (w === baseStreet) break;
      before += w.len;
    }
    u = Math.round(u + before / ft.tileW) - before / ft.tileW;
  }
  let prevWalls: Wall[] | null = null;
  let prevBand: Band | null = null;

  for (let bi = 0; bi < bands.length; bi++) {
    const band = bands[bi]!;
    const y0 = band.y, y1 = band.y + band.h;
    const walls = planWalls(
      bi % 2 === 0 ? WALLS_A : WALLS_B,
      band.plan, spec.x, spec.z, band.w, band.d, chamfer,
    );
    const isTop = bi === bands.length - 1;
    const street = streetWall(walls, streetNX, streetNZ);

    // ---- Facade shell -----------------------------------------------------
    // V is absolute so floor lines run unbroken through a setback.
    const v0 = vOff + y0 / ft.tileH;
    const v1 = vOff + y1 / ft.tileH;
    let uu = u;
    let streetU0 = 0;
    for (const w of walls) {
      const u1 = uu + w.len / ft.tileW;
      if (w === street) streetU0 = uu;
      wallFacade(fb, w, y0, y1, uu, u1, v0, v1);
      uu = u1;
    }
    u = uu;

    // ---- Relief on the lower floors ----------------------------------------
    // Where the camera actually is: a sill ledge on every floor slab and a
    // mullion on every bay seam of the first few storeys of the street wall.
    if (street && band.plan === 'rect') {
      const reliefTop = Math.min(y1, y0 + FLOOR_M * 6);
      for (let fy = Math.max(1, Math.ceil((y0 + 0.2) / FLOOR_M)); fy * FLOOR_M < y1 - 0.4; fy++) {
        if (fy * FLOOR_M > reliefTop) break;
        wallBand(near, street, fy * FLOOR_M - 0.08, 0.14, 0.17, C.concrete, F.ZN | F.YP | F.YN);
      }
      if (!spec.detail.fins && bi === 0 && reliefTop - Math.max(y0, FLOOR_M) > FLOOR_M) {
        wallMullions(near, street, streetU0, ft.tileW, Math.max(y0, FLOOR_M + 0.1), reliefTop, C.concrete);
      }
    }

    // ---- Setback ledge + terrace railing ----------------------------------
    if (prevBand && prevWalls && (band.w < prevBand.w - 0.06 || band.d < prevBand.d - 0.06)) {
      for (const w of prevWalls) {
        wallBand(body, w, y0 - 0.16, 0.32, 0.55, C.concreteDark);
        if (spec.detail.terrace) {
          wallBand(near, w, y0 + 0.42, 0.78, 0.09, C.metalDark);
        }
      }
    }

    // ---- Roof plate + parapet --------------------------------------------
    planCap(body, walls, spec.x, spec.z, y1, C.concreteDark);
    const parH = isTop ? 0.52 : 0.34;
    for (const w of walls) {
      wallBand(isTop ? body : near, w, y1 + parH / 2, parH, 0.26, C.concreteDark);
    }

    // ---- Projecting detail ------------------------------------------------
    if (spec.detail.cornice && isTop) {
      for (const w of walls) wallBand(body, w, y1 - 0.42, 0.46, 0.55, C.concrete);
    }
    if (spec.detail.fins && band.h > 8 && street && street.len > 5) {
      wallFins(near, street, y0 + 0.5, y1 - 0.8, 3.4, C.concrete);
    }
    if (spec.detail.balconies && band.h > 4 && band.plan !== 'round' && street && street.len > 4) {
      wallBalconies(near, street, y0, y1, C.concrete);
    }
    if (spec.detail.bay && band.h > 6 && band.plan === 'rect' && street && street.len > 5) {
      wallBays(near, street, y0, y1);
    }

    // ---- Architectural neon ----------------------------------------------
    // Vertical strips down both ends of the street wall plus a crown band. Two
    // triangles each, and it is what gives the canyon its lit edges at the
    // glancing angles you actually drive at.
    if (isTop && street) {
      if (spec.edgeNeon === 1 || rng.nextBool(0.62)) {
        const t = NEON_STRIPS[rng.nextInt(0, NEON_STRIPS.length - 1)]!;
        const col = new THREE.Color(t[0], t[1], t[2]);
        const inset = Math.min(0.7, street.len * 0.14);
        wallStrip(emissive, street, -(street.len / 2 - inset), y0, (y1 - y0) * 0.94, 0.2, col);
        wallStrip(emissive, street, (street.len / 2 - inset), y0, (y1 - y0) * 0.94, 0.2, col);
        wallStrip(emissive, street, 0, y1 - 0.8, 0.22, Math.max(2, street.len - 1.2), col);
      }
    } else if (!isTop && street && rng.nextBool(0.5)) {
      const t = NEON_STRIPS[rng.nextInt(0, NEON_STRIPS.length - 1)]!;
      wallStrip(emissive, street, 0, y0 + 0.12, 0.18, Math.max(2, street.len - 0.8),
        new THREE.Color(t[0], t[1], t[2]));
    }

    prevWalls = walls;
    prevBand = band;
  }

  // ---- Street-level shopfront on the facing side --------------------------
  // Shop units with real rooms behind the glass, sign boxes with legible
  // lettering, awnings and street counters (see kit.ts).
  if (spec.storefront) {
    buildShopfront(spec, { body: near, interior, glass, signs, emissive }, rng, tex.fascia ?? tex.billboards, tex.billboards);
  }

  // ---- Signage ------------------------------------------------------------
  for (const s of spec.signs) {
    addSignBoard(signs, tex.signs, spec, spec.face, s.side, s.y, s.height, s.kind, 1.35);
  }
  // Large flush panels on the frontage wall — visible at glancing angles, so they
  // carry the colour when you are driving down the street rather than across it.
  // Sized to the billboard cell's 2:1, so the lettering keeps its proportions.
  const wallSigns = spec.district === 'oldtown' ? rng.nextInt(2, 4) : rng.nextInt(1, 3);
  for (let i = 0; i < wallSigns; i++) {
    const sw = Math.min(streetSpan * (0.20 + rng.nextFloat() * 0.22), 4.6);
    const sh = sw * 0.5;
    const sy = FLOOR_M + 1.0 + rng.nextFloat() * Math.max(1, Math.min(spec.h - sh - 7, 34));
    const off = (rng.nextFloat() - 0.5) * Math.max(0, streetSpan - sw - 0.6);
    // A halo on the masonry, then the housing, then the lit panel.
    wallPlaneQuad(emissive, spec, alongAt(off), sy - 0.5, sh + 1.0, sw + 1.0,
      new THREE.Color(0.30, 0.24, 0.34), 0.05);
    wallPlaneQuad(body, spec, alongAt(off), sy - 0.12, sh + 0.24, sw + 0.3, new THREE.Color(0x14161c), 0.09);
    addWallSign(signs, tex.billboards, spec, alongAt(off), sy, sw, sh, rng.nextInt(0, 7));
  }
  // A second board around the corner for busy blocks.
  if (spec.district === 'oldtown' && rng.nextBool(0.55)) {
    const altFace = ((spec.face + 1) % 4) as 0 | 1 | 2 | 3;
    addSignBoard(signs, tex.signs, spec, altFace, rng.nextBool() ? -1 : 1,
      3.2 + rng.nextFloat() * 6, 3 + rng.nextFloat() * 3, rng.nextInt(0, 15), 1.2);
  }

  // ---- Roof ---------------------------------------------------------------
  // Everything stands on the actual top plate, so it stays put when the crown
  // is smaller than the base.
  const top = bands[bands.length - 1]!;
  const roofY = top.y + top.h;
  const roofKit = { body: near, interior, glass, signs, emissive };
  buildRoofKit(spec, roofKit, rng, top);
  const inX = Math.max(0.5, top.w / 2 - 2), inZ = Math.max(0.5, top.d / 2 - 2);
  const spot = (): [number, number] => [
    spec.x + (rng.nextFloat() - 0.5) * 2 * inX, spec.z + (rng.nextFloat() - 0.5) * 2 * inZ,
  ];
  if (spec.roof.tank && top.plan === 'rect') {
    const [tx, tz] = spot();
    body.cylinder(tx, roofY, tz, 1.4, 0.4, 10, C.metalDark);
    body.cylinder(tx, roofY + 0.3, tz, 1.5, 2.4, 12, new THREE.Color(0x34383f));
    body.cylinder(tx, roofY + 2.7, tz, 1.55, 0.18, 12, C.metalDark);
  }
  if (spec.roof.antenna) {
    const [tx, tz] = spot();
    const ah = 6 + rng.nextFloat() * 9;
    // A mast that tapers, with ring flanges, and the beacon on top of it rather
    // than floating beside it.
    body.cylinder(tx, roofY, tz, 0.24, 0.5, 6, C.metalDark);
    body.cylinder(tx, roofY + 0.4, tz, 0.1, ah, 5, C.metal, true, 0.04);
    for (let i = 1; i <= 3; i++) body.cylinder(tx, roofY + (ah * i) / 4, tz, 0.3, 0.05, 6, C.metalDark);
    if (spec.roof.beacon) {
      emissive.box(tx, roofY + 0.4 + ah + 0.16, tz, 0.3, 0.3, 0.3, 0, new THREE.Color(3.0, 0.2, 0.2));
    }
  }
  if (spec.roof.billboard && spec.h > 18 && top.plan === 'rect') {
    const { u0, u1, v0, v1 } = cellUV(tex.billboards, rng.nextInt(0, 3), rng.nextInt(0, 1));
    const bw = Math.min(top.w * 0.72, 9), bh = bw * 0.5;
    const bx = spec.x, bz = spec.z + (rng.nextBool() ? 1 : -1) * (top.d / 2 - 1.3);
    const side = bz > spec.z ? 1 : -1;
    const y0 = roofY + 1.7;
    body.box(bx, y0 - 0.85, bz, 0.25, 1.7, 0.25, 0, C.metalDark);
    body.box(bx + bw * 0.4, y0 - 0.85, bz, 0.2, 1.7, 0.2, 0, C.metalDark);
    body.box(bx - bw * 0.4, y0 - 0.85, bz, 0.2, 1.7, 0.2, 0, C.metalDark);
    // Dark backing so the panel is not a sheet of glass from behind.
    body.box(bx, y0 + bh / 2, bz - side * 0.06, bw, bh, 0.1, 0, new THREE.Color(0x101216));
    signs.quad(
      V(bx - bw / 2, y0, bz), V(bx + bw / 2, y0, bz),
      V(bx + bw / 2, y0 + bh, bz), V(bx - bw / 2, y0 + bh, bz),
      [u0, v0], [u1, v0], [u1, v1], [u0, v1], undefined, V(0, 0, side),
    );
  }
}

// ---------------------------------------------------------------------------
// Chunk assembly
// ---------------------------------------------------------------------------

export interface ChunkBuild {
  group: THREE.Group;
  triangles: number;
  /** Props that are drawn as instances so they can be destroyed individually. */
  breakables: PropSpec[];
}

/**
 * Chunk build as a coroutine.
 *
 * One tile costs 10-40 ms of pure CPU, and crossing a tile boundary needs several
 * of them — that was the p99 frame hitch (~116 ms). Rather than moving the whole
 * builder to a worker (which would mean porting every world feature to the second
 * copy in chunkCore.ts), the build yields between stages so the streamer can
 * spread it across frames. Same code path, same output, no duplicated logic.
 */
export function* buildChunkSteps(
  layout: CityLayout, chunk: ChunkData, mats: CityMaterials, tex: TextureBundle,
): Generator<void, ChunkBuild, void> {
  const bx0 = chunk.cx * CHUNK, bz0 = chunk.cz * CHUNK;
  const bx1 = bx0 + CHUNK, bz1 = bz0 + CHUNK;
  const rng = new Mulberry32((chunk.cx * 73856093) ^ (chunk.cz * 19349663) ^ layout.seed);

  const roadB = new MeshBuilder();
  const walkB = new MeshBuilder();
  const markB = new MeshBuilder();
  const bodyB = new MeshBuilder();
  const facadeB: Record<string, MeshBuilder> = {
    office: new MeshBuilder(), residential: new MeshBuilder(),
    industrial: new MeshBuilder(), glass: new MeshBuilder(),
  };
  const glassB = new MeshBuilder();
  const signB = new MeshBuilder();
  const propSolid = new MeshBuilder();
  const propEmissive = new MeshBuilder();
  const propFoliage = new MeshBuilder();
  const bodyNearB = new MeshBuilder();
  const propSmallB = new MeshBuilder();
  const parkedB = new MeshBuilder();
  const parkedLoB = new MeshBuilder();
  const poolB = new MeshBuilder();
  const shaftB = new MeshBuilder();

  // ---- Roads --------------------------------------------------------------
  const vRoads = layout.roads.filter((r) => r.axis === 'z' && r.coord > bx0 - 14 && r.coord < bx1 + 14);
  const hRoads = layout.roads.filter((r) => r.axis === 'x' && r.coord > bz0 - 14 && r.coord < bz1 + 14);

  for (const r of vRoads) {
    addAsphalt(roadB, r.coord - r.width / 2, bz0, r.coord + r.width / 2, bz1);
    // Paint stops short of the junctions, otherwise the lane lines run straight
    // across the cross traffic.
    const marksGaps: [number, number][] = hRoads.map((h) => [h.coord - h.width / 2, h.coord + h.width / 2]);
    for (const [z0, z1] of outsideGaps(bz0, bz1, marksGaps)) {
      addLaneMarks(markB, r, z0, z1);
      addMedian(bodyB, walkB, r, z0, z1, 'z');
      addParkedCars(parkedB, parkedLoB, r, z0, z1, 'z', rng);
    }
    const gaps: [number, number][] = hRoads.map((h) => [h.coord - h.width / 2 - h.sidewalk, h.coord + h.width / 2 + h.sidewalk]);
    for (const s of [-1, 1]) {
      const inner = r.coord + s * r.width / 2;
      const outer = inner + s * r.sidewalk;
      const a = Math.min(inner, outer), b = Math.max(inner, outer);
      for (const [z0, z1] of outsideGaps(bz0, bz1, gaps)) {
        // Kerb faces back toward the carriageway, i.e. -s along X.
        addSidewalk(walkB, a, z0, b, z1, -s, 0);
      }
    }
  }

  yield;

  for (const r of hRoads) {
    const vGaps: [number, number][] = vRoads.map((v) => [v.coord - v.width / 2, v.coord + v.width / 2]);
    for (const [x0, x1] of outsideGaps(bx0, bx1, vGaps)) {
      addAsphalt(roadB, x0, r.coord - r.width / 2, x1, r.coord + r.width / 2, 0.002);
      addLaneMarks(markB, r, x0, x1);
      addMedian(bodyB, walkB, r, x0, x1, 'x');
      addParkedCars(parkedB, parkedLoB, r, x0, x1, 'x', rng);
    }
    const vGapsWalk: [number, number][] = vRoads.map((v) => [v.coord - v.width / 2 - v.sidewalk, v.coord + v.width / 2 + v.sidewalk]);
    for (const s of [-1, 1]) {
      const inner = r.coord + s * r.width / 2;
      const outer = inner + s * r.sidewalk;
      const a = Math.min(inner, outer), b = Math.max(inner, outer);
      for (const [x0, x1] of outsideGaps(bx0, bx1, vGapsWalk)) {
        addSidewalk(walkB, x0, a, x1, b, 0, -s);
      }
    }
  }

  yield;

  // Crosswalks + stop lines at intersections inside the chunk.
  for (const v of vRoads) {
    for (const h of hRoads) {
      if (v.coord < bx0 || v.coord > bx1 || h.coord < bz0 || h.coord > bz1) continue;
      addCrosswalk(markB, v.coord, h.coord + h.width / 2 + 2.4, 'x', v.width);
      addCrosswalk(markB, v.coord, h.coord - h.width / 2 - 2.4, 'x', v.width);
      addCrosswalk(markB, v.coord + v.width / 2 + 2.4, h.coord, 'z', h.width);
      addCrosswalk(markB, v.coord - v.width / 2 - 2.4, h.coord, 'z', h.width);
    }
  }

  yield;

  // ---- Buildings ----------------------------------------------------------
  // Each building is authored in local ground space, so its builders are lifted to
  // the footprint's terrain height for the duration of the build.
  const buildingBuilders = [
    bodyB, bodyNearB, glassB, signB, propEmissive,
    facadeB.office!, facadeB.residential!, facadeB.industrial!, facadeB.glass!,
  ];
  let bDone = 0;
  for (const b of chunk.buildings) {
    for (const mb of buildingBuilders) mb.yOffset = b.baseY;
    buildBuilding(b, bodyB, bodyNearB, facadeB, signB, glassB, signB, propEmissive, tex);
    for (const mb of buildingBuilders) mb.yOffset = 0;
    if ((++bDone & 3) === 0) yield;
  }

  yield;

  // ---- Props --------------------------------------------------------------
  const poolColor = new THREE.Color();
  let pDone = 0;
  const breakables: PropSpec[] = [];
  for (const p of chunk.props) {
    // Props are authored from local ground level, so the batch is lifted to the
    // pavement height under the prop for the duration of its build.
    const py = TY(p.x, p.z);
    if (BREAKABLE.has(p.type)) {
      // Handed to the streamer, which draws them as instances and owns their
      // colliders. A merged vertex buffer cannot lose one prop.
      breakables.push({ ...p, y: py });
      if ((++pDone % 30) === 0) yield;
      continue;
    }
    const propB = SMALL_PROPS.has(p.type) ? propSmallB : propSolid;
    propB.yOffset = py;
    propEmissive.yOffset = py;
    propFoliage.yOffset = py;
    const c = addProp(propB, propEmissive, propFoliage, p, rng.nextInt(0, 9999));
    propB.yOffset = 0;
    propEmissive.yOffset = 0;
    propFoliage.yOffset = 0;
    if ((++pDone % 30) === 0) yield;
    if (c) {
      // Warm pool of light under each lamp, plus a wide spill on the tarmac.
      poolColor.copy(c);
      const lampOffset = p.type === 'streetlight' ? 1.95 * p.scale : 0;
      // The head sits at local -Z of the prop, i.e. +sin along X and -cos along Z.
      const lx = p.x + Math.sin(p.rot) * lampOffset;
      const lz = p.z - Math.cos(p.rot) * lampOffset;
      poolB.terrainQuad(lx, lz, 18, 18, 0.03, TY,
        { cell: 9, uv: 'unit', color: poolColor.clone().multiplyScalar(0.30) });
      poolB.terrainQuad(lx, lz, 7.5, 7.5, 0.032, TY,
        { cell: 7, uv: 'unit', color: poolColor.clone().multiplyScalar(0.34) });
      if (p.type === 'streetlight') {
        // The haze in the cone under the head: what makes the lamp read as a
        // light rather than a glowing box on a stick.
        shaftB.yOffset = py;
        addLightCone(shaftB, lx, lz, 7.4 * p.scale, 3.4 * p.scale, poolColor);
        shaftB.yOffset = 0;
      }
    }
  }

  // Shopfront spill: warm rectangles along storefront faces.
  for (const b of chunk.buildings) {
    if (!b.storefront) continue;
    const spill = new THREE.Color(0.26, 0.19, 0.12);
    if (b.face === 0 || b.face === 1) {
      const z = b.z + (b.face === 0 ? -1 : 1) * (b.d / 2 + 1.2);
      poolB.terrainQuad(b.x, z, b.w * 0.85, 6.5, 0.028, TY, { cell: 5, uv: 'unit', color: spill });
    } else {
      const x = b.x + (b.face === 2 ? -1 : 1) * (b.w / 2 + 1.2);
      poolB.terrainQuad(x, b.z, 6.5, b.d * 0.85, 0.028, TY, { cell: 5, uv: 'unit', color: spill });
    }
  }

  yield;

  // ---- Landmarks ----------------------------------------------------------
  // Landmarks are authored from y = 0 in local space, so the whole block is
  // lifted onto the terrain the same way a building is.
  for (const lm of layout.landmarks) {
    if (lm.x < bx0 || lm.x >= bx1 || lm.z < bz0 || lm.z >= bz1) continue;
    bodyB.yOffset = lm.baseY;
    propEmissive.yOffset = lm.baseY;
    if (lm.type === 'spire') {
      bodyB.cylinder(lm.x, 0, lm.z, 13, 24, 12, C.concreteDark);
      bodyB.cylinder(lm.x, 24, lm.z, 9.5, 120, 12, C.concrete);
      bodyB.cylinder(lm.x, 144, lm.z, 6.2, 52, 10, C.concreteDark);
      bodyB.cylinder(lm.x, 196, lm.z, 3.2, 30, 8, C.metal);
      bodyB.cylinder(lm.x, 226, lm.z, 0.5, 26, 5, C.metal);
      for (let i = 0; i < 7; i++) {
        const y = 26 + i * 16;
        const r = 9.5 - i * 0.5;
        propEmissive.cylinder(lm.x, y, lm.z, r + 0.15, 0.35, 12, new THREE.Color(0.5, 1.7, 2.2), false);
      }
      propEmissive.box(lm.x, 252.4, lm.z, 0.9, 0.7, 0.9, 0, new THREE.Color(3, 0.3, 0.3));
      poolB.terrainQuad(lm.x, lm.z, 60, 60, 0.05, TY,
        { cell: 10, uv: 'unit', color: new THREE.Color(0.16, 0.10, 0.22) });
    } else if (lm.type === 'arch') {
      for (const s of [-1, 1]) {
        bodyB.box(lm.x + s * 7, lm.h / 2, lm.z, 2.2, lm.h, 2.2, 0, C.concreteDark);
        propEmissive.box(lm.x + s * 7, lm.h * 0.55, lm.z - 1.15, 0.5, lm.h * 0.8, 0.12, 0, new THREE.Color(2.2, 0.5, 1.8));
      }
      bodyB.box(lm.x, lm.h, lm.z, 16.4, 1.4, 2.6, 0, C.concreteDark);
      propEmissive.box(lm.x, lm.h - 0.8, lm.z - 1.3, 15.4, 0.14, 0.1, 0, new THREE.Color(0.4, 2.0, 2.4));
    } else if (lm.type === 'ring') {
      bodyB.cylinder(lm.x, 0, lm.z, 1.2, 3, 8, C.metalDark);
      const geo = new THREE.TorusGeometry(9, 0.5, 10, 40);
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(lm.x, 13 + lm.baseY, lm.z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.4, 0)),
        new THREE.Vector3(1, 1, 1),
      );
      // addGeometry applies yOffset itself, so subtract it back out here.
      propEmissive.yOffset = 0;
      propEmissive.addGeometry(geo, m, new THREE.Color(1.8, 0.5, 2.2));
      propEmissive.yOffset = lm.baseY;
      poolB.terrainQuad(lm.x, lm.z, 40, 40, 0.05, TY,
        { cell: 9, uv: 'unit', color: new THREE.Color(0.22, 0.08, 0.26) });
    } else if (lm.type === 'tower') {
      // Enterable tower. Every solid box comes from the same list the streamer
      // turns into colliders, so the walls you see are the walls you hit.
      for (const b of towerSolids()) {
        const isSlab = b.sy <= 0.4;
        if (isSlab) {
          // Floors, shaft and parapet stay flat-coloured.
          bodyB.box(lm.x + b.cx, b.cy, lm.z + b.cz, b.sx, b.sy, b.sz, 0, C.concreteDark);
        } else {
          // Perimeter walls go into the FACADE batch, so the tower has real
          // window texture instead of reading as a black box with light bars on
          // it. The tile size matches a storey so the windows line up with the
          // floors the car can drive on.
          facadeB.office!.box(lm.x + b.cx, b.cy, lm.z + b.cz, b.sx, b.sy, b.sz, 0,
            new THREE.Color(1, 1, 1), 20.4);
        }
      }
      for (const b of towerLining()) {
        bodyB.box(lm.x + b.cx, b.cy, lm.z + b.cz, b.sx, b.sy, b.sz, 0, C.concreteDark);
      }
      for (const b of towerBands()) {
        propEmissive.box(lm.x + b.cx, b.cy, lm.z + b.cz, b.sx, b.sy, b.sz, 0,
          new THREE.Color(0.16, 0.15, 0.13));
      }
      for (const b of towerEntrance()) {
        propEmissive.box(lm.x + b.cx, b.cy, lm.z + b.cz, b.sx, b.sy, b.sz, 0,
          new THREE.Color(0.55, 1.45, 1.65));
      }
      poolB.terrainQuad(lm.x, lm.z, 40, 40, 0.05, TY,
        { cell: 8, uv: 'unit', color: new THREE.Color(0.22, 0.21, 0.20) });
    } else if (lm.type === 'garage') {
      // Fuel station + workshop. Reads as a lit island in the dark: a bright
      // canopy over two pumps, a price pylon, and a roller-shuttered bay.
      const gy = 0;
      bodyB.box(lm.x, gy + 0.06, lm.z, 26, 0.12, 20, 0, C.concreteDark);
      // Forecourt canopy.
      bodyB.box(lm.x, 5.0, lm.z, 17, 0.42, 9.5, 0, C.concrete);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          bodyB.box(lm.x + sx * 7.4, 2.5, lm.z + sz * 3.9, 0.34, 5.0, 0.34, 0, C.metal);
        }
      }
      // Under-canopy strip lights — the signature look of a forecourt at night.
      for (const sz of [-1, 1]) {
        propEmissive.box(lm.x, 4.74, lm.z + sz * 3.2, 16.4, 0.10, 0.5, 0,
          new THREE.Color(1.5, 1.55, 1.6));
      }
      poolB.terrainQuad(lm.x, lm.z, 30, 24, 0.04, TY,
        { cell: 6, uv: 'unit', color: new THREE.Color(0.30, 0.31, 0.33) });
      // Pumps.
      for (const sx of [-1, 1]) {
        bodyB.box(lm.x + sx * 3.6, 0.95, lm.z, 0.9, 1.9, 0.7, 0, C.metalDark);
        propEmissive.box(lm.x + sx * 3.6, 1.62, lm.z + 0.36, 0.62, 0.42, 0.04, 0,
          new THREE.Color(0.9, 1.6, 2.2));
        propEmissive.box(lm.x + sx * 3.6, 0.55, lm.z + 0.36, 0.62, 0.24, 0.04, 0,
          new THREE.Color(1.8, 0.5, 0.4));
      }
      // Workshop block behind the forecourt, with two lit bays.
      bodyB.box(lm.x, 3.2, lm.z - 8.5, 20, 6.4, 7, 0, C.concreteDark);
      for (const sx of [-1, 1]) {
        propEmissive.box(lm.x + sx * 5, 1.9, lm.z - 5.05, 6.2, 3.4, 0.08, 0,
          new THREE.Color(1.25, 1.05, 0.72));
      }
      // Price pylon by the kerb.
      bodyB.box(lm.x + 11, 3.0, lm.z + 8, 1.3, 6.0, 0.5, 0, C.metalDark);
      propEmissive.box(lm.x + 11, 5.1, lm.z + 7.72, 1.05, 1.5, 0.06, 0,
        new THREE.Color(2.4, 1.9, 0.7));
    } else if (lm.type === 'bridge') {
      bodyB.box(lm.x, lm.h, lm.z, 70, 1.6, 9, 0, C.concreteDark);
      for (let i = -3; i <= 3; i++) {
        bodyB.box(lm.x + i * 10, lm.h / 2, lm.z, 1.4, lm.h, 1.4, 0, C.concrete);
      }
      for (const s of [-1, 1]) {
        propEmissive.box(lm.x, lm.h + 1.2, lm.z + s * 4.4, 70, 0.18, 0.16, 0, new THREE.Color(0.4, 1.8, 2.2));
      }
    }
    bodyB.yOffset = 0;
    propEmissive.yOffset = 0;
  }

  yield;

  // ---- Meshes -------------------------------------------------------------
  const group = new THREE.Group();
  group.name = `chunk_${chunk.cx}_${chunk.cz}`;
  let tris = 0;

  const add = (
    b: MeshBuilder, mat: THREE.Material, name: string,
    castShadow = false, reflect = false, minDist = 0, maxDist = 0,
  ) => {
    if (b.empty) return;
    const geo = b.build();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.receiveShadow = true;
    mesh.castShadow = castShadow;
    // Reflectable surfaces are re-drawn by the planar mirror pass.
    if (reflect) mesh.layers.enable(REFLECT_LAYER);
    // Distance band, measured to the tile's edge, in which the streamer draws
    // it: past maxDist (0 = any) or nearer than minDist.
    if (minDist > 0 || maxDist > 0) mesh.userData.lod = { min: minDist, max: maxDist };
    tris += geo.index ? geo.index.count / 3 : 0;
    group.add(mesh);
  };

  add(roadB, mats.road, 'road');
  add(walkB, mats.sidewalk, 'walk');
  add(markB, mats.marking, 'marks');
  add(bodyB, mats.body, 'body', true);
  for (const k of Object.keys(facadeB) as (keyof typeof facadeB)[]) {
    add(facadeB[k]!, mats.facades[k as keyof typeof mats.facades], `facade_${k}`, true, true);
  }
  // Signs, billboards and shop interiors share one atlas, so they are one
  // batch. Glass and lamp cones only matter close up.
  add(glassB, mats.shopGlass, 'shop_glass', false, true, 0, 170);
  add(signB, mats.signs, 'signs', false, true);
  // Near-only batches: the streamer hides them past `maxDist`. The frame was
  // vertex-bound, and a sill or a bollard 150 m away is well under a pixel.
  add(bodyNearB, mats.body, 'body_near', true, false, 0, 125);
  add(propSolid, mats.propSolid, 'props', true);
  add(propSmallB, mats.propSolid, 'props_small', false, false, 0, 75);
  add(parkedB, mats.propSolid, 'parked', false, false, 0, 70);
  add(parkedLoB, mats.propSolid, 'parked_lo', false, false, 70, 0);
  add(propEmissive, mats.propEmissive, 'props_glow', false, true);
  add(propFoliage, mats.foliage, 'foliage');
  add(poolB, mats.pool, 'pools', false, true);
  add(shaftB, mats.shaft, 'shafts', false, false, 0, 140);

  return { group, triangles: tris, breakables };
}

/** Synchronous build — used by the boot preload, where taking the hit is fine. */
export function buildChunk(
  layout: CityLayout, chunk: ChunkData, mats: CityMaterials, tex: TextureBundle,
): ChunkBuild {
  const gen = buildChunkSteps(layout, chunk, mats, tex);
  let step = gen.next();
  while (!step.done) step = gen.next();
  return step.value;
}
