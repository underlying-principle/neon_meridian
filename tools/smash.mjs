/**
 * Destructible props: drive at a barrier and count what breaks.
 * Usage: node tools/smash.mjs <url> [out.png]
 */
import puppeteer from 'puppeteer-core';
import { existsSync } from 'node:fs';

const url = process.argv[2] ?? 'http://127.0.0.1:8099/';
const out = process.argv[3] ?? 'shots/smash.png';
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find((p) => existsSync(p));
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--headless=new', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    '--use-gl=angle', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--hide-scrollbars', '--mute-audio', '--window-size=1280,720'],
  defaultViewport: { width: 1280, height: 720 }, protocolTimeout: 900000,
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 300000, polling: 250 });
const advance = (s) => page.evaluate((x) => window.__advance(x), s);

await page.evaluate(() => { window.__play('free'); window.__hud?.(false); });
await advance(0.4);

const count = () => page.evaluate(() => ({
  ...window.__breakables(),
  colliders: window.__probe().colliders,
}));
console.log('before', JSON.stringify(await count()));

const setup = await page.evaluate(() => {
  const p = window.__probe();
  const props = window.__layout.props.filter((q) => ['cone', 'barrier', 'crate', 'bin'].includes(q.type));
  let best = null, bd = 1e9;
  for (const q of props) {
    const d = Math.hypot(q.x - p.body.x, q.z - p.body.z);
    if (d < bd) { bd = d; best = q; }
  }
  if (!best) return null;
  const dx = best.x - p.body.x, dz = best.z - p.body.z;
  const len = Math.hypot(dx, dz) || 1;
  const yaw = Math.atan2(-dx / len, -dz / len);
  window.__place(best.x - (dx / len) * 26, p.body.y + 0.9, best.z - (dz / len) * 26, yaw);
  window.__boost(16);
  window.__drive(1, 0, 0, 0);
  return { type: best.type, x: +best.x.toFixed(1), z: +best.z.toFixed(1), dist: +bd.toFixed(1) };
});
console.log('target', JSON.stringify(setup));

await advance(4);
await page.evaluate(() => window.__drive(0, 0, 0, 0));
await advance(0.4);
console.log('after ', JSON.stringify(await count()));
await page.evaluate(() => {
  const p = window.__probe();
  window.__freecam(p.body.x + 6, p.body.y + 3, p.body.z + 9, p.body.x, p.body.y, p.body.z - 3);
});
await page.evaluate(() => new Promise((r) => { let n = 0; const t = () => { if (++n > 5) return r(1); requestAnimationFrame(t); }; t(); }));
await page.screenshot({ path: out });
console.log('errors', JSON.stringify(errors.slice(0, 3)));
await browser.close();
