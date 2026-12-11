/**
 * Screencast flicker probe — captures the COMPOSITED output (what the screen
 * actually shows) via CDP Page.startScreencast, so it never reads the WebGL
 * back buffer and does not perturb rendering the way readback does.
 *
 * Usage:
 *   node tools/screencast.mjs <url> [seconds] [--headless] [--edge] [--play]
 *        [--w=1280] [--h=720] [--outDir=<dir>]
 *
 * Prints a JSON summary: frames captured, dark/black frames, their timestamps,
 * plus rAF timing stats and the game diag.
 */
import puppeteer from 'puppeteer-core';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const url = args.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5173/';
const seconds = Number(args.find((a) => /^\d+$/.test(a)) ?? 15);
const headless = args.includes('--headless');
const useEdge = args.includes('--edge');
const play = args.includes('--play');
const flag = (k, d) => { const f = args.find((a) => a.startsWith(`--${k}=`)); return f ? f.slice(k.length + 3) : d; };
const width = Number(flag('w', 1280));
const height = Number(flag('h', 720));
const outDir = flag('outDir', process.env.NM_OUT ?? '/tmp/nm');

const CANDIDATES = useEdge
  ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe']
  : ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'];
const BROWSER = CANDIDATES.find((p) => existsSync(p));

const browser = await puppeteer.launch({
  executablePath: BROWSER,
  headless: headless,
  args: [
    ...(headless
      ? ['--headless=new', '--enable-gpu', '--use-angle=d3d11', '--use-gl=angle']
      : ['--enable-gpu', '--use-angle=d3d11', '--use-gl=angle']),
    '--no-sandbox', '--disable-dev-shm-usage', '--mute-audio',
    `--window-size=${width},${height}`, `--force-device-scale-factor=1`,
    '--disable-features=CalculateNativeWinOcclusion',
  ],
  defaultViewport: { width, height, deviceScaleFactor: 1 },
  protocolTimeout: 600000,
});

const page = await browser.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`PAGEERROR ${e.message}`));

// rAF timing + GL alloc counters only — NO canvas readback.
await page.evaluateOnNewDocument(() => {
  const F = { gaps: [], allocs: 0, draws: 0, last: 0, started: 0 };
  window.__rt = F;
  const origRAF = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => origRAF((t) => {
    if (F.last) F.gaps.push(t - F.last);
    if (F.gaps.length > 6000) F.gaps.splice(0, 2000);
    F.last = t;
    if (!F.started) F.started = t;
    cb(t);
  });
  const wrap = (gl) => {
    const ALLOC = ['texImage2D', 'texStorage2D', 'renderbufferStorage', 'renderbufferStorageMultisample', 'bufferData'];
    for (const name of ALLOC) {
      const orig = gl[name].bind(gl);
      gl[name] = function (...a) { F.allocs++; return orig(...a); };
    }
    const od = gl.drawElements.bind(gl), oa = gl.drawArrays.bind(gl);
    gl.drawElements = function (...a) { F.draws++; return od(...a); };
    gl.drawArrays = function (...a) { F.draws++; return oa(...a); };
    return gl;
  };
  const origGet = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const ctx = origGet.call(this, type, ...rest);
    if ((type === 'webgl2' || type === 'webgl') && ctx && !ctx.__wrapped) {
      try { Object.defineProperty(ctx, '__wrapped', { value: true }); } catch { /* noop */ }
      return wrap(ctx);
    }
    return ctx;
  };
});

await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
try {
  await page.waitForFunction('window.__ready === true', { timeout: 300000, polling: 250 });
} catch { /* report what we have */ }

if (play) await page.evaluate(() => window.__play?.('free'));

// ---- screencast capture ------------------------------------------------
mkdirSync(outDir, { recursive: true });
const cdp = await page.createCDPSession();
const frames = [];
let firstTs = 0;
cdp.on('Page.screencastFrame', (ev) => {
  if (!firstTs) firstTs = Date.now();
  frames.push({ ts: Date.now() - firstTs, data: ev.data, w: ev.metadata.deviceWidth, h: ev.metadata.deviceHeight });
  cdp.send('Page.screencastFrameAck', { sessionId: ev.sessionId }).catch(() => {});
});
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 50, everyNthFrame: 1 });

await new Promise((r) => setTimeout(r, seconds * 1000));
await cdp.send('Page.stopScreencast').catch(() => {});

const rt = await page.evaluate(() => {
  const F = window.__rt;
  const diag = typeof window.__diag === 'function' ? window.__diag() : null;
  const gaps = F.gaps.slice().sort((a, b) => a - b);
  const pct = (p) => (gaps.length ? +gaps[Math.min(gaps.length - 1, Math.floor(p * gaps.length))].toFixed(1) : 0);
  return {
    gaps: { n: gaps.length, p50: pct(0.5), p90: pct(0.9), p99: pct(0.99), max: gaps.length ? +gaps[gaps.length - 1].toFixed(1) : 0 },
    over30ms: gaps.filter((g) => g > 30).length,
    allocs: F.allocs, draws: F.draws, diag,
  };
});

// Analyse luminance of each captured frame.
const { createRequire } = await import('node:module');
const require2 = createRequire(import.meta.url);
let PNG = null;
try { PNG = require2('pngjs'); } catch { /* jpeg only below */ }

// jpeg decode: use Chrome itself — save jpegs and let the report use approx via size heuristics?
// Simpler: keep the jpegs, decode with puppeteer's image handling is not available; use a tiny
// luminance estimator from the JPEG bytes is unreliable, so write files and decode with Edge.
// Pragmatic route: store frames, then compute stats by re-capturing as PNG (quality=100 is jpeg).
// Instead: re-run analysis in-page is impossible for composited frames, so decode via pngjs if
// screencast format png; here we used jpeg → convert by asking the page? Keep it simple:
// write jpegs; then use the browser (already closed) — so do luminance via a second tiny headless page.
writeFileSync(`${outDir}/meta.json`, JSON.stringify({ frames: frames.length, firstTs, seconds, url, headless, useEdge }, null, 1));
for (let i = 0; i < frames.length; i++) {
  writeFileSync(`${outDir}/cast-${String(i).padStart(4, '0')}.jpg`, Buffer.from(frames[i].data, 'base64'));
}
await browser.close();

console.log(JSON.stringify({
  url, browser: BROWSER, headless, screencastFrames: frames.length, seconds,
  spanS: frames.length > 1 ? +((frames[frames.length - 1].ts - frames[0].ts) / 1000).toFixed(1) : 0,
  castSavedTo: outDir,
  rafTiming: rt.gaps, over30msFrames: rt.over30ms,
  glAllocsTotal: rt.allocs, glDrawsTotal: rt.draws,
  diag: rt.diag, errors: errors.slice(0, 10),
  note: 'luminance analysis of cast-*.jpg runs separately (tools/caststats.mjs)',
}, null, 1));
