/**
 * Writes the car definitions out as plain data for the Blender builder
 * (tools/blender/build_cars.py), so the modelled bodies and the physics
 * agree on every dimension: wheelbase, track, wheel size, the body profile.
 *
 * Usage: node tools/blender/export-cars.mjs
 */
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const scratch = resolve(here, '.cars.cjs');

await build({
  entryPoints: [resolve(root, 'src/vehicle/carDefs.ts')],
  bundle: true, format: 'cjs', platform: 'node', outfile: scratch, logLevel: 'error',
});
const mod = await import(pathToFileURL(scratch).href);
rmSync(scratch, { force: true });
const defs = mod.CAR_DEFS ?? mod.default?.CAR_DEFS;
if (!Array.isArray(defs)) throw new Error('CAR_DEFS not found in carDefs.ts');

const cars = defs.map((d) => ({
  id: d.id,
  name: d.name,
  class: d.class,
  shape: {
    // [z, halfWidth, floorY, topY, topHalfWidth, glassTop]
    body: d.shape.body.map((s) => [
      +s.z.toFixed(4), +s.w.toFixed(4), +s.y0.toFixed(4), +s.y1.toFixed(4),
      +(s.wt ?? s.w * 0.78).toFixed(4), +(s.glassTop ?? 0),
    ]),
    wheelR: d.shape.wheelR,
    wheelW: d.shape.wheelW,
    wheelbase: d.shape.wheelbase,
    track: d.shape.track,
    spoiler: d.shape.spoiler,
    aero: d.shape.aero,
    roofType: d.shape.roofType,
  },
}));
mkdirSync(here, { recursive: true });
writeFileSync(resolve(here, 'cars.json'), JSON.stringify(cars));
console.log(`wrote tools/blender/cars.json (${cars.length} cars: ${cars.map((c) => c.id).join(', ')})`);
