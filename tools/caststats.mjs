/**
 * Luminance statistics for screencast frames saved by tools/screencast.mjs.
 * Decodes the JPEGs with the system browser (offscreen canvas) — no extra deps.
 *
 * Usage: node tools/caststats.mjs <dir-with-cast-*.jpg>
 */
import puppeteer from 'puppeteer-core';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

const dir = process.argv[2] ?? (process.env.NM_OUT ?? '/tmp/nm');
const BROWSER = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']
  .find((p) => existsSync(p));

const files = readdirSync(dir).filter((f) => f.startsWith('cast-') && f.endsWith('.jpg')).sort();
const browser = await puppeteer.launch({ executablePath: BROWSER, headless: 'new', args: ['--no-sandbox', '--mute-audio'] });
const page = await browser.newPage();

const stats = [];
for (const f of files) {
  const b64 = readFileSync(`${dir}/${f}`).toString('base64');
  const r = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/jpeg;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = 64; c.height = 36;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, 64, 36);
    const d = g.getImageData(0, 0, 64, 36).data;
    let s = 0, mx = 0;
    for (let i = 0; i < d.length; i += 4) {
      const v = d[i] * 0.3 + d[i + 1] * 0.55 + d[i + 2] * 0.15;
      s += v; if (v > mx) mx = v;
    }
    return { mean: s / (d.length / 4), max: mx };
  }, b64);
  stats.push({ f, ...r });
}
await browser.close();

const means = stats.map((s) => s.mean).sort((a, b) => a - b);
const median = means.length ? means[Math.floor(means.length / 2)] : 0;
const dark = stats.filter((s) => s.mean < median * 0.35 || s.max < 8);
const black = stats.filter((s) => s.max < 3);
const spanS = stats.length > 1 ? (Number(stats[stats.length - 1].f.slice(5, 9)) - Number(stats[0].f.slice(5, 9))) : 0;
console.log(JSON.stringify({
  dir, frames: stats.length, medianLum: +median.toFixed(1),
  darkFrames: dark.length, blackFrames: black.length,
  darkList: dark.map((s) => `${s.f}(m=${s.mean.toFixed(1)},x=${s.max.toFixed(0)})`).slice(0, 30),
  darkest: stats.slice().sort((a, b) => a.mean - b.mean).slice(0, 6).map((s) => `${s.f} m=${s.mean.toFixed(1)} x=${s.max.toFixed(1)}`),
}, null, 1));
