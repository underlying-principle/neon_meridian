/**
 * City terrain.
 *
 * The city is not on a flat plate: there is a long low swell so streets visibly
 * rise and fall, a hill under the Old Town, a basin through the Core, and the
 * ground falls away toward the harbour. Everything that touches the ground —
 * roads, sidewalks, buildings, props, pickups, traffic — samples `terrainY` so the
 * world stays consistent, and the physics ground is a Rapier heightfield built
 * from the same function.
 *
 * The function is deliberately cheap (two sine products plus three gaussians) and
 * C1-continuous, because it is evaluated per geometry vertex at build time and
 * once per heightfield cell.
 */
import * as THREE from 'three';
import { MeshBuilder } from './builder.ts';

/** Half-size of the terrain grid, in metres. Covers the whole city plus margin. */
export const TERRAIN_EXTENT = 840;

/**
 * Heightfield subdivisions across the full extent. 256 cells over 1680 m is a
 * 6.6 m grid; the terrain's shortest feature (the dock-yard ramp) spans 230 m, so
 * the piecewise-linear collider stays within a centimetre of the visual mesh.
 */
export const HF_RES = 256;

function smoothstep(a: number, b: number, t: number): number {
  const u = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return u * u * (3 - 2 * u);
}

/**
 * Ground height at a world position.
 *
 * Amplitudes are kept modest (±2 m over a block) so the street grid still reads as
 * a grid — the point is grade change, not mountains.
 */
export function terrainY(x: number, z: number): number {
  // Long swell: ~1.3 m peak-to-peak over a few hundred metres.
  let y = Math.sin(x * 0.0041 + 1.3) * Math.cos(z * 0.0034 - 0.7) * 1.25;
  // Second, shorter octave so the swell is not a clean sine.
  y += Math.sin(x * 0.0105 - 0.4) * Math.sin(z * 0.0088 + 2.1) * 0.40;

  // Old Town sits on a hill to the west — gives that district a different feel.
  const dOld = Math.hypot(x + 430, z - 60);
  y += 6.5 * Math.exp(-(dOld * dOld) / (2 * 250 * 250));

  // Downtown is a shallow basin.
  const dCore = Math.hypot(x, z * 1.1);
  y -= 2.2 * Math.exp(-(dCore * dCore) / (2 * 210 * 210));

  // Dock Yards step down toward the water at the north edge.
  y -= 8.0 * smoothstep(-290, -520, z);

  // The harbour itself is below the quay.
  y -= 5.0 * smoothstep(-560, -760, z);

  return y;
}

/** Surface normal of the terrain, for aligning ground-hugging decals. */
export function terrainNormal(x: number, z: number, out: { x: number; y: number; z: number }): void {
  const e = 1.2;
  const dx = (terrainY(x + e, z) - terrainY(x - e, z)) / (2 * e);
  const dz = (terrainY(x, z + e) - terrainY(x, z - e)) / (2 * e);
  const inv = 1 / Math.hypot(dx, 1, dz);
  out.x = -dx * inv;
  out.y = inv;
  out.z = -dz * inv;
}

/**
 * Geometry for the base ground layer — the surface that fills block interiors and
 * the world beyond the street grid. It sits a few centimetres below the road mesh
 * so the two never fight, and is coarse because it is only ever seen through the
 * gaps between buildings.
 */
export function buildTerrainMesh(): THREE.BufferGeometry {
  const b = new MeshBuilder();
  const size = TERRAIN_EXTENT * 2;
  b.terrainQuad(0, 0, size, size, -0.06, terrainY, { cell: 10, tileU: 7, tileV: 7 });
  return b.build();
}

/**
 * Build the heightfield sample array for Rapier.
 *
 * Rapier/parry stores the samples as a column-major matrix whose **row** index
 * runs along Z and whose **column** index runs along X, so the sample for column
 * `jx` and row `iz` lives at `jx * (nrows + 1) + iz`. Getting this backwards
 * silently transposes the world (a hill in the west appears in the north), which
 * is why it is spelled out explicitly rather than left to a single nested loop.
 *
 * The collider `scale` is the full XZ extent with `y = 1`, because the heights
 * are already in metres.
 */
export function buildHeightfield(res = HF_RES): {
  nrows: number; ncols: number; heights: Float32Array; extent: number;
} {
  const n = res;
  const size = TERRAIN_EXTENT * 2;
  const stride = n + 1;
  const heights = new Float32Array(stride * stride);
  for (let jx = 0; jx <= n; jx++) {
    const x = -TERRAIN_EXTENT + (jx / n) * size;
    const col = jx * stride;
    for (let iz = 0; iz <= n; iz++) {
      const z = -TERRAIN_EXTENT + (iz / n) * size;
      heights[col + iz] = terrainY(x, z);
    }
  }
  return { nrows: n, ncols: n, heights, extent: TERRAIN_EXTENT };
}
