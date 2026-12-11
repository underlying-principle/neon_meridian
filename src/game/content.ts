/**
 * World content: neon shards, checkpoint gates and drift zones.
 * Positions are derived from the street graph so they always sit on drivable
 * tarmac, and rendering is instanced / merged to stay inside the draw budget.
 */
import * as THREE from 'three';
import { Mulberry32 } from '../utils/rng.ts';
import type { CityLayout } from '../world/layout.ts';
import { MeshBuilder } from '../world/builder.ts';
import { terrainY } from '../world/terrain.ts';

export interface Shard { id: number; pos: THREE.Vector3; taken: boolean }
export interface Gate { id: number; pos: THREE.Vector3; yaw: number; radius: number }
export interface DriftZone { id: number; x: number; z: number; radius: number }

const UP = new THREE.Vector3(0, 1, 0);
const UV0: [number, number] = [0, 0];
const UV1: [number, number] = [1, 0];
const UV2: [number, number] = [1, 1];
const UV3: [number, number] = [0, 1];

/**
 * Ribbon of quads following an arc of a circle, each vertex lifted to the terrain
 * so painted markings hug the grade instead of hovering over it.
 */
function arcRibbon(
  b: MeshBuilder, cx: number, cz: number, r: number,
  a0: number, a1: number, halfW: number, yOff: number,
): void {
  const span = a1 - a0;
  if (Math.abs(span) < 1e-4) return;
  const steps = Math.max(2, Math.ceil((Math.abs(span) * Math.max(r, 1)) / 1.6));
  const p = (ang: number, dr: number) => {
    const x = cx + Math.cos(ang) * (r + dr);
    const z = cz + Math.sin(ang) * (r + dr);
    return new THREE.Vector3(x, terrainY(x, z) + yOff, z);
  };
  for (let i = 0; i < steps; i++) {
    const t0 = a0 + span * (i / steps);
    const t1 = a0 + span * ((i + 1) / steps);
    // Inner@t0 -> inner@t1 -> outer@t1 -> outer@t0 gives a +Y front face.
    b.quad(p(t0, -halfW), p(t1, -halfW), p(t1, halfW), p(t0, halfW),
      UV0, UV1, UV2, UV3, undefined, UP);
  }
}

export class WorldContent {
  readonly shards: Shard[] = [];
  readonly gates: Gate[] = [];
  readonly driftZones: DriftZone[] = [];
  private shardMesh: THREE.InstancedMesh;
  private shardGlow: THREE.InstancedMesh;
  private gateGroup = new THREE.Group();
  private gateMats: THREE.MeshBasicMaterial[] = [];
  private zonePaint: THREE.Mesh;
  private zoneRubber: THREE.Mesh;
  private paintMat: THREE.MeshBasicMaterial;
  private rubberMat: THREE.MeshBasicMaterial;
  private shardGround: Float32Array;
  private dummy = new THREE.Object3D();
  private picked: Shard[] = [];
  private time = 0;
  private activeGate = 0;

  constructor(layout: CityLayout, private scene: THREE.Scene) {
    const rng = new Mulberry32(layout.seed ^ 0x5eed);

    // ---- Shards: on road edges, spread over the whole city -----------------
    const roads = layout.roads;
    let id = 0;
    for (let i = 0; i < 64; i++) {
      const road = roads[rng.nextInt(0, roads.length - 1)]!;
      const along = rng.nextRange(-680, 680);
      const side = rng.nextBool() ? 1 : -1;
      const off = side * (road.width * 0.5 - 1.6);
      const x = road.axis === 'z' ? road.coord + off : along;
      const z = road.axis === 'z' ? along : road.coord + off;
      this.shards.push({ id: id++, pos: new THREE.Vector3(x, terrainY(x, z) + 1.15, z), taken: false });
    }
    this.shardGround = new Float32Array(this.shards.map((s) => s.pos.y - 1.15));

    const shardGeo = new THREE.OctahedronGeometry(0.42, 0);
    const shardMat = new THREE.MeshStandardMaterial({
      color: 0x0a2a3a, emissive: 0x35e8ff, emissiveIntensity: 2.6, metalness: 0.9, roughness: 0.18,
      toneMapped: false,
    });
    this.shardMesh = new THREE.InstancedMesh(shardGeo, shardMat, this.shards.length);
    this.shardMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.shardMesh.frustumCulled = false;
    this.shardMesh.name = 'shards';

    const glowGeo = new THREE.PlaneGeometry(3.4, 3.4);
    glowGeo.rotateX(-Math.PI / 2);
    const glowMat = new THREE.MeshBasicMaterial({
      map: makeGlow(), color: 0x35e8ff, transparent: true, opacity: 0.6,
      blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    });
    this.shardGlow = new THREE.InstancedMesh(glowGeo, glowMat, this.shards.length);
    this.shardGlow.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.shardGlow.frustumCulled = false;

    scene.add(this.shardMesh, this.shardGlow);

    // ---- Checkpoint gates: a loop through the core -------------------------
    const gatePts: [number, number][] = [
      [0, 120], [0, -60], [160, -140], [300, 40], [160, 260], [0, 260],
    ];
    for (let i = 0; i < gatePts.length; i++) {
      const [x, z] = gatePts[i]!;
      const [nx, nz] = gatePts[(i + 1) % gatePts.length]!;
      const yaw = Math.atan2(nx - x, nz - z);
      this.gates.push({ id: i, pos: new THREE.Vector3(x, terrainY(x, z), z), yaw, radius: 9 });
    }
    this.buildGates();
    this.gateGroup.visible = false;
    scene.add(this.gateGroup);

    // ---- Drift zones -------------------------------------------------------
    // Each one sits on an avenue crossing, where the tarmac is 19 m wide, so the
    // painted circle lands on road rather than on a block interior or a pavement.
    const zones: [number, number, number][] = [
      [-400, 200, 9.4], [0, -200, 9.4], [400, 0, 9.4], [200, 400, 9.4],
    ];
    for (let i = 0; i < zones.length; i++) {
      this.driftZones.push({ id: i, x: zones[i]![0], z: zones[i]![1], radius: zones[i]![2] });
    }
    this.paintMat = new THREE.MeshBasicMaterial({
      color: 0xff2fbe, transparent: true, opacity: 0.30, toneMapped: false,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    });
    this.rubberMat = new THREE.MeshBasicMaterial({
      color: 0x0b0b0e, transparent: true, opacity: 0.5, toneMapped: false,
      depthWrite: false, side: THREE.DoubleSide,
    });
    const { paint, rubber } = this.buildZoneMarkings(rng);
    this.zonePaint = paint;
    this.zoneRubber = rubber;
    scene.add(paint, rubber);
  }

  private buildGates(): void {
    for (const gate of this.gates) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffb020, transparent: true, opacity: 0.35, toneMapped: false,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
      });
      this.gateMats.push(mat);

      const postGeo = new THREE.BoxGeometry(0.55, 7, 0.55);
      const postMat = new THREE.MeshStandardMaterial({ color: 0x15181f, metalness: 0.6, roughness: 0.4 });
      const g = new THREE.Group();
      g.position.copy(gate.pos);
      g.rotation.y = gate.yaw;
      for (const s of [-1, 1]) {
        const post = new THREE.Mesh(postGeo, postMat);
        post.position.set(s * gate.radius, 3.5, 0);
        g.add(post);
        const strip = new THREE.Mesh(new THREE.BoxGeometry(0.16, 6.4, 0.16), mat);
        strip.position.set(s * gate.radius, 3.6, 0.3);
        g.add(strip);
      }
      const beam = new THREE.Mesh(new THREE.BoxGeometry(gate.radius * 2, 0.3, 0.3), mat);
      beam.position.y = 6.6;
      g.add(beam);
      this.gateGroup.add(g);
    }
  }

  /**
   * Drift-zone tarmac: an outer painted ring, a dashed inner circle, radial tick
   * marks, and a scatter of old rubber arcs so the zone reads as somewhere people
   * have actually been sliding around rather than an empty painted circle.
   */
  private buildZoneMarkings(rng: Mulberry32): { paint: THREE.Mesh; rubber: THREE.Mesh } {
    const pb = new MeshBuilder();
    const rb = new MeshBuilder();
    const Y = 0.045;

    for (const z of this.driftZones) {
      const R = z.radius;
      // Outer boundary band.
      arcRibbon(pb, z.x, z.z, R - 0.32, 0, Math.PI * 2, 0.32, Y);
      // Inner dashed circle.
      const dashR = R * 0.70;
      const dashes = 20;
      for (let i = 0; i < dashes; i++) {
        const a0 = (i / dashes) * Math.PI * 2;
        arcRibbon(pb, z.x, z.z, dashR, a0, a0 + (Math.PI * 2) / dashes * 0.52, 0.20, Y);
      }
      // Radial ticks between the two circles — reads as a marked-out area.
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2;
        const c = Math.cos(a), s = Math.sin(a);
        const r0 = R * 0.80, r1 = R * 0.94;
        const p0 = new THREE.Vector3(z.x + c * r0, 0, z.z + s * r0);
        const p1 = new THREE.Vector3(z.x + c * r1, 0, z.z + s * r1);
        const nx = -s * 0.16, nz = c * 0.16;
        const at = (x: number, zz: number) => new THREE.Vector3(x, terrainY(x, zz) + Y, zz);
        pb.quad(
          at(p0.x - nx, p0.z - nz), at(p1.x - nx, p1.z - nz),
          at(p1.x + nx, p1.z + nz), at(p0.x + nx, p0.z + nz),
          UV0, UV1, UV2, UV3, undefined, UP,
        );
      }

      // Old rubber: arcs of varying radius and width, plus straight scrubs.
      for (let i = 0; i < 9; i++) {
        const r = R * (0.18 + rng.nextFloat() * 0.72);
        const a0 = rng.nextFloat() * Math.PI * 2;
        const span = (0.25 + rng.nextFloat() * 0.9) * (rng.nextBool() ? 1 : -1);
        arcRibbon(rb, z.x, z.z, r, a0, a0 + span, 0.10 + rng.nextFloat() * 0.07, 0.038);
      }
      for (let i = 0; i < 7; i++) {
        const a = rng.nextFloat() * Math.PI * 2;
        const r = rng.nextFloat() * R * 0.8;
        const len = 3 + rng.nextFloat() * 9;
        const halfW = 0.09 + rng.nextFloat() * 0.06;
        const sx = z.x + Math.cos(a) * r, sz = z.z + Math.sin(a) * r;
        const dx = Math.cos(a + 1.2), dz = Math.sin(a + 1.2);
        const px = -dz * halfW, pz = dx * halfW;
        const at = (x: number, zz: number) => new THREE.Vector3(x, terrainY(x, zz) + 0.038, zz);
        rb.quad(
          at(sx - px, sz - pz), at(sx + dx * len - px, sz + dz * len - pz),
          at(sx + dx * len + px, sz + dz * len + pz), at(sx + px, sz + pz),
          UV0, UV1, UV2, UV3, undefined, UP,
        );
      }
    }

    const paint = new THREE.Mesh(pb.build(), this.paintMat);
    paint.name = 'drift-paint';
    paint.matrixAutoUpdate = false;
    paint.renderOrder = 1;
    const rubber = new THREE.Mesh(rb.build(), this.rubberMat);
    rubber.name = 'drift-rubber';
    rubber.matrixAutoUpdate = false;
    rubber.renderOrder = 1;
    return { paint, rubber };
  }

  showGates(v: boolean): void {
    this.gateGroup.visible = v;
  }

  setActiveGate(i: number): void {
    this.activeGate = i % this.gates.length;
    for (let k = 0; k < this.gateMats.length; k++) {
      const m = this.gateMats[k]!;
      m.color.setHex(k === this.activeGate ? 0xff2fbe : 0x2a3346);
      m.opacity = k === this.activeGate ? 0.5 : 0.1;
    }
  }

  get currentGate(): Gate { return this.gates[this.activeGate]!; }

  /** Returns shards collected this frame. */
  update(dt: number, carPos: THREE.Vector3): Shard[] {
    this.time += dt;
    const picked = this.picked;
    picked.length = 0;

    for (let i = 0; i < this.shards.length; i++) {
      const s = this.shards[i]!;
      if (s.taken) {
        this.dummy.position.set(0, -500, 0);
        this.dummy.scale.setScalar(0.001);
        this.dummy.updateMatrix();
        this.shardMesh.setMatrixAt(i, this.dummy.matrix);
        this.shardGlow.setMatrixAt(i, this.dummy.matrix);
        continue;
      }
      const bob = Math.sin(this.time * 2.2 + i) * 0.16;
      this.dummy.position.set(s.pos.x, s.pos.y + bob, s.pos.z);
      this.dummy.rotation.set(0.3, this.time * 1.4 + i, 0.2);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.shardMesh.setMatrixAt(i, this.dummy.matrix);

      // Ground glow under the shard.
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.position.set(s.pos.x, this.shardGround[i]! + 0.06, s.pos.z);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.shardGlow.setMatrixAt(i, this.dummy.matrix);

      if (s.pos.distanceToSquared(carPos) < 3.4 * 3.4) {
        s.taken = true;
        picked.push(s);
      }
    }
    this.shardMesh.instanceMatrix.needsUpdate = true;
    this.shardGlow.instanceMatrix.needsUpdate = true;

    // Gate pulse.
    const pulse = 0.4 + Math.sin(this.time * 3.4) * 0.14;
    if (this.gateMats[this.activeGate]) this.gateMats[this.activeGate]!.opacity = pulse;

    // Zone paint breathes slowly so the tarmac reads as lit, not as a decal.
    this.paintMat.opacity = 0.24 + Math.sin(this.time * 1.7) * 0.08;

    return picked;
  }

  get remaining(): number {
    return this.shards.reduce((n, s) => n + (s.taken ? 0 : 1), 0);
  }

  reset(): void {
    for (const s of this.shards) s.taken = false;
    this.setActiveGate(0);
  }

  dispose(): void {
    this.shardMesh.geometry.dispose();
    (this.shardMesh.material as THREE.Material).dispose();
    this.shardGlow.geometry.dispose();
    (this.shardGlow.material as THREE.Material).dispose();
    this.zonePaint.geometry.dispose();
    this.zoneRubber.geometry.dispose();
    this.paintMat.dispose();
    this.rubberMat.dispose();
    this.scene.remove(this.shardMesh, this.shardGlow, this.gateGroup, this.zonePaint, this.zoneRubber);
  }
}

function makeGlow(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(255,255,255,0.9)');
  grd.addColorStop(0.35, 'rgba(120,240,255,0.45)');
  grd.addColorStop(1, 'rgba(0,180,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
