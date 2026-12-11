/**
 * Pedestrian crowd.
 *
 * A city with no people in it reads as a diorama no matter how good the buildings
 * are, so this is deliberately cheap and everywhere: one instanced draw call for
 * the whole crowd, figures walked along the footway of whichever road they belong
 * to, recycled when they fall behind the player.
 *
 * The figure is a real humanoid — tapered torso with a waist, shoulder caps, neck,
 * head, hair, upper and lower arms with hands, hips, thighs, calves and shoes —
 * built from 6-sided tapered tubes rather than boxes. A box figure reads as a
 * signpost at any distance; the two things that make a silhouette read as human
 * are the waist-to-shoulder taper and the gap between the arms and the body.
 *
 * Limbs are animated in the vertex shader from a per-instance phase attribute and
 * a per-vertex part id, so arms swing opposite the legs, the body bobs once per
 * stride, and the walk costs nothing on the CPU. Every figure is out of step with
 * its neighbours — synchronised legs are the tell that gives away a clone crowd.
 */
import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { Mulberry32 } from '../utils/rng.ts';
import type { CityLayout, Road } from '../world/layout.ts';
import { terrainY } from '../world/terrain.ts';

const COUNT = 380;
/** Concurrent ragdolls allowed before the oldest is recycled. */
const MAX_DOWN = 14;
/** Seconds a body stays down before it is recycled. */
const DOWN_LIFE = 16;

/** Capsule that stands in for a person once they are off their feet. */
const CAP_R = 0.26;
const CAP_HALF = 0.615;
const CAP_CENTRE = CAP_R + CAP_HALF;

/** What the crowd needs to know about the player's car to run a hit test. */
export interface CarHit {
  x: number; z: number;
  /** Position at the previous frame, for the swept overlap test. */
  px: number; pz: number;
  yaw: number;
  vx: number; vz: number;
  speed: number;
  hx: number; hz: number;
}

/** Hip and shoulder heights, shared by the mesh and the walk shader. */
const HIP_Y = 0.92;
const SHOULDER_Y = 1.40;
const HIP_X = 0.085;
const SHOULDER_X = 0.196;

interface Ped {
  x: number; z: number;
  yaw: number;
  speed: number;
  phase: number;
  /** Which side of the road they walk, -1 or +1. */
  side: number;
  axis: 'x' | 'z';
  road: Road;
  dir: 1 | -1;
  scale: number;
  /** Ragdoll body, or null while walking. */
  body: RAPIER.RigidBody | null;
  /** Seconds spent on the ground. */
  down: number;
}

// Skewed light: at night a crowd of dark coats disappears entirely against the
// wet asphalt, so most figures carry a bright or mid-tone jacket.
const COAT = [
  0xc8ccd4, 0xb04a56, 0x4a7a62, 0xc09a5a, 0x8a94a6, 0xd8cfae,
  0xb85a86, 0x5a78a8, 0x9a7ab0, 0x6a8a5a, 0xe0d8c8, 0x7a8496,
  0xe8a04a, 0x6ac0c8, 0xa03a3a, 0x2e3a4a,
];
const PANTS = [
  0x2a2d36, 0x3a3f4c, 0x1e2028, 0x4a4238, 0x2e3a46, 0x555a64,
  0x3a3028, 0x263040,
];
const SKIN = [
  1.00, 0.86, 0.68, 1.10, 0.56,
];

/** Vertex tags: 0 = body, 1 = left leg, 2 = right leg, 3 = left arm, 4 = right arm. */
const P_BODY = 0, P_LEG_L = 1, P_LEG_R = 2, P_ARM_L = 3, P_ARM_R = 4;
/** Tint tags: 0 = skin, 1 = coat, 2 = trousers, 3 = hair, 4 = shoes. */
const T_SKIN = 0, T_COAT = 1, T_PANTS = 2, T_HAIR = 3, T_SHOE = 4;

class Figure {
  pos: number[] = [];
  col: number[] = [];
  part: number[] = [];
  tint: number[] = [];
  idx: number[] = [];

  private push(x: number, y: number, z: number, c: readonly number[], part: number, tint: number): number {
    const i = this.pos.length / 3;
    this.pos.push(x, y, z);
    this.col.push(c[0], c[1], c[2]);
    this.part.push(part);
    this.tint.push(tint);
    return i;
  }

  /**
   * Tapered tube through a vertical path. `sides` 6 is enough for a limb: the
   * silhouette is polygonal at 4 and smooth enough at 8 that the extra triangles
   * buy nothing at the distance a pedestrian is ever seen from.
   */
  tube(
    path: { y: number; rx: number; rz: number; x?: number; z?: number }[],
    sides: number, c: readonly number[], part: number, tint: number,
  ): void {
    const rings: number[][] = [];
    for (const p of path) {
      const ring: number[] = [];
      const cx = p.x ?? 0, cz = p.z ?? 0;
      for (let i = 0; i < sides; i++) {
        const a = (i / sides) * Math.PI * 2;
        ring.push(this.push(
          cx + Math.cos(a) * p.rx, p.y, cz + Math.sin(a) * p.rz, c, part, tint,
        ));
      }
      rings.push(ring);
    }
    for (let r = 0; r < rings.length - 1; r++) {
      for (let i = 0; i < sides; i++) {
        const a = rings[r]![i]!;
        const b = rings[r]![(i + 1) % sides]!;
        const cc = rings[r + 1]![i]!;
        const d = rings[r + 1]![(i + 1) % sides]!;
        this.idx.push(a, cc, b, b, cc, d);
      }
    }
    // Caps, so an arm end is not a hole when seen from below.
    for (const [ring, up] of [[rings[0]!, false], [rings[rings.length - 1]!, true]] as [number[], boolean][]) {
      const p = path[up ? path.length - 1 : 0]!;
      const centre = this.push(p.x ?? 0, p.y, p.z ?? 0, c, part, tint);
      for (let i = 0; i < sides; i++) {
        const a = ring[i]!, b = ring[(i + 1) % sides]!;
        if (up) this.idx.push(centre, a, b);
        else this.idx.push(centre, b, a);
      }
    }
  }

  /** Ellipsoid, lat-long. Used for the head and the hair cap. */
  blob(
    cx: number, cy: number, cz: number, rx: number, ry: number, rz: number,
    c: readonly number[], part: number, tint: number,
    seg = 9, rows = 6, phiMax = Math.PI,
  ): void {
    const grid: number[][] = [];
    for (let v = 0; v <= rows; v++) {
      const phi = (v / rows) * phiMax;
      const ring: number[] = [];
      for (let u = 0; u < seg; u++) {
        const th = (u / seg) * Math.PI * 2;
        ring.push(this.push(
          cx + Math.sin(phi) * Math.cos(th) * rx,
          cy + Math.cos(phi) * ry,
          cz + Math.sin(phi) * Math.sin(th) * rz,
          c, part, tint,
        ));
      }
      grid.push(ring);
    }
    for (let v = 0; v < rows; v++) {
      for (let u = 0; u < seg; u++) {
        const a = grid[v]![u]!;
        const b = grid[v]![(u + 1) % seg]!;
        const cc = grid[v + 1]![u]!;
        const d = grid[v + 1]![(u + 1) % seg]!;
        this.idx.push(a, cc, b, b, cc, d);
      }
    }
  }

  /** Chamfered box for shoes: 8 corners, 12 triangles, reads as a foot. */
  shoe(cx: number, cz: number, part: number, c: readonly number[]): void {
    const L = 0.135, W = 0.052, H = 0.036;
    const corners: [number, number, number][] = [];
    for (const sy of [0, 1]) {
      for (const sz of [-1, 1]) {
        for (const sx of [-1, 1]) {
          // Toe is narrower and lower than the heel.
          const taper = sz > 0 ? 0.82 : 1;
          corners.push([
            cx + sx * W * taper,
            sy * H * (sz > 0 ? 0.78 : 1),
            cz + sz * L * (sz > 0 ? 1.15 : 0.8),
          ]);
        }
      }
    }
    const base = corners.map((p) => this.push(p[0], p[1], p[2], c, part, T_SHOE));
    const f: [number, number, number, number][] = [
      [0, 1, 3, 2], // bottom
      [4, 6, 7, 5], // top
      [0, 4, 5, 1], // -z
      [2, 3, 7, 6], // +z
      [0, 2, 6, 4], // -x
      [1, 5, 7, 3], // +x
    ];
    for (const [a, b, cc, d] of f) {
      this.idx.push(base[a]!, base[b]!, base[cc]!, base[a]!, base[cc]!, base[d]!);
    }
  }

  build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    geo.setAttribute('aPart', new THREE.Float32BufferAttribute(this.part, 1));
    geo.setAttribute('aTint', new THREE.Float32BufferAttribute(this.tint, 1));
    geo.setIndex(this.idx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    return geo;
  }
}

const WHITE: [number, number, number] = [1, 1, 1];
const SKIN_C: [number, number, number] = [0.86, 0.72, 0.62];
const HAIR_C: [number, number, number] = [0.052, 0.046, 0.042];
const SHOE_C: [number, number, number] = [0.035, 0.035, 0.042];

/**
 * One humanoid, ~1.78 m tall, facing -Z.
 *
 * Proportions are the whole job here: 7.5 heads tall, shoulders about 2.2 head
 * widths, waist noticeably narrower than the chest, hips at 52 % of height. Get
 * those wrong and no amount of geometry rescues the silhouette.
 */
function buildFigure(): THREE.BufferGeometry {
  const f = new Figure();

  // --- Legs -------------------------------------------------------------
  for (const [sgn, part] of [[-1, P_LEG_L], [1, P_LEG_R]] as [number, number][]) {
    const x = sgn * HIP_X;
    // Thigh: widest just under the hip, narrowing to the knee.
    f.tube([
      { y: HIP_Y, rx: 0.098, rz: 0.105, x },
      { y: 0.74, rx: 0.086, rz: 0.092, x },
      { y: 0.50, rx: 0.068, rz: 0.074, x },
    ], 6, WHITE, part, T_PANTS);
    // Calf: swells then tapers into the ankle.
    f.tube([
      { y: 0.50, rx: 0.068, rz: 0.074, x },
      { y: 0.36, rx: 0.072, rz: 0.082, x },
      { y: 0.10, rx: 0.044, rz: 0.048, x },
    ], 6, WHITE, part, T_PANTS);
    f.shoe(x, -0.035, part, SHOE_C);
  }

  // --- Hips and torso ---------------------------------------------------
  f.tube([
    { y: 0.86, rx: 0.150, rz: 0.098 },
    { y: 0.98, rx: 0.146, rz: 0.096 },
    { y: 1.12, rx: 0.132, rz: 0.092 },  // waist
    { y: 1.26, rx: 0.166, rz: 0.104 },
    { y: 1.38, rx: 0.186, rz: 0.106 },  // chest
    { y: 1.44, rx: 0.176, rz: 0.096 },
  ], 8, WHITE, P_BODY, T_COAT);

  // Shoulder caps: without these the arms appear to sprout from the chest.
  for (const sgn of [-1, 1]) {
    f.blob(sgn * 0.176, 1.40, 0, 0.062, 0.056, 0.070, WHITE, P_BODY, T_COAT, 7, 4);
  }

  // --- Neck and head ----------------------------------------------------
  f.tube([
    { y: 1.42, rx: 0.050, rz: 0.048 },
    { y: 1.50, rx: 0.046, rz: 0.045 },
  ], 6, SKIN_C, P_BODY, T_SKIN);
  f.blob(0, 1.585, 0.004, 0.084, 0.101, 0.090, SKIN_C, P_BODY, T_SKIN, 9, 6);
  // Hair: a cap over the crown and the back of the skull.
  f.blob(0, 1.596, 0.012, 0.089, 0.098, 0.094, HAIR_C, P_BODY, T_HAIR, 9, 4, Math.PI * 0.62);

  // --- Arms -------------------------------------------------------------
  for (const [sgn, part] of [[-1, P_ARM_L], [1, P_ARM_R]] as [number, number][]) {
    const x = sgn * SHOULDER_X;
    // Upper arm hangs slightly out from the body so the silhouette has a gap.
    const xa = sgn * (SHOULDER_X + 0.012);
    f.tube([
      { y: SHOULDER_Y, rx: 0.054, rz: 0.056, x: sgn * SHOULDER_X },
      { y: 1.28, rx: 0.049, rz: 0.051, x: xa },
      { y: 1.14, rx: 0.043, rz: 0.045, x: xa },
    ], 6, WHITE, part, T_COAT);
    // Forearm, in skin: rolled sleeves are the most common read at night.
    f.tube([
      { y: 1.14, rx: 0.043, rz: 0.045, x: xa },
      { y: 1.02, rx: 0.039, rz: 0.041, x: xa + sgn * 0.004 },
      { y: 0.90, rx: 0.032, rz: 0.034, x: xa + sgn * 0.006 },
    ], 6, SKIN_C, part, T_SKIN);
    // Hand.
    f.blob(xa + sgn * 0.006, 0.855, 0.004, 0.034, 0.050, 0.024, SKIN_C, part, T_SKIN, 6, 4);
    void x;
  }

  return f.build();
}

export class Crowd {
  private mesh: THREE.InstancedMesh;
  private peds: Ped[] = [];
  private dummy = new THREE.Object3D();
  private tmp = new THREE.Color();
  private phases: Float32Array;
  private pants: Float32Array;
  private skins: Float32Array;
  private hits: Float32Array;
  private time = 0;

  constructor(
    private layout: CityLayout,
    private scene: THREE.Scene,
    private rapier: typeof RAPIER,
    private world: RAPIER.World,
    seed = 991,
  ) {
    const rng = new Mulberry32(seed);
    const geo = buildFigure();
    this.phases = new Float32Array(COUNT);
    this.pants = new Float32Array(COUNT * 3);
    this.skins = new Float32Array(COUNT * 3);
    this.hits = new Float32Array(COUNT);
    geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(this.phases, 1));
    geo.setAttribute('aPants', new THREE.InstancedBufferAttribute(this.pants, 3));
    geo.setAttribute('aSkin', new THREE.InstancedBufferAttribute(this.skins, 3));
    geo.setAttribute('aHit', new THREE.InstancedBufferAttribute(this.hits, 1));

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.72,
      metalness: 0.08,
      // A touch of self-illumination: without it a crowd at night is a row of
      // silhouettes, and the point of a crowd is that you can see it.
      emissive: 0x0a0e18,
      emissiveIntensity: 1.0,
      envMapIntensity: 1.2,
    });
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
          attribute float aPhase;
          attribute float aPart;
          attribute float aTint;
          attribute vec3 aPants;
          attribute vec3 aSkin;
          attribute float aHit;
          vec3 rotAxisX( vec3 p, vec3 piv, float a ) {
            vec3 d = p - piv; float c = cos( a ), s = sin( a );
            return piv + vec3( d.x, d.y * c - d.z * s, d.y * s + d.z * c );
          }
          vec3 rotAxisZ( vec3 p, vec3 piv, float a ) {
            vec3 d = p - piv; float c = cos( a ), s = sin( a );
            return piv + vec3( d.x * c - d.y * s, d.x * s + d.y * c, d.z );
          }
        `)
        // Per-instance garment tinting. The coat takes the instance colour in
        // full, the trousers take their own, skin takes a per-person tone and
        // hair/shoes keep the colour baked into the mesh — otherwise every figure
        // ends up with the same tinted face.
        .replace('#include <color_vertex>', /* glsl */`
          #include <color_vertex>
          {
            vec3 baseC = color.rgb;
            float mSkin = 1.0 - step( 0.5, aTint );
            float mCoat = step( 0.5, aTint ) * ( 1.0 - step( 1.5, aTint ) );
            float mPants = step( 1.5, aTint ) * ( 1.0 - step( 2.5, aTint ) );
            // Swizzle rather than assign: three declares vColor as vec4 when
            // USE_COLOR_ALPHA is on and vec3 otherwise, and a bare assignment
            // fails to compile on the vec4 variant.
            vColor.rgb = mix( baseC, baseC * aSkin, mSkin );
            vColor.rgb = mix( vColor.rgb, baseC * instanceColor.rgb, mCoat );
            vColor.rgb = mix( vColor.rgb, baseC * aPants, mPants );
          }
        `)
        .replace('#include <begin_vertex>', /* glsl */`
          #include <begin_vertex>
          // Walk cycle. The bob applies to the whole figure first, then each limb
          // rotates about its own joint — rotating the body after the limbs would
          // shear the hips away from the thighs.
          {
            if ( aHit > 0.5 ) {
              // Limp pose. The tumble itself comes from the rigid body driving the
              // instance matrix; this only has to splay the limbs so the figure
              // reads as a body that has been hit rather than a mannequin on its
              // side. Arms flail up, legs buckle and splay outward.
              if ( aPart > 0.5 && aPart < 1.5 ) {
                transformed = rotAxisZ( rotAxisX( transformed,
                  vec3( ${(-HIP_X).toFixed(3)}, ${HIP_Y.toFixed(2)}, 0.0 ), -0.62 ),
                  vec3( ${(-HIP_X).toFixed(3)}, ${HIP_Y.toFixed(2)}, 0.0 ), -0.34 );
              } else if ( aPart > 1.5 && aPart < 2.5 ) {
                transformed = rotAxisZ( rotAxisX( transformed,
                  vec3( ${HIP_X.toFixed(3)}, ${HIP_Y.toFixed(2)}, 0.0 ), -0.22 ),
                  vec3( ${HIP_X.toFixed(3)}, ${HIP_Y.toFixed(2)}, 0.0 ), 0.38 );
              } else if ( aPart > 2.5 && aPart < 3.5 ) {
                transformed = rotAxisZ( rotAxisX( transformed,
                  vec3( ${(-SHOULDER_X).toFixed(3)}, ${SHOULDER_Y.toFixed(2)}, 0.0 ), 1.25 ),
                  vec3( ${(-SHOULDER_X).toFixed(3)}, ${SHOULDER_Y.toFixed(2)}, 0.0 ), -0.70 );
              } else if ( aPart > 3.5 ) {
                transformed = rotAxisZ( rotAxisX( transformed,
                  vec3( ${SHOULDER_X.toFixed(3)}, ${SHOULDER_Y.toFixed(2)}, 0.0 ), 1.00 ),
                  vec3( ${SHOULDER_X.toFixed(3)}, ${SHOULDER_Y.toFixed(2)}, 0.0 ), 0.78 );
              }
            } else {
              float bob = abs( sin( aPhase ) ) * 0.020;
              transformed.y += bob;
              float swing = sin( aPhase );
              float ang = 0.0;
              vec3 pivot = vec3( 0.0, ${HIP_Y.toFixed(2)}, 0.0 );
              if ( aPart > 0.5 && aPart < 1.5 ) {
                ang = swing * 0.60; pivot = vec3( ${(-HIP_X).toFixed(3)}, ${HIP_Y.toFixed(2)}, 0.0 );
              } else if ( aPart > 1.5 && aPart < 2.5 ) {
                ang = -swing * 0.60; pivot = vec3( ${HIP_X.toFixed(3)}, ${HIP_Y.toFixed(2)}, 0.0 );
              } else if ( aPart > 2.5 && aPart < 3.5 ) {
                ang = -swing * 0.46; pivot = vec3( ${(-SHOULDER_X).toFixed(3)}, ${SHOULDER_Y.toFixed(2)}, 0.0 );
              } else if ( aPart > 3.5 ) {
                ang = swing * 0.46; pivot = vec3( ${SHOULDER_X.toFixed(3)}, ${SHOULDER_Y.toFixed(2)}, 0.0 );
              }
              if ( abs( ang ) > 1e-4 ) {
                vec3 d = transformed - pivot;
                float c = cos( ang ), s = sin( ang );
                transformed = pivot + vec3( d.x, d.y * c - d.z * s, d.y * s + d.z * c );
              }
              // A touch of counter-sway in the shoulders, so the walk is not a
              // metronome.
              if ( aPart < 0.5 ) transformed.x += sin( aPhase ) * 0.008 * transformed.y;
            }
          }
        `);
    };

    this.mesh = new THREE.InstancedMesh(geo, mat, COUNT);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.name = 'crowd';
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    scene.add(this.mesh);

    const start = new THREE.Vector3(layout.spawn.x, 0, layout.spawn.z);
    for (let i = 0; i < COUNT; i++) {
      const ped = this.spawn(rng, start);
      this.peds.push(ped);
      this.phases[i] = ped.phase;
      this.dress(i, rng);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  /** Assign one figure's garments and skin tone. Shared by spawn and recycle. */
  private dress(i: number, rng: Mulberry32): void {
    this.mesh.setColorAt(i, this.tmp.setHex(COAT[rng.nextInt(0, COAT.length - 1)]!));
    const pc = new THREE.Color(PANTS[rng.nextInt(0, PANTS.length - 1)]!);
    this.pants[i * 3] = pc.r;
    this.pants[i * 3 + 1] = pc.g;
    this.pants[i * 3 + 2] = pc.b;
    const tone = SKIN[rng.nextInt(0, SKIN.length - 1)]!;
    this.skins[i * 3] = tone;
    this.skins[i * 3 + 1] = tone * (0.94 + rng.nextFloat() * 0.12);
    this.skins[i * 3 + 2] = tone * (0.90 + rng.nextFloat() * 0.14);
  }

  private spawn(rng: Mulberry32, near: THREE.Vector3 | null): Ped {
    const roads = this.layout.roads;
    // Weighted toward walkable streets: footways on boulevards are where crowds are.
    let road = roads[rng.nextInt(0, roads.length - 1)]!;
    for (let g = 0; g < 12; g++) {
      if (road.sidewalk > 1.4) break;
      road = roads[rng.nextInt(0, roads.length - 1)]!;
    }
    const side: 1 | -1 = rng.nextBool() ? 1 : -1;
    const dir: 1 | -1 = rng.nextBool() ? 1 : -1;

    const base = near
      ? (road.axis === 'z' ? near.z : near.x)
      : (this.layout.spawn.z);
    // Cluster rather than scatter. Uniform density along a 200 m footway reads as
    // a few isolated figures; real pavements have knots of people at entrances,
    // bus stops and crossings, and gaps between them.
    const hot = Math.round((base + rng.nextRange(-105, 105)) / 11) * 11;
    const along = rng.nextFloat() < 0.78
      ? hot + rng.nextRange(-2.2, 2.2)
      : base + rng.nextRange(-105, 105);

    const off = road.width / 2 + road.sidewalk * (0.30 + rng.nextFloat() * 0.40);
    const yaw = road.axis === 'z'
      ? (dir > 0 ? 0 : Math.PI)
      : (dir > 0 ? Math.PI / 2 : -Math.PI / 2);
    // Roughly one in five is standing still — waiting, talking, looking at a phone.
    const standing = rng.nextFloat() < 0.22;
    return {
      x: road.axis === 'z' ? road.coord + side * off : along,
      z: road.axis === 'z' ? along : road.coord + side * off,
      yaw: standing ? rng.nextFloat() * Math.PI * 2 : yaw,
      speed: standing ? 0 : 0.9 + rng.nextFloat() * 0.8,
      // Standing figures get a phase of ~0 so their legs are not frozen mid-stride.
      phase: standing ? 0 : rng.nextFloat() * Math.PI * 2,
      side, axis: road.axis, road, dir,
      scale: 0.92 + rng.nextFloat() * 0.18,
      body: null,
      down: 0,
    };
  }

  update(dt: number, playerPos: THREE.Vector3, car?: CarHit): void {
    this.time += dt;
    const d = this.dummy;
    let downCount = 0;

    // Swept samples along the car's path this frame. A static overlap test misses
    // a pedestrian whenever the car travels further than their radius between two
    // frames — at 200 km/h that is one frame at 60 fps, and under software
    // rendering it is most of a street. Teleports are detected and ignored so a
    // reset cannot mow down everyone between the old and new position.
    const sweep: number[] = [];
    if (car && car.speed > 1.5) {
      const dx = car.x - car.px, dz = car.z - car.pz;
      const dist = Math.hypot(dx, dz);
      if (dist > 8) {
        sweep.push(car.x, car.z);
      } else {
        const n = Math.min(8, Math.max(1, Math.ceil(dist / 1.1)));
        for (let k = 0; k <= n; k++) sweep.push(car.px + dx * (k / n), car.pz + dz * (k / n));
      }
    }

    for (let i = 0; i < this.peds.length; i++) {
      const p = this.peds[i]!;

      // ---- Ragdoll ------------------------------------------------------
      if (p.body) {
        p.down += dt;
        downCount++;
        const t = p.body.translation();
        const r = p.body.rotation();
        d.position.set(t.x, t.y, t.z);
        d.quaternion.set(r.x, r.y, r.z, r.w);
        d.scale.setScalar(p.scale);
        d.updateMatrix();
        this.mesh.setMatrixAt(i, d.matrix);

        // Recycle once it has had time to settle, or if it is left far behind.
        const far = Math.hypot(t.x - playerPos.x, t.z - playerPos.z) > 130;
        if (p.down > DOWN_LIFE || far || downCount > MAX_DOWN) {
          this.world.removeRigidBody(p.body);
          p.body = null;
          p.down = 0;
          this.hits[i] = 0;
          Object.assign(p, this.spawn(RNG, playerPos));
          this.phases[i] = p.phase;
          this.dress(i, RNG);
          if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
          // Drop it straight onto its new spot so it does not streak across.
          d.position.set(p.x, terrainY(p.x, p.z), p.z);
          d.quaternion.identity();
          d.rotation.set(0, p.yaw, 0);
          d.scale.setScalar(p.scale);
          d.updateMatrix();
          this.mesh.setMatrixAt(i, d.matrix);
        }
        continue;
      }

      if (Math.hypot(p.x - playerPos.x, p.z - playerPos.z) > 115) {
        // Recycle behind the player, out of sight.
        const fresh = this.spawn(RNG, playerPos);
        Object.assign(p, fresh);
        this.phases[i] = p.phase;
        this.dress(i, RNG);
        if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
      }

      // ---- Hit test -----------------------------------------------------
      // One OBB test per pedestrian per frame against the car's chassis box.
      // 380 squared-distance rejections are cheaper than a broadphase query, and
      // the car is the only thing in the scene that can knock a person over.
      if (car && car.speed > 1.5 && sweep.length) {
        const c = Math.cos(car.yaw), sn = Math.sin(car.yaw);
        let hit = false;
        let hlx = 0, hlz = 0;
        for (let k = 0; k < sweep.length; k += 2) {
          const dx = p.x - sweep[k]!, dz = p.z - sweep[k + 1]!;
          if (dx * dx + dz * dz > 42) continue;
          const lx = dx * c - dz * sn;
          const lz = dx * sn + dz * c;
          if (Math.abs(lx) < car.hx + 0.30 && Math.abs(lz) < car.hz + 0.30) {
            hit = true; hlx = lx; hlz = lz;
            break;
          }
        }
        if (hit) {
          this.knock(i, p, car, hlx, hlz);
          continue;
        }
      }

      const v = p.speed * dt * p.dir;
      if (p.axis === 'z') p.z += v; else p.x += v;

      // Turn around at the ends of their beat.
      const along = p.axis === 'z' ? p.z : p.x;
      if (along < -430 || along > 430) {
        p.dir = (p.dir * -1) as 1 | -1;
        p.yaw = p.axis === 'z'
          ? (p.dir > 0 ? 0 : Math.PI)
          : (p.dir > 0 ? Math.PI / 2 : -Math.PI / 2);
      }

      // Stay on the footway as the road grade changes under them.
      const gy = terrainY(p.x, p.z);
      d.position.set(p.x, gy, p.z);
      d.rotation.set(0, p.yaw, 0);
      d.scale.setScalar(p.scale);
      d.updateMatrix();
      this.mesh.setMatrixAt(i, d.matrix);

      // Stride rate follows walking speed, so a fast walker does not moonwalk.
      if (p.speed > 0) this.phases[i] = (this.phases[i]! + dt * p.speed * 4.4) % (Math.PI * 2);
    }

    this.mesh.instanceMatrix.needsUpdate = true;
    (this.mesh.geometry.getAttribute('aPhase') as THREE.InstancedBufferAttribute).needsUpdate = true;
    (this.mesh.geometry.getAttribute('aPants') as THREE.InstancedBufferAttribute).needsUpdate = true;
    (this.mesh.geometry.getAttribute('aSkin') as THREE.InstancedBufferAttribute).needsUpdate = true;
    (this.mesh.geometry.getAttribute('aHit') as THREE.InstancedBufferAttribute).needsUpdate = true;
  }

  /**
   * Convert a walking pedestrian into a rigid body and throw it.
   *
   * A full jointed ragdoll is 8-12 bodies per person; at the rate a car ploughs
   * through a pavement that is a physics bomb. One capsule with a real impulse and
   * a tumbling spin reads the same at gameplay distance, because the limbs are
   * posed limp by the shader and the whole figure rotates as one mass — which is
   * what a body actually does in the first second after being hit.
   */
  private knock(i: number, p: Ped, car: CarHit, lx: number, lz: number): void {
    const gy = terrainY(p.x, p.z);
    const bd = this.rapier.RigidBodyDesc.dynamic()
      .setTranslation(p.x, gy + 0.02, p.z)
      .setLinearDamping(0.22)
      .setAngularDamping(0.45)
      .setCcdEnabled(true);
    const body = this.world.createRigidBody(bd);
    // Collider offset so the BODY ORIGIN is at the feet: the instance matrix is
    // translation + rotation, and the figure's geometry is authored from y = 0.
    const cd = this.rapier.ColliderDesc.capsule(CAP_HALF, CAP_R)
      .setTranslation(0, CAP_CENTRE, 0)
      .setFriction(0.72)
      .setRestitution(0.12)
      .setMass(76);
    this.world.createCollider(cd, body);

    // Impulse from the car's velocity, with a lateral component away from the
    // car's centreline so bodies fan out instead of stacking on one line.
    const speed = Math.max(car.speed, 2);
    const inv = 1 / Math.max(1e-3, Math.hypot(car.vx, car.vz));
    const fx = car.vx * inv, fz = car.vz * inv;
    const side = Math.sign(lx) || 1;
    const rx = Math.cos(car.yaw), rz = -Math.sin(car.yaw);
    const push = 76 * (0.55 * speed);
    body.applyImpulse({
      x: fx * push + rx * side * 76 * speed * 0.18,
      y: 76 * Math.min(4.2, 1.1 + speed * 0.16),
      z: fz * push + rz * side * 76 * speed * 0.18,
    }, true);
    // Tumble. Without a torque impulse a capsule just slides.
    body.applyTorqueImpulse({
      x: (Math.random() - 0.5) * 260,
      y: (Math.random() - 0.5) * 120,
      z: (Math.random() - 0.5) * 260,
    }, true);

    p.body = body;
    p.down = 0;
    this.hits[i] = 1;
    // Snap the pose to the body immediately so it does not lag a frame.
    const t = body.translation();
    this.dummy.position.set(t.x, t.y, t.z);
    this.dummy.quaternion.set(0, 0, 0, 1);
    this.dummy.scale.setScalar(p.scale);
    this.dummy.updateMatrix();
    this.mesh.setMatrixAt(i, this.dummy.matrix);
    void lz;
  }

  dispose(): void {
    for (const p of this.peds) {
      if (p.body) { this.world.removeRigidBody(p.body); p.body = null; }
    }
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.scene.remove(this.mesh);
  }
}

/** Reused for respawn jitter so the update loop allocates nothing. */
const RNG = new Mulberry32(7717);
