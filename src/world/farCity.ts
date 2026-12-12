/**
 * Far city.
 *
 * The streamer builds full-detail tiles within a radius of the car and nothing
 * beyond. From the air — the car flies, and the towers have lifts — that left a
 * hard wall at the edge of the streamed disc, with dark empty ground behind it.
 *
 * This fills the rest of the map with the same buildings as plain textured
 * boxes: ten triangles per tier, merged into one mesh per facade family, and
 * rebuilt only when the car crosses into another tile. They sit far enough out
 * that the fog does most of the work.
 */
import * as THREE from 'three';
import { CHUNK, chunkKey, type CityLayout, type BuildingSpec } from './layout.ts';
import { MeshBuilder, C } from './builder.ts';
import type { CityMaterials } from './materials.ts';

const WHITE = new THREE.Color(1, 1, 1);
/** Metres per facade texture tile, horizontally: six bays of 3.4 m. */
const TILE = 20.4;

/** Four windowed walls and a dark roof, with UVs that keep storeys storey-sized. */
function tier(b: MeshBuilder, roof: MeshBuilder, spec: BuildingSpec, t: BuildingSpec['tiers'][number]): void {
  const shrink = t.shrink * Math.min(spec.w, spec.d);
  const hw = Math.max(3.5, spec.w - shrink * 2) / 2, hd = Math.max(3.5, spec.d - shrink * 2) / 2;
  const x0 = spec.x - hw, x1 = spec.x + hw, z0 = spec.z - hd, z1 = spec.z + hd;
  const y0 = spec.baseY + t.y, y1 = y0 + t.h;
  const u0 = 0, u1 = (hw * 2) / TILE, s0 = 0, s1 = (hd * 2) / TILE;
  const v0 = y0 / TILE, v1 = y1 / TILE;
  const N = (x: number, z: number) => new THREE.Vector3(x, 0, z);
  const P = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  b.quad(P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1),
    [u0, v0], [u1, v0], [u1, v1], [u0, v1], WHITE, N(0, 1));
  b.quad(P(x1, y0, z0), P(x0, y0, z0), P(x0, y1, z0), P(x1, y1, z0),
    [u0, v0], [u1, v0], [u1, v1], [u0, v1], WHITE, N(0, -1));
  b.quad(P(x1, y0, z1), P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1),
    [s0, v0], [s1, v0], [s1, v1], [s0, v1], WHITE, N(1, 0));
  b.quad(P(x0, y0, z0), P(x0, y0, z1), P(x0, y1, z1), P(x0, y1, z0),
    [s0, v0], [s1, v0], [s1, v1], [s0, v1], WHITE, N(-1, 0));
  if (t === spec.tiers[spec.tiers.length - 1]) {
    roof.quad(P(x0, y1, z1), P(x1, y1, z1), P(x1, y1, z0), P(x0, y1, z0),
      [0, 0], [1, 0], [1, 1], [0, 1], C.concreteDark, new THREE.Vector3(0, 1, 0));
  }
}

export class FarCity {
  private group = new THREE.Group();
  private key = '';
  private tris = 0;

  constructor(
    scene: THREE.Scene,
    private layout: CityLayout,
    private mats: CityMaterials,
    /** Radius of fully streamed tiles; anything this close is left to the streamer. */
    private streamed: number,
    /** Radius out to which the boxes are drawn. */
    private reach: number,
  ) {
    this.group.name = 'far-city';
    scene.add(this.group);
  }

  get triangles(): number { return this.tris; }

  update(x: number, z: number): void {
    const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
    const key = chunkKey(cx, cz);
    if (key === this.key) return;
    this.key = key;
    this.clear();

    const walls = new Map<string, MeshBuilder>();
    const roofs = new MeshBuilder();
    const r = this.reach, s = this.streamed;
    // Same rounded disc the streamer loads, so the two never overlap.
    for (let j = cz - r; j <= cz + r; j++) {
      for (let i = cx - r; i <= cx + r; i++) {
        const dx = i - cx, dz = j - cz;
        if (dx * dx + dz * dz <= (s + 0.35) * (s + 0.35)) continue;
        const chunk = this.layout.chunks.get(chunkKey(i, j));
        if (!chunk) continue;
        for (const b of chunk.buildings) {
          let wb = walls.get(b.facade);
          if (!wb) {
            wb = new MeshBuilder();
            walls.set(b.facade, wb);
          }
          for (const t of b.tiers) tier(wb, roofs, b, t);
        }
      }
    }

    const add = (b: MeshBuilder, mat: THREE.Material, name: string) => {
      if (b.empty) return;
      const geo = b.build();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.tris += geo.index ? geo.index.count / 3 : 0;
      this.group.add(mesh);
    };
    for (const [facade, wb] of walls) {
      add(wb, this.mats.facades[facade as keyof typeof this.mats.facades], `far_${facade}`);
    }
    add(roofs, this.mats.body, 'far_roofs');
  }

  private clear(): void {
    for (const child of [...this.group.children]) {
      (child as THREE.Mesh).geometry.dispose();
      this.group.remove(child);
    }
    this.tris = 0;
  }

  dispose(): void {
    this.clear();
    this.group.removeFromParent();
  }
}
