/**
 * Chunk streamer. Builds 200 m tiles around the player, keeps a bounded cache of
 * built geometry so revisits are free, and adds/removes Rapier colliders with the
 * tile so physics never sees an unloaded building.
 *
 * Builds are incremental. `buildChunkSteps` is a coroutine that yields between
 * world stages, and this class advances it inside a per-frame time budget instead
 * of running the whole tile in one call. That converts the old p99 spike (~116 ms
 * when several tiles were needed at once) into a handful of frames that each cost
 * a few milliseconds — the tile simply finishes appearing a moment later, which is
 * invisible at the distance a new tile pops in.
 */
import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { CHUNK, chunkKey, type CityLayout } from './layout.ts';
import { buildChunkSteps, type ChunkBuild } from './buildChunk.ts';
import { Breakables } from './breakables.ts';
import type { CityMaterials } from './materials.ts';
import type { TextureBundle } from '../render/textures.ts';
import { REFLECT_LAYER } from '../render/reflection.ts';
import { buildHeightfield, terrainY } from './terrain.ts';

interface Loaded {
  key: string;
  group: THREE.Group;
  colliders: number[];
  tris: number;
  cx: number;
  cz: number;
  /** Meshes the tile hides past a distance (street-level detail). */
  detail: { mesh: THREE.Mesh; minDist: number; maxDist: number }[];
  casters: THREE.Mesh[];
  /** Meshes drawn again into the wet-road mirror. */
  mirrors: THREE.Mesh[];
  shadowed: boolean;
  mirrored: boolean;
}

const CACHE_LIMIT = 64;
/**
 * Distance culling, measured to the tile's edge. The shadow frustum only covers
 * ±60 m and the mirror only shows what stands near the road it reflects, but
 * every tile inside the camera's bounding sphere used to be submitted to both.
 * Submitting nothing is much cheaper than culling it on the GPU.
 */
const SHADOW_REACH = 85;
const MIRROR_REACH = 175;

/**
 * Collider footprint per street-furniture type, in metres, matching the
 * dimensions used in `props.ts`. Only props a car can meaningfully hit are
 * listed: cones, cables, pipes and neon rings are left out because a car should
 * pass over or through them rather than stop dead on an invisible box.
 *
 * `r` is a cylinder radius (poles, bins); otherwise the box is `w x h x d`
 * centred at `y`. Without these the car drove straight through bollards,
 * planters, bus shelters, vending machines and barriers.
 */
const PROP_COLLIDERS: Record<string, { r?: number; w?: number; h: number; d?: number; y: number }> = {
  streetlight: { r: 0.14, h: 7.6, y: 0 },
  traffic_light: { r: 0.12, h: 5.9, y: 0 },
  bollard: { r: 0.10, h: 0.86, y: 0 },
  planter: { w: 1.5, h: 0.72, d: 1.0, y: 0 },
  tree: { r: 0.20, h: 2.4, y: 0 },
  vending: { w: 1.05, h: 1.96, d: 0.8, y: 0 },
  bin: { r: 0.33, h: 0.93, y: 0 },
  hydrant: { r: 0.16, h: 0.7, y: 0 },
  barrier: { w: 2.2, h: 0.8, d: 0.34, y: 0 },
  sign_small: { r: 0.07, h: 2.6, y: 0 },
  bench: { w: 1.7, h: 0.9, d: 0.5, y: 0 },
  scooter: { w: 0.4, h: 1.0, d: 1.3, y: 0 },
  crate: { w: 0.9, h: 0.75, d: 0.9, y: 0 },
  bus_stop: { w: 4.6, h: 2.62, d: 1.5, y: 0 },
  food_stall: { w: 2.0, h: 1.7, d: 1.15, y: 0 },
  phone_booth: { w: 0.62, h: 2.35, d: 0.62, y: 0 },
  parking_meter: { r: 0.09, h: 1.55, y: 0 },
};
const SCAN_MS = 120;
/** Milliseconds of chunk building allowed per frame. */
const BUDGET_MS = 3.0;

export class CityStreamer {
  private loaded = new Map<string, Loaded>();
  private cache = new Map<string, { group: THREE.Group; tris: number; breakables: import('./layout.ts').PropSpec[] }>();
  private queue: string[] = [];
  private wanted = new Set<string>();
  private ground: RAPIER.Collider | null = null;
  /** Destructible props, owned here because they live and die with the chunk. */
  breakables!: Breakables;
  private visibleRadius = 2;
  private loadedCount = 0;

  /** The tile currently being generated, and its coroutine. */
  private active: { key: string; gen: Generator<void, ChunkBuild, void> } | null = null;

  private lastScan = -1e9;
  private lastCx = 1e9;
  private lastCz = 1e9;
  private priming = false;

  constructor(
    private layout: CityLayout,
    private scene: THREE.Scene,
    private RAPIER_NS: typeof RAPIER,
    private world: RAPIER.World,
    private mats: CityMaterials,
    private tex: TextureBundle,
  ) {
    // The ground is a heightfield sampled from the same function that drapes the
    // road mesh, so the car climbs the grades it can see.
    this.breakables = new Breakables(this.scene, this.RAPIER_NS, this.world);
    const hf = buildHeightfield();
    const span = hf.extent * 2;
    this.ground = world.createCollider(
      this.RAPIER_NS.ColliderDesc.heightfield(
        hf.nrows, hf.ncols, hf.heights, { x: span, y: 1, z: span },
      )
        .setFriction(1.0)
        .setRestitution(0.02),
    );
  }

  get drawTriangles(): number {
    let t = 0;
    for (const l of this.loaded.values()) t += l.tris;
    return t;
  }

  get loadedChunks(): number { return this.loaded.size; }

  update(pos: THREE.Vector3): void {
    const cx = Math.floor(pos.x / CHUNK);
    const cz = Math.floor(pos.z / CHUNK);
    const now = this.priming ? 1e12 : performance.now();

    if (cx !== this.lastCx || cz !== this.lastCz || now - this.lastScan >= SCAN_MS) {
      this.lastScan = now;
      this.lastCx = cx;
      this.lastCz = cz;
      this.rescan(pos, cx, cz);
    }

    this.pump(this.priming ? Infinity : BUDGET_MS);
    this.updateLod(pos);
  }

  /** Distance from a point to a tile's footprint; 0 inside it. */
  private tileDistance(l: Loaded, x: number, z: number): number {
    const dx = Math.max(0, Math.abs(x - (l.cx + 0.5) * CHUNK) - CHUNK / 2);
    const dz = Math.max(0, Math.abs(z - (l.cz + 0.5) * CHUNK) - CHUNK / 2);
    return Math.hypot(dx, dz);
  }

  /** Per-tile distance culling for the shadow pass, the mirror and fine detail. */
  private updateLod(pos: THREE.Vector3): void {
    for (const l of this.loaded.values()) {
      const d = this.tileDistance(l, pos.x, pos.z);
      const shadows = d <= SHADOW_REACH;
      if (shadows !== l.shadowed) {
        l.shadowed = shadows;
        for (const m of l.casters) m.castShadow = shadows;
      }
      const mirror = d <= MIRROR_REACH;
      if (mirror !== l.mirrored) {
        l.mirrored = mirror;
        for (const m of l.mirrors) {
          if (mirror) m.layers.enable(REFLECT_LAYER);
          else m.layers.disable(REFLECT_LAYER);
        }
      }
      for (const e of l.detail) e.mesh.visible = d > e.minDist && (e.maxDist === 0 || d <= e.maxDist);
    }
  }

  /** Recompute the wanted set, unload what is out of range, refill the queue. */
  private rescan(pos: THREE.Vector3, cx: number, cz: number): void {
    this.wanted.clear();
    const r = this.visibleRadius;
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        // Round the corners: a circle reads better than a square pop-in.
        if (dx * dx + dz * dz > (r + 0.35) * (r + 0.35)) continue;
        const key = chunkKey(cx + dx, cz + dz);
        if (this.layout.chunks.has(key)) this.wanted.add(key);
      }
    }

    for (const key of Array.from(this.loaded.keys())) {
      if (!this.wanted.has(key)) this.unload(key);
    }
    // A tile that is no longer wanted must not keep generating.
    if (this.active && !this.wanted.has(this.active.key)) this.active = null;

    const pending: { key: string; d: number }[] = [];
    for (const key of this.wanted) {
      if (this.loaded.has(key) || key === this.active?.key) continue;
      const c = this.layout.chunks.get(key)!;
      const dx = (c.cx + 0.5) * CHUNK - pos.x;
      const dz = (c.cz + 0.5) * CHUNK - pos.z;
      pending.push({ key, d: dx * dx + dz * dz });
    }
    pending.sort((a, b) => a.d - b.d);
    this.queue = pending.map((p) => p.key);
  }

  /** Advance the active build within `budgetMs`, then attach it if complete. */
  private pump(budgetMs: number): void {
    const deadline = budgetMs === Infinity ? Infinity : performance.now() + budgetMs;
    let guard = 0;
    while (guard++ < 4096) {
      if (!this.active) {
        const key = this.queue.shift();
        if (!key) return;
        if (this.loaded.has(key)) continue;
        const chunk = this.layout.chunks.get(key);
        if (!chunk) continue;
        // Cached tile: attach immediately, no rebuild.
        const hit = this.cache.get(key);
        if (hit) {
          this.attach(key, hit.group, hit.tris, hit.breakables);
          continue;
        }
        this.active = { key, gen: buildChunkSteps(this.layout, chunk, this.mats, this.tex) };
      }

      const step = this.active.gen.next();
      if (step.done) {
        const key = this.active.key;
        const built = step.value;
        this.active = null;
        this.cache.set(key, { group: built.group, tris: built.triangles, breakables: built.breakables });
        this.evict();
        if (this.wanted.has(key)) this.attach(key, built.group, built.triangles, built.breakables);
        continue;
      }
      if (performance.now() >= deadline) return;
    }
  }

  private attach(key: string, group: THREE.Group, tris: number, breakables: import('./layout.ts').PropSpec[] = []): void {
    if (this.loaded.has(key)) return;
    const chunk = this.layout.chunks.get(key);
    if (!chunk) return;
    this.scene.add(group);
    const colliders: number[] = [];
    for (const b of chunk.buildings) {
      // Colliders sit on the same terrain height as the mesh they stand in for.
      const cd = this.RAPIER_NS.ColliderDesc.cuboid(b.w / 2, b.h / 2, b.d / 2)
        .setTranslation(b.x, b.baseY + b.h / 2, b.z)
        .setFriction(0.55)
        .setRestitution(0.12)
        .setDensity(1e-4);
      colliders.push(this.world.createCollider(cd).handle);
    }
    // Hand-built structures (the enterable towers). These had no physics at all
    // before: the spire, the arch and the bridge were all fly-through scenery.
    for (const st of chunk.structures) {
      const cd = this.RAPIER_NS.ColliderDesc.cuboid(st.sx / 2, st.sy / 2, st.sz / 2)
        .setTranslation(st.cx, st.cy, st.cz)
        .setFriction(0.62)
        .setRestitution(0.1)
        .setDensity(1e-4);
      colliders.push(this.world.createCollider(cd).handle);
    }

    // Street furniture. Static cuboids/cylinders, so a bollard or a bus shelter
    // actually stops the car instead of being scenery you drive through.
    for (const p of chunk.props) {
      const spec = PROP_COLLIDERS[p.type];
      if (!spec) continue;
      const sc = p.scale ?? 1;
      // Props are authored from local ground level and the chunk mesh lifts them
      // to the terrain height under the prop (see buildChunk's `py`). `p.y` is
      // always 0, so using it here put every prop collider at sea level — under
      // the road on the hill, floating above it in the dock basin.
      const y = terrainY(p.x, p.z) + spec.y + (spec.h * sc) / 2;
      const cd = spec.r !== undefined
        ? this.RAPIER_NS.ColliderDesc.cylinder((spec.h * sc) / 2, spec.r * sc)
        : this.RAPIER_NS.ColliderDesc.cuboid((spec.w! * sc) / 2, (spec.h * sc) / 2, (spec.d! * sc) / 2);
      cd.setTranslation(p.x, y, p.z)
        .setRotation({ x: 0, y: Math.sin(p.rot / 2), z: 0, w: Math.cos(p.rot / 2) })
        .setFriction(0.5)
        .setRestitution(0.2)
        .setDensity(1e-4);
      colliders.push(this.world.createCollider(cd).handle);
    }
    this.breakables.attach(key, breakables);
    // Catalogue what the distance pass has to switch off. A cached tile comes
    // back with its flags wherever the last pass left them, so reset first.
    const detail: Loaded['detail'] = [];
    const casters: THREE.Mesh[] = [];
    const mirrors: THREE.Mesh[] = [];
    group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const lod = m.userData.lod as { min: number; max: number } | undefined;
      if (lod) detail.push({ mesh: m, minDist: lod.min, maxDist: lod.max });
      if (m.castShadow) casters.push(m);
      if (m.layers.isEnabled(REFLECT_LAYER)) mirrors.push(m);
    });
    for (const m of casters) m.castShadow = true;
    for (const m of mirrors) m.layers.enable(REFLECT_LAYER);
    this.loaded.set(key, {
      key, group, colliders, tris, cx: chunk.cx, cz: chunk.cz,
      detail, casters, mirrors, shadowed: true, mirrored: true,
    });
    this.loadedCount++;
  }

  private evict(): void {
    if (this.cache.size <= CACHE_LIMIT) return;
    for (const [k, v] of this.cache) {
      if (this.loaded.has(k) || k === this.active?.key) continue;
      v.group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) m.geometry.dispose();
      });
      this.cache.delete(k);
      break;
    }
  }

  private unload(key: string): void {
    const l = this.loaded.get(key);
    if (!l) return;
    this.scene.remove(l.group);
    this.breakables.detach(key);
    for (const h of l.colliders) {
      const c = this.world.getCollider(h);
      if (c) this.world.removeCollider(c, true);
    }
    this.loaded.delete(key);
  }

  /**
   * Synchronously build the ring around a spawn point before the first frame.
   * Bypasses the frame budget — boot is allowed to take the hit, a frame is not.
   */
  prime(pos: THREE.Vector3, count = 40): void {
    this.priming = true;
    this.lastCx = 1e9;
    this.lastCz = 1e9;
    this.queue.length = 0;
    this.active = null;
    for (let i = 0; i < count; i++) this.update(pos);
    this.priming = false;
    // Hand the clock back to real time, otherwise the cadence gate stays shut.
    this.lastScan = performance.now();
  }

  preload(pos: THREE.Vector3): void { this.prime(pos, 9); }

  dispose(): void {
    for (const key of Array.from(this.loaded.keys())) this.unload(key);
    for (const v of this.cache.values()) {
      v.group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) m.geometry.dispose();
      });
    }
    this.cache.clear();
    this.active = null;
    if (this.ground) {
      this.world.removeCollider(this.ground, true);
      this.ground = null;
    }
  }
}
