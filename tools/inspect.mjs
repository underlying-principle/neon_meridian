/**
 * Inspect the scene graph: list every mesh with its world bounding radius so an
 * unexpectedly huge object (a bad quad, a runaway scale) is obvious.
 *
 * Usage: node tools/inspect.mjs <url> [minRadius]
 */
import puppeteer from 'puppeteer-core';
import { existsSync } from 'node:fs';

const url = process.argv[2] ?? 'http://127.0.0.1:8099/';
const minRadius = Number(process.argv[3] ?? 120);

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].find((p) => existsSync(p));

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: [
    '--headless=new', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    '--use-gl=angle', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu-sandbox',
    '--window-size=800,450', '--force-device-scale-factor=1',
  ],
  defaultViewport: { width: 800, height: 450, deviceScaleFactor: 1 },
  protocolTimeout: 600000,
});

const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 300000, polling: 250 });

const out = await page.evaluate((minR) => {
  const THREE_BOX = window.__scene;
  const rows = [];
  THREE_BOX.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry;
    if (!g) return;
    if (!g.boundingSphere) g.computeBoundingSphere();
    const bs = g.boundingSphere;
    const sc = o.getWorldScale(new (o.position.constructor)());
    const s = Math.max(sc.x, sc.y, sc.z);
    const r = bs ? bs.radius * s : 0;
    if (r < minR) return;
    rows.push({
      name: o.name || '(unnamed)',
      radius: Math.round(r),
      center: bs ? [Math.round(bs.center.x), Math.round(bs.center.y), Math.round(bs.center.z)] : null,
      verts: g.getAttribute('position')?.count ?? 0,
      material: o.material?.type ?? '?',
      visible: o.visible,
    });
  });
  rows.sort((a, b) => b.radius - a.radius);
  return rows.slice(0, 40);
}, minRadius);

console.log(JSON.stringify({ rows: out, errors }, null, 2));
await browser.close();
