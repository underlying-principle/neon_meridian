/**
 * Multi-shot capture in ONE browser session (boot is the expensive part).
 *
 * Usage: node tools/multishot.mjs <url> <outDir> [--w=1280] [--h=720]
 *
 * Produces:
 *   title.png            menu
 *   chase.png            free roam, chase cam
 *   hood.png             1st person hood cam
 *   cockpit.png          cockpit view
 *   traffic.png          chase cam framed on traffic
 */
import puppeteer from 'puppeteer-core';
import { existsSync, mkdirSync } from 'node:fs';

const args = process.argv.slice(2);
const url = args.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5173/';
const outDir = args.find((a) => !a.startsWith('http') && !a.startsWith('--')) ?? 'C:/tmp/nm';
const flag = (k, d) => { const f = args.find((a) => a.startsWith(`--${k}=`)); return f ? f.slice(k.length + 3) : d; };
const width = Number(flag('w', 1280));
const height = Number(flag('h', 720));

const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((p) => existsSync(p));

mkdirSync(outDir, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: [
    '--headless=new', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--use-gl=angle',
    '--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--mute-audio',
    `--window-size=${width},${height}`, '--force-device-scale-factor=1',
  ],
  defaultViewport: { width, height, deviceScaleFactor: 1 },
  protocolTimeout: 600000,
});

const page = await browser.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`PAGEERROR ${e.message}`));

const t0 = Date.now();
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 420000, polling: 250 });
const bootMs = Date.now() - t0;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (name) => {
  await page.screenshot({ path: `${outDir}/${name}.png` });
  return `${outDir}/${name}.png`;
};

const out = [];
await wait(2500);
out.push(await shot('title'));

await page.evaluate(() => window.__play?.('free'));
await wait(2500);
await page.keyboard.down('KeyW');
await wait(2600);
out.push(await shot('chase'));

// Cycle to the hood cam (chase -> close -> far -> hood).
for (let i = 0; i < 3; i++) { await page.keyboard.press('KeyB'); await wait(160); }
await wait(900);
out.push(await shot('hood'));

await page.keyboard.press('KeyB'); // cockpit
await wait(900);
out.push(await shot('cockpit'));

// Cockpit -> chase is ONE step round the five-mode ring, not four.
await page.keyboard.press('KeyB');
await wait(2500);
out.push(await shot('traffic'));

await page.keyboard.up('KeyW');

const diag = await page.evaluate(() => (typeof window.__diag === 'function' ? window.__diag() : null));
await browser.close();

console.log(JSON.stringify({ bootMs, out, diag, errors: errors.slice(0, 12) }, null, 1));
