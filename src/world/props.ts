/**
 * Street furniture. Every prop is merged into the chunk's static batches, so a
 * thousand streetlights still cost one draw call.
 */
import * as THREE from 'three';
import { MeshBuilder, C } from './builder.ts';
import type { PropSpec } from './layout.ts';
import { Mulberry32 } from '../utils/rng.ts';

const icoGeo = new THREE.IcosahedronGeometry(1, 1);
/** Tree canopy puffs and fairy-light beads: the cheapest faceted solids there are. */
const puffGeo = new THREE.IcosahedronGeometry(1, 0);
const beadGeo = new THREE.TetrahedronGeometry(1, 0);
const coneGeo = new THREE.ConeGeometry(1, 1, 10);
const torusGeo = new THREE.TorusGeometry(1, 0.12, 8, 32);
const sphereGeo = new THREE.SphereGeometry(1, 10, 8);

const M = new THREE.Matrix4();
const Q = new THREE.Quaternion();
const V = new THREE.Vector3();
const S = new THREE.Vector3();

function place(
  b: MeshBuilder, geo: THREE.BufferGeometry, color: THREE.Color,
  x: number, y: number, z: number, sx: number, sy: number, sz: number,
  rx = 0, ry = 0, rz = 0,
): void {
  Q.setFromEuler(new THREE.Euler(rx, ry, rz));
  V.set(x, y, z);
  S.set(sx, sy, sz);
  M.compose(V, Q, S);
  b.addGeometry(geo, M, color);
}

type Local = (x: number, z: number) => [number, number];

/**
 * Upright lit panel on a prop, on the local -Z face by default. The light on a
 * vending machine or a traffic signal is on its front, not lying flat on top.
 */
function panel(
  b: MeshBuilder, L: Local, lx: number, lz: number, y: number, w: number, h: number,
  color: THREE.Color, face: -1 | 1 = -1,
): void {
  const corner = (dx: number, dy: number) => {
    const [x, z] = L(lx + dx * face, lz);
    return new THREE.Vector3(x, y + dy, z);
  };
  b.quad(corner(-w / 2, -h / 2), corner(w / 2, -h / 2), corner(w / 2, h / 2), corner(-w / 2, h / 2),
    [0, 0], [1, 0], [1, 1], [0, 1], color);
}

/** Horizontal lit panel facing down: the lit underside of a lamp head or a canopy. */
function underside(
  b: MeshBuilder, L: Local, lx: number, lz: number, y: number, w: number, d: number, color: THREE.Color,
): void {
  const [ax, az] = L(lx - w / 2, lz - d / 2);
  const [bx, bz] = L(lx + w / 2, lz - d / 2);
  const [cx, cz] = L(lx + w / 2, lz + d / 2);
  const [dx, dz] = L(lx - w / 2, lz + d / 2);
  b.quad(new THREE.Vector3(ax, y, az), new THREE.Vector3(dx, y, dz), new THREE.Vector3(cx, y, cz),
    new THREE.Vector3(bx, y, bz), [0, 0], [1, 0], [1, 1], [0, 1], color, new THREE.Vector3(0, -1, 0));
}

/** Adds the prop to the right batches. Returns the ground light colour (or null). */
export function addProp(
  solid: MeshBuilder, emissive: MeshBuilder, foliage: MeshBuilder,
  p: PropSpec, seed: number,
): THREE.Color | null {
  const s = p.scale;
  const cos = Math.cos(p.rot), sin = Math.sin(p.rot);
  const L = (x: number, z: number): [number, number] => [
    p.x + x * cos - z * sin, p.z + x * sin + z * cos,
  ];

  switch (p.type) {
    case 'streetlight': {
      const [bx, bz] = L(0, 0);
      solid.box(bx, 0.14 * s, bz, 0.46 * s, 0.28 * s, 0.46 * s, p.rot, C.metalDark);
      solid.cylinder(bx, 0.25 * s, bz, 0.11 * s, 7.55 * s, 8, C.metal);
      // Arm reaching over the road.
      const [ax, az] = L(0, -1.6 * s);
      solid.tube(new THREE.Vector3(bx, 7.75 * s, bz), new THREE.Vector3(ax, 7.62 * s, az), 0.075 * s, 5, C.metal);
      // Luminaire.
      const [hx, hz] = L(0, -1.95 * s);
      solid.box(hx, 7.52 * s, hz, 0.92 * s, 0.16 * s, 0.42 * s, p.rot, C.metalDark);
      const [ex, ez] = L(0, -1.95 * s);
      emissive.box(ex, 7.47 * s, ez, 0.8 * s, 0.07 * s, 0.3 * s, p.rot, new THREE.Color(2.6, 2.3, 1.7));
      underside(emissive, L, 0, -1.95 * s, 7.432 * s, 0.8 * s, 0.3 * s, new THREE.Color(2.6, 2.3, 1.7));
      return new THREE.Color(1.0, 0.82, 0.58);
    }

    case 'traffic_light': {
      solid.cylinder(p.x, 0, p.z, 0.1, 5.9, 6, C.metalDark);
      const [ax, az] = L(0, -3.6);
      solid.tube(new THREE.Vector3(p.x, 5.85, p.z), new THREE.Vector3(ax, 5.7, az), 0.07, 4, C.metalDark);
      const [hx, hz] = L(0, -3.4);
      solid.box(hx, 5.3, hz, 0.36, 1.0, 0.3, p.rot, C.metalDark);
      const colors = [new THREE.Color(2.2, 0.25, 0.2), new THREE.Color(2.0, 1.5, 0.2), new THREE.Color(0.2, 2.0, 0.9)];
      for (let i = 0; i < 3; i++) {
        panel(emissive, L, 0, -3.56, 5.6 - i * 0.28, 0.2, 0.2, colors[i]!);
      }
      return null;
    }

    case 'vending': {
      const [bx, bz] = L(0, 0);
      const body = new THREE.Color(0x2b2e36);
      solid.box(bx, 0.95, bz, 1.05, 1.9, 0.8, p.rot, body);
      solid.box(bx, 1.93, bz, 1.08, 0.06, 0.84, p.rot, C.metalDark);
      const [fx, fz] = L(0, -0.42);
      const tint = new THREE.Color().setHSL(0.53 + (seed % 7) * 0.03, 0.75, 0.55);
      panel(emissive, L, 0, -0.415, 1.28, 0.86, 1.24, new THREE.Color(1.5, 1.6, 1.7));
      solid.box(fx, 0.42, fz + 0.01, 0.9, 0.42, 0.05, p.rot, tint);
      return null;
    }

    case 'bollard': {
      solid.cylinder(p.x, 0, p.z, 0.09, 0.85, 6, C.metalDark);
      // A lit ring near the top, which is what a bollard light actually is.
      emissive.cylinder(p.x, 0.7, p.z, 0.095, 0.07, 6, new THREE.Color(0.4, 1.5, 1.9), false);
      return null;
    }

    case 'planter': {
      solid.box(p.x, 0.32, p.z, 1.5, 0.64, 1.0, p.rot, C.concrete);
      solid.box(p.x, 0.66, p.z, 1.34, 0.06, 0.84, p.rot, new THREE.Color(0x14140f));
      place(foliage, icoGeo, C.foliage, p.x, 0.95, p.z, 0.62, 0.42, 0.42);
      return null;
    }

    case 'tree': {
      const pink = p.district === 'oldtown' || p.district === 'waterfront' || seed % 4 === 0;
      const tr = new Mulberry32(seed * 7919 + 17);
      const bark = new THREE.Color(0x2a211c);
      solid.cylinder(p.x, 0, p.z, 0.18 * s, 2.3 * s, 6, bark);
      for (let i = 0; i < 3; i++) {
        const a = tr.nextFloat() * Math.PI * 2;
        solid.tube(new THREE.Vector3(p.x, 1.8 * s, p.z),
          new THREE.Vector3(p.x + Math.cos(a) * 0.95 * s, 3.1 * s, p.z + Math.sin(a) * 0.95 * s),
          0.06 * s, 4, bark);
      }
      // A canopy of small faceted puffs: one ball on a stick reads as a lollipop.
      const leaf = pink ? new THREE.Color(0xc4688f) : new THREE.Color(0x2f5a3c);
      for (let i = 0; i < 11; i++) {
        const a = i * 2.39996 + tr.nextFloat() * 0.5;
        const r = (0.5 + 0.8 * ((i * 0.61803) % 1)) * s;
        const y = (2.8 + tr.nextFloat() * 1.2) * s;
        const sc = (0.5 + tr.nextFloat() * 0.42) * s;
        place(foliage, puffGeo, leaf.clone().multiplyScalar(0.75 + tr.nextFloat() * 0.5),
          p.x + Math.cos(a) * r, y, p.z + Math.sin(a) * r, sc, sc * 0.82, sc,
          tr.nextFloat() * 3, tr.nextFloat() * 3, 0);
      }
      // Fairy lights in the canopy: what makes a street tree read at night.
      const bead = pink ? new THREE.Color(2.6, 1.3, 1.9) : new THREE.Color(1.7, 1.9, 1.8);
      for (let i = 0; i < 6; i++) {
        const a = i * 1.05 + tr.nextFloat();
        const r = (0.7 + tr.nextFloat() * 0.7) * s;
        place(emissive, beadGeo, bead, p.x + Math.cos(a) * r, (2.9 + tr.nextFloat() * 1.3) * s,
          p.z + Math.sin(a) * r, 0.07 * s, 0.07 * s, 0.07 * s);
      }
      // Blossom trees spill pink onto the pavement.
      return pink ? new THREE.Color(0.62, 0.26, 0.46) : null;
    }

    case 'bus_stop': {
      // Shelter: two posts, a roof, a glazed back wall and a lit ad panel. The
      // panel is emissive so it reads at night and pools light on the footway.
      const [px1, pz1] = L(-2.1, 0);
      const [px2, pz2] = L(2.1, 0);
      solid.box(px1, 1.25, pz1, 0.09, 2.5, 0.09, p.rot, C.metalDark);
      solid.box(px2, 1.25, pz2, 0.09, 2.5, 0.09, p.rot, C.metalDark);
      const [rx, rz] = L(0, 0);
      solid.box(rx, 2.58, rz, 4.6, 0.09, 1.5, p.rot, C.metalDark);
      const [bx, bz] = L(0, 0.68);
      solid.box(bx, 1.35, bz, 4.3, 2.2, 0.06, p.rot, C.metalDark);
      const [ax, az] = L(-1.35, 0.62);
      emissive.box(ax, 1.45, az, 1.5, 1.9, 0.05, p.rot, new THREE.Color(0.9, 1.5, 2.1));
      const [sx2, sz2] = L(0.9, -0.35);
      solid.box(sx2, 0.42, sz2, 1.9, 0.06, 0.42, p.rot, C.metalDark);
      emissive.groundQuad(rx, rz, 4.2, 2.4, 0.02, new THREE.Color(0.30, 0.42, 0.55), p.rot);
      return new THREE.Color(0.5, 0.62, 0.78);
    }

    case 'food_stall': {
      // Night-market cart: counter, striped canopy, hot-plate glow and two bulbs.
      const [cx, cz] = L(0, 0);
      solid.box(cx, 0.52, cz, 1.9, 0.9, 1.0, p.rot, C.metalDark);
      solid.box(cx, 1.02, cz, 2.0, 0.08, 1.1, p.rot, C.metal);
      const stripes = 6;
      for (let i = 0; i < stripes; i++) {
        const off = -1.0 + (i + 0.5) * (2.0 / stripes);
        const [mx, mz] = L(off, 0);
        solid.box(mx, 1.62, mz, 0.16, 0.1, 1.15, p.rot,
          i % 2 ? new THREE.Color(0xb03a3a) : new THREE.Color(0xd8d2c0));
      }
      for (const sx3 of [-1, 1]) {
        const [px3, pz3] = L(sx3 * 0.95, 0);
        solid.box(px3, 1.32, pz3, 0.06, 0.62, 0.06, p.rot, C.metal);
      }
      const [hx2, hz2] = L(0, 0.3);
      emissive.box(hx2, 1.08, hz2, 1.5, 0.06, 0.5, p.rot, new THREE.Color(2.4, 1.15, 0.35));
      for (const sx4 of [-0.6, 0.6]) {
        const [bx2, bz2] = L(sx4, -0.55);
        emissive.box(bx2, 1.45, bz2, 0.09, 0.09, 0.09, p.rot, new THREE.Color(2.6, 2.2, 1.5));
      }
      emissive.groundQuad(cx, cz, 4.0, 3.0, 0.02, new THREE.Color(0.55, 0.30, 0.12), p.rot);
      return new THREE.Color(1.0, 0.66, 0.34);
    }

    case 'phone_booth': {
      const [bx3, bz3] = L(0, 0);
      solid.box(bx3, 1.12, bz3, 0.52, 2.24, 0.52, p.rot, C.metalDark);
      solid.box(bx3, 2.30, bz3, 0.62, 0.1, 0.62, p.rot, C.metal);
      const [gx, gz] = L(0, -0.28);
      emissive.box(gx, 1.25, gz, 0.44, 1.7, 0.04, p.rot, new THREE.Color(0.5, 1.9, 2.3));
      emissive.groundQuad(bx3, bz3, 1.6, 1.6, 0.02, new THREE.Color(0.10, 0.35, 0.42), p.rot);
      return new THREE.Color(0.35, 0.72, 0.85);
    }

    case 'parking_meter': {
      const [mx2, mz2] = L(0, 0);
      solid.cylinder(mx2, 0.62, mz2, 0.06, 1.24, 6, C.metal);
      solid.box(mx2, 1.38, mz2, 0.2, 0.34, 0.14, p.rot, C.metalDark);
      emissive.box(mx2, 1.46, mz2, 0.14, 0.1, 0.03, p.rot, new THREE.Color(0.35, 1.4, 0.5));
      return null;
    }

    case 'bin': {
      solid.cylinder(p.x, 0, p.z, 0.3, 0.86, 8, new THREE.Color(0x1d2026));
      solid.cylinder(p.x, 0.86, p.z, 0.33, 0.07, 8, C.metalDark);
      return null;
    }

    case 'hydrant': {
      solid.cylinder(p.x, 0, p.z, 0.14, 0.62, 6, new THREE.Color(0x7a2020));
      solid.box(p.x, 0.4, p.z, 0.44, 0.12, 0.16, p.rot, new THREE.Color(0x8c2828));
      return null;
    }

    case 'barrier': {
      for (let i = 0; i < 4; i++) {
        solid.box(p.x + (i - 1.5) * 0.55 * cos, 0.4, p.z + (i - 1.5) * 0.55 * sin,
          0.55, 0.8, 0.34, p.rot, i % 2 ? new THREE.Color(0xd8d8d8) : new THREE.Color(0xd03a2a));
      }
      return null;
    }

    case 'sign_small': {
      solid.cylinder(p.x, 0, p.z, 0.05, 2.6, 5, C.metal);
      panel(emissive, L, 0, -0.06, 2.35, 0.9, 0.6, new THREE.Color(1.4, 1.2, 0.8));
      return null;
    }

    case 'cable': {
      const a = new THREE.Vector3(p.x, p.y, p.z);
      const b = new THREE.Vector3(p.x2 ?? p.x, p.y, p.z2 ?? p.z);
      solid.tube(a, b, 0.035, 3, new THREE.Color(0x0a0a0c), 1.2);
      return null;
    }

    case 'bench': {
      solid.box(p.x, 0.45, p.z, 1.7, 0.08, 0.5, p.rot, new THREE.Color(0x3a2a20));
      solid.box(p.x, 0.24, p.z, 1.6, 0.42, 0.08, p.rot, C.metalDark);
      solid.box(p.x, 0.72, p.z - 0.22 * cos, 1.7, 0.34, 0.06, p.rot, new THREE.Color(0x3a2a20));
      return null;
    }

    case 'cone': {
      place(solid, coneGeo, new THREE.Color(0xd8602a), p.x, 0.35, p.z, 0.22, 0.7, 0.22);
      return null;
    }

    case 'scooter': {
      solid.box(p.x, 0.55, p.z, 0.35, 0.3, 1.3, p.rot, new THREE.Color(0x1d2a3a));
      solid.cylinder(p.x + 0.5 * sin, 0.3, p.z + 0.5 * cos, 0.28, 0.12, 8, C.rubber);
      solid.cylinder(p.x - 0.5 * sin, 0.3, p.z - 0.5 * cos, 0.28, 0.12, 8, C.rubber);
      solid.box(p.x, 0.95, p.z - 0.55 * cos, 0.5, 0.06, 0.06, p.rot, C.metal);
      return null;
    }

    case 'crate': {
      solid.box(p.x, 0.35, p.z, 0.9, 0.7, 0.9, p.rot, new THREE.Color(0x2b241c));
      solid.box(p.x, 0.72, p.z, 0.94, 0.06, 0.94, p.rot, new THREE.Color(0x3a3026));
      return null;
    }

    case 'ac_unit': {
      solid.box(p.x, 0.4, p.z, 1.1, 0.8, 0.7, p.rot, new THREE.Color(0x4a4d55));
      place(solid, new THREE.CylinderGeometry(0.26, 0.26, 0.04, 10), new THREE.Color(0x15171c),
        p.x, 0.4, p.z - 0.36 * cos, 1, 1, 1, Math.PI / 2, 0, 0);
      return null;
    }

    case 'pipe': {
      solid.tube(new THREE.Vector3(p.x, 0, p.z), new THREE.Vector3(p.x, p.y, p.z), 0.09, 5, new THREE.Color(0x3a3d42));
      return null;
    }

    case 'neon_ring': {
      place(emissive, torusGeo, new THREE.Color(1.6, 0.5, 1.6), p.x, p.y, p.z, 3, 3, 3, 0, p.rot, 0);
      return null;
    }

    case 'steam':
    default:
      return null;
  }
}

export { sphereGeo };
