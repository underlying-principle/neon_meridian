import puppeteer from 'puppeteer-core';
import { existsSync } from 'node:fs';
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(p=>existsSync(p));
const b = await puppeteer.launch({ executablePath: CHROME, headless:'new', args:['--headless=new','--enable-unsafe-swiftshader','--use-angle=swiftshader','--use-gl=angle','--no-sandbox','--disable-gpu-sandbox','--window-size=1280,720'], defaultViewport:{width:1280,height:720}, protocolTimeout:900000});
const p = await b.newPage();
const errors = [];
p.on('pageerror', e => errors.push(e.message));
await p.goto('http://127.0.0.1:8099/', {waitUntil:'domcontentloaded', timeout:120000});
await p.waitForFunction('window.__ready === true', {timeout:300000, polling:250});
const views = [
  ['core street', 0, 150, 4, 7, 300, 0, 10, 120],
  ['skyline', 60, 380, 60, 92, 380, 0, 45, -40],
];
const out = [];
for (const [name, tx, tz, cx, cy, cz, gx, gy, gz] of views) {
  await p.evaluate((a) => { window.__teleport(a[0], a[1], 0); window.__freecam(a[2],a[3],a[4],a[5],a[6],a[7]); }, [tx,tz,cx,cy,cz,gx,gy,gz]);
  // Give the streamer plenty of frames to fill in every visible tile.
  for (let i = 0; i < 3; i++) {
    await p.evaluate(() => new Promise(r => { let n=0; const t=()=>{ if(++n>15) return r(1); requestAnimationFrame(t); }; t(); }));
  }
  const d = await p.evaluate(() => window.__diag());
  out.push({ name, draws: d.draws, tris: d.tris, chunks: d.chunks, res: d.res, fps: d.fps });
}
console.log(JSON.stringify({ out, errors }, null, 1));
await b.close();
