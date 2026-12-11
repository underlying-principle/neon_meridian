/**
 * Multi-view capture. Boots the game once, then drives `__freecam` /
 * `__teleport` through a list of viewpoints and writes one PNG per view.
 *
 * Usage: node tools/shots.mjs <url> <outDir> [w] [h]
 */
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { existsSync } from 'node:fs';

const args = process.argv.slice(2);
const url = args[0] ?? 'http://127.0.0.1:8099/';
const outDir = args[1] ?? 'shots/views';
const width = Number(args[2] ?? 1280);
const height = Number(args[3] ?? 720);

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].find((p) => existsSync(p)) ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const VIEWS = [
  // name, camera xyz, target xyz
  ['skyline', [60, 92, 380], [0, 45, -40]],
  ['core-high', [-260, 110, 300], [0, 60, -60]],
  ['street-ave', [4, 7, 300], [0, 10, 120]],
  ['street-close', [16, 6, 176], [-2, 12, 150]],
  ['oldtown', [-352, 8, 96], [-430, 11, 40]],
  ['docks', [220, 16, -430], [140, 20, -560]],
  ['downhill', [0, 24, -260], [0, 0, -520]],
  ['drift', [0, 11, -172], [0, 0, -200]],
  ['uphill', [0, 12, -420], [0, 18, -560]],
];

mkdirSync(dirname(resolve(outDir, 'x.png')), { recursive: true });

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

await page.evaluate(() => {
  window.__play('free');
  return new Promise((r) => {
    let n = 0;
    const t = () => { if (++n > 20) return r(1); requestAnimationFrame(t); };
    t();
  });
});

const results = [];
for (const [name, cam, target] of VIEWS) {
  // Chunks stream around the car, not the camera, so park the car under the
  // viewpoint before framing the shot. Otherwise distant views render an empty
  // world and look like a bug.
  await page.evaluate((c, t) => {
    const cx = Math.max(-700, Math.min(700, c[0]));
    const cz = Math.max(-700, Math.min(700, c[2]));
    window.__teleport(cx, cz, 0);
    window.__freecam(c[0], c[1], c[2], t[0], t[1], t[2]);
    return new Promise((r) => {
      let n = 0;
      const tick = () => { if (++n > 30) return r(1); requestAnimationFrame(tick); };
      tick();
    });
  }, cam, target);
  const out = resolve(outDir, `${name}.png`);
  await page.screenshot({ path: out });
  const diag = await page.evaluate(() => window.__diag());
  results.push({ name, out, draws: diag.draws, tris: diag.tris, y: diag.y });
}

await browser.close();
console.log(JSON.stringify({ results, errors: errors.slice(0, 20) }, null, 2));
if (errors.length) process.exit(1);
