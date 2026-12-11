import puppeteer from 'puppeteer-core';
import { existsSync } from 'node:fs';
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(p=>existsSync(p));
const b = await puppeteer.launch({ executablePath: CHROME, headless:'new', args:['--headless=new','--enable-unsafe-swiftshader','--use-angle=swiftshader','--use-gl=angle','--no-sandbox','--disable-gpu-sandbox','--window-size=1280,720'], defaultViewport:{width:1280,height:720}, protocolTimeout:600000});
const p = await b.newPage();
await p.goto('http://127.0.0.1:8099/', {waitUntil:'domcontentloaded', timeout:120000});
await p.waitForFunction('window.__ready === true', {timeout:300000, polling:250});
await p.evaluate(() => new Promise(r=>{let n=0;const t=()=>{if(++n>40)return r(1);requestAnimationFrame(t);};t();}));
const info = await p.evaluate(() => {
  const d = window.__diag();
  const cam = window.__scene.children.length;
  const m = document.getElementById('nm-menu');
  m.style.display = 'none';
  return { phase: d.phase, chunks: d.chunks, draws: d.draws, tris: d.tris, res: d.res, cam };
});
await p.evaluate(() => new Promise(r=>{let n=0;const t=()=>{if(++n>6)return r(1);requestAnimationFrame(t);};t();}));
await p.screenshot({ path: 'shots/final/title-noveil.png' });
console.log(JSON.stringify(info));
await b.close();
