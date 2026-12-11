/**
 * Headless capture + console audit for NEON MERIDIAN.
 *
 * Usage:
 *   node tools/shot.mjs <url> <out.png> [w] [h] [waitMs] [--waitFor="expr"] [--keys="KeyW"] [--hold=ms] [--eval="expr"]
 *
 * Prints a JSON block with console errors, diagnostics and the screenshot path.
 * Exit code 1 if the page threw, errored, or never became ready.
 */
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const flags = Object.fromEntries(
  args.filter((a) => a.startsWith('--')).map((a) => {
    const i = a.indexOf('=');
    return i < 0 ? [a.slice(2), true] : [a.slice(2, i), a.slice(i + 1)];
  }),
);

const url = positional[0];
const out = positional[1] ?? 'shot.png';
const width = Number(positional[2] ?? 1280);
const height = Number(positional[3] ?? 720);
const waitMs = Number(positional[4] ?? 20000);
const waitFor = flags.waitFor ?? 'window.__ready === true';
const hold = Number(flags.hold ?? 0);

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].find((p) => {
  try { return require('node:fs').existsSync(p); } catch { return false; }
}) ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

mkdirSync(dirname(resolve(out)), { recursive: true });

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: [
    '--headless=new',
    '--enable-unsafe-swiftshader',
    '--use-angle=swiftshader',
    '--use-gl=angle',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu-sandbox',
    '--hide-scrollbars',
    '--mute-audio',
    `--window-size=${width},${height}`,
    '--force-device-scale-factor=1',
  ],
  defaultViewport: { width, height, deviceScaleFactor: 1 },
  protocolTimeout: 600000,
});

const page = await browser.newPage();
const errors = [];
const warnings = [];
const logs = [];
page.on('console', (m) => {
  const t = m.type();
  const text = m.text();
  if (t === 'error') errors.push(text);
  else if (t === 'warning' || t === 'verbose') warnings.push(text);
  else logs.push(text);
});
page.on('pageerror', (e) => errors.push(`PAGEERROR ${e.message}`));
page.on('requestfailed', (r) => errors.push(`REQFAIL ${r.url()} ${r.failure()?.errorText}`));

let ready = false;
const started = Date.now();
try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(waitFor, { timeout: Math.max(waitMs, 240000), polling: 250 });
  ready = true;
} catch (err) {
  errors.push(`WAITFOR ${err.message}`);
}

if (flags.keys) {
  const keys = String(flags.keys).split(',').map((k) => k.trim()).filter(Boolean);
  for (const k of keys) {
    await page.keyboard.down(k);
  }
  await new Promise((r) => setTimeout(r, hold || 1200));
  for (const k of keys) await page.keyboard.up(k);
}
if (hold && !flags.keys) await new Promise((r) => setTimeout(r, hold));

let evalResult = null;
if (flags.eval) {
  try { evalResult = await page.evaluate(flags.eval); } catch (err) { errors.push(`EVAL ${err.message}`); }
}

let diag = null;
try {
  diag = await page.evaluate(() => (typeof window.__diag === 'function' ? window.__diag() : null));
} catch (err) { errors.push(`DIAG ${err.message}`); }

await page.screenshot({ path: resolve(out) });
await browser.close();

console.log(JSON.stringify({
  url, out: resolve(out), ready, elapsedMs: Date.now() - started,
  diag, evalResult,
  errors: errors.slice(0, 25),
  warnings: warnings.slice(0, 12),
  logs: logs.slice(-12),
}, null, 2));

if (!ready || errors.length) process.exit(1);
