// Renders the real Player UI (app.html/css/js) with the preview mock to PNG. Usage: node shoot.js <outDir>
const { chromium } = require('playwright');
const fs = require('fs'); const path = require('path'); const http = require('http');
const ROOT = path.resolve(__dirname, '../app/src/main/assets/ui');
const profile = fs.readFileSync(path.resolve(__dirname, '../../protocol/fixtures/default-profile.json'), 'utf8');
const mock = fs.readFileSync(path.join(__dirname, 'mock-bridge.js'), 'utf8');
const FX = path.resolve(__dirname, '../app/build/generated/themeAssets/ui/fx'); // run ./gradlew bundleThemes first
const srv = http.createServer((q, r) => { const u = decodeURIComponent(new URL(q.url, 'http://x').pathname); const f = u.startsWith('/fx/') ? path.join(FX, u.slice(4)) : path.join(ROOT, u === '/' ? 'index.html' : u);
  if (!(f.startsWith(ROOT) || f.startsWith(FX)) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css' : 'text/html' }); fs.createReadStream(f).pipe(r); }).listen(0);
(async () => {
  const port = srv.address().port; const out = process.argv[2]; fs.mkdirSync(out, { recursive: true });
  const b = await chromium.launch();
  const shots = [
    ['pair-phone', 's=pair', { width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, 2500],
    ['deck-main-tablet', 's=deck', { width: 1333, height: 800, deviceScaleFactor: 1.5, hasTouch: true }, 3000],
    ['deck-system-tablet', 's=deck&page=system', { width: 1333, height: 800, deviceScaleFactor: 1.5, hasTouch: true }, 3000],
    ['deck-media-tablet', 's=deck&page=media', { width: 1333, height: 800, deviceScaleFactor: 1.5, hasTouch: true }, 3000],
    ['deck-gaming-tablet', 's=deck&page=gaming', { width: 1333, height: 800, deviceScaleFactor: 1.5, hasTouch: true }, 3000],
    ['deck-power-tablet', 's=deck&page=power', { width: 1333, height: 800, deviceScaleFactor: 1.5, hasTouch: true }, 3000],
    ['deck-main-phone', 's=deck', { width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, 3000],
    ['phone-app-main', 's=deck&form=phone', { width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, 3000],
    ['phone-app-media', 's=deck&form=phone&page=media', { width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, 3000],
    ['phone-app-system', 's=deck&form=phone&page=system', { width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, 3000],
    ['widgets-tablet', 's=deck&page=widgets', { width: 1333, height: 800, deviceScaleFactor: 1.5, hasTouch: true }, 3000],
    ['widgets-phone', 's=deck&form=phone&page=widgets', { width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, 3000],
    ['deck-offline-tablet', 's=offline', { width: 1333, height: 800, deviceScaleFactor: 1.5, hasTouch: true }, 3000],
    ['splash', 's=pair', { width: 1333, height: 800, deviceScaleFactor: 1.5 }, 900],
  ];
  const errors = [];
  for (const [name, q, vp, wait] of shots) {
    const ctx = await b.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.deviceScaleFactor, isMobile: !!vp.isMobile, hasTouch: !!vp.hasTouch });
    await ctx.addInitScript(`window.__PROFILE__ = ${profile};\n${mock}`);
    const p = await ctx.newPage();
    p.on('pageerror', e => errors.push(`${name}: ${e.message}`)); p.on('console', m => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
    await p.goto(`http://127.0.0.1:${port}/index.html?${q}`); await p.waitForTimeout(wait);
    await p.screenshot({ path: path.join(out, name + '.png') });
    if (name === 'widgets-tablet') { await p.click('#deck .page[data-page="widgets"] .tile.timer .tm-go >> nth=0'); await p.waitForTimeout(2200); await p.screenshot({ path: path.join(out, 'widgets-timer-running.png') }); }
    if (name === 'deck-main-tablet') {
      // interaction checks: tap a button → success burst; open settings sheet; open page picker
      await p.click('.tile.act >> nth=0'); await p.waitForTimeout(150); await p.screenshot({ path: path.join(out, 'deck-tap-feedback.png') });
      await p.waitForTimeout(700);
      await p.click('#tSet'); await p.waitForTimeout(700); await p.screenshot({ path: path.join(out, 'settings-sheet.png') });
    }
    await ctx.close();
  }
  await b.close(); srv.close();
  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'NO_JS_ERRORS');
})();
