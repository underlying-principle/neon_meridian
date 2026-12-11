import puppeteer from 'puppeteer-core';
import { existsSync, mkdirSync } from 'node:fs';
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(p=>existsSync(p));
mkdirSync('shots/probe', {recursive:true});
const b = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args:['--headless=new','--enable-unsafe-swiftshader','--use-angle=swiftshader','--use-gl=angle','--no-sandbox','--disable-gpu-sandbox','--window-size=960,540','--force-device-scale-factor=1'], defaultViewport:{width:960,height:540}, protocolTimeout:600000});
const p = await b.newPage();
await p.goto('http://127.0.0.1:8099/', {waitUntil:'domcontentloaded', timeout:120000});
await p.waitForFunction('window.__ready === true', {timeout:300000, polling:250});
await p.evaluate(() => { window.__play('free'); window.__freecam(4,7,300,0,10,120); });
await p.evaluate(() => new Promise(r=>{let n=0;const t=()=>{if(++n>8)return r(1);requestAnimationFrame(t);};t();}));
await p.screenshot({path:'shots/probe/before.png'});
// Paint the body batch bright green so its geometry is unambiguous.
const info = await p.evaluate(() => {
  const out = [];
  window.__scene.traverse((o) => {
    if (!o.isMesh || o.name !== 'body') return;
    o.material.emissive = o.material.emissive.clone().setHex(0x00ff00);
    o.material.emissiveIntensity = 1.4;
    o.material.needsUpdate = true;
    out.push(o.name);
  });
  return out.length;
});
await p.evaluate(() => new Promise(r=>{let n=0;const t=()=>{if(++n>6)return r(1);requestAnimationFrame(t);};t();}));
await p.screenshot({path:'shots/probe/body-green.png'});
console.log('body meshes:', info);
await b.close();
