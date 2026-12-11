/**
 * Capture a pedestrian being run over, framed close.
 *
 * Usage: node tools/hitshot.mjs <url> <out.png>
 */
import puppeteer from 'puppeteer-core';
import { existsSync } from 'node:fs';

const url = process.argv[2] ?? 'http://127.0.0.1:8099/';
const out = process.argv[3] ?? 'shots/hit.png';
const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].find((p) => existsSync(p)) ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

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
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 300000, polling: 250 });
const frames = (n) => page.evaluate((k) => new Promise((r) => {
  let i = 0; const t = () => { if (++i > k) return r(1); requestAnimationFrame(t); }; t();
}), n);

await page.evaluate(() => { window.__play('free'); window.__hud?.(false); });
await frames(20);

// Find a dense knot of pedestrians and line the car up on them.
const setup = await page.evaluate(() => {
  const crowd = window.__scene.getObjectByName('crowd');
  const a = crowd.instanceMatrix.array;
  const p = window.__probe();
  // Score each pedestrian by how many neighbours are within 3 m.
  let best = -1, bestScore = -1, bx = 0, bz = 0;
  for (let i = 0; i < crowd.count; i++) {
    const x = a[i * 16 + 12], z = a[i * 16 + 14];
    if (!Number.isFinite(x)) continue;
    if (Math.hypot(x - p.body.x, z - p.body.z) > 90) continue;
    let s = 0;
    for (let j = 0; j < crowd.count; j++) {
      const xx = a[j * 16 + 12], zz = a[j * 16 + 14];
      if (Math.hypot(xx - x, zz - z) < 3.2) s++;
    }
    if (s > bestScore) { bestScore = s; best = i; bx = x; bz = z; }
  }
  if (best < 0) return null;
  // Yaw 0 means forward is -Z, so parking at bz + 1.9 puts the knot just inside
  // the front of the chassis box. The hit then does not depend on how far a
  // single (very slow, software-rendered) frame happens to travel.
  window.__teleport(bx, bz + 1.9, 0);
  window.__boost(14);
  window.__drive(1, 0, 0, 0);
  return { score: bestScore, at: [+bx.toFixed(1), +bz.toFixed(1)] };
});
console.log('setup', JSON.stringify(setup));
await frames(6);
await page.evaluate(() => { window.__drive(0, 0, 0, 0); });

// Park the camera beside the pile-up.
await page.evaluate(() => {
  const p = window.__probe();
  window.__freecam(p.body.x + 5.5, p.body.y + 1.9, p.body.z + 6.5,
    p.body.x, p.body.y - 0.6, p.body.z - 1.5);
});
await frames(14);
await page.screenshot({ path: out });
const info = await page.evaluate(() => {
  const crowd = window.__scene.getObjectByName('crowd');
  const h = crowd.geometry.getAttribute('aHit');
  let down = 0;
  for (let i = 0; i < h.count; i++) if (h.getX(i) > 0.5) down++;
  return { down, bodies: window.__probe().bodies };
});
console.log('info', JSON.stringify(info), 'errors', JSON.stringify(errors.slice(0, 3)));
await browser.close();
