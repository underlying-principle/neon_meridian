/**
 * Drift capture: provokes a slide with the QA input override, then frames the
 * road from above so the tyre marks are visible.
 *
 * Usage: node tools/drift.mjs <url> <outDir>
 */
import puppeteer from 'puppeteer-core';
import { mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:8099/';
const outDir = process.argv[3] ?? 'shots/drift';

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
const errors = [];
page.on('pageerror', (e) => errors.push(`PAGEERROR ${e.message}`));
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 300000, polling: 250 });

const hold = (ms) => page.evaluate((d) => new Promise((r) => setTimeout(r, d)), ms);

await page.evaluate(() => {
  window.__play('free');
  window.__teleport(0, 300, 0);
});
await hold(1200);

// SwiftShader runs the fixed-step loop at a few frames a second, so wall-clock
// throttle barely moves the car. Set the velocity directly and keep topping it up
// while the handbrake does the sliding.
for (let i = 0; i < 3; i++) {
  await page.evaluate(() => { window.__boost(19); window.__drive(0.6, 0.95, 1, 0); });
  await hold(3500);
}
for (let i = 0; i < 3; i++) {
  await page.evaluate(() => { window.__boost(17); window.__drive(0.6, -0.95, 1, 0); });
  await hold(3500);
}
await page.evaluate(() => window.__drive(0, 0, 0, 0));
await hold(800);

const probe = await page.evaluate(() => window.__probe());
console.log('car', JSON.stringify(probe.body), 'vel', JSON.stringify(probe.vel));

// Frame the marks from above, behind the car.
const { x, z } = probe.body;
await page.evaluate((cx, cz) => {
  window.__freecam(cx + 14, 26, cz + 26, cx, 0, cz - 6);
  return new Promise((r) => {
    let n = 0;
    const tick = () => { if (++n > 10) return r(1); requestAnimationFrame(tick); };
    tick();
  });
}, x, z);
await page.screenshot({ path: resolve(outDir, 'drift-above.png') });

// Low chase angle, where the marks read most strongly.
await page.evaluate((cx, cz) => {
  window.__freecam(cx + 2, 3.2, cz + 16, cx, 0.6, cz - 10);
  return new Promise((r) => {
    let n = 0;
    const tick = () => { if (++n > 10) return r(1); requestAnimationFrame(tick); };
    tick();
  });
}, x, z);
await page.screenshot({ path: resolve(outDir, 'drift-low.png') });

console.log(JSON.stringify({ errors }));
await browser.close();
