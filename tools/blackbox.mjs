/**
 * Attribute a stray black rectangle to the batch that draws it.
 * Reads the WebGL back buffer (preserveDrawingBuffer is on) so it never depends
 * on a screenshot round-trip, and hides one named batch at a time.
 *
 * Usage: node tools/blackbox.mjs <url> [x] [y] [w] [h]
 */
import puppeteer from 'puppeteer-core';
import { existsSync } from 'node:fs';

const url = process.argv[2] ?? 'http://127.0.0.1:5173/';
const RX = Number(process.argv[3] ?? 640);
const RY = Number(process.argv[4] ?? 280);
const RW = Number(process.argv[5] ?? 140);
const RH = Number(process.argv[6] ?? 140);

const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe'].find((p) => existsSync(p));

const b = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--headless=new', '--enable-gpu', '--use-angle=d3d11', '--use-gl=angle',
    '--no-sandbox', '--mute-audio', '--window-size=1280,720'],
  defaultViewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
  protocolTimeout: 600000,
});
const p = await b.newPage();
await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
await p.waitForFunction('window.__ready===true', { timeout: 420000, polling: 250 });

await p.evaluate(() => {
  window.__sample = (x, y, w, h) => {
    const c = document.getElementById('game-canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    const buf = new Uint8Array(w * h * 4);
    const yFlip = c.height - (y + h);
    gl.readPixels(x, yFlip, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    let min = 255, dark = 0;
    for (let i = 0; i < buf.length; i += 4) {
      const l = buf[i] * 0.3 + buf[i + 1] * 0.55 + buf[i + 2] * 0.15;
      if (l < min) min = l;
      if (l < 6) dark++;
    }
    return { min: Math.round(min), darkPct: +(100 * dark / (w * h)).toFixed(1) };
  };
});

await p.evaluate(() => window.__play('free'));
await new Promise((r) => setTimeout(r, 2000));
await p.keyboard.down('KeyW');
await new Promise((r) => setTimeout(r, 2600));
for (let i = 0; i < 3; i++) { await p.keyboard.press('KeyB'); await new Promise((r) => setTimeout(r, 150)); }
await new Promise((r) => setTimeout(r, 1200));

const read = async () => {
  await p.evaluate(() => new Promise((r) => {
    let n = 0; const t = () => { if (++n > 3) return r(1); requestAnimationFrame(t); }; t();
  }));
  return p.evaluate((x, y, w, h) => window.__sample(x, y, w, h), RX, RY, RW, RH);
};

const base = await read();
const names = await p.evaluate(() => {
  const s = new Set();
  window.__scene.traverse((o) => { if (o.isMesh && o.name) s.add(o.name); });
  return [...s].sort();
});

const rows = [];
for (const n of names) {
  await p.evaluate((name) => {
    window.__scene.traverse((o) => { if (o.isMesh && o.name === name) o.visible = false; });
  }, n);
  const s = await read();
  rows.push({ name: n, ...s });
  await p.evaluate((name) => {
    window.__scene.traverse((o) => { if (o.isMesh && o.name === name) o.visible = true; });
  }, n);
}
await b.close();

rows.sort((a, b2) => b2.darkPct - a.darkPct);
console.log(JSON.stringify({ base, rows }, null, 1));
