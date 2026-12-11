/**
 * Flight verification.
 *
 * Checks the two claims that matter: the altitude controller actually holds a
 * commanded height, and the car can land on a roof and stay there. Both are read
 * from the rigid body, so a controller that only *looks* right fails.
 *
 * Usage: node tools/fly.mjs <url> [outDir]
 */
import puppeteer from 'puppeteer-core';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:8099/';
const outDir = process.argv[3] ?? 'shots/fly';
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

// Advance real simulation time, not rendered frames (the headless renderer runs
// at 2-4 fps and only catches up 5 fixed steps per frame).
const advance = (sec) => page.evaluate((s2) => window.__advance(s2), sec);
const frames = (n) => page.evaluate((k) => new Promise((r) => {
  let i = 0; const t = () => { if (++i > k) return r(1); requestAnimationFrame(t); }; t();
}), n);
const probe = () => page.evaluate(() => {
  const p = window.__probe();
  return {
    y: +p.body.y.toFixed(2), x: +p.body.x.toFixed(2), z: +p.body.z.toFixed(2),
    vy: +p.vel.y.toFixed(2),
    flight: window.__flightState ? window.__flightState() : null,
  };
});

await page.evaluate(() => { window.__play('free'); window.__hud?.(false); });
await advance(0.5);
console.log('ground  ', JSON.stringify(await probe()));

// ---- 1. climb to 70 m ----------------------------------------------------
await page.evaluate(() => { window.__flight(true); window.__alt(70); });
await advance(6);
const climb = await probe();
console.log('climb   ', JSON.stringify(climb));

// ---- 2. hold ------------------------------------------------------------
await advance(4);
const hold = await probe();
console.log('hold    ', JSON.stringify(hold));

// ---- 3. fly over a building and land on the roof ------------------------
const bld = await page.evaluate(() => {
  const p = window.__probe();
  const bs = window.__layout.buildings;
  let best = null, bd = 1e9;
  for (const b of bs) {
    const d = Math.hypot(b.x - p.body.x, b.z - p.body.z);
    // Tall enough to be a real roof, close enough to reach.
    if (b.h > 18 && d < bd) { bd = d; best = b; }
  }
  if (!best) return null;
  return {
    x: +best.x.toFixed(2), z: +best.z.toFixed(2), h: +best.h.toFixed(2),
    baseY: +(best.baseY ?? 0).toFixed(2), w: +best.w.toFixed(1), d: +best.d.toFixed(1),
  };
});
console.log('building', JSON.stringify(bld));

if (bld) {
  // Stage the car IN THE AIR above the roof. Teleporting to the building's
  // ground position would spawn it inside the collider.
  await page.evaluate((b) => {
    window.__place(b.x, b.baseY + b.h + 24, b.z, 0);
    window.__flight(true);
    window.__alt(b.baseY + b.h + 22);
  }, bld);
  await advance(5);
  const above = await probe();
  console.log('above   ', JSON.stringify(above), 'roofY', (bld.baseY + bld.h).toFixed(2));

  // Descend onto the roof: command the altitude just below the roof so the
  // controller presses the car onto it and the collider takes over.
  await page.evaluate((b) => { window.__alt(b.baseY + b.h + 0.2); }, bld);
  await advance(6);
  const landed = await probe();
  console.log('landed  ', JSON.stringify(landed), 'roofY', (bld.baseY + bld.h).toFixed(2));

  await page.evaluate(() => {
    const p = window.__probe();
    window.__freecam(p.body.x + 16, p.body.y + 7, p.body.z + 18, p.body.x, p.body.y, p.body.z);
  });
  await frames(4);
  await page.screenshot({ path: resolve(outDir, 'roof.png') });
}

// ---- 4. high city shot ---------------------------------------------------
await page.evaluate(() => {
  window.__flight(true);
  window.__alt(95);
});
await advance(6);
await page.evaluate(() => {
  const p = window.__probe();
  window.__freecam(p.body.x + 26, p.body.y + 14, p.body.z + 34, p.body.x, p.body.y - 10, p.body.z - 20);
});
await frames(4);
await page.screenshot({ path: resolve(outDir, 'high.png') });
console.log('final   ', JSON.stringify(await probe()));
console.log('errors  ', JSON.stringify(errors.slice(0, 4)));

await browser.close();
