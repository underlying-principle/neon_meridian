/**
 * Frame-level flicker probe. Runs the game on the REAL GPU (not SwiftShader),
 * samples the presented canvas every animation frame and records what the GL
 * context was doing in that frame, so a periodic black frame can be tied to its
 * cause (context loss, render-target realloc, resolution change, ...).
 *
 * Usage:
 *   node tools/flicker.mjs <url> [seconds] [--play] [--gpu|--swift] [--w=1280] [--h=720]
 *                           [--dpr=1] [--trace[=N]] [--keys="KeyW"] [--diag]
 *
 * --trace   save the GL state-call trace of the first N black frames (default 3) and of
 *           one good frame to /tmp/nm/trace-*.txt
 */
import puppeteer from 'puppeteer-core';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const url = args.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5173/';
const seconds = Number(args.find((a) => /^\d+$/.test(a)) ?? 12);
const play = args.includes('--play');
const gpu = !args.includes('--swift');
const flag = (k, d) => { const f = args.find((a) => a.startsWith(`--${k}=`)); return f ? f.slice(k.length + 3) : d; };
const width = Number(flag('w', 1280));
const height = Number(flag('h', 720));
const dpr = Number(flag('dpr', 1));
const traceOn = args.includes('--trace');
const traceCount = Number(flag('trace', 3));
const keys = flag('keys', '');
const keyDelay = Number(flag('keydelay', 400));

const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']
  .find((p) => existsSync(p));

const gpuArgs = gpu
  ? ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--use-gl=angle']
  : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--use-gl=angle'];

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: [
    '--headless=new', ...gpuArgs, '--no-sandbox', '--disable-dev-shm-usage',
    '--hide-scrollbars', '--mute-audio', `--window-size=${width},${height}`,
    `--force-device-scale-factor=${dpr}`,
  ],
  defaultViewport: { width, height, deviceScaleFactor: dpr },
  protocolTimeout: 600000,
});

const page = await browser.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`PAGEERROR ${e.message}`));

// Installed before any page script: wraps rAF so each presented frame is sampled
// while the WebGL drawing buffer is still intact, and counts the GL calls that
// reallocate GPU resources.
await page.evaluateOnNewDocument((traceOn, traceCount) => {
  const F = {
    frames: [], events: [], gl: null, allocs: 0, allocKinds: {}, draws: 0,
    ctxLost: 0, started: 0, sample: true, tracing: false, lumLast: 1,
  };
  window.__flick = F;

  const origRAF = window.requestAnimationFrame.bind(window);
  let probe = null;
  function lum() {
    const c = document.getElementById('game-canvas');
    if (!c) return null;
    if (!probe) {
      probe = document.createElement('canvas');
      probe.width = 64; probe.height = 36;
    }
    const g = probe.getContext('2d', { willReadFrequently: true });
    try { g.drawImage(c, 0, 0, 64, 36); } catch { return null; }
    const d = g.getImageData(0, 0, 64, 36).data;
    let s = 0, mx = 0;
    for (let i = 0; i < d.length; i += 4) {
      const v = d[i] * 0.3 + d[i + 1] * 0.55 + d[i + 2] * 0.15;
      s += v; if (v > mx) mx = v;
    }
    F.lumLast = s / (d.length / 4);
    return { mean: s / (d.length / 4), max: mx };
  }

  window.requestAnimationFrame = (cb) => origRAF((t) => {
    const a0 = F.allocs, d0 = F.draws, e0 = F.events.length;
    if (F.trace) { F.trace.length = 0; F.tracing = true; }
    cb(t);
    F.tracing = false;
    const rec = {
      t: Math.round(t - F.started), lum: F.sample ? lum() : null,
      w: document.getElementById('game-canvas')?.width ?? 0,
      h: document.getElementById('game-canvas')?.height ?? 0,
      allocs: F.allocs - a0, draws: F.draws - d0,
      ev: F.events.slice(e0).map((e) => e.k).slice(0, 6),
    };
    if (!F.started) F.started = t;
    F.frames.push(rec);
    if (F.frames.length > 4000) F.frames.splice(0, 1000);
    if (F.trace) {
      if (rec.lum && rec.lum.max === 0) {
        if (F.darkTraces.length < traceCount) F.darkTraces.push(F.trace.slice());
        F.nDarkTraced++;
      } else if (!F.lightTrace && rec.lum && rec.lum.mean > 10) F.lightTrace = F.trace.slice();
    }
  });

  // Wrap the WebGL context so resource (re)allocation is observable.
  const ALLOC = [
    'texImage2D', 'texImage3D', 'texStorage2D', 'texStorage3D', 'compressedTexImage2D',
    'renderbufferStorage', 'renderbufferStorageMultisample',
    'framebufferRenderbuffer', 'framebufferTexture2D', 'bufferData',
    'createTexture', 'createFramebuffer', 'createRenderbuffer', 'createBuffer', 'createProgram',
  ];
  const wrap = (gl) => {
    F.gl = gl;
    const canvas = gl.canvas;
    canvas.addEventListener('webglcontextlost', () => { F.ctxLost++; F.events.push({ k: 'ctxlost', t: performance.now() }); });
    canvas.addEventListener('webglcontextrestored', () => { F.events.push({ k: 'ctxrestored', t: performance.now() }); });
    for (const name of ALLOC) {
      if (typeof gl[name] !== 'function') continue;
      const orig = gl[name].bind(gl);
      gl[name] = function (...a) {
        F.allocs++;
        F.allocKinds[name] = (F.allocKinds[name] ?? 0) + 1;
        if (name === 'texImage2D' || name === 'texStorage2D' || name === 'renderbufferStorage' || name === 'renderbufferStorageMultisample') {
          // record size for texture / renderbuffer storage calls
          let sz = null;
          if (name === 'texImage2D') {
            for (const v of a) { if (v && (v.width || v.videoWidth)) { sz = `${v.width}x${v.height}`; break; } }
            if (!sz && typeof a[3] === 'number' && typeof a[4] === 'number') sz = `${a[3]}x${a[4]}`;
          } else if (name === 'texStorage2D') sz = `${a[3]}x${a[4]}`;
          else sz = `${a[3]}x${a[4]}`;
          F.events.push({ k: `${name}:${sz}`, t: performance.now() });
        }
        return orig(...a);
      };
    }

    // Optional state-call trace (for diffing a black frame against a good one).
    if (traceOn) {
      F.trace = []; F.darkTraces = []; F.nDarkTraced = 0; F.lightTrace = null;
      const ids = new Map(); let nid = 1;
      const id = (o) => { if (o === null || o === undefined) return '-'; let v = ids.get(o); if (!v) { v = nid++; ids.set(o, v); } return v; };
      const T = (s) => { if (F.tracing) F.trace.push(s); };
      const w = (name, fmt) => {
        if (typeof gl[name] !== 'function') return;
        const o = gl[name].bind(gl);
        gl[name] = function (...a) { T(name + fmt(a, id)); return o(...a); };
      };
      const n = (v) => (typeof v === 'number' ? v : '?');
      w('bindFramebuffer', (a, id) => `:${n(a[0])}:${id(a[1])}`);
      w('framebufferTexture2D', (a, id) => `:${n(a[1])}:${id(a[4])}`);
      w('framebufferRenderbuffer', (a, id) => `:${n(a[1])}:${id(a[4])}`);
      w('clear', (a) => `:${n(a[0])}`);
      w('clearColor', (a) => `:${a.map((x) => +(+x).toFixed(2)).join(',')}`);
      w('colorMask', (a) => `:${a.map((x) => (x ? 1 : 0)).join('')}`);
      w('depthMask', (a) => `:${a[0] ? 1 : 0}`);
      w('enable', (a) => `:${a[0]}`);
      w('disable', (a) => `:${a[0]}`);
      w('scissor', (a) => `:${a.join(',')}`);
      w('viewport', (a) => `:${a.join(',')}`);
      w('blendFunc', (a) => `:${a.join(',')}`);
      w('blendFuncSeparate', (a) => `:${a.join(',')}`);
      w('blendEquation', (a) => `:${a.join(',')}`);
      w('blendEquationSeparate', (a) => `:${a.join(',')}`);
      w('useProgram', (a, id) => `:${id(a[0])}`);
      w('cullFace', (a) => `:${a[0]}`);
      w('frontFace', (a) => `:${a[0]}`);
      w('drawBuffers', (a) => `:${[...a[0]].join(',')}`);
      w('readBuffer', (a) => `:${a[0]}`);
      w('blitFramebuffer', (a) => `:${a.join(',')}`);
      w('invalidateFramebuffer', (a) => `:${n(a[0])}:${[...a[1]].join(',')}`);
      w('flush', () => '');
      w('finish', () => '');
      w('depthFunc', (a) => `:${a[0]}`);
      w('renderbufferStorage', (a) => `:${a.slice(1).join(',')}`);
      w('renderbufferStorageMultisample', (a) => `:${a.join(',')}`);
      w('texStorage2D', (a) => `:${a[1]},${a[2]},${a[3]},${a[4]}`);
      w('bindTexture', (a, id) => `:${n(a[0])}:${id(a[1])}`);
      w('bindVertexArray', (a, id) => `:${id(a[0])}`);
      w('bindRenderbuffer', (a, id) => `:${id(a[1])}`);
    }

    const od = gl.drawElements.bind(gl), oa = gl.drawArrays.bind(gl);
    const odi = gl.drawElementsInstanced?.bind(gl), oai = gl.drawArraysInstanced?.bind(gl);
    gl.drawElements = function (...a) { F.draws++; if (F.tracing) F.trace.push('D'); return od(...a); };
    gl.drawArrays = function (...a) { F.draws++; if (F.tracing) F.trace.push('Da'); return oa(...a); };
    if (odi) gl.drawElementsInstanced = function (...a) { F.draws++; if (F.tracing) F.trace.push('Di'); return odi(...a); };
    if (oai) gl.drawArraysInstanced = function (...a) { F.draws++; if (F.tracing) F.trace.push('Dai'); return oai(...a); };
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
  window.addEventListener('resize', () => F.events.push({ k: 'resize', t: performance.now() }));
}, traceOn, traceCount);

const t0 = Date.now();
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
try {
  await page.waitForFunction('window.__ready === true', { timeout: 300000, polling: 200 });
} catch { /* report what we have */ }
const bootMs = Date.now() - t0;

const info = await page.evaluate(() => {
  const gl = window.__flick?.gl;
  let renderer = 'n/a';
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  } catch { /* noop */ }
  return { renderer, dpr: window.devicePixelRatio, inner: [window.innerWidth, window.innerHeight] };
});

if (keys) {
  await new Promise((r) => setTimeout(r, keyDelay));
  for (const k of keys.split(',')) await page.keyboard.press(k.trim());
}
if (play) {
  await page.evaluate(() => { window.__play?.('free'); });
}
// Let it run, then collect.
await new Promise((r) => setTimeout(r, seconds * 1000));

const data = await page.evaluate(() => {
  const F = window.__flick;
  const diag = typeof window.__diag === 'function' ? window.__diag() : null;
  return {
    frames: F.frames.slice(-2400), events: F.events.slice(-80), nEvents: F.events.length,
    allocKinds: F.allocKinds, ctxLost: F.ctxLost, diag,
    darkTraces: F.darkTraces ?? null, lightTrace: F.lightTrace ?? null, nDarkTraced: F.nDarkTraced ?? 0,
  };
});

await browser.close();
if (data.darkTraces) {
  mkdirSync('C:/Users/MARKPR~1/AppData/Local/Temp/nm', { recursive: true });
  writeFileSync('C:/Users/MARKPR~1/AppData/Local/Temp/nm/trace-light.txt', (data.lightTrace || []).join(' '));
  data.darkTraces.forEach((t, i) => writeFileSync(`/tmp/nm/trace-dark${i}.txt`, t.join(' ')));
}

const fr = data.frames.filter((f) => f.lum);
const means = fr.map((f) => f.lum.mean).sort((a, b) => a - b);
const median = means.length ? means[Math.floor(means.length / 2)] : 0;
const dark = fr.filter((f) => f.lum.mean < median * 0.35 || f.lum.max < 8);
const span = fr.length ? (fr[fr.length - 1].t - fr[0].t) / 1000 : 0;
const sizes = [...new Set(fr.map((f) => `${f.w}x${f.h}`))];
// Longest run of consecutive frames that were NOT dark — the "stutter" the eye sees.
const fts = fr.map((f) => f.t);
const gaps = [];
for (let i = 1; i < fts.length; i++) gaps.push(fts[i] - fts[i - 1]);
gaps.sort((a, b) => a - b);
const pct = (p) => (gaps.length ? +gaps[Math.min(gaps.length - 1, Math.floor(p * gaps.length))].toFixed(1) : 0);
console.log(JSON.stringify({
  url, gpu, bootMs, info, frames: fr.length, seconds: +span.toFixed(1),
  fps: span > 0 ? +(fr.length / span).toFixed(1) : 0,
  frameGapMs: { p50: pct(0.5), p95: pct(0.95), p99: pct(0.99), max: gaps.length ? +gaps[gaps.length - 1].toFixed(1) : 0 },
  over25ms: gaps.filter((g) => g > 25).length,
  medianLum: +median.toFixed(1),
  darkFrames: dark.length,
  darkEverySec: span > 0 && dark.length ? +(span / dark.length).toFixed(2) : null,
  darkTimestampsMs: dark.slice(0, 40).map((f) => f.t),
  darkDetail: dark.slice(0, 8).map((f) => ({ t: f.t, mean: +f.lum.mean.toFixed(1), max: +f.lum.max.toFixed(1), size: `${f.w}x${f.h}`, allocs: f.allocs, draws: f.draws, ev: f.ev })),
  canvasSizesSeen: sizes,
  resizesSeen: fr.filter((f, i) => i > 0 && (f.w !== fr[i - 1].w || f.h !== fr[i - 1].h)).length,
  allocPerFrame: fr.length ? +(fr.reduce((a, f) => a + f.allocs, 0) / fr.length).toFixed(1) : 0,
  drawsPerFrame: fr.length ? +(fr.reduce((a, f) => a + f.draws, 0) / fr.length).toFixed(1) : 0,
  ctxLost: data.ctxLost, nEvents: data.nEvents, lastEvents: data.events.slice(-12),
  nDarkTraced: data.nDarkTraced,
  diag: data.diag, errors: errors.slice(0, 10),
}, null, 1));
