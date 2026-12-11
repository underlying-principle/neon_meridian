/**
 * Destructible street furniture.
 *
 * Props are normally merged into the chunk's static batches, which is what keeps a
 * thousand bollards at one draw call — but a merged vertex buffer cannot have one
 * prop removed from it. So the handful of props a car is meant to smash through
 * (cones, barriers, crates, bins) are pulled out of the merge and drawn as
 * per-chunk InstancedMeshes instead. Each instance owns its collider handle, so a
 * break is: remove the collider, zero the instance's matrix, throw some debris.
 *
 * The geometries here are authored in LOCAL space (origin at the prop's base)
 * because an InstancedMesh transforms the whole batch, not individual props.
 */
import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { PropSpec, PropType } from './layout.ts';

export const BREAKABLE: ReadonlySet<PropType> = new Set<PropType>(['cone', 'barrier', 'crate', 'bin']);

/** Collider footprint in metres, matching the drawn geometry. */
const FOOTPRINT: Record<string, { hx: number; hy: number; hz: number; y: number }> = {
  cone: { hx: 0.22, hy: 0.35, hz: 0.22, y: 0 },
  barrier: { hx: 1.1, hy: 0.4, hz: 0.17, y: 0 },
  crate: { hx: 0.45, hy: 0.36, hz: 0.45, y: 0 },
  bin: { hx: 0.33, hy: 0.47, hz: 0.33, y: 0 },
};

function merge(list: { geo: THREE.BufferGeometry; m: THREE.Matrix4; c: number }[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const col: number[] = [];
  const color = new THREE.Color();
  for (const { geo, m, c } of list) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    g.applyMatrix4(m);
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    color.setHex(c);
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      nor.push(n!.getX(i), n!.getY(i), n!.getZ(i));
      col.push(color.r, color.g, color.b);
    }
    if (g !== geo) g.dispose();
    geo.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  out.computeBoundingSphere();
  return out;
}

const M = (x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0): THREE.Matrix4 =>
  new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, 0)),
    new THREE.Vector3(sx, sy, sz),
  );

/** Local-space geometry for one breakable type. */
export function breakableGeometry(type: PropType): THREE.BufferGeometry {
  if (type === 'cone') {
    return merge([
      { geo: new THREE.ConeGeometry(1, 1, 10), m: M(0, 0.35, 0, 0.22, 0.7, 0.22), c: 0xd8602a },
      { geo: new THREE.BoxGeometry(1, 1, 1), m: M(0, 0.03, 0, 0.44, 0.06, 0.44), c: 0x2a2a2e },
    ]);
  }
  if (type === 'barrier') {
    const parts: { geo: THREE.BufferGeometry; m: THREE.Matrix4; c: number }[] = [];
    for (let i = 0; i < 4; i++) {
      parts.push({
        geo: new THREE.BoxGeometry(1, 1, 1),
        m: M((i - 1.5) * 0.55, 0.4, 0, 0.55, 0.8, 0.34),
        c: i % 2 ? 0xd8d8d8 : 0xd03a2a,
      });
    }
    return merge(parts);
  }
  if (type === 'crate') {
    return merge([
      { geo: new THREE.BoxGeometry(1, 1, 1), m: M(0, 0.35, 0, 0.9, 0.7, 0.9), c: 0x2b241c },
      { geo: new THREE.BoxGeometry(1, 1, 1), m: M(0, 0.72, 0, 0.94, 0.06, 0.94), c: 0x3a3026 },
    ]);
  }
  // bin
  return merge([
    { geo: new THREE.CylinderGeometry(1, 1, 1, 8), m: M(0, 0.43, 0, 0.30, 0.86, 0.30), c: 0x1d2026 },
    { geo: new THREE.CylinderGeometry(1, 1, 1, 8), m: M(0, 0.89, 0, 0.33, 0.07, 0.33), c: 0x0e1014 },
  ]);
}

interface Live {
  spec: PropSpec;
  type: PropType;
  mesh: THREE.InstancedMesh;
  index: number;
  collider: number | null;
  broken: boolean;
}

/** Debris burst: a fixed pool of small shards, reused. */
class Debris {
  readonly mesh: THREE.InstancedMesh;
  private pos: Float32Array;
  private vel: Float32Array;
  private life: Float32Array;
  private size: Float32Array;
  private next = 0;
  private readonly n = 90;
  private dummy = new THREE.Object3D();

  constructor(scene: THREE.Scene) {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshStandardMaterial({ color: 0x8a8f98, roughness: 0.7, metalness: 0.1 });
    this.mesh = new THREE.InstancedMesh(geo, mat, this.n);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.name = 'debris';
    scene.add(this.mesh);
    this.pos = new Float32Array(this.n * 3);
    this.vel = new Float32Array(this.n * 3);
    this.life = new Float32Array(this.n);
    this.size = new Float32Array(this.n);
    // Park everything at zero scale.
    this.dummy.scale.setScalar(0);
    this.dummy.updateMatrix();
    for (let i = 0; i < this.n; i++) this.mesh.setMatrixAt(i, this.dummy.matrix);
  }

  burst(x: number, y: number, z: number, n: number, power: number): void {
    for (let k = 0; k < n; k++) {
      const i = this.next;
      this.next = (this.next + 1) % this.n;
      const a = Math.random() * Math.PI * 2;
      const up = 1.5 + Math.random() * 2.5;
      const out = power * (0.4 + Math.random() * 0.8);
      this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
      this.vel[i * 3] = Math.cos(a) * out;
      this.vel[i * 3 + 1] = up;
      this.vel[i * 3 + 2] = Math.sin(a) * out;
      this.life[i] = 0.7 + Math.random() * 0.6;
      this.size[i] = 0.06 + Math.random() * 0.10;
    }
  }

  update(dt: number): void {
    const d = this.dummy;
    for (let i = 0; i < this.n; i++) {
      if (this.life[i]! <= 0) continue;
      this.life[i]! -= dt;
      this.vel[i * 3 + 1]! -= 9.81 * dt;
      this.pos[i * 3]! += this.vel[i * 3]! * dt;
      this.pos[i * 3 + 1]! += this.vel[i * 3 + 1]! * dt;
      this.pos[i * 3 + 2]! += this.vel[i * 3 + 2]! * dt;
      const s = Math.max(0, Math.min(1, this.life[i]! * 2)) * this.size[i]!;
      d.position.set(this.pos[i * 3]!, this.pos[i * 3 + 1]!, this.pos[i * 3 + 2]!);
      d.rotation.set(this.pos[i * 3]! * 3, this.life[i]! * 6, this.pos[i * 3 + 2]! * 3);
      d.scale.setScalar(s);
      d.updateMatrix();
      this.mesh.setMatrixAt(i, d.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(scene: THREE.Scene): void {
    scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

/**
 * Owns every breakable prop in the loaded world. One InstancedMesh per type, so
 * the whole set still costs a handful of draw calls.
 */
export class Breakables {
  /** One InstancedMesh per chunk per type, so it dies with its chunk. */
  private meshes = new Map<string, { mesh: THREE.InstancedMesh; live: Live[] }>();
  private debris: Debris;
  private dummy = new THREE.Object3D();
  /** Breakable props per chunk, so they can be removed with the chunk. */
  private byChunk = new Map<string, Live[]>();

  constructor(
    private scene: THREE.Scene,
    private rapier: typeof RAPIER,
    private world: RAPIER.World,
  ) {
    this.debris = new Debris(scene);
  }

  /** Attach one chunk's breakable props. */
  attach(key: string, props: PropSpec[]): void {
    if (!props.length) return;
    const group: Live[] = [];
    // Group by type: one instanced draw call per type per chunk, sized exactly to
    // what that chunk holds. A single global mesh ran out of capacity after the
    // first few tiles, because every cone in the city shares one buffer.
    const byType = new Map<PropType, PropSpec[]>();
    for (const p of props) {
      const list = byType.get(p.type);
      if (list) list.push(p); else byType.set(p.type, [p]);
    }
    for (const [type, list] of byType) {
      const geo = breakableGeometry(type);
      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true, roughness: 0.72, metalness: 0.08, envMapIntensity: 0.8,
      });
      const mesh = new THREE.InstancedMesh(geo, mat, list.length);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.name = `breakable_${type}`;
      this.scene.add(mesh);
      const entry = { mesh, live: [] as Live[] };
      this.meshes.set(`${key}|${type}`, entry);

      for (let i = 0; i < list.length; i++) {
        const spec = list[i]!;
        this.dummy.position.set(spec.x, spec.y ?? 0, spec.z);
        this.dummy.rotation.set(0, spec.rot, 0);
        this.dummy.scale.setScalar(spec.scale ?? 1);
        this.dummy.updateMatrix();
        mesh.setMatrixAt(i, this.dummy.matrix);

        const f = FOOTPRINT[type]!;
        const sc = spec.scale ?? 1;
        const cd = this.rapier.ColliderDesc.cuboid(f.hx * sc, f.hy * sc, f.hz * sc)
          .setTranslation(spec.x, (spec.y ?? 0) + f.y + f.hy * sc, spec.z)
          .setRotation({ x: 0, y: Math.sin(spec.rot / 2), z: 0, w: Math.cos(spec.rot / 2) })
          .setFriction(0.6)
          .setRestitution(0.15)
          .setDensity(1e-4);
        const collider = this.world.createCollider(cd).handle;

        const live: Live = { spec, type, mesh, index: i, collider, broken: false };
        entry.live.push(live);
        group.push(live);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
    this.byChunk.set(key, group);
  }

  /** Remove one chunk's props (colliders and instances). */
  detach(key: string): void {
    const group = this.byChunk.get(key);
    if (!group) return;
    for (const l of group) {
      if (l.collider !== null) {
        const c = this.world.getCollider(l.collider);
        if (c) this.world.removeCollider(c, true);
        l.collider = null;
      }
    }
    for (const [k, e] of [...this.meshes]) {
      if (!k.startsWith(`${key}|`)) continue;
      this.scene.remove(e.mesh);
      e.mesh.geometry.dispose();
      (e.mesh.material as THREE.Material).dispose();
      this.meshes.delete(k);
    }
    this.byChunk.delete(key);
  }

  /**
   * Break anything the car is ploughing through. Called once per physics step.
   * Returns the number of props destroyed, so the caller can react (sound, score).
   */
  smash(x: number, z: number, speed: number, yaw: number): number {
    if (speed < 5) return 0;
    let broke = 0;
    const reach = 2.6 + speed * 0.05;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (const group of this.byChunk.values()) {
      for (const l of group) {
        if (l.broken) continue;
        const dx = l.spec.x - x, dz = l.spec.z - z;
        if (dx * dx + dz * dz > reach * reach) continue;
        // Only what is in front of the car, in the car's own frame.
        const lz = dx * s + dz * c;
        if (lz > 0) continue;
        l.broken = true;
        if (l.collider !== null) {
          const col = this.world.getCollider(l.collider);
          if (col) this.world.removeCollider(col, true);
          l.collider = null;
        }
        this.dummy.scale.setScalar(0);
        this.dummy.updateMatrix();
        l.mesh.setMatrixAt(l.index, this.dummy.matrix);
        l.mesh.instanceMatrix.needsUpdate = true;
        this.debris.burst(l.spec.x, (l.spec.y ?? 0) + 0.4, l.spec.z, 7, 2.5 + speed * 0.12);
        broke++;
        if (broke > 6) return broke;
      }
    }
    return broke;
  }

  update(dt: number): void {
    this.debris.update(dt);
  }

  /** Live counts, for the QA harness and the HUD. */
  stats(): { total: number; broken: number } {
    let total = 0;
    let broken = 0;
    for (const g of this.byChunk.values()) {
      for (const l of g) { total++; if (l.broken) broken++; }
    }
    return { total, broken };
  }

  dispose(): void {
    for (const key of [...this.byChunk.keys()]) this.detach(key);
    this.meshes.clear();
    this.debris.dispose(this.scene);
  }
}
