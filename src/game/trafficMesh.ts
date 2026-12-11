/**
 * Traffic vehicle geometry — four distinct silhouettes, one builder.
 *
 * Every shape is a lofted shell swept through a handful of cross-sections, so a
 * traffic car has a shoulder line, a raked screen, a tapered greenhouse and a deck
 * rather than being a stack of boxes.
 *
 * Paint, glass, rubber, chrome and lamps are distinguished by a per-vertex
 * MATERIAL ID (`aMat`) rather than by separate meshes, so a whole class of vehicle
 * is still one instanced draw call. The material's shader reads that id and derives
 * metalness / roughness / emissive per fragment: glass goes to 0.9 metalness and
 * 0.06 roughness, rubber to 0.02 / 0.90, and the lamps emit. Sharing one
 * MeshStandardMaterial for everything was the reason traffic read as painted
 * plastic blobs — a single roughness cannot be both a windscreen and a tyre.
 *
 * Winding note: a lofted tube advances along +Z while its ring is swept CCW in
 * XY, so the naive quad order (p, next-station, next-ring) produces INWARD
 * normals. That bug made the first version of these cars invisible from outside
 * — back-face culling dropped them entirely. The triangles here are ordered
 * (p, q, r, q, s, r), which faces outward; `tests/geometry/winding.test.ts`
 * asserts it.
 */
import * as THREE from 'three';

export type TrafficKind = 'sedan' | 'hatch' | 'van' | 'truck';

/** One cross-section of a vehicle shell. */
interface Station {
  /** Position along the vehicle's length. Forward is +Z. */
  z: number;
  /** Half-width at the shoulder. */
  w: number;
  /** Floor height. */
  y0: number;
  /** Top of the section (bonnet, roofline, deck). */
  y1: number;
  /** Half-width at the top — the greenhouse taper. */
  wt: number;
  /** Fraction of the section height that is glazed; 0 = solid bodywork. */
  glass: number;
}

interface VehicleShape {
  stations: Station[];
  /** Wheel positions as [x, z] in body space. */
  wheels: [number, number][];
  wheelR: number;
  wheelW: number;
  /** Bounding half-extents, for the kinematic collider. */
  collider: { hx: number; hy: number; hz: number };
  /** Cruise speed range, m/s. */
  speed: [number, number];
  /** Relative spawn weight. */
  weight: number;
}

const SEDAN: VehicleShape = {
  stations: [
    { z: -2.24, w: 0.66, y0: 0.44, y1: 0.84, wt: 0.58, glass: 0 },
    { z: -2.06, w: 0.84, y0: 0.30, y1: 0.99, wt: 0.80, glass: 0 },
    { z: -1.58, w: 0.90, y0: 0.25, y1: 1.08, wt: 0.86, glass: 0 },
    { z: -0.98, w: 0.91, y0: 0.25, y1: 1.45, wt: 0.64, glass: 0.84 },
    { z: -0.30, w: 0.91, y0: 0.25, y1: 1.51, wt: 0.68, glass: 0.88 },
    { z: 0.36, w: 0.90, y0: 0.25, y1: 1.51, wt: 0.68, glass: 0.88 },
    { z: 0.98, w: 0.90, y0: 0.27, y1: 1.33, wt: 0.72, glass: 0.78 },
    { z: 1.62, w: 0.88, y0: 0.29, y1: 1.02, wt: 0.84, glass: 0 },
    { z: 2.06, w: 0.82, y0: 0.33, y1: 0.95, wt: 0.78, glass: 0 },
    { z: 2.24, w: 0.64, y0: 0.44, y1: 0.85, wt: 0.56, glass: 0 },
  ],
  wheels: [[-0.80, -1.42], [0.80, -1.42], [-0.80, 1.42], [0.80, 1.42]],
  wheelR: 0.33, wheelW: 0.22,
  collider: { hx: 0.95, hy: 0.72, hz: 2.25 },
  speed: [9, 17], weight: 5,
};

/** Short, tall, rear hatch — the most common car in any real city. */
const HATCH: VehicleShape = {
  stations: [
    { z: -1.90, w: 0.68, y0: 0.40, y1: 1.06, wt: 0.62, glass: 0 },
    { z: -1.74, w: 0.82, y0: 0.28, y1: 1.36, wt: 0.66, glass: 0.86 },
    { z: -1.10, w: 0.86, y0: 0.24, y1: 1.44, wt: 0.62, glass: 0.86 },
    { z: -0.40, w: 0.87, y0: 0.24, y1: 1.47, wt: 0.64, glass: 0.88 },
    { z: 0.28, w: 0.86, y0: 0.24, y1: 1.44, wt: 0.66, glass: 0.86 },
    { z: 0.88, w: 0.85, y0: 0.26, y1: 1.18, wt: 0.74, glass: 0.66 },
    { z: 1.44, w: 0.83, y0: 0.28, y1: 0.98, wt: 0.80, glass: 0 },
    { z: 1.76, w: 0.78, y0: 0.32, y1: 0.92, wt: 0.74, glass: 0 },
    { z: 1.92, w: 0.62, y0: 0.40, y1: 0.82, wt: 0.54, glass: 0 },
  ],
  wheels: [[-0.74, -1.20], [0.74, -1.20], [-0.74, 1.22], [0.74, 1.22]],
  wheelR: 0.30, wheelW: 0.20,
  collider: { hx: 0.86, hy: 0.70, hz: 1.92 },
  speed: [8, 15], weight: 6,
};

/** Panel van — tall, flat-sided, windscreen almost vertical. */
const VAN: VehicleShape = {
  stations: [
    { z: -2.70, w: 0.92, y0: 0.52, y1: 2.16, wt: 0.88, glass: 0 },
    { z: -2.56, w: 1.00, y0: 0.36, y1: 2.26, wt: 0.96, glass: 0 },
    { z: -1.20, w: 1.02, y0: 0.32, y1: 2.30, wt: 0.98, glass: 0 },
    { z: 0.20, w: 1.02, y0: 0.32, y1: 2.30, wt: 0.98, glass: 0 },
    { z: 1.30, w: 1.01, y0: 0.32, y1: 2.24, wt: 0.96, glass: 0.90 },
    { z: 1.86, w: 1.00, y0: 0.32, y1: 2.00, wt: 0.94, glass: 0.92 },
    { z: 2.22, w: 0.96, y0: 0.34, y1: 1.34, wt: 0.90, glass: 0 },
    { z: 2.50, w: 0.90, y0: 0.40, y1: 1.10, wt: 0.82, glass: 0 },
    { z: 2.66, w: 0.74, y0: 0.48, y1: 0.96, wt: 0.66, glass: 0 },
  ],
  wheels: [[-0.92, -1.70], [0.92, -1.70], [-0.92, 1.60], [0.92, 1.60]],
  wheelR: 0.36, wheelW: 0.24,
  collider: { hx: 1.04, hy: 1.15, hz: 2.68 },
  speed: [7, 13], weight: 2,
};

/** Box truck: low cab, tall cargo body, dual rear axle. */
const TRUCK: VehicleShape = {
  stations: [
    { z: -3.60, w: 1.14, y0: 0.72, y1: 3.10, wt: 1.12, glass: 0 },
    { z: -3.44, w: 1.22, y0: 0.52, y1: 3.20, wt: 1.20, glass: 0 },
    { z: -0.90, w: 1.24, y0: 0.48, y1: 3.22, wt: 1.22, glass: 0 },
    { z: 0.86, w: 1.24, y0: 0.48, y1: 3.22, wt: 1.22, glass: 0 },
    { z: 1.12, w: 1.22, y0: 0.50, y1: 2.30, wt: 1.18, glass: 0.94 },
    { z: 2.00, w: 1.18, y0: 0.52, y1: 2.24, wt: 1.12, glass: 0.94 },
    { z: 2.62, w: 1.14, y0: 0.54, y1: 2.02, wt: 1.04, glass: 0 },
    { z: 3.00, w: 1.08, y0: 0.58, y1: 1.40, wt: 0.94, glass: 0 },
    { z: 3.22, w: 0.92, y0: 0.66, y1: 1.16, wt: 0.80, glass: 0 },
  ],
  wheels: [[-1.06, -2.30], [1.06, -2.30], [-1.06, 1.60], [1.06, 1.60], [-1.06, 2.20], [1.06, 2.20]],
  wheelR: 0.44, wheelW: 0.28,
  collider: { hx: 1.26, hy: 1.60, hz: 3.22 },
  speed: [6, 11], weight: 1,
};

export const VEHICLES: Record<TrafficKind, VehicleShape> = { sedan: SEDAN, hatch: HATCH, van: VAN, truck: TRUCK };

const SEG = 24;
/** Superellipse exponent: rounder than a box, flatter than a circle. */
const N = 3.1;
const YB = 0.55;

/** Material ids read by the shader. */
export const M_PAINT = 0;
export const M_GLASS = 1;
export const M_TRIM = 2;
export const M_RUBBER = 3;
export const M_CHROME = 4;
export const M_LAMP_F = 5;
export const M_LAMP_R = 6;

const PAINT: readonly [number, number, number] = [1, 1, 1];
// Metalness tints the reflection by this colour, so a near-black glass vertex
// reflects nothing and the greenhouse becomes a void. Mid slate reads as tinted
// glass that still mirrors the street.
const GLASS: readonly [number, number, number] = [0.20, 0.25, 0.32];
const TRIM: readonly [number, number, number] = [0.10, 0.105, 0.12];
const RUBBER: readonly [number, number, number] = [0.055, 0.058, 0.065];
const CHROME: readonly [number, number, number] = [0.62, 0.65, 0.70];
const LAMP_F: readonly [number, number, number] = [0.85, 0.93, 1.0];
const LAMP_R: readonly [number, number, number] = [1.0, 0.10, 0.12];

function smooth(t: number): number {
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  return k * k * (3 - 2 * k);
}

/**
 * Height of the arch opening at z. Same half-ellipse the player car uses, so a
 * traffic car's wheels sit in wells instead of being half-swallowed by a slab.
 */
function archLift(z: number, sillBase: number, shape: VehicleShape): number {
  const ra = shape.wheelR * 1.16;
  let h = sillBase;
  for (const [, zA] of shape.wheels) {
    const dz = Math.abs(z - zA);
    if (dz >= ra) continue;
    const k = Math.sqrt(1 - (dz / ra) * (dz / ra));
    h = Math.max(h, sillBase + (shape.wheelR * 2.12 - sillBase) * k);
  }
  return h;
}

/**
 * @param seg    Ring segments. 22 for cars the player drives past at speed, 8 for
 *               parked cars baked into chunk geometry (they are only ever seen at
 *               the kerb, and a chunk may hold a hundred of them).
 * @param wheels Emit wheels. Off for the baked variant, which gets simple dark
 *               blocks instead so a whole street of them stays cheap.
 */
export function buildVehicleGeometry(
  kind: TrafficKind, seg = SEG, wheels = true,
): THREE.BufferGeometry {
  const shape = VEHICLES[kind];
  const S = shape.stations;
  const pos: number[] = [];
  const col: number[] = [];
  const mat: number[] = [];
  const idx: number[] = [];
  const ynRows: number[][] = [];

  const pushV = (x: number, y: number, z: number, c: readonly number[], m: number): void => {
    pos.push(x, y, z);
    col.push(c[0], c[1], c[2]);
    mat.push(m);
  };

  for (const st of S) {
    const row: number[] = [];
    const sill = archLift(st.z, st.y0, shape);
    const span = Math.max(0.05, st.y1 - sill);
    for (let j = 0; j <= seg; j++) {
      const a = -Math.PI / 2 + (j / seg) * Math.PI * 2;
      const c = Math.cos(a), s = Math.sin(a);
      const yn = (s + 1) * 0.5;
      const r = yn < YB
        ? st.w * (0.955 + 0.045 * smooth(yn / YB))
        : st.w + (st.wt - st.w) * smooth((yn - YB) / (1 - YB));
      // Colour and material are decided PER VERTEX from its own height. seg is a
      // multiple of 4, so yn == 0.5 lands exactly on a vertex row and the
      // paint/glass boundary is a clean horizontal edge at the beltline. Pushing
      // four colours per face while reusing shared vertices desynchronises the
      // attribute arrays and silently paints the whole car one colour.
      const glazed = st.glass > 0 && yn >= 0.5 && yn < st.glass;
      pushV(
        r * Math.sign(c) * Math.pow(Math.abs(c), 2 / N),
        sill + span * (0.5 + 0.5 * Math.sign(s) * Math.pow(Math.abs(s), 2 / N)),
        st.z,
        glazed ? GLASS : PAINT,
        glazed ? M_GLASS : M_PAINT,
      );
      row.push(yn);
    }
    ynRows.push(row);
  }

  // Side surface. Triangles ordered (p, q, r) / (q, s, r) so normals face outward.
  for (let i = 0; i < S.length - 1; i++) {
    for (let j = 0; j < seg; j++) {
      const p = i * (seg + 1) + j;
      const q = p + 1;
      const r = p + seg + 1;
      const s = r + 1;
      idx.push(p, q, r, q, s, r);
    }
  }

  // End caps. The rear cap faces -Z and the nose faces +Z, so they wind opposite
  // ways; both are built from the same fan and then checked in tests/geometry.
  for (const end of [0, S.length - 1]) {
    const st = S[end]!;
    const base = pos.length / 3;
    pushV(0, (st.y0 + st.y1) / 2, st.z, PAINT, M_PAINT);
    const ring = end * (seg + 1);
    for (let j = 0; j < seg; j++) {
      if (end === 0) idx.push(base, ring + j + 1, ring + j);
      else idx.push(base, ring + j, ring + j + 1);
    }
  }

  const addBox = (
    cx: number, cy: number, cz: number,
    hx: number, hy: number, hz: number,
    c: readonly number[], m: number,
  ): void => {
    const faces: [number, number, number][] = [
      [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
    ];
    for (const [nx, ny, nz] of faces) {
      const start = pos.length / 3;
      for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as [number, number][]) {
        let px = cx, py = cy, pz = cz;
        if (nx !== 0) { py += v * hy; pz += u * hz; px += nx * hx; }
        else if (ny !== 0) { px += u * hx; pz += v * hz; py += ny * hy; }
        else { px += u * hx; py += v * hy; pz += nz * hz; }
        pushV(px, py, pz, c, m);
      }
      // The corner order maps (u,v) onto (z,y) for the +/-X faces, (x,z) for the
      // +/-Y faces and (x,y) for the +/-Z faces, which makes the naive
      // (start, start+1, start+2) order face INWARD on the positive faces. These
      // boxes were only ever placed below the sill, so the inverted winding went
      // unnoticed until the lamp housings put one at roof height.
      if (nx + ny + nz > 0) idx.push(start, start + 2, start + 1, start, start + 3, start + 2);
      else idx.push(start, start + 1, start + 2, start, start + 2, start + 3);
    }
  };

  const zRear = S[0]!.z;
  const zNose = S[S.length - 1]!.z;
  const len = zNose - zRear;
  const halfW = Math.max(...S.map((s) => s.w));

  // Sill, bumpers.
  addBox(0, 0.20, (zRear + zNose) / 2, halfW * 0.90, 0.09, len * 0.46, TRIM, M_TRIM);
  addBox(0, S[S.length - 2]!.y0 + 0.10, zNose - 0.06, halfW * 0.86, 0.13, 0.10, TRIM, M_TRIM);
  addBox(0, S[1]!.y0 + 0.10, zRear + 0.06, halfW * 0.84, 0.14, 0.10, TRIM, M_TRIM);

  // ---- Lamps -------------------------------------------------------------
  // At night the lamps are most of what identifies a car, so they get real
  // geometry: a slim housing, a bright bar, and a reflector band beneath it.
  {
    const hy = S[1]!.y1 - 0.10;
    const hz = zNose - 0.10;
    for (const sx of [-1, 1]) {
      addBox(sx * halfW * 0.66, hy, hz, 0.16, 0.045, 0.05, LAMP_F, M_LAMP_F);
      addBox(sx * halfW * 0.66, hy - 0.075, hz - 0.01, 0.14, 0.028, 0.04, CHROME, M_CHROME);
    }
    const ty = S[S.length - 2]!.y1 - 0.14;
    const tz = zRear + 0.10;
    for (const sx of [-1, 1]) {
      addBox(sx * halfW * 0.70, ty, tz, 0.15, 0.055, 0.05, LAMP_R, M_LAMP_R);
    }
  }

  // ---- Wheels ------------------------------------------------------------
  // Tyre + rim face. The rim is what catches a street lamp and draws the wheel's
  // outline; without it a wheel is a black hole in a black car.
  const addWheel = (x: number, z: number, radius: number, width: number): void => {
    const ring = 16;
    const hw = width / 2;
    const outer = x < 0 ? -1 : 1;

    // Tyre: two sidewall discs joined by a tread band.
    const bandStart = pos.length / 3;
    for (let j = 0; j <= ring; j++) {
      const a = (j / ring) * Math.PI * 2;
      const cy = radius + Math.cos(a) * radius;
      const cz = z + Math.sin(a) * radius;
      pushV(x - outer * hw, cy, cz, RUBBER, M_RUBBER);
      pushV(x + outer * hw, cy, cz, RUBBER, M_RUBBER);
    }
    for (let j = 0; j < ring; j++) {
      const a = bandStart + j * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      idx.push(a, c, b, b, c, d);
    }
    // Outboard sidewall, fanned from the hub, so the wheel is a closed solid.
    const faceBase = pos.length / 3;
    pushV(x + outer * hw, radius, z, RUBBER, M_RUBBER);
    for (let j = 0; j <= ring; j++) {
      const a = (j / ring) * Math.PI * 2;
      pushV(x + outer * hw, radius + Math.cos(a) * radius, z + Math.sin(a) * radius, RUBBER, M_RUBBER);
    }
    for (let j = 0; j < ring; j++) {
      idx.push(faceBase, faceBase + 1 + j, faceBase + 2 + j);
    }
    // Rim face: bright metal, inset so the tyre sidewall reads as rubber around it.
    const rimBase = pos.length / 3;
    pushV(x + outer * (hw + 0.006), radius, z, CHROME, M_CHROME);
    for (let j = 0; j <= ring; j++) {
      const a = (j / ring) * Math.PI * 2;
      pushV(
        x + outer * (hw + 0.006),
        radius + Math.cos(a) * radius * 0.60,
        z + Math.sin(a) * radius * 0.60,
        CHROME, M_CHROME,
      );
    }
    for (let j = 0; j < ring; j++) {
      idx.push(rimBase, rimBase + 1 + j, rimBase + 2 + j);
    }
  };

  if (wheels) {
    for (const [x, z] of shape.wheels) addWheel(x, z, shape.wheelR, shape.wheelW);
    // Arch liners: a dark disc behind each wheel so the arch opening reads as a
    // well rather than as a hole through the body.
    for (const [x, z] of shape.wheels) {
      const liner = pos.length / 3;
      const ring = 14;
      const ix = x - Math.sign(x) * shape.wheelW * 0.62;
      for (let j = 0; j <= ring; j++) {
        const a = (j / ring) * Math.PI * 2;
        pushV(ix, shape.wheelR + Math.cos(a) * shape.wheelR * 1.05, z + Math.sin(a) * shape.wheelR * 1.05, TRIM, M_TRIM);
      }
      const hub = pos.length / 3;
      pushV(ix, shape.wheelR, z, TRIM, M_TRIM);
      for (let j = 0; j < ring; j++) idx.push(hub, liner + j, liner + j + 1);
    }
  } else {
    // Baked variant: one dark block per axle pair instead of six wheel discs.
    const zs = [...new Set(shape.wheels.map(([, z]) => z))];
    for (const z of zs) {
      addBox(0, shape.wheelR, z, shape.collider.hx * 0.94, shape.wheelR, shape.wheelW * 2.4, RUBBER, M_RUBBER);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('aMat', new THREE.Float32BufferAttribute(mat, 1));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  // The lofted shell occupies the first block of vertices; everything after it is
  // trim, lamps and wheels. The winding guard in tests/geometry needs that
  // boundary: a detail box has legitimately inward-facing sides, so testing it
  // with a "points away from the centreline" heuristic produces false failures.
  geo.userData.shellVerts = S.length * (seg + 1);
  return geo;
}

/**
 * The single instanced material for all traffic. Material ids are resolved per
 * fragment, which is the only way one draw call can be paint, glass, rubber and
 * chrome at once.
 */
export function makeTrafficMaterial(envMap: THREE.Texture | null): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    metalness: 0.35,
    roughness: 0.34,
    envMap,
    envMapIntensity: 1.25,
  });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aMat;\nvarying float vMat;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMat = aMat;');

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vMat;')
      .replace('#include <metalnessmap_fragment>', /* glsl */`
        #include <metalnessmap_fragment>
        {
          float m = vMat;
          // paint 0.30 | glass 0.92 | trim 0.30 | rubber 0.02 | chrome 1.0 | lamps 0.0
          float mGlass  = step( 0.5, m ) * ( 1.0 - step( 1.5, m ) );
          float mTrim   = step( 1.5, m ) * ( 1.0 - step( 2.5, m ) );
          float mRubber = step( 2.5, m ) * ( 1.0 - step( 3.5, m ) );
          float mChrome = step( 3.5, m ) * ( 1.0 - step( 4.5, m ) );
          metalnessFactor = 0.30;
          metalnessFactor = mix( metalnessFactor, 0.92, mGlass );
          metalnessFactor = mix( metalnessFactor, 0.30, mTrim );
          metalnessFactor = mix( metalnessFactor, 0.02, mRubber );
          metalnessFactor = mix( metalnessFactor, 1.00, mChrome );
          metalnessFactor = mix( metalnessFactor, 0.00, step( 4.5, m ) );
        }
      `)
      .replace('#include <roughnessmap_fragment>', /* glsl */`
        #include <roughnessmap_fragment>
        {
          float m = vMat;
          float mGlass  = step( 0.5, m ) * ( 1.0 - step( 1.5, m ) );
          float mTrim   = step( 1.5, m ) * ( 1.0 - step( 2.5, m ) );
          float mRubber = step( 2.5, m ) * ( 1.0 - step( 3.5, m ) );
          float mChrome = step( 3.5, m ) * ( 1.0 - step( 4.5, m ) );
          roughnessFactor = 0.28;
          roughnessFactor = mix( roughnessFactor, 0.05, mGlass );
          roughnessFactor = mix( roughnessFactor, 0.58, mTrim );
          roughnessFactor = mix( roughnessFactor, 0.92, mRubber );
          roughnessFactor = mix( roughnessFactor, 0.16, mChrome );
        }
      `)
      .replace('#include <emissivemap_fragment>', /* glsl */`
        #include <emissivemap_fragment>
        {
          float m = vMat;
          float mLampF = step( 4.5, m ) * ( 1.0 - step( 5.5, m ) );
          float mLampR = step( 5.5, m );
          totalEmissiveRadiance += vec3( 0.72, 0.86, 1.0 ) * mLampF * 1.6;
          totalEmissiveRadiance += vec3( 1.0, 0.07, 0.10 ) * mLampR * 1.25;
        }
      `);
  };
  // Force a unique program so this material never shares a compiled shader with a
  // plain MeshStandardMaterial that lacks the aMat attribute.
  mat.customProgramCacheKey = () => 'traffic-matid';
  return mat;
}

/** Weighted pick of a vehicle class. */
export function pickKind(r: number): TrafficKind {
  const total = SEDAN.weight + HATCH.weight + VAN.weight + TRUCK.weight;
  let acc = 0;
  const scaled = r * total;
  for (const k of ['sedan', 'hatch', 'van', 'truck'] as TrafficKind[]) {
    acc += VEHICLES[k].weight;
    if (scaled <= acc) return k;
  }
  return 'sedan';
}
