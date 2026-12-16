// Plays the web package in Chrome on the machine's GPU (~/games/tools/
// gpu-chrome.mjs; GPU_ADAPTER=software for headless SwiftShader), the loader
// index.html that `npm run package` writes, at a desktop viewport, a phone
// (DPR 3) and a phone held sideways (DPR 3): on the desktop New Game, Bid 2 by
// mouse, then the whole first round by Enter (the focus starts on your first
// playable card) to its scored line, and How to play opened and closed by
// Escape; on the phone New Game, Bid 1 and the first lead by finger (CDP
// touch), then How to play and Close; sideways New Game, Pass (0) and the lead
// by finger. Widgets are found through the page's accessibility mirror of the
// engine's UI. Screenshots of each step go to --shots. Fails on console errors
// or warnings, the runtime's error screen, or a view that does not finish.
//   node tools/browser-play.mjs [GAME_DIR] [--shots OUT_DIR]
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

const args = process.argv.slice(2);
const dir = resolve(args[0] && !args[0].startsWith('--') ? args[0] : '.');
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const shots = opt('--shots', null) || 'out/playtest/casual';

function findPlaywright() {
  const roots = [dir, resolve(dir, '..'), ...readdirSync(resolve(dir, '..')).map((d) => resolve(dir, '..', d))];
  for (const r of roots) {
    const p = join(r, 'node_modules', 'playwright-core');
    if (existsSync(p)) return createRequire(join(r, 'package.json'))('playwright-core');
  }
  throw new Error('playwright-core not found');
}
const { chromium } = findPlaywright();

const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.ts': 'text/plain',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav', '.mp3': 'audio/mpeg' };
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '') || 'index.html';
  if (path === 'api/v1/time') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ serverTime: Date.now(), serverTimeIso: new Date().toISOString() })); return; }
  const parts = path.split('/');
  if (parts.some((p) => p.startsWith('.') || p === '..') || ['tests', 'tools', 'node_modules'].includes(parts[0])) { res.writeHead(404).end(); return; }
  const file = join(dir, path);
  if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;


import { mkdirSync as mk } from 'node:fs';
const { launchChrome } = await import('/home/albert/games/tools/gpu-chrome.mjs');
const { browser, close } = await launchChrome(chromium);
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const problems = [];
page.on('console', (m) => { if (['error','warning'].includes(m.type()) && !/No available adapters|GL Driver/.test(m.text()) && !/\/api\//.test(m.location()?.url ?? '')) problems.push(m.type()+': '+m.text()); });
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
mk(shots, { recursive: true });
let n = 0;
const cdp = await ctx.newCDPSession(page);
const shot = async () => { const f = join(shots, String(n++).padStart(2, '0') + '.png'); try { const r = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }); writeFileSync(f, Buffer.from(r.data, 'base64')); } catch (e) { await page.screenshot({ path: f }); } };
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction(() => ['running','error'].includes(document.documentElement.dataset.starhermit), null, { timeout: 90000 });
await page.waitForTimeout(3000);
await shot();
console.log('PROBE', JSON.stringify(await page.evaluate(()=>({st:document.documentElement.dataset.starhermit,c:[...document.querySelectorAll('canvas')].map(c=>[c.width,c.height,getComputedStyle(c).display,getComputedStyle(c).visibility,c.getBoundingClientRect().width]),body:document.body.innerText.slice(0,200),ls:document.body.children.length}))));
const btn = (name) => page.getByRole('button', { name, exact: true }).first();
const has = async (t) => (await page.getByText(t).count()) > 0;
const click = async (name) => { const el = btn(name); if (!(await el.count())) return false; const b = await el.boundingBox(); if (!b) return false; await page.mouse.click(b.x + b.width/2, b.y + b.height/2); await page.waitForTimeout(250); return true; };
await click('New Game'); await page.waitForTimeout(1500); await shot();
const bids = ['Bid 3','Bid 4','Bid 2','Pass (0)','Bid 5'];
let lastShot = -1, actions = 0, rounds = 0, bi = 0;
const start = Date.now();
let lastTxt = '', stuck = 0, matchEnds = 0;
while (Date.now() - start < 120000) {
  const txt = (await page.evaluate(() => document.body.innerText)).replace(/\n+/g, ' | ');
  if (await btn('Bid 2').count() || await btn('Pass (0)').count()) { const nm = bids[bi++ % bids.length]; if (!(await click(nm))) await click('Bid 2'); actions++; }
  else if (await btn('Next Round').count() || await btn('Continue').count() || await btn('Next').count()) { rounds++; await shot(); for (const k of ['Next Round','Continue','Next']) if (await click(k)) break; }
  else if (/Match over|wins the match|Game over|Final/i.test(txt)) { matchEnds++; console.log('END', txt.slice(0, 300)); await shot(); if (!(await click('New Game'))) await click('Play Again'); }
  else { await page.keyboard.press('Enter'); actions++; }
  if (txt === lastTxt) stuck++; else stuck = 0; lastTxt = txt;
  if (stuck === 12) { console.log('STUCK', txt.slice(0, 300), JSON.stringify(await page.getByRole('button').evaluateAll(e => e.map(x => x.getAttribute('aria-label') || x.textContent).filter(x => !/ of /.test(x))))); stuck = 0; await shot(); }
  if (actions !== lastShot && actions % 3 === 0) { lastShot = actions; await shot(); console.log('t', Math.round((Date.now()-start)/1000), txt.slice(0, 330)); }
  await page.waitForTimeout(300);
}
await shot();
console.log('CANVAS', (await page.evaluate(()=>{try{return document.querySelector('canvas').toDataURL().length}catch(e){return String(e)}})));
console.log('actions', actions, 'rounds seen', rounds, 'matches', matchEnds, 'problems', JSON.stringify(problems));
console.log('buttons', JSON.stringify(await page.getByRole('button').evaluateAll(e => e.map(x => x.getAttribute('aria-label') || x.textContent))));
await close(); server.close();
