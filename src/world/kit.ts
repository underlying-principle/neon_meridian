/**
 * Street-level detail kit.
 *
 * The city's facades are one textured quad per wall — the right call for a
 * 200 m tile, but it leaves nothing to see below the third floor, which is
 * exactly where the camera lives. This module adds the parts a street actually
 * has: shop units with a lit room behind the glass, rooftops with plant on
 * them, and the cone of light under a streetlamp.
 *
 * All of it is ordinary kit geometry into the chunk's existing batches, so it
 * costs triangles and nothing else.
 */
import * as THREE from 'three';
import { MeshBuilder, C, F } from './builder.ts';
import type { BuildingSpec } from './layout.ts';
import type { Mulberry32 } from '../utils/rng.ts';
import type { SignTex } from '../render/textures.ts';
import { shopCell, SHOP_KINDS } from '../render/kitTextures.ts';

/** [along the wall, height, depth out toward the street] in a wall frame. */
type Pt = [number, number, number];
type UV = [number, number];

const UNIT: UV[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);

/** One storey: the first-floor slab line, matching the facade textures. */
const FLOOR = 3.3;
/** Head of the shop glass. */
const GLASS_H = 2.9;

/** Architectural neon, linear RGB (above 1 so the bloom pass picks it up). */
const NEON: [number, number, number][] = [
  [2.2, 0.5, 2.6], [0.4, 1.9, 2.6], [2.6, 1.3, 0.35], [2.5, 0.4, 0.6], [0.5, 2.3, 1.2], [1.5, 0.6, 2.7],
];
const AWNING = [0x6a1a26, 0x1a4426, 0x1d2f52, 0x30323a, 0x5a2c12];
/** Shop rooms are a little calmer than the neon around them. */
const INTERIOR_TINT = new THREE.Color(0.86, 0.85, 0.83);

export interface KitBuilders {
  /** Masonry-coloured solids; shares the building `body` batch. */
  body: MeshBuilder;
  /** Lit interiors: shares the sign atlas batch, tinted per quad. */
  interior: MeshBuilder;
  /** Transparent glazing. */
  glass: MeshBuilder;
  /** Sign faces; shares the sign-atlas batch. */
  signs: MeshBuilder;
  /** HDR neon strips; shares the emissive batch. */
  emissive: MeshBuilder;
}

/**
 * Frame on a building's street wall. `a` runs along the wall toward the
 * viewer's right, `d` runs out toward the street, the origin is the wall centre.
 */
interface Face { ox: number; oz: number; rx: number; rz: number; nx: number; nz: number; half: number }

function streetFace(spec: BuildingSpec, span: number): Face {
  const nx = spec.face === 2 ? -1 : spec.face === 3 ? 1 : 0;
  const nz = spec.face === 0 ? -1 : spec.face === 1 ? 1 : 0;
  return {
    ox: spec.x + nx * (spec.w / 2),
    oz: spec.z + nz * (spec.d / 2),
    // Standing in the street looking at the wall, this is to your right.
    rx: nz, rz: -nx,
    nx, nz, half: span / 2,
  };
}

function P(f: Face, a: number, y: number, d: number): THREE.Vector3 {
  return new THREE.Vector3(f.ox + f.rx * a + f.nx * d, y, f.oz + f.rz * a + f.nz * d);
}

const e1 = new THREE.Vector3();
const e2 = new THREE.Vector3();

/**
 * Quad in a wall frame. Corners are given bottom-left, bottom-right, top-right,
 * top-left in frame space, and the winding is fixed up to face `n`.
 */
function fquad(
  b: MeshBuilder, f: Face, lb: Pt, rb: Pt, rt: Pt, lt: Pt, n: THREE.Vector3,
  uv: UV[] = UNIT, color?: THREE.Color,
): void {
  const p = P(f, lb[0], lb[1], lb[2]);
  const q = P(f, rb[0], rb[1], rb[2]);
  const r = P(f, rt[0], rt[1], rt[2]);
  const s = P(f, lt[0], lt[1], lt[2]);
  e1.subVectors(q, p);
  e2.subVectors(r, p);
  if (e1.cross(e2).dot(n) < 0) b.quad(p, s, r, q, uv[0], uv[3], uv[2], uv[1], color, n);
  else b.quad(p, q, r, s, uv[0], uv[1], uv[2], uv[3], color, n);
}

/**
 * Which extra faces a kit slab shows, besides the one facing the street. The
 * face against the masonry is never seen, so it is never drawn.
 */
const SIDE = { TOP: 1, BOTTOM: 2, ENDS: 4 } as const;

/** Box centred on a wall frame point: `len` along the wall, `depth` out from it. */
function faceBox(
  b: MeshBuilder, f: Face, a: number, y: number, d: number,
  len: number, h: number, depth: number, color: THREE.Color, sides = 3, tile = 0,
): void {
  const p = P(f, a, y, d);
  // Faces 0/1 run the box unrotated, so the street is -Z or +Z. Faces 2/3 yaw
  // it by a quarter turn, which puts the box's local +Z on world -X.
  const acrossZ = f.nx === 0;
  let faces = acrossZ ? (f.nz < 0 ? F.ZN : F.ZP) : (f.nx < 0 ? F.ZP : F.ZN);
  if (sides & SIDE.TOP) faces |= F.YP;
  if (sides & SIDE.BOTTOM) faces |= F.YN;
  if (sides & SIDE.ENDS) faces |= F.XP | F.XN;
  b.box(p.x, p.y, p.z, len, h, depth, acrossZ ? 0 : Math.PI / 2, color, tile, true, faces);
}

/** UV corners of one atlas cell, inset a little so bilinear filtering never reaches the neighbour. */
function cellUV(meta: SignTex, index: number): UV[] {
  const col = index % meta.cols, row = Math.floor(index / meta.cols) % meta.rows;
  const e = 0.0016;
  const u0 = meta.u0 + (col / meta.cols) * meta.uw + e, u1 = meta.u0 + ((col + 1) / meta.cols) * meta.uw - e;
  const v1 = meta.v0 + meta.vh * (1 - row / meta.rows) - e, v0 = meta.v0 + meta.vh * (1 - (row + 1) / meta.rows) + e;
  return [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
}

/** Usable frontage on the street side: chamfered plans lose their corners. */
function frontage(spec: BuildingSpec): number {
  const frontLen = spec.face < 2 ? spec.w : spec.d;
  const chamfer = Math.min(spec.w, spec.d) * 0.22;
  return spec.massing === 'chamfer' ? Math.max(6, frontLen - chamfer * 2) : frontLen;
}

/**
 * Shops along the whole street frontage. Each unit is a real bay that stands a
 * little proud of the masonry: a lit room behind glass, a frame, a sign box
 * with legible lettering, and on some units an awning or a street counter.
 */
export function buildShopfront(
  spec: BuildingSpec, k: KitBuilders, rng: Mulberry32, fascia: SignTex, billboards: SignTex,
): void {
  const span = frontage(spec);
  if (span < 4) return;
  const f = streetFace(spec, span);
  const n = new THREE.Vector3(f.nx, 0, f.nz);

  const units = Math.max(1, Math.round(span / 4.6));
  const uw = span / units;
  /** How far the bay stands proud of the masonry. */
  const D = 0.5 + rng.nextFloat() * 0.35;
  const pier = 0.28;
  const lobby = units > 2 && rng.nextBool(0.6) ? rng.nextInt(0, units - 1) : -1;
  const sh = THREE.MathUtils.clamp((uw - pier) / 4.6, 0.62, 1.0);
  const ySign = GLASS_H + 0.18;
  const frame = new THREE.Color(0x1b1e25);
  const mullion = new THREE.Color(0x2c313b);
  const wood = new THREE.Color(0x4a2f1c);
  const woodDark = new THREE.Color(0x2a1a10);
  const strip = () => NEON[rng.nextInt(0, NEON.length - 1)]!;

  for (let i = 0; i < units; i++) {
    const a0 = -f.half + i * uw + pier / 2;
    const a1 = -f.half + (i + 1) * uw - pier / 2;
    const w = a1 - a0;
    const am = (a0 + a1) / 2;

    if (i === lobby) {
      // Lobby instead of a fourth shop: a tall dark portal, glass doors, and a
      // canopy with a cool light under it.
      const c = shopCell(7);
      fquad(k.interior, f, [a0, 0.03, 0.03], [a1, 0.03, 0.03], [a1, GLASS_H + 0.9, 0.03], [a0, GLASS_H + 0.9, 0.03],
        n, [[c.u0, c.v0], [c.u1, c.v0], [c.u1, c.v1], [c.u0, c.v1]], new THREE.Color(0.16, 0.19, 0.22));
      const door = Math.min(1.9, w * 0.5);
      fquad(k.glass, f, [am - door, 0.05, D - 0.05], [am + door, 0.05, D - 0.05],
        [am + door, 2.5, D - 0.05], [am - door, 2.5, D - 0.05], n);
      faceBox(k.body, f, am, 1.25, D - 0.05, 0.06, 2.5, 0.1, mullion, 0);
      faceBox(k.body, f, am, 2.52, D - 0.05, door * 2 + 0.1, 0.08, 0.1, mullion, 0);
      for (const s of [-1, 1]) {
        faceBox(k.emissive, f, am + s * (door + 0.14), 1.5, D + 0.03, 0.08, 3.0, 0.06, new THREE.Color(1.3, 1.45, 1.7));
      }
      faceBox(k.body, f, am, GLASS_H + 0.14, (D + 1.3) / 2, Math.min(w, 3.6), 0.14, D + 1.3, C.concrete);
      fquad(k.emissive, f, [am - 1.25, GLASS_H + 0.06, 0.2], [am + 1.25, GLASS_H + 0.06, 0.2],
        [am + 1.25, GLASS_H + 0.06, D + 1.15], [am - 1.25, GLASS_H + 0.06, D + 1.15], DOWN, UNIT, new THREE.Color(1.3, 1.4, 1.6));
    } else {
      const kind = rng.nextInt(0, SHOP_KINDS - 1);
      const c = shopCell(kind);
      // The room behind the glass, seen straight on.
      fquad(k.interior, f, [a0, 0.03, 0.03], [a1, 0.03, 0.03], [a1, GLASS_H, 0.03], [a0, GLASS_H, 0.03],
        n, [[c.u0, c.v0], [c.u1, c.v0], [c.u1, c.v1], [c.u0, c.v1]], INTERIOR_TINT);
      // Ceiling light strip, seen through the top of the window.
      fquad(k.emissive, f, [a0 + 0.3, GLASS_H - 0.03, 0.25], [a1 - 0.3, GLASS_H - 0.03, 0.25],
        [a1 - 0.3, GLASS_H - 0.03, D - 0.15], [a0 + 0.3, GLASS_H - 0.03, D - 0.15], DOWN, UNIT,
        new THREE.Color(2.2, 2.0, 1.7));
      // Glazing and its frame.
      fquad(k.glass, f, [a0, 0.08, D - 0.05], [a1, 0.08, D - 0.05], [a1, GLASS_H - 0.02, D - 0.05],
        [a0, GLASS_H - 0.02, D - 0.05], n);
      faceBox(k.body, f, am, GLASS_H * 0.74, D - 0.05, w, 0.05, 0.09, mullion, SIDE.BOTTOM);
      if (w > 3.2) faceBox(k.body, f, am, GLASS_H / 2, D - 0.05, 0.06, GLASS_H, 0.09, mullion, 0);

      // Awning: solid from the street and from a high camera alike, with a
      // light line along the front edge.
      if (rng.nextBool(0.4)) {
        const reach = 1.1 + rng.nextFloat() * 0.5;
        const yA = GLASS_H - 0.02, yB = GLASS_H - 0.52 - rng.nextFloat() * 0.15;
        const cloth = new THREE.Color(AWNING[rng.nextInt(0, AWNING.length - 1)]!);
        const slope = new THREE.Vector3().addScaledVector(UP, reach).addScaledVector(n, yA - yB).normalize();
        const l0 = a0 + 0.1, l1 = a1 - 0.1;
        fquad(k.body, f, [l0, yA, D], [l1, yA, D], [l1, yB, D + reach], [l0, yB, D + reach], slope, UNIT, cloth);
        fquad(k.body, f, [l0, yA - 0.03, D], [l1, yA - 0.03, D], [l1, yB - 0.03, D + reach], [l0, yB - 0.03, D + reach],
          slope.clone().negate(), UNIT, cloth.clone().multiplyScalar(0.6));
        fquad(k.body, f, [l0, yB - 0.17, D + reach], [l1, yB - 0.17, D + reach], [l1, yB, D + reach], [l0, yB, D + reach],
          n, UNIT, cloth);
        fquad(k.emissive, f, [l0 + 0.05, yB - 0.08, D + reach + 0.012], [l1 - 0.05, yB - 0.08, D + reach + 0.012],
          [l1 - 0.05, yB - 0.03, D + reach + 0.012], [l0 + 0.05, yB - 0.03, D + reach + 0.012], n, UNIT,
          new THREE.Color(1.7, 1.5, 1.2));
      }

      // Ramen bars, kitchens and bars serve the street: a counter through the glass.
      if (kind === 0 || kind === 2 || kind === 6) {
        const cw = w * 0.7;
        faceBox(k.body, f, am, 1.0, D + 0.4, cw, 0.07, 0.5, wood, 7);
        faceBox(k.body, f, am, 0.54, D + 0.63, cw, 0.86, 0.06, woodDark, SIDE.ENDS);
        for (const s of [-1, 1]) {
          const sp = P(f, am + s * cw * 0.3, 0, D + 1.0);
          k.body.cylinder(sp.x, 0.55, sp.z, 0.17, 0.05, 6, C.metal);
          k.body.cylinder(sp.x, 0, sp.z, 0.04, 0.55, 4, C.metalDark, false);
        }
      }
    }

    // Jambs at both ends of the unit.
    for (const a of [a0, a1]) {
      faceBox(k.body, f, a, GLASS_H / 2 + 0.05, (D + 0.04) / 2, 0.09, GLASS_H + 0.1, D + 0.04, mullion, 0);
    }

    // Sign box: a lit, legible board in a dark housing, with a neon line along
    // its top edge. The lines on adjacent units join into the fascia ribbon
    // that leads the eye down the street.
    faceBox(k.body, f, am, ySign + sh / 2 + 0.04, (D + 0.06) / 2, w + 0.04, sh + 0.2, D + 0.06, frame, 7);
    const y0 = ySign + 0.06;
    fquad(k.signs, f, [am - w / 2, y0, D + 0.09], [am + w / 2, y0, D + 0.09],
      [am + w / 2, y0 + sh, D + 0.09], [am - w / 2, y0 + sh, D + 0.09], n,
      cellUV(fascia, rng.nextInt(0, fascia.cols * fascia.rows - 1)));
    const tc = strip();
    fquad(k.emissive, f, [am - w / 2 - 0.02, y0 + sh + 0.02, D + 0.095], [am + w / 2 + 0.02, y0 + sh + 0.02, D + 0.095],
      [am + w / 2 + 0.02, y0 + sh + 0.12, D + 0.095], [am - w / 2 - 0.02, y0 + sh + 0.12, D + 0.095],
      n, UNIT, new THREE.Color(tc[0], tc[1], tc[2]));

    // Lit plinth line under the glass.
    fquad(k.emissive, f, [a0, 0.1, D + 0.09], [a1, 0.1, D + 0.09], [a1, 0.17, D + 0.09], [a0, 0.17, D + 0.09],
      n, UNIT, new THREE.Color(1.6, 1.45, 1.2));
  }

  // Piers between the units. They run the full depth of the proud bays, so
  // they are also what closes the sides of each room.
  for (let i = 0; i <= units; i++) {
    faceBox(k.body, f, -f.half + i * uw, (FLOOR + 0.5) / 2, (D + 0.14) / 2, pier, FLOOR + 0.5, D + 0.14,
      C.concreteDark, SIDE.ENDS, 1.2);
  }
  // Floor between the plinth and the glass.
  fquad(k.body, f, [-f.half, 0.02, 0.03], [f.half, 0.02, 0.03], [f.half, 0.02, D + 0.1], [-f.half, 0.02, D + 0.1], UP,
    UNIT, new THREE.Color(0x1d2026));

  // One large billboard on most frontages, high enough to read down the street.
  if (rng.nextBool(0.6) && spec.h > FLOOR + 6) {
    const bw = Math.min(span * 0.34, 5.2), bh = bw * 0.5;
    const ca = (rng.nextFloat() - 0.5) * Math.max(0, span - bw - 1);
    const by = FLOOR + 2.4 + rng.nextFloat() * Math.min(spec.h - FLOOR - bh - 4, 9);
    faceBox(k.body, f, ca, by + bh / 2, 0.2, bw + 0.24, bh + 0.24, 0.42, frame, 7);
    fquad(k.signs, f, [ca - bw / 2, by, 0.42], [ca + bw / 2, by, 0.42], [ca + bw / 2, by + bh, 0.42],
      [ca - bw / 2, by + bh, 0.42], n, cellUV(billboards, rng.nextInt(0, billboards.cols * billboards.rows - 1)));
    const s = strip();
    fquad(k.emissive, f, [ca - bw / 2 - 0.35, by - 0.35, 0.05], [ca + bw / 2 + 0.35, by - 0.35, 0.05],
      [ca + bw / 2 + 0.35, by + bh + 0.35, 0.05], [ca - bw / 2 - 0.35, by + bh + 0.35, 0.05], n, UNIT,
      new THREE.Color(s[0], s[1], s[2]).multiplyScalar(0.14));
  }
}

/** Top plate of a building, in the same terms the band loop uses. */
export interface Roof { y: number; h: number; w: number; d: number; plan: string }

/**
 * Rooftop plant, placed on the actual top plate (the old clutter was scattered
 * over the ground footprint, so it floated beside every setback crown).
 */
export function buildRoofKit(spec: BuildingSpec, k: KitBuilders, rng: Mulberry32, top: Roof): void {
  const y = top.y + top.h;
  const hw = top.w / 2 - 1.5, hd = top.d / 2 - 1.5;
  if (hw < 1 || hd < 1) return;
  const at = (a: number, b: number): [number, number] => [
    spec.x + (rng.nextFloat() - 0.5) * 2 * a, spec.z + (rng.nextFloat() - 0.5) * 2 * b,
  ];
  const steel = new THREE.Color(0x3b3f47);
  const unit = (cx: number, cz: number, w: number, d: number, h: number): void => {
    k.body.box(cx, y + h / 2, cz, w, h, d, 0, steel, 1.4);
    k.body.box(cx, y + h + 0.04, cz, w + 0.1, 0.08, d + 0.1, 0, C.metalDark);
    // Louvred face, lit from inside so the plant room reads at night.
    k.emissive.box(cx, y + h * 0.62, cz + d / 2 + 0.03, w * 0.5, 0.12, 0.04, 0, new THREE.Color(1.2, 1.05, 0.8));
  };

  if (rng.nextBool(0.5)) {
    // Mechanical penthouse with an access door.
    const pw = Math.min(top.w * 0.42, 5 + rng.nextFloat() * 4);
    const pd = Math.min(top.d * 0.42, 3.5 + rng.nextFloat() * 3);
    const [px, pz] = at(Math.max(0, hw - pw / 2), Math.max(0, hd - pd / 2));
    unit(px, pz, pw, pd, 2.6);
    k.body.box(px - pw * 0.3, y + 1.0, pz + pd / 2 + 0.04, 0.9, 2.0, 0.06, 0, C.metalDark);
  }

  // AC condensers: a box with a fan grille on top.
  for (let i = 0, n = rng.nextInt(1, 4); i < n; i++) {
    const [cx, cz] = at(hw - 0.8, hd - 0.6);
    k.body.box(cx, y + 0.5, cz, 1.3, 0.9, 1.0, 0, new THREE.Color(0x50545c), 1.2);
    k.body.cylinder(cx + 0.25, y + 0.9, cz, 0.32, 0.05, 8, C.metalDark);
  }
  // Extract stacks and a dish.
  for (let i = 0, n = rng.nextInt(0, 3); i < n; i++) {
    const [cx, cz] = at(hw - 0.4, hd - 0.4);
    const h = 0.9 + rng.nextFloat() * 1.4;
    k.body.cylinder(cx, y, cz, 0.16, h, 6, C.metal);
    k.body.cylinder(cx, y + h, cz, 0.27, 0.12, 6, C.metalDark);
  }
  if (rng.nextBool(0.25)) {
    const [cx, cz] = at(hw - 1, hd - 1);
    k.body.cylinder(cx, y + 0.6, cz, 0.07, 0.6, 5, C.metal);
    k.body.addGeometry(DISH, new THREE.Matrix4().compose(
      new THREE.Vector3(cx, y + 1.25, cz),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.9, rng.nextFloat() * 6.28, 0)),
      new THREE.Vector3(0.75, 0.75, 0.75),
    ), new THREE.Color(0xb4b9c3));
  }
  // A lit skylight / stair head.
  if (rng.nextBool(0.3)) {
    const [cx, cz] = at(hw - 1.2, hd - 0.9);
    k.body.box(cx, y + 0.3, cz, 1.7, 0.6, 1.25, 0, C.metalDark);
    k.emissive.box(cx, y + 0.62, cz, 1.45, 0.04, 1.0, 0, new THREE.Color(1.5, 1.35, 1.05));
  }
  // Helipad on the big flat crowns: a ring of green perimeter lights.
  if (top.plan === 'rect' && top.w > 20 && top.d > 20 && spec.h > 70) {
    const r = Math.min(hw, hd) * 0.72;
    const green = new THREE.Color(0.5, 2.4, 0.9);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      k.emissive.box(spec.x + Math.cos(a) * r, y + 0.3, spec.z + Math.sin(a) * r, 0.3, 0.16, 0.3, 0, green);
    }
    const hw2 = r * 0.42;
    k.emissive.box(spec.x, y + 0.03, spec.z, 0.28, 0.05, hw2 * 1.6, 0, green.clone().multiplyScalar(0.6));
    for (const s of [-1, 1]) {
      k.emissive.box(spec.x + s * hw2, y + 0.03, spec.z, 0.28, 0.05, hw2 * 1.6, 0, green.clone().multiplyScalar(0.6));
    }
  }
}

const DISH = new THREE.SphereGeometry(1, 10, 4, 0, Math.PI * 2, 0, 0.9);

/**
 * Cone of light under a lamp head. `v` runs 0 at the head to 1 on the ground,
 * which is what the shaft shader fades along. Ten quads, nothing more.
 */
export function addLightCone(
  b: MeshBuilder, x: number, z: number, yTop: number, radius: number, color: THREE.Color, seg = 10,
): void {
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
    const am = (a0 + a1) / 2;
    b.quad(
      new THREE.Vector3(x + Math.cos(a0) * radius * 0.012, yTop, z + Math.sin(a0) * radius * 0.012),
      new THREE.Vector3(x + Math.cos(a1) * radius * 0.012, yTop, z + Math.sin(a1) * radius * 0.012),
      new THREE.Vector3(x + Math.cos(a1) * radius, 0.03, z + Math.sin(a1) * radius),
      new THREE.Vector3(x + Math.cos(a0) * radius, 0.03, z + Math.sin(a0) * radius),
      [0, 0], [1, 0], [1, 1], [0, 1], color,
      new THREE.Vector3(Math.cos(am), 0.3, Math.sin(am)).normalize(),
    );
  }
}
