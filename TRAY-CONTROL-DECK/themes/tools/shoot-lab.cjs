// Screenshots of the Theme Lab (all themes animating) → evidence/theme-lab. Usage: node themes/tools/shoot-lab.cjs
const { chromium } = require('playwright'); const fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..'), OUT = path.resolve(ROOT, '../evidence/theme-lab');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
(async () => {
  const b = await chromium.launch(); const errors = [];
  const ctx = await b.newContext({ viewport: { width: 1600, height: 1000 } });
  await ctx.route('http://lab.local/**', r => { const f = path.join(ROOT, decodeURIComponent(new URL(r.request().url()).pathname)); if (!f.startsWith(ROOT) || !fs.existsSync(f)) return r.fulfill({ status: 404 }); r.fulfill({ body: fs.readFileSync(f), contentType: mime[path.extname(f)] || 'application/octet-stream' }); });
  const p = await ctx.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('console', m => m.type() === 'error' && errors.push(m.text()));
  await p.goto('http://lab.local/lab/index.html'); await p.waitForTimeout(2500);
  const h = await p.evaluate(() => document.body.scrollHeight);
  for (let y = 0, k = 0; y < h; y += 1000, k++) { await p.evaluate(v => scrollTo(0, v), y); await p.waitForTimeout(1500); await p.screenshot({ path: path.join(OUT, `lab-${String(k).padStart(2, '0')}.png`) }); }
  // a few themes large + a tap effect frame
  for (const id of process.argv.slice(2).length ? process.argv.slice(2) : ['web-runner', 'neon-city', 'digital-rain', 'aurora', 'molten-core', 'hologram', 'sakura', 'storm-breaker']) {
    await p.goto(`http://lab.local/lab/index.html#only=${id}`); await p.reload(); await p.waitForTimeout(1200);
    await p.click('.card .stage', { position: { x: 30, y: 30 } }).catch(() => { }); await p.waitForTimeout(400);
    const t = await p.$('.big .tdt'); if (t) { const bb = await t.boundingBox(); await p.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2); }
    await p.waitForTimeout(220); await p.screenshot({ path: path.join(OUT, `big-${id}.png`) });
  }
  await b.close(); console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'NO_JS_ERRORS');
})();
