/**
 * Does street furniture actually stop the car?
 *
 * Creating a collider and creating a collider in the right place are different
 * claims. This drives the car straight at a solid prop and reports the closing
 * distance, so "the car went through it" is measured rather than eyeballed.
 *
 * Usage: node tools/collide.mjs <url>
 */
import puppeteer from 'puppeteer-core';
import { existsSync } from 'node:fs';

const url = process.argv[2] ?? 'http://127.0.0.1:8099/';
const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].find((p) => existsSync(p)) ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--headless=new', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    '--use-gl=angle', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--hide-scrollbars', '--mute-audio', '--window-size=640,360'],
  defaultViewport: { width: 640, height: 360 },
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
await frames(18);

const SOLID = ['planter', 'barrier', 'vending', 'crate', 'bus_stop', 'phone_booth', 'food_stall'];

const run = async (types) => {
  const setup = await page.evaluate((want) => {
    const p = window.__probe();
    const props = window.__layout.props;
    let best = null, bd = 1e9;
    for (const pr of props) {
      if (!want.includes(pr.type)) continue;
      const d = Math.hypot(pr.x - p.body.x, pr.z - p.body.z);
      if (d < bd) { bd = d; best = pr; }
    }
    if (!best) return null;
    // Aim: forward is (-sin yaw, -cos yaw). Place the car 9 m short of the prop.
    const dx = best.x - p.body.x, dz = best.z - p.body.z;
    const len = Math.hypot(dx, dz) || 1;
    const ux = dx / len, uz = dz / len;
    const yaw = Math.atan2(-ux, -uz);
    const sx = best.x - ux * 9, sz = best.z - uz * 9;
    window.__teleport(sx, sz, yaw);
    window.__boost(9);
    window.__drive(1, 0, 0, 0);
    return { type: best.type, x: +best.x.toFixed(2), z: +best.z.toFixed(2), startDist: +bd.toFixed(2) };
  }, types);
  if (!setup) return null;
  await frames(14);
  const after = await page.evaluate(() => {
    window.__drive(0, 0, 0, 0);
    const p = window.__probe();
    return { x: +p.body.x.toFixed(2), z: +p.body.z.toFixed(2), speed: +Math.hypot(p.vel.x, p.vel.z).toFixed(2) };
  });
  await frames(4);
  const dist = Math.hypot(after.x - setup.x, after.z - setup.z);
  return { ...setup, end: after, endDist: +dist.toFixed(2) };
};

const solid = await run(SOLID);
console.log('solid prop', JSON.stringify(solid));
// Control: cones have no collider by design, so the car should pass through one.
const cone = await run(['cone']);
console.log('cone (control)', JSON.stringify(cone));
console.log('errors', JSON.stringify(errors.slice(0, 3)));
await browser.close();
