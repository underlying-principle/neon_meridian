import puppeteer from 'puppeteer-core';
const exe = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const b = await puppeteer.launch({ executablePath: exe, headless: 'new', args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox'] });
const p = await b.newPage();
p.on('response', r => { if (r.status() >= 400) console.log(r.status(), r.url()); });
await p.goto('http://127.0.0.1:8099/?autostart=1', { waitUntil:'networkidle2', timeout: 120000 });
await new Promise(r=>setTimeout(r,4000));
await b.close();
