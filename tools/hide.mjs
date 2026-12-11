/**
 * Targeted batch-hiding probe. Hides one named batch at a time from a fixed
 * viewpoint so a stray panel can be attributed to the batch that draws it.
 *
 * Usage: node tools/hide.mjs <url> <outDir> <camX,camY,camZ> <tgtX,tgtY,tgtZ>
 */
import puppeteer from 'puppeteer-core';
import { mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:8099/';
const outDir = process.argv[3] ?? 'shots/hide';
const cam = (process.argv[4] ?? '0,24,-260').split(',').map(Number);
const tgt = (process.argv[5] ?? '0,0,-520').split(',').map(Number);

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
    '--window-size=1280,720', '--force-device-scale-factor=1',
  ],
  defaultViewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
  protocolTimeout: 900000,
});

const page = await browser.newPage();
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 300000, polling: 250 });

await page.evaluate((c, t) => {
  window.__play('free');
  window.__teleport(c[0], c[2], 0);
  window.__freecam(c[0], c[1], c[2], t[0], t[1], t[2]);
  return new Promise((r) => {
    let n = 0;
    const tick = () => { if (++n > 40) return r(1); requestAnimationFrame(tick); };
    tick();
  });
}, cam, tgt);

await page.screenshot({ path: resolve(outDir, '00-all.png') });

const names = await page.evaluate(() => {
  const set = new Set();
  window.__scene.traverse((o) => { if (o.isMesh && o.name) set.add(o.name); });
  return [...set].sort();
});

for (const name of names) {
  await page.evaluate((n) => {
    window.__scene.traverse((o) => { if (o.isMesh && o.name === n) o.visible = false; });
    return new Promise((r) => {
      let k = 0;
      const tick = () => { if (++k > 4) return r(1); requestAnimationFrame(tick); };
      tick();
    });
  }, name);
  await page.screenshot({ path: resolve(outDir, `-${name}.png`) });
  await page.evaluate((n) => {
    window.__scene.traverse((o) => { if (o.isMesh && o.name === n) o.visible = true; });
  }, name);
}

console.log(JSON.stringify(names));
await browser.close();
