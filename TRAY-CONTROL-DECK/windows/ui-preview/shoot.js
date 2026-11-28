// Renders the HTML Studio in Chromium with the preview mock host and saves screenshots to evidence/studio-preview.
// Usage: node windows/ui-preview/shoot.js   (Playwright + Chromium preinstalled)
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const UI = path.resolve(__dirname, '../src/TrayDeck.Studio/ui');
const OUT = path.resolve(__dirname, '../../evidence/studio-preview');
fs.mkdirSync(OUT, { recursive: true });
const profile = fs.readFileSync(path.resolve(__dirname, '../../protocol/fixtures/default-profile.json'), 'utf8');
const actions = fs.readFileSync(path.join(__dirname, 'actions.json'), 'utf8');
const mock = fs.readFileSync(path.join(__dirname, 'mock-host.js'), 'utf8');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const errors = [];

(async () => {
  const browser = await chromium.launch();
  async function shot(name, start, fn, opts = {}) {
    const ctx = await browser.newContext({ viewport: { width: 1520, height: 900 }, deviceScaleFactor: opts.scale || 1, colorScheme: 'dark' });
    await ctx.route('https://studio.traydeck.local/**', r => {
      const f = path.join(UI, new URL(r.request().url()).pathname);
      if (!f.startsWith(UI) || !fs.existsSync(f)) return r.fulfill({ status: 404, body: '' });
      r.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
    });
    await ctx.route('https://asset.traydeck.local/**', r => r.fulfill({ status: 404, body: '' }));
    await ctx.addInitScript(`window.__PROFILE__=${profile};window.__ACTIONS__=${actions};window.__START__=${JSON.stringify(start)};${opts.light ? "try{localStorage.setItem('tray.studio.theme','light')}catch{}" : ''}\n${mock}`);
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error') errors.push(`${name}: console ${m.text()}`); });
    await page.goto('https://studio.traydeck.local/index.html');
    await page.waitForTimeout(opts.wait ?? 2600);
    if (fn) await fn(page);
    await page.screenshot({ path: path.join(OUT, name + '.png') });
    await ctx.close();
  }
  await shot('00-boot', 'home', null, { wait: 350 });
  await shot('01-home', 'home', p => p.waitForTimeout(3200));
  await shot('02-editor', 'editor', null);
  await shot('03-editor-tile', 'editor', async p => { const t = await p.$('.etile'); await t.click(); await p.waitForTimeout(700); });
  await shot('04-editor-add', 'editor', async p => { await p.click('.toolbar .btn.primary'); await p.waitForTimeout(500); });
  await shot('05-library', 'library', null);
  await shot('06-sensors', 'sensors', async p => { await p.click('tr.r'); await p.waitForTimeout(1600); });
  await shot('07-macros', 'macros', async p => { const li = await p.$('.split2 .li'); if (li) { await li.click(); await p.waitForTimeout(600); } });
  await shot('08-automation', 'automation', async p => { const li = await p.$('.split2 .li'); if (li) { await li.click(); await p.waitForTimeout(600); } });
  await shot('09-themes', 'themes', null);
  await shot('10-ambient', 'ambient', null);
  await shot('11-connect', 'connect', async p => { await p.click('.qrwrap .btn.primary'); await p.waitForTimeout(1800); });
  await shot('12-data', 'data', null);
  await shot('13-logs', 'logs', null);
  await shot('14-settings', 'settings', null);
  await shot('15-pairing-approve', 'home', async p => { await p.evaluate(() => window.__mockEmit('engine.event', { type: 'pairing.request', body: { claimId: 'c1', deviceName: 'Galaxy Tab S6 Lite', model: 'SM-P610', address: '192.168.0.31' } })); await p.waitForTimeout(900); });
  await shot('16-home-light', 'home', p => p.waitForTimeout(2000), { light: true });
  await shot('17-editor-light', 'editor', null, { light: true });
  await browser.close();
  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'NO_JS_ERRORS');
})();
