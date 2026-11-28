// Official video theme packs: renders original themefx effects frame-by-frame with a virtual clock (no dropped frames),
// encodes seamless H.264 loops with ffmpeg and packages .traytheme files (pack.json + theme + video + preview + license).
// Usage: node themes/tools/make-video-packs.cjs [outDir] [--seconds 20] [--only id,id]
// Needs: Playwright Chromium (preinstalled), ffmpeg, zip. Output is NOT committed (large) — upload to GitHub Releases.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { spawn, execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const OUT = path.resolve(args.find(a => !a.startsWith('--')) || path.join(ROOT, '../dist/packs'));
const SECONDS = +(args[args.indexOf('--seconds') + 1] || 20) || 20;
const ONLY = args.includes('--only') ? args[args.indexOf('--only') + 1].split(',') : null;
const W = 1920, H = 1080, FPS = 30;
const builtin = id => JSON.parse(fs.readFileSync(path.join(ROOT, 'builtin', fs.readdirSync(path.join(ROOT, 'builtin')).find(f => f.endsWith(`-${id}.json`))), 'utf8'));

// pack id, display name, base theme, effect overrides for the rendered video, live effect drawn over the video on the tablet
const PACKS = [
  ['tray-neon-skyline', 'NEON SKYLINE HD', 'neon-city', { background: 'sunset', intensity: 1, speed: 1 }, 'none'],
  ['tray-hyperdrive', 'HYPERDRIVE HD', 'deep-space', { background: 'warp', intensity: 1, speed: 1.6 }, 'none'],
  ['tray-aurora-borealis', 'AURORA BOREALIS HD', 'aurora', { background: 'aurora', intensity: 1, speed: .8 }, 'stars'],
  ['tray-dragon-ember', 'DRAGON EMBER HD', 'dragon-fire', { background: 'embers', intensity: 1, speed: 1.2 }, 'none'],
  ['tray-digital-rain', 'DIGITAL RAIN HD', 'digital-rain', { background: 'matrix', intensity: 1, speed: 1 }, 'none'],
  ['tray-web-night', 'WEB NIGHT HD', 'web-runner', { background: 'web', intensity: 1, speed: 1 }, 'none'],
  ['tray-plasma-dream', 'PLASMA DREAM HD', 'plasma-dream', { background: 'plasma', intensity: .9, speed: .9 }, 'bokeh'],
  ['tray-storm-front', 'STORM FRONT HD', 'storm-breaker', { background: 'lightning', intensity: 1, speed: 1 }, 'none'],
].filter(p => !ONLY || ONLY.includes(p[0]));

const LICENSE = `TRAY Control Deck official theme pack
Copyright (c) 2026 TRAY. Video and theme are original works generated with the open-source TRAY themefx engine.
Licensed under Creative Commons Attribution 4.0 International (CC BY 4.0): https://creativecommons.org/licenses/by/4.0/
You may share and adapt it, including commercially, with attribution "TRAY Control Deck".`;

const html = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/runtime/themefx.css">
<style>html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:#000}#s{position:absolute;inset:0;background:var(--td-bg)}</style></head>
<body><div id="s"></div><script type="module">
import { createFx, applyTheme } from '/runtime/themefx.js';
window.start = t => { const s = document.getElementById('s'); applyTheme(s, t); window.fx = createFx(s, t, { dpr: 1, quality: 'max', maxFps: 1000 }); window.fx.start(); return true; };
</script></body></html>`;

// virtual clock: rAF and performance.now are driven by the recorder, so every frame is exactly 1/FPS apart
const clock = `(() => { let now = 0, cbs = [];
  performance.now = () => now; Date.now = () => 1.8e12 + now;
  window.requestAnimationFrame = cb => { cbs.push(cb); return cbs.length; }; window.cancelAnimationFrame = () => { };
  window.__advance = ms => { now += ms; const run = cbs; cbs = []; for (const cb of run) cb(now); };
  let seed = 12345; Math.random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }; })();`;

function sha256(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'traypack-'));
  const b = await chromium.launch();
  for (const [id, name, baseId, fxOverride, liveFx] of PACKS) {
    const t0 = Date.now();
    const base = builtin(baseId);
    const renderTheme = { ...base, fx: { ...base.fx, ...fxOverride, overlay: 'none', interactive: false } };
    const ctx = await b.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    await ctx.addInitScript(clock);
    await ctx.route('http://pack.local/**', r => {
      const u = new URL(r.request().url()).pathname;
      if (u === '/') return r.fulfill({ body: html, contentType: 'text/html' });
      const f = path.join(ROOT, u); if (!f.startsWith(ROOT) || !fs.existsSync(f)) return r.fulfill({ status: 404 });
      r.fulfill({ body: fs.readFileSync(f), contentType: f.endsWith('.js') ? 'text/javascript' : 'text/css' });
    });
    const page = await ctx.newPage();
    await page.goto('http://pack.local/');
    await page.waitForFunction(() => typeof window.start === 'function');
    await page.evaluate(t => window.start(t), renderTheme);
    for (let i = 0; i < FPS * 2; i++) await page.evaluate(ms => window.__advance(ms), 1000 / FPS); // warm-up (particles spread out)
    const raw = path.join(tmp, id + '-raw.mp4');
    const total = (SECONDS + 1) * FPS;
    const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-', '-c:v', 'libx264', '-preset', 'slow', '-crf', '14', '-pix_fmt', 'yuv420p', raw], { stdio: ['pipe', 'inherit', 'inherit'] });
    for (let i = 0; i < total; i++) {
      await page.evaluate(ms => window.__advance(ms), 1000 / FPS);
      const jpg = await page.screenshot({ type: 'jpeg', quality: 96 });
      if (!ff.stdin.write(jpg)) await new Promise(r => ff.stdin.once('drain', r));
      if (i === Math.min(FPS * 3, Math.floor(total / 2))) fs.writeFileSync(path.join(tmp, id + '-preview.jpg'), jpg);
    }
    ff.stdin.end(); await new Promise((res, rej) => ff.on('close', c => c === 0 ? res() : rej(new Error('ffmpeg ' + c))));
    await ctx.close();
    // seamless loop: the last second cross-fades into the first second → output starts at t=1s and ends exactly there
    const loop = path.join(tmp, id + '.mp4');
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', raw, '-filter_complex',
      `[0:v]trim=start=1:end=${SECONDS + 1},setpts=PTS-STARTPTS[a];[0:v]trim=start=0:end=1,setpts=PTS-STARTPTS[b];[a][b]xfade=transition=fade:duration=1:offset=${SECONDS - 1},format=yuv420p[v]`,
      '-map', '[v]', '-c:v', 'libx264', '-preset', 'slow', '-crf', '15', '-profile:v', 'high', '-level', '4.1', '-movflags', '+faststart', '-an', loop]);
    const hash = sha256(loop);
    const theme = { ...base, themeId: id, name, formatVersion: 2, author: 'TRAY', description: `${base.description} — 고화질 영상 배경(1080p 무한 루프) 공식 팩.`, tags: [...new Set([...(base.tags || []), '영상', 'HD', '공식팩'])],
      fx: { ...base.fx, background: liveFx, intensity: liveFx === 'none' ? base.fx.intensity : .35, assetHash: hash, assetDim: .25, overlay: base.fx.overlay } };
    const dir = path.join(tmp, id); fs.mkdirSync(path.join(dir, 'themes'), { recursive: true }); fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    fs.copyFileSync(loop, path.join(dir, 'assets', hash + '.mp4'));
    fs.copyFileSync(path.join(tmp, id + '-preview.jpg'), path.join(dir, 'preview.jpg'));
    fs.writeFileSync(path.join(dir, 'themes', id + '.json'), JSON.stringify(theme, null, 2));
    fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify({ format: 'traytheme', formatVersion: 1, name, author: 'TRAY', description: theme.description, license: 'CC-BY-4.0', homepage: 'https://tray-control-deck.pages.dev/' }, null, 2));
    fs.writeFileSync(path.join(dir, 'LICENSE.txt'), LICENSE);
    const pack = path.join(OUT, id + '.traytheme'); fs.rmSync(pack, { force: true });
    execFileSync('zip', ['-q', '-0', '-r', pack, 'pack.json', 'themes', 'assets', 'preview.jpg', 'LICENSE.txt'], { cwd: dir }); // video is already compressed → store
    fs.copyFileSync(path.join(dir, 'preview.jpg'), path.join(OUT, id + '-preview.jpg'));
    console.log(`${id}: ${(fs.statSync(pack).size / 1048576).toFixed(1)} MiB, ${SECONDS}s loop, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  }
  await b.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('PACKS_DONE');
})().catch(e => { console.error(e); process.exit(1); });
