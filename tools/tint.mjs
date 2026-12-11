import puppeteer from 'puppeteer-core';
import { existsSync } from 'node:fs';
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(p=>existsSync(p));
const b = await puppeteer.launch({ executablePath: CHROME, headless:'new', args:['--headless=new','--enable-unsafe-swiftshader','--use-angle=swiftshader','--use-gl=angle','--no-sandbox','--disable-gpu-sandbox','--window-size=1280,720'], defaultViewport:{width:1280,height:720}, protocolTimeout:600000});
const p = await b.newPage();
await p.goto('http://127.0.0.1:8099/', {waitUntil:'domcontentloaded', timeout:120000});
await p.waitForFunction('window.__ready === true', {timeout:300000, polling:250});
await p.evaluate(() => { window.__play('free'); window.__teleport(0, -260, 0); window.__freecam(0,24,-260, 0,0,-520); });
await p.evaluate(() => new Promise(r=>{let n=0;const t=()=>{if(++n>25)return r(1);requestAnimationFrame(t);};t();}));
await p.screenshot({ path: 'shots/final/tint-before.png' });
const names = await p.evaluate(() => {
  const hits = [];
  window.__scene.traverse(o => {
    if (!o.isMesh) return;
    if (o.name === 'facade_glass') {
      o.material.color.setRGB(1, 0, 0);
      o.material.emissive.setRGB(0, 0, 0);
      o.material.emissiveIntensity = 0;
      o.material.envMapIntensity = 0;
      o.material.needsUpdate = true;
      hits.push(o.name);
    }
  });
  return hits.length;
});
await p.evaluate(() => new Promise(r=>{let n=0;const t=()=>{if(++n>6)return r(1);requestAnimationFrame(t);};t();}));
await p.screenshot({ path: 'shots/final/tint-glass.png' });
console.log('tinted', names);
await b.close();
