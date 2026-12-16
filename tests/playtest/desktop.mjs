import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
const dir = resolve('.');
const out = resolve('out/playtest/desktop'); mkdirSync(out, { recursive: true });
function findPlaywright() {
  const roots = [dir, resolve(dir, '..'), ...readdirSync(resolve(dir, '..')).map((d) => resolve(dir, '..', d))];
  for (const r of roots) { const p = join(r, 'node_modules', 'playwright-core'); if (existsSync(p)) return createRequire(join(r, 'package.json'))('playwright-core'); }
  throw new Error('playwright-core not found');
}
const { chromium } = findPlaywright();
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.ts': 'text/plain', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav', '.mp3': 'audio/mpeg' };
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
const { browser, close } = await launchChrome(chromium);
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const problems = [];
page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !/No available adapters|GL Driver/.test(m.text()) && !/\/api\//.test(m.location()?.url ?? '')) problems.push(`${m.type()}: ${m.text()}`); });
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
let n = 0;
const cdp = await ctx.newCDPSession(page);
const shot = async (tag = '') => { n++; const f = join(out, `${String(n).padStart(2, '0')}${tag}.png`); await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); await page.screenshot({ path: f }); };
const buttons = async (label) => { const names = await page.getByRole('button').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') || e.textContent)); const cb = await page.getByRole('checkbox').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') || e.textContent)); console.log(`[${label}] buttons: ${JSON.stringify(names)} checks: ${JSON.stringify(cb)}`); };
const text = async () => page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 600));
const click = async (name) => { const el = page.getByRole('button', { name, exact: true }).or(page.getByRole('checkbox', { name, exact: true })).first(); if (!(await el.count())) { console.log('missing', name); return false; } const b = await el.boundingBox(); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); await page.waitForTimeout(300); return true; };
const has = async (re) => (await page.getByText(re).count()) > 0;
const cardRe = /^(A|K|Q|J|10|[2-9]) of (Spades|Hearts|Diamonds|Clubs)$/;
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction(() => ['running', 'error'].includes(document.documentElement.dataset.starhermit), null, { timeout: 90000 });
await page.waitForTimeout(3000);
try {
  await shot('welcome'); await buttons('welcome'); console.log(await text());
  await click('New Game'); await page.waitForTimeout(2000); await shot('-new'); await buttons('new'); console.log(await text());
  await click('Bid 2'); for (let k = 0; k < 6; k++) { await page.waitForTimeout(5000); console.log('T+' + (k + 1) * 5, await text()); await buttons('t'); } await shot('-after-bid');
  process.exit(0);
  let rounds = 0, lastScore = '';
  for (let i = 0; i < 900; i++) {
    const t = await text();
    if (/Game over|wins the game|You win|You lose|Final/i.test(t) && i > 20) { await shot('-end'); console.log('END', t); break; }
    if (await click('Reveal hand')) { await shot('-reveal'); continue; }
    const bid = page.getByRole('button', { name: /^Bid \d+$/ });
    if (await bid.count()) {
      const c = await bid.count(); await shot('-bid'); console.log('BID', (await text()).slice(0,300));
      const pick = Math.min(c - 1, 1 + (i % 2)); const b = await bid.nth(pick).boundingBox({ timeout: 2000 }).catch(() => null); if (b) await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); await page.waitForTimeout(500); continue;
    }
    if (/Your turn/.test(t)) { await page.keyboard.press('Enter'); if (i % 6 === 0) await shot('-play'); await page.waitForTimeout(350); continue; }
    for (const nm of ['Next Round', 'Continue', 'Next hand', 'Deal', 'Next', 'OK', 'Play Again', 'New Game']) {
      const el = page.getByRole('button', { name: nm, exact: true }); if (await el.count()) { if (/scored/.test(t)) { await shot('-scored'); console.log('SCORED', t); } await click(nm); break; }
    }
    await page.waitForTimeout(300);
  }
  await shot('-final'); await buttons('final'); console.log(await text());
} catch (e) { console.log('ERR', e.message); await shot('-failed'); }
console.log('problems', JSON.stringify(problems));
await close(); server.close();
