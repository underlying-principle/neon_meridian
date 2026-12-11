/**
 * Screencast dark-frame counter for the minimal fixture page.
 * Usage: node tools/fixtureprobe.mjs <url> [seconds] [--w=1280] [--h=720]
 */
import puppeteer from 'puppeteer-core';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const url = args.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5173/tools/fixtures/flicker-fixture.html';
const seconds = Number(args.find((a) => /^\d+$/.test(a)) ?? 12);
const flag = (k, d) => { const f = args.find((a) => a.startsWith(`--${k}=`)); return f ? f.slice(k.length + 3) : d; };
const width = Number(flag('w', 1280));
const height = Number(flag('h', 720));
const outDir = flag('outDir', process.env.NM_OUT ?? '/tmp/nm');

const BROWSER = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']
  .find((p) => existsSync(p));

const browser = await puppeteer.launch({
  executablePath: BROWSER,
  headless: false,
  args: [
    '--enable-gpu', '--use-angle=d3d11', '--use-gl=angle', '--no-sandbox',
    '--disable-dev-shm-usage', '--mute-audio', `--window-size=${width},${height}`,
    '--force-device-scale-factor=1', '--disable-features=CalculateNativeWinOcclusion',
  ],
  defaultViewport: { width, height, deviceScaleFactor: 1 },
  protocolTimeout: 300000,
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction('window.__fixtureReady === true', { timeout: 30000, polling: 100 });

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
await browser.close();

for (let i = 0; i < frames.length; i++) {
  writeFileSync(`${outDir}/cast-${String(i).padStart(4, '0')}.jpg`, Buffer.from(frames[i].data, 'base64'));
}
writeFileSync(`${outDir}/meta.json`, JSON.stringify({ frames: frames.length, castTs: frames.map((f) => f.ts), url, seconds }, null, 1));
console.log(JSON.stringify({ url, frames: frames.length, seconds, errors: errors.slice(0, 5), castSavedTo: outDir }, null, 1));
