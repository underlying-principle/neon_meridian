import puppeteer from 'puppeteer-core';
import { existsSync } from 'node:fs';
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(p=>existsSync(p));
const b = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args:['--headless=new','--enable-unsafe-swiftshader','--use-angle=swiftshader','--use-gl=angle','--no-sandbox','--disable-gpu-sandbox','--window-size=640,360'], defaultViewport:{width:640,height:360}, protocolTimeout:600000});
const p = await b.newPage();
await p.goto('http://127.0.0.1:8099/', {waitUntil:'domcontentloaded', timeout:120000});
await p.waitForFunction('window.__ready === true', {timeout:300000, polling:250});
const out = await p.evaluate(() => {
  const res = {};
  window.__scene.traverse((o) => {
    if (!o.isMesh) return;
    const pos = o.geometry.getAttribute('position');
    if (!pos) return;
    let minx=1e9,miny=1e9,minz=1e9,maxx=-1e9,maxy=-1e9,maxz=-1e9,nan=0;
    const a = pos.array;
    for (let i=0;i<a.length;i+=3){
      const x=a[i],y=a[i+1],z=a[i+2];
      if (!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(z)) { nan++; continue; }
      if(x<minx)minx=x; if(x>maxx)maxx=x;
      if(y<miny)miny=y; if(y>maxy)maxy=y;
      if(z<minz)minz=z; if(z>maxz)maxz=z;
    }
    const key = o.name || 'unnamed';
    const prev = res[key];
    const row = { nan, min:[+minx.toFixed(0),+miny.toFixed(0),+minz.toFixed(0)], max:[+maxx.toFixed(0),+maxy.toFixed(0),+maxz.toFixed(0)] };
    if (!prev) res[key] = row;
    else { prev.nan += nan; for(let k=0;k<3;k++){ prev.min[k]=Math.min(prev.min[k],row.min[k]); prev.max[k]=Math.max(prev.max[k],row.max[k]); } }
  });
  return res;
});
console.log(JSON.stringify(out, null, 1));
await b.close();
