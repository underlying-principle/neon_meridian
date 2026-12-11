/**
 * Visibility bisect. Hides scene objects one at a time from a fixed viewpoint and
 * writes a PNG per toggle, so a mystery silhouette can be attributed to a mesh.
 *
 * Usage: node tools/bisect.mjs <url> <outDir> [camX,camY,camZ] [tgtX,tgtY,tgtZ]
 */
import puppeteer from 'puppeteer-core';
import { mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:8099/';
const outDir = process.argv[3] ?? 'shots/bisect';
const cam = (process.argv[4] ?? '4,7,300').split(',').map(Number);
const tgt = (process.argv[5] ?? '0,10,120').split(',').map(Number);

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].find((p) => existsSync(p));

mkdirSync(resolve(outDir, 'x'), { recursive: true });

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: [
    '--headless=new', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    '--use-gl=angle', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--window-size=960,540', '--force-device-scale-factor=1',
  ],
  defaultViewport: { width: 960, height: 540, deviceScaleFactor: 1 },
  protocolTimeout: 900000,
});

const page = await browser.newPage();
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 300000, polling: 250 });

const names = await page.evaluate(() => {
  const list = [];
  window.__scene.traverse((o) => { if (o.isMesh && o.name) list.push(o.name); });
  return [...new Set(list)];
});

const settle = () => page.evaluate(() => new Promise((r) => {
  let n = 0;
  const t = () => { if (++n > 6) return r(1); requestAnimationFrame(t); };
  t();
}));

await page.evaluate((c, t) => {
  window.__play('free');
  window.__freecam(c[0], c[1], c[2], t[0], t[1], t[2]);
}, cam, tgt);
await settle();
await page.screenshot({ path: resolve(outDir, '00-all.png') });

for (const name of names) {
  await page.evaluate((n) => {
    const o = window.__scene.getObjectByName(n);
    if (o) o.visible = false;
  }, name);
  await settle();
  await page.screenshot({ path: resolve(outDir, `-${name}.png`) });
  await page.evaluate((n) => {
    const o = window.__scene.getObjectByName(n);
    if (o) o.visible = true;
  }, name);
}

console.log(JSON.stringify({ names }, null, 2));
await browser.close();
