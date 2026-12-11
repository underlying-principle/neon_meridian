/**
 * Close-up capture of the player car and the crowd.
 *
 * The multi-view harness frames whole streets, which is useless for judging a
 * car's surfacing: at 7 m the whole model is 120 px tall. This one parks the car
 * at a fixed spot, reads its actual world pose from `__probe`, and puts the
 * freecam on an orbit around it at 3.2-4.5 m so bodywork, wheels, lamps and the
 * paint response fill the frame.
 *
 * Usage: node tools/carshots.mjs <url> <outDir> [w] [h]
 */
import puppeteer from 'puppeteer-core';
import { mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const url = args[0] ?? 'http://127.0.0.1:8099/';
const outDir = args[1] ?? 'shots/car';
const width = Number(args[2] ?? 1280);
const height = Number(args[3] ?? 720);
const only = (args[4] ?? '').split(',').filter(Boolean);

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].find((p) => existsSync(p)) ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

/** [name, yawDeg (0 = behind the car), distance, camHeight, lookHeight] */
const ORBITS = [
  ['rear34', 42, 4.4, 1.5, 0.72],
  ['side', 92, 4.2, 1.15, 0.66],
  ['front34', 148, 4.6, 1.45, 0.7],
  ['wheel', 66, 2.35, 0.62, 0.42],
  ['top34', 30, 3.6, 2.6, 0.8],
  // Gameplay framing: the chase camera's actual distance and height.
  ['chase', 0, 7.3, 2.05, 1.1],
];

mkdirSync(resolve(outDir, 'x.png').replace(/x\.png$/, ''), { recursive: true });

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: [
    '--headless=new', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    '--use-gl=angle', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--hide-scrollbars', '--mute-audio', `--window-size=${width},${height}`,
    '--force-device-scale-factor=1',
  ],
  defaultViewport: { width, height, deviceScaleFactor: 1 },
  protocolTimeout: 900000,
});

const page = await browser.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`PAGEERROR ${e.message}`));

await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 300000, polling: 250 });

const settle = (frames) => new Promise((r) => {
  let n = 0;
  const t = () => { if (++n > frames) return r(1); requestAnimationFrame(t); };
  t();
});

await page.evaluate(() => {
  window.__play('free');
  window.__hud?.(false);
  return new Promise((r) => {
    let n = 0;
    const t = () => { if (++n > 24) return r(1); requestAnimationFrame(t); };
    t();
  });
});

// Park on the long avenue, well clear of junctions so the background is street.
const PARK = { x: 0, z: 150 };
const results = [];
for (const [name, yawDeg, dist, camH, lookH] of ORBITS) {
  if (only.length && !only.includes(name)) continue;
  await page.evaluate((park, yawDeg2, dist2, camH2, lookH2) => {
    window.__teleport(park.x, park.z, 0);
    const p = window.__probe();
    const a = (yawDeg2 * Math.PI) / 180;
    // Car forward is -Z (yaw 0). Orbit around the body centre.
    const cx = p.body.x + Math.sin(a) * dist2;
    const cz = p.body.z + Math.cos(a) * dist2;
    window.__freecam(cx, p.body.y - 0.7 + camH2, cz, p.body.x, p.body.y - 0.7 + lookH2, p.body.z);
    return new Promise((r) => {
      let n = 0;
      const t = () => { if (++n > 16) return r(1); requestAnimationFrame(t); };
      t();
    });
  }, PARK, yawDeg, dist, camH, lookH);
  await page.screenshot({ path: resolve(outDir, `${name}.png`) });
  const diag = await page.evaluate(() => window.__diag());
  results.push({ name, draws: diag.draws, tris: diag.tris });
}

// Subject close-ups: pick the nearest instance of a named instanced mesh and put
// the camera 2.4 m from it. Framing a crowd by hand is guesswork — the figures
// recycle around the player, so the only reliable way is to ask the scene where
// the nearest one actually is.
for (const [name, meshName, dist, camH, lookH] of [
  ['person', 'crowd', 2.6, 1.35, 0.95],
  ['person2', 'crowd', 4.2, 1.5, 0.9],
  ['traffic', 'traffic_sedan', 6.5, 1.6, 0.8],
]) {
  if (only.length && !only.includes(name)) continue;
  const ok = await page.evaluate((mn, d2, ch, lh) => {
    const m = window.__scene.getObjectByName(mn);
    if (!m) return false;
    const a = m.instanceMatrix.array;
    const p = window.__probe();
    let best = -1, bd = 1e9;
    for (let i = 0; i < m.count; i++) {
      const px = a[i * 16 + 12], pz = a[i * 16 + 14];
      const dd = (px - p.body.x) ** 2 + (pz - p.body.z) ** 2;
      if (dd < bd) { bd = dd; best = i; }
    }
    if (best < 0) return false;
    const x = a[best * 16 + 12], y = a[best * 16 + 13], z = a[best * 16 + 14];
    window.__freecam(x + d2 * 0.72, y + ch, z + d2 * 0.70, x, y + lh, z);
    return new Promise((r) => {
      let n = 0;
      const t = () => { if (++n > 16) return r(true); requestAnimationFrame(t); };
      t();
    });
  }, meshName, dist, camH, lookH);
  if (!ok) { results.push({ name, skipped: true }); continue; }
  await page.screenshot({ path: resolve(outDir, `${name}.png`) });
  results.push({ name });
}

// Crowd close-up: stand on the pavement and look along it.
for (const [name, yawDeg, dist, camH, lookH, lookAhead] of [
  ['crowd', 0, 7, 1.5, 1.2, 14],
  ['crowd2', 180, 6, 1.6, 1.15, -12],
]) {
  if (only.length && !only.includes(name)) continue;
  await page.evaluate((yawDeg2, dist2, camH2, lookH2, ahead) => {
    const p = window.__probe();
    const a = (yawDeg2 * Math.PI) / 180;
    const cx = p.body.x + Math.sin(a) * dist2;
    const cz = p.body.z + Math.cos(a) * dist2;
    // Face across the street toward the footway.
    window.__freecam(cx, p.body.y - 0.7 + camH2, cz, cx + 9, p.body.y - 0.7 + lookH2, cz + ahead);
    return new Promise((r) => {
      let n = 0;
      const t = () => { if (++n > 40) return r(1); requestAnimationFrame(t); };
      t();
    });
  }, yawDeg, dist, camH, lookH, lookAhead);
  await page.screenshot({ path: resolve(outDir, `${name}.png`) });
  results.push({ name });
}

await browser.close();
console.log(JSON.stringify({ results, errors: errors.slice(0, 20) }, null, 2));
if (errors.length) process.exit(1);
