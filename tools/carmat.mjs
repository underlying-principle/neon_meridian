/**
 * Live material diagnostic for the player car.
 *
 * The bonnet kept rendering as a pale plate no matter what the paint settings
 * were, and re-building + re-capturing to test one hypothesis at a time costs
 * minutes per guess. This boots once, frames the car, then mutates the paint
 * material in place and screenshots each variant — so the cause is identified by
 * comparison in a single run.
 *
 * Usage: node tools/carmat.mjs <url> <outDir>
 */
import puppeteer from 'puppeteer-core';
import { mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:8099/';
const outDir = process.argv[3] ?? 'shots/carmat';
const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].find((p) => existsSync(p)) ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

mkdirSync(outDir, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: [
    '--headless=new', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    '--use-gl=angle', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--hide-scrollbars', '--mute-audio', '--window-size=1024,576',
    '--force-device-scale-factor=1',
  ],
  defaultViewport: { width: 1024, height: 576, deviceScaleFactor: 1 },
  protocolTimeout: 900000,
});

const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 300000, polling: 250 });

await page.evaluate(() => {
  window.__play('free');
  return new Promise((r) => { let n = 0; const t = () => { if (++n > 24) return r(1); requestAnimationFrame(t); }; t(); });
});

// Park and frame the front three-quarter, then find the paint material.
await page.evaluate(() => {
  window.__teleport(0, 150, 0);
  const p = window.__probe();
  const a = (148 * Math.PI) / 180;
  window.__freecam(p.body.x + Math.sin(a) * 4.6, p.body.y - 0.7 + 1.45, p.body.z + Math.cos(a) * 4.6,
    p.body.x, p.body.y - 0.7 + 0.7, p.body.z);
  const car = window.__scene.getObjectByName('car_kestrel');
  const bodyMesh = car.getObjectByName('carPaint');
  window.__paint = bodyMesh ? bodyMesh.material : null;
  return window.__paint ? 'ok' : 'missing';
});

const shot = async (name) => {
  await page.evaluate(() => new Promise((r) => { let n = 0; const t = () => { if (++n > 10) return r(1); requestAnimationFrame(t); }; t(); }));
  await page.screenshot({ path: resolve(outDir, `${name}.png`) });
};

await shot('0-baseline');

const variants = [
  ['1-noenv', 'p.envMapIntensity = 0; p.needsUpdate = true;'],
  ['2-noclear', 'p.clearcoat = 0; p.needsUpdate = true;'],
  ['3-matte', 'p.roughness = 0.85; p.metalness = 0.0; p.needsUpdate = true;'],
  ['4-nofill', 'window.__scene.traverse(o => { if (o.isPointLight && o.distance > 10 && o.distance < 20) o.intensity = 0; });'],
  ['5-nohemi', 'window.__scene.traverse(o => { if (o.isHemisphereLight) o.intensity = 0.4; });'],
];

for (const [name, code] of variants) {
  const ok = await page.evaluate((c) => {
    const p = window.__paint;
    if (!p) return false;
    // eslint-disable-next-line no-new-func
    new Function('p', c)(p);
    return true;
  }, code);
  if (!ok) break;
  await shot(name);
}

const info = await page.evaluate(() => {
  const p = window.__paint;
  const lights = [];
  window.__scene.traverse((o) => {
    if (o.isLight) lights.push(`${o.type} i=${o.intensity} c=#${o.color.getHexString()} d=${o.distance ?? ''}`);
  });
  return {
    paint: p ? { color: p.color.getHexString(), metalness: p.metalness, roughness: p.roughness, env: p.envMapIntensity, cc: p.clearcoat } : null,
    lights,
  };
});

await browser.close();
console.log(JSON.stringify({ info, errors }, null, 2));
