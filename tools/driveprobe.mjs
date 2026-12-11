/**
 * Driving flicker probe — reproduces the user's workload (1080p window, driving
 * with quality auto or fixed) and counts composited dark frames + canvas
 * drawing-buffer resizes, correlating the two.
 *
 * Usage: node tools/driveprobe.mjs <url> [seconds] [--quality=auto|high|...]
 *        [--headless] [--w=1920] [--h=1080] [--outDir=dir]
 */
import puppeteer from 'puppeteer-core';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const url = args.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5173/';
const seconds = Number(args.find((a) => /^\d+$/.test(a)) ?? 20);
const headless = args.includes('--headless');
const flag = (k, d) => { const f = args.find((a) => a.startsWith(`--${k}=`)); return f ? f.slice(k.length + 3) : d; };
const width = Number(flag('w', 1920));
const height = Number(flag('h', 1080));
const quality = flag('quality', '');
const outDir = flag('outDir', process.env.NM_OUT ?? '/tmp/nm');

const BROWSER = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']
  .find((p) => existsSync(p));

const browser = await puppeteer.launch({
  executablePath: BROWSER,
  headless,
  args: [
    ...(headless ? ['--headless=new'] : []),
    '--enable-gpu', '--use-angle=d3d11', '--use-gl=angle',
    '--no-sandbox', '--disable-dev-shm-usage', '--mute-audio',
    `--window-size=${width},${height}`, '--force-device-scale-factor=1',
    '--disable-features=CalculateNativeWinOcclusion',
    '--autoplay-policy=no-user-gesture-required',
  ],
  defaultViewport: { width, height, deviceScaleFactor: 1 },
  protocolTimeout: 600000,
});

const page = await browser.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`PAGEERROR ${e.message}`));

await page.evaluateOnNewDocument((quality) => {
  const F = { resizes: 0, canvasW: 0, gaps: [], last: 0, gapLog: [], composerSizes: 0 };
  window.__rt = F;
  // Count drawing-buffer resizes (canvas.width writes) per frame.
  let lastW = 0;
  const origRAF = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => origRAF((t) => {
    const c = document.getElementById('game-canvas');
    if (c && c.width !== lastW) { F.resizes++; F.canvasW = c.width; lastW = c.width; }
    const now = performance.now();
    const gap = F.last ? now - F.last : 0;
    if (F.last) F.gaps.push(gap);
    if (gap > 90) F.gapLog.push({ t: Math.round(now), gap: Math.round(gap), w: c ? c.width : 0 });
    if (F.gapLog.length > 400) F.gapLog.splice(0, 100);
    F.last = now;
    cb(t);
  });
  if (quality) {
    const patch = () => {
      if (window.__diag) return true;
      const raw = localStorage.getItem('nm_save_v2');
      const data = raw ? JSON.parse(raw) : {};
      data.quality = quality;
      localStorage.setItem('nm_save_v2', JSON.stringify(data));
      return true;
    };
    Object.defineProperty(document, '__patchQuality', { value: patch });
    patch();
  }
}, quality);

await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 300000, polling: 250 });
if (quality) {
  // Apply through the game's own menu hook so the save + side effects are exact.
  await page.evaluate((q) => window.__setQuality?.(q), quality);
  await new Promise((r) => setTimeout(r, 400));
}
await page.evaluate(() => window.__play?.('free'));
await page.keyboard.down('KeyW'); // drive

mkdirSync(outDir, { recursive: true });
const cdp = await page.createCDPSession();
const frames = [];
let firstTs = 0;
cdp.on('Page.screencastFrame', (ev) => {
  if (!firstTs) firstTs = Date.now();
  frames.push({ ts: Date.now() - firstTs, data: ev.data });
  cdp.send('Page.screencastFrameAck', { sessionId: ev.sessionId }).catch(() => {});
});
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60, everyNthFrame: 1 });

await new Promise((r) => setTimeout(r, seconds * 1000));
await cdp.send('Page.stopScreencast').catch(() => {});
await page.keyboard.up('KeyW');

const rt = await page.evaluate(() => {
  const F = window.__rt;
  const diag = typeof window.__diag === 'function' ? window.__diag() : null;
  const gaps = F.gaps.slice().sort((a, b) => a - b);
  const pct = (p) => (gaps.length ? +gaps[Math.min(gaps.length - 1, Math.floor(p * gaps.length))].toFixed(1) : 0);
  return {
    resizes: F.resizes, lastCanvasW: F.canvasW,
    gaps: { n: gaps.length, p50: pct(0.5), p90: pct(0.9), p99: pct(0.99), max: gaps.length ? +gaps[gaps.length - 1].toFixed(1) : 0 },
    gapLog: F.gapLog.slice(-40),
    diag,
  };
});

writeFileSync(`${outDir}/meta.json`, JSON.stringify({ frames: frames.length, firstTs, seconds, url, headless, quality, castTs: frames.map((f) => f.ts) }, null, 1));
for (let i = 0; i < frames.length; i++) {
  writeFileSync(`${outDir}/cast-${String(i).padStart(4, '0')}.jpg`, Buffer.from(frames[i].data, 'base64'));
}
await browser.close();

  console.log(JSON.stringify({
  url, headless, quality, width, height,
  screencastFrames: frames.length,
  canvasResizesDuringRun: rt.resizes, lastCanvasW: rt.lastCanvasW,
  rafTiming: rt.gaps, gapLog: rt.gapLog, diag: rt.diag, errors: errors.slice(0, 10),
  castSavedTo: outDir,
}, null, 1));
