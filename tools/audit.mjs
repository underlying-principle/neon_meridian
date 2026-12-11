/**
 * Runtime audit for the collision pass.
 *
 * Three claims to check against the live build, not against the source:
 *   1. traffic stays within sight of the player,
 *   2. street furniture has colliders,
 *   3. driving into a pedestrian turns them into a ragdoll.
 *
 * Usage: node tools/audit.mjs <url>
 */
import puppeteer from 'puppeteer-core';
import { existsSync } from 'node:fs';

const url = process.argv[2] ?? 'http://127.0.0.1:8099/';
const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].find((p) => existsSync(p)) ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: [
    '--headless=new', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    '--use-gl=angle', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--hide-scrollbars', '--mute-audio', '--window-size=640,360',
  ],
  defaultViewport: { width: 640, height: 360 },
  protocolTimeout: 900000,
});
const page = await browser.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`PAGEERROR ${e.message}`));
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 300000, polling: 250 });

const frames = (n) => page.evaluate((k) => new Promise((r) => {
  let i = 0;
  const t = () => { if (++i > k) return r(1); requestAnimationFrame(t); };
  t();
}), n);

const stats = () => page.evaluate(() => {
  const p = window.__probe();
  const out = { player: p.body, colliders: p.colliders, bodies: p.bodies };
  const near = (name, radius) => {
    const m = window.__scene.getObjectByName(name);
    if (!m) return null;
    const a = m.instanceMatrix.array;
    let n = 0;
    for (let i = 0; i < m.count; i++) {
      const x = a[i * 16 + 12], z = a[i * 16 + 14];
      if (Math.hypot(x - p.body.x, z - p.body.z) < radius) n++;
    }
    return n;
  };
  out.traffic = (near('traffic_sedan', 120) ?? 0) + (near('traffic_hatch', 120) ?? 0)
    + (near('traffic_van', 120) ?? 0) + (near('traffic_truck', 120) ?? 0);
  const crowd = window.__scene.getObjectByName('crowd');
  const hits = crowd.geometry.getAttribute('aHit');
  let down = 0;
  for (let i = 0; i < hits.count; i++) if (hits.getX(i) > 0.5) down++;
  out.pedsDown = down;
  out.crowdCount = crowd.count;
  return out;
});

await page.evaluate(() => {
  window.__play('free');
  return new Promise((r) => { let n = 0; const t = () => { if (++n > 20) return r(1); requestAnimationFrame(t); }; t(); });
});
console.log('t0      ', JSON.stringify(await stats()));

// --- 1. drive and re-check traffic density -------------------------------
await page.evaluate(() => {
  window.__teleport(0, 260, 0);
  window.__drive(1, 0, 0, 0);
});
await frames(90);
await page.evaluate(() => { window.__drive(0, 0, 0, 0); });
await frames(10);
console.log('driven  ', JSON.stringify(await stats()));

// --- 2. aim at the nearest pedestrian and run them over ------------------
const setup = await page.evaluate(() => {
  const crowd = window.__scene.getObjectByName('crowd');
  const a = crowd.instanceMatrix.array;
  const p = window.__probe();
  let best = -1, bd = 1e9;
  for (let i = 0; i < crowd.count; i++) {
    const x = a[i * 16 + 12], z = a[i * 16 + 14];
    if (!Number.isFinite(x)) continue;
    const d = Math.hypot(x - p.body.x, z - p.body.z);
    if (d < bd && d > 6) { bd = d; best = i; }
  }
  if (best < 0) return null;
  const x = a[best * 16 + 12], z = a[best * 16 + 14];
  // Park 9 m up +z of the target with yaw 0, so forward (-z) points at them.
  window.__teleport(x, z + 9, 0);
  window.__boost(11);
  window.__drive(1, 0, 0, 0);
  return { target: [+x.toFixed(1), +z.toFixed(1)], dist: +bd.toFixed(1) };
});
console.log('target  ', JSON.stringify(setup));
await frames(70);
await page.evaluate(() => { window.__drive(0, 0, 0, 0); });
await frames(30);
console.log('afterhit', JSON.stringify(await stats()));

// --- 3. a screenshot of whatever is happening ----------------------------
await page.evaluate(() => {
  const p = window.__probe();
  window.__freecam(p.body.x + 7, p.body.y + 3.2, p.body.z + 9, p.body.x, p.body.y + 0.4, p.body.z - 2);
});
await frames(12);
await page.screenshot({ path: 'shots/audit-hit.png' });

console.log('errors  ', JSON.stringify(errors.slice(0, 5)));
await browser.close();
