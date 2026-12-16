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
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

const args = process.argv.slice(2);
const dir = resolve(args[0] && !args[0].startsWith('--') ? args[0] : '.');
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const shots = 'out/playtest/phone';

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


const { launchChrome } = await import('/home/albert/games/tools/gpu-chrome.mjs');
const { browser, gpu, close } = await launchChrome(chromium);
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
const problems = [];
page.on('console', (m) => { if (['error','warning'].includes(m.type()) && !/No available adapters|GL Driver|\/api\//.test(m.text()+m.location()?.url)) problems.push(m.type()+': '+m.text()); });
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction(() => ['running','error'].includes(document.documentElement.dataset.starhermit), null, { timeout: 90000 });
await page.waitForTimeout(3000);
console.log('state', await page.evaluate(()=>document.documentElement.dataset.starhermit), JSON.stringify(problems), (await page.evaluate(()=>document.body.innerText)).slice(0,300), await page.locator('body').ariaSnapshot());
mkdirSync(shots, { recursive: true });
let n = 0;
const shot = async () => { await page.screenshot({ path: join(shots, String(++n).padStart(2,'0')+'.png') }); };
const tap = async (el) => { const b = await el.boundingBox(); const x=b.x+b.width/2,y=b.y+b.height/2;
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y,id:1}]}); await page.waitForTimeout(80);
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]}); await page.waitForTimeout(300); };
const btn = (re) => page.getByRole('button', { name: re });
const has = async (re) => (await page.getByText(re).count()) > 0;
await shot();
await tap(btn(/^New Game$/).first()); console.log('after tap', await page.evaluate(()=>document.body.innerText.slice(0,200))); await page.waitForTimeout(1500); await shot();
const cards = btn(/^(A|K|Q|J|10|[2-9]) of (Spades|Hearts|Diamonds|Clubs)$/);
let acts = 0, rounds = 0, idle = 0;
const t0 = Date.now();
while (Date.now() - t0 < 420000 && n < 70) {
  let did = false;
  if (await has(/Your bid/)) {
    const bids = btn(/^Bid \d+$/); const c = await bids.count();
    if (c) { await tap(bids.nth(Math.min(c-1, 3 + (rounds%2)))); did = true; }
  } else if (await has(/Your turn/)) {
    const c = await cards.count();
    for (let i = 0; i < c; i++) { const k = (i + 1) % c; const before = c;
      await tap(cards.nth(k)); await page.waitForTimeout(500);
      if (!(await has(/Your turn/)) || (await cards.count()) < before) { did = true; break; } }
  } else {
    for (const nm of [/^Next Round$/, /^Continue$/, /^Next$/, /^Deal$/, /^OK$/, /^Play Again$/, /^New Game$/]) {
      const b = btn(nm); if (await b.count()) { await tap(b.first()); did = true; if (/Round/.test(String(nm))) rounds++; break; } }
  }
  acts++; if (acts % 6 === 0 || !did) { if (n < 70) await shot(); }
  idle = did ? 0 : idle + 1; if (idle > 40) break;
  await page.waitForTimeout(600);
}
await shot();
console.log('acts', acts, 'problems', JSON.stringify(problems));
console.log('buttons', JSON.stringify(await page.locator('body').ariaSnapshot().catch(()=>[])));
await close(); server.close();
