/**
 * Geometry regression guards.
 *
 * The traffic cars were once shipped with inverted winding: every side quad faced
 * inward, so back-face culling erased them and what remained read as a black blob
 * near the camera. Nothing in the type system catches that, so it is asserted here
 * against the actual buffers — including a deliberately inverted copy, which must
 * FAIL the same check. Without that control the test could pass on a broken mesh.
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { buildVehicleGeometry, VEHICLES, type TrafficKind } from '../../src/game/trafficMesh.ts';

const KINDS: TrafficKind[] = ['sedan', 'hatch', 'van', 'truck'];

/**
 * Fraction of upper-shell vertex normals that point away from the body
 * centreline, measured in the XY plane. Wheels and sill boxes are excluded by
 * height, and the roof spine by the |x| gate (its radial reference degenerates).
 *
 * Faces whose normal is mostly vertical are skipped: a downward-facing surface
 * above the beltline (the underside of a lamp housing, a bumper return) has a
 * legitimately negative radial dot product, and including it would make this
 * assertion fire on correct geometry.
 */
function outwardRatio(geo: THREE.BufferGeometry): { ratio: number; checked: number } {
  const pos = geo.getAttribute('position');
  const nrm = geo.getAttribute('normal');
  let checked = 0;
  let outward = 0;
  // Only the lofted shell. Detail boxes have inner faces that legitimately point
  // towards the centreline, and the shell is the part whose winding actually
  // broke once and made every traffic car invisible.
  const limit = (geo.userData.shellVerts as number | undefined) ?? pos.count;
  for (let i = 0; i < Math.min(limit, pos.count); i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    if (y < 0.9 || Math.abs(x) < 0.22) continue;
    if (Math.abs(nrm.getY(i)) > 0.65) continue;
    const dy = y - 0.9;
    const len = Math.hypot(x, dy) || 1;
    const d = (nrm.getX(i) * x + nrm.getY(i) * dy) / len;
    checked++;
    if (d > 0) outward++;
  }
  return { ratio: checked ? outward / checked : 0, checked };
}

function inverted(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = geo.clone();
  const idx = g.getIndex()!;
  const arr = idx.array as Uint16Array | Uint32Array;
  for (let t = 0; t < arr.length; t += 3) {
    const tmp = arr[t + 1]!;
    arr[t + 1] = arr[t + 2]!;
    arr[t + 2] = tmp;
  }
  idx.needsUpdate = true;
  g.computeVertexNormals();
  return g;
}

describe('traffic vehicle geometry', () => {
  for (const kind of KINDS) {
    it(`${kind}: shell normals face outward`, () => {
      const { ratio, checked } = outwardRatio(buildVehicleGeometry(kind));
      // 8 is enough: a wholesale inversion flips nearly every one of them.
      expect(checked).toBeGreaterThan(8);
      expect(ratio).toBeGreaterThan(0.9);
    });

    it(`${kind}: an inverted copy is detected`, () => {
      const { ratio } = outwardRatio(inverted(buildVehicleGeometry(kind)));
      // Control: if this ever passes, the check above is worthless.
      expect(ratio).toBeLessThan(0.2);
    });

    it(`${kind}: finite bounds and sane proportions`, () => {
      const g = buildVehicleGeometry(kind);
      g.computeBoundingSphere();
      const bs = g.boundingSphere!;
      expect(Number.isFinite(bs.radius)).toBe(true);
      expect(bs.radius).toBeGreaterThan(0.5);
      expect(bs.radius).toBeLessThan(20);
      const c = VEHICLES[kind].collider;
      expect(c.hz).toBeGreaterThan(c.hx);
      expect(c.hy).toBeGreaterThan(0.5);
    });
  }

  it('every class has a distinct footprint', () => {
    const lens = KINDS.map((k) => VEHICLES[k].collider.hz);
    expect(new Set(lens.map((v) => v.toFixed(2))).size).toBe(KINDS.length);
  });
});
