import puppeteer from 'puppeteer-core';
import { existsSync } from 'node:fs';
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(p=>existsSync(p));
const b = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args:['--headless=new','--enable-unsafe-swiftshader','--use-angle=swiftshader','--use-gl=angle','--no-sandbox','--disable-gpu-sandbox','--window-size=640,360'], defaultViewport:{width:640,height:360}, protocolTimeout:600000});
const p = await b.newPage();
await p.goto('http://127.0.0.1:8099/', {waitUntil:'domcontentloaded', timeout:120000});
await p.waitForFunction('window.__ready === true', {timeout:300000, polling:250});
const out = await p.evaluate(async () => {
  window.__play('free');
  window.__teleport(0, 260, 0);
  await new Promise(r=>setTimeout(r,600));
  window.__drive(1,0,0,0);
  const s = [];
  for (let i=0;i<5;i++){
    await new Promise(r=>setTimeout(r,1500));
    const d = window.__diag();
    s.push({ t:i, speed:d.speed, vin:d.vin, z:+window.__probe().body.z.toFixed(2), fps:d.fps });
  }
  window.__drive(0,0,0,0);
  window.__boost(22);
  await new Promise(r=>setTimeout(r,400));
  const after = window.__diag();
  return { s, afterBoost: { speed: after.speed, vin: after.vin } };
});
console.log(JSON.stringify(out));
await b.close();
