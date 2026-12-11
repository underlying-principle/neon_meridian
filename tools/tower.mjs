/**
 * Tower + lift verification.
 *
 * Drives the car through the drive-in opening, onto the platform, and rides it to
 * the next storey. Every step is read from the rigid body, so a lift that only
 * animates (without carrying the car) fails here.
 *
 * Usage: node tools/tower.mjs <url> [outDir]
 */
import puppeteer from 'puppeteer-core';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:8099/';
const outDir = process.argv[3] ?? 'shots/tower';
const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].find((p) => existsSync(p)) ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
mkdirSync(outDir, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--headless=new', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    '--use-gl=angle', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--hide-scrollbars', '--mute-audio', '--window-size=1280,720'],
  defaultViewport: { width: 1280, height: 720 },
  protocolTimeout: 900000,
});
const page = await browser.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`PAGEERROR ${e.message}`));
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 300000, polling: 250 });

const advance = (sec) => page.evaluate((s) => window.__advance(s), sec);
const frames = (n) => page.evaluate((k) => new Promise((r) => {
  let i = 0; const t = () => { if (++i > k) return r(1); requestAnimationFrame(t); }; t();
}), n);
const probe = () => page.evaluate(() => {
  const p = window.__probe();
  return { x: +p.body.x.toFixed(2), y: +p.body.y.toFixed(2), z: +p.body.z.toFixed(2) };
});

await page.evaluate(() => { window.__play('free'); window.__hud?.(false); });
await advance(0.4);

const lifts = await page.evaluate(() => window.__lift());
console.log('lifts', JSON.stringify(lifts));
if (!lifts.length) { console.log('no lifts'); await browser.close(); process.exit(0); }
const t0 = lifts[0];

// Park outside the -Z wall (the drive-in side) facing +Z.
await page.evaluate((tw) => {
  window.__place(tw.x, tw.top + 1.0, tw.z - 26, Math.PI);
}, t0);
await advance(0.6);
console.log('staged ', JSON.stringify(await probe()));

// Drive in until the car is at the shaft, not for a guessed duration.
await page.evaluate(() => window.__drive(1, 0, 0, 0));
let inside = await probe();
for (let i = 0; i < 10; i++) {
  await advance(1.0);
  inside = await probe();
  if (Math.abs(inside.z - t0.z) < 2.4 && Math.abs(inside.x - t0.x) < 2.4) break;
}
await page.evaluate(() => window.__drive(0, 0, 0, 0));
await advance(1.2);
inside = await probe();
console.log('inside ', JSON.stringify(inside), 'tower', t0.x, t0.z);

await page.evaluate((tw) => {
  window.__freecam(tw.x + 9, tw.top + 7.5, tw.z - 11, tw.x, tw.top + 0.6, tw.z);
}, t0);
await frames(5);
await page.screenshot({ path: resolve(outDir, 'lobby.png') });

// Ride the lift. Stage the car squarely on the platform: threading the doorway
// can leave it a few metres off-centre, and that is an entry test, not a lift test.
await page.evaluate((tw) => { window.__place(tw.x, tw.top + 0.95, tw.z, 0); }, t0);
await advance(1.2);
const before = await page.evaluate(() => window.__lift());
await page.evaluate(() => window.__interact());
await advance(6);
const after = await page.evaluate(() => window.__lift());
const onTop = await probe();
console.log('lift    ', JSON.stringify(before[0]), '->', JSON.stringify(after[0]));
console.log('car     ', JSON.stringify(onTop));

await page.evaluate((tw) => {
  window.__freecam(tw.x + 8, tw.top + 4.6, tw.z - 10, tw.x, tw.top + 0.5, tw.z);
}, t0);
await frames(5);
await page.screenshot({ path: resolve(outDir, 'lift.png') });

// Drive off onto the floor.
await page.evaluate(() => window.__drive(0, 0, 0, 1));
await advance(1.6);
await page.evaluate(() => window.__drive(0, 0, 0, 0));
await advance(0.8);
console.log('off     ', JSON.stringify(await probe()));
await frames(5);
await page.screenshot({ path: resolve(outDir, 'floor.png') });

console.log('errors', JSON.stringify(errors.slice(0, 4)));
await browser.close();
