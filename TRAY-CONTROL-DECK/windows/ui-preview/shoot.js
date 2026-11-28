// Renders the HTML Studio in Chromium with the preview mock host and saves screenshots to evidence/studio-preview.
// Usage: node windows/ui-preview/shoot.js   (Playwright + Chromium preinstalled)
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const UI = path.resolve(__dirname, '../src/TrayDeck.Studio/ui');
const OUT = path.resolve(__dirname, '../../evidence/studio-preview');
const FXDIR = path.resolve(__dirname, '../../themes/runtime');
fs.mkdirSync(OUT, { recursive: true });
const profile = fs.readFileSync(path.resolve(__dirname, '../../protocol/fixtures/default-profile.json'), 'utf8');
const actions = fs.readFileSync(path.join(__dirname, 'actions.json'), 'utf8');
const mock = fs.readFileSync(path.join(__dirname, 'mock-host.js'), 'utf8');
const themes = fs.readFileSync(path.resolve(__dirname, '../../themes/lab/builtin-themes.json'), 'utf8');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const errors = [];

(async () => {
  const browser = await chromium.launch();
  async function shot(name, start, fn, opts = {}) {
    const ctx = await browser.newContext({ viewport: { width: 1520, height: 900 }, deviceScaleFactor: opts.scale || 1, colorScheme: 'dark' });
    await ctx.route('https://studio.traydeck.local/**', r => {
      const u = new URL(r.request().url()).pathname, f = u.startsWith('/fx/') ? path.join(FXDIR, u.slice(4)) : path.join(UI, u);
      if (!(f.startsWith(UI) || f.startsWith(FXDIR)) || !fs.existsSync(f)) return r.fulfill({ status: 404, body: '' });
      r.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
    });
    await ctx.route('https://asset.traydeck.local/**', r => r.fulfill({ status: 404, body: '' }));
    await ctx.addInitScript(`window.__PROFILE__=${profile};window.__ACTIONS__=${actions};window.__THEMES__=${themes};window.__START__=${JSON.stringify(start)};${opts.light ? "try{localStorage.setItem('tray.studio.theme','light')}catch{}" : ''}\n${mock}`);
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error') errors.push(`${name}: console ${m.text()}`); });
    await page.goto('https://studio.traydeck.local/index.html');
    await page.waitForTimeout(opts.wait ?? 2600);
    if (fn) { try { await fn(page); } catch (e) { errors.push(`${name}: step failed — ${e.message.split('\n')[0]}`); } }
    await page.screenshot({ path: path.join(OUT, name + '.png') });
    await ctx.close();
  }
  await shot('00-boot', 'home', null, { wait: 350 });
  await shot('01-home', 'home', p => p.waitForTimeout(3200));
  await shot('02-editor', 'editor', null);
  await shot('03-editor-tile', 'editor', async p => { const t = await p.$('.etile'); await t.click(); await p.waitForTimeout(700); });
  await shot('04-editor-add', 'editor', async p => { await p.click('.toolbar .btn.primary'); await p.waitForTimeout(500); });
  await shot('04b-widget-menu', 'editor', async p => { await p.locator('.toolbar .btn.primary').first().click({ timeout: 5000 }); await p.waitForTimeout(400); await p.locator('.pop-item', { hasText: '타이머' }).click({ timeout: 5000 }); await p.waitForTimeout(900); });
  await shot('05-library', 'library', null);
  await shot('06-sensors', 'sensors', async p => { await p.click('tr.r'); await p.waitForTimeout(1600); });
  await shot('07-macros', 'macros', async p => { await p.waitForTimeout(800); const n = p.locator('.mf-node').first(); if (await n.count()) { await n.click({ timeout: 5000 }); await p.waitForTimeout(600); } });
  await shot('07b-macro-insert', 'macros', async p => { await p.locator('.mf-plus').first().click({ timeout: 5000 }); await p.waitForTimeout(400); await p.locator('.pop-item', { hasText: '조건 분기' }).click({ timeout: 5000 }); await p.waitForTimeout(900); });
  await shot('08-automation', 'automation', async p => { const li = await p.$('.split2 .li'); if (li) { await li.click(); await p.waitForTimeout(600); } });
  await shot('09-themes', 'themes', p => p.waitForTimeout(800));
  await shot('09b-theme-edit', 'themes', async p => { await p.locator('.ts-card').nth(4).getByText('복제해 편집').click({ timeout: 5000 }); await p.waitForTimeout(1800); });
  await shot('09c-theme-random', 'themes', async p => { await p.getByText('랜덤 테마 생성').click({ timeout: 5000 }); await p.waitForTimeout(1800); });
  await shot('03b-editor-advanced', 'editor', async p => { await p.locator('.etile').nth(0).click({ timeout: 5000 }); await p.locator('.etile').nth(1).click({ modifiers: ['Control'] }); await p.waitForTimeout(500); await p.locator('.ed-props').evaluate(e => e.scrollTop = 1400); await p.waitForTimeout(400); });
  await shot('03c-editor-fx', 'editor', async p => { await p.locator('.toolbar .switch', { hasText: '효과' }).click({ timeout: 5000 }); await p.waitForTimeout(1500); });
  await shot('03d-phone-preview', 'editor', async p => { await p.getByText('폰 미리보기').click({ timeout: 5000 }); await p.waitForTimeout(900); });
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
