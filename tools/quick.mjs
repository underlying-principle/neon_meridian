/**
 * Fast multi-view capture for iteration.
 *
 * One browser, one boot, then a handful of viewpoints at a modest resolution so a
 * software rasteriser can turn them around quickly.
 *
 * Usage: node tools/quick.mjs <url> <outDir> [w] [h]
 */
import puppeteer from 'puppeteer-core';
import { mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const url = args[0] ?? 'http://127.0.0.1:8099/?autostart=1';
const outDir = args[1] ?? 'shots/quick';
const width = Number(args[2] ?? 960);
const height = Number(args[3] ?? 540);

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].find((p) => existsSync(p)) ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

mkdirSync(resolve(outDir), { recursive: true });

const VIEWS = [
  ['oldtown',  [-352, 8, 96], [-430, 11, 40], null],
  ['street',   [4, 6.5, 300], [0, 9, 190], null],
];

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
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 240000 });
await new Promise((r) => setTimeout(r, 2500));

for (const [name, p, t, carPos] of VIEWS) {
  await page.evaluate((p, t, carPos) => {
    const w = window;
    if (carPos === 'car') {
      // Camera rides with the car: offset in car space, looking at the body.
      w.__orbit?.(p[0], p[1], p[2], 0.78);
      return;
    }
    if (Array.isArray(carPos)) {
      w.__teleport?.(carPos[0], carPos[2], 0);
      w.__nofreecam?.();
      return;
    }
    if (p) w.__freecam?.(p[0], p[1], p[2], t[0], t[1], t[2]);
  }, p, t, carPos);
  await new Promise((r) => setTimeout(r, 2200));
  const file = resolve(outDir, `${name}.png`);
  await page.screenshot({ path: file });
  console.log(`  ${name} -> ${file}`);
}

const stats = await page.evaluate(() => (window.__stats ? window.__stats() : null));
console.log(JSON.stringify({ errors, stats }, null, 2));
await browser.close();
