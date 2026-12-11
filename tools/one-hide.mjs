import puppeteer from 'puppeteer-core';
import { existsSync } from 'node:fs';
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(p=>existsSync(p));
const b = await puppeteer.launch({ executablePath: CHROME, headless:'new', args:['--headless=new','--enable-unsafe-swiftshader','--use-angle=swiftshader','--use-gl=angle','--no-sandbox','--disable-gpu-sandbox','--window-size=1280,720'], defaultViewport:{width:1280,height:720}, protocolTimeout:600000});
const p = await b.newPage();
await p.goto('http://127.0.0.1:8099/', {waitUntil:'domcontentloaded', timeout:120000});
await p.waitForFunction('window.__ready === true', {timeout:300000, polling:250});
await p.evaluate(() => { window.__play('free'); window.__teleport(0, -260, 0); window.__freecam(0,24,-260, 0,0,-520); });
await p.evaluate(() => new Promise(r=>{let n=0;const t=()=>{if(++n>40)return r(1);requestAnimationFrame(t);};t();}));
const targets = ['billboards','facade_glass','props_glow','signs','shards'];
for (const t of targets) {
  await p.evaluate((n) => {
    window.__scene.traverse(o => { if (o.isMesh && o.name === n) o.visible = false; });
    return new Promise(r=>{let k=0;const f=()=>{if(++k>5)return r(1);requestAnimationFrame(f);};f();});
  }, t);
  await p.screenshot({ path: `shots/final/hide-${t}.png` });
  await p.evaluate((n) => { window.__scene.traverse(o => { if (o.isMesh && o.name === n) o.visible = true; }); }, t);
}
await b.close();
console.log('done');
