// TRAY Control Deck — Player UI (runs locally inside the APK's WebView; the network/crypto engine is native Kotlin).
// Rules kept from the native UI: no fake data, offline taps never queued, first touch on ambient only dismisses,
// statuses always shown with icon + text (not color only), reduce-motion honoured.
import { icon } from './icons.js';
import { createFx, applyTheme, press as fxPress, normalizeTheme, enter as fxEnter } from './fx/themefx.js';
import BUILTIN_THEMES from './fx/builtin-themes.js';

const $ = (s, r = document) => r.querySelector(s);
const h = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ───────────────────────── native bridge ─────────────────────────
const N = window.TrayNative;
const pending = new Map(); let pid = 0;
function call(method, ...args) {
  if (!N) return null;
  try { const r = N.call(method, JSON.stringify(args)); return r ? JSON.parse(r) : null; } catch (e) { console.error(method, e); return null; }
}
function callAsync(method, ...args) {
  return new Promise(res => {
    const r = call(method, ...args);
    if (r && r.pending) pending.set(r.pending, res); else res(r);
  });
}

// ───────────────────────── state ─────────────────────────
const S = {
  link: { state: 'OFFLINE', ko: '오프라인', canControl: false, error: null, host: 'PC', paired: false },
  profile: null, appState: null, media: null, mediaThumb: null, spectrum: null, runs: {}, readback: {},
  catalog: {}, tele: {}, hist: {}, prefs: { reduceMotion: false, showRtt: true, haptics: true, gfx: 'auto', keepOn: 'charging', loopPages: null, ambientSec: -1, pinned: false, lastPage: null },
  device: {}, sync: null, rtt: null, page: 0, ambient: false, info: {},
};
const listeners = { tele: new Map() }; // sensorId → Set(fn)

window.deck = {
  resolve(id, json) { const f = pending.get(id); pending.delete(id); f && f(json); },
  emit(type, p) {
    switch (type) {
      case 'state': { const was = S.link; S.link = p; onLink(was); break; }
      case 'sync': S.sync = p; drawSync(); break;
      case 'profile': S.profile = p; buildDeck(); break;
      case 'appState': S.appState = p; refreshStateful(); break;
      case 'media': S.media = p; refreshMedia(); if (p && p.thumbHash && p.thumbHash !== S.mediaThumbHash) loadThumb(p.thumbHash); break;
      case 'spectrum': S.spectrum = p; drawSpectrum(); break;
      case 'runs': S.runs = p || {}; refreshRuns(); break;
      case 'readback': S.readback = p || {}; refreshControls(); break;
      case 'catalog': S.catalog = p || {}; refreshAllSensors(); break;
      case 'tele': for (const [id, v] of Object.entries(p)) { S.tele[id] = v; pushHist(id, v); fire(id); } break;
      case 'teleHist': for (const [id, arr] of Object.entries(p)) { S.hist[id] = arr.slice(-900); fire(id); } break;
      case 'rtt': S.rtt = p; drawTop(); break;
      case 'device': S.device = p; drawTop(); pageFx?.setLowPower(lowPower()); break;
      case 'pairStatus': { const el = $('#pairStatus'); if (el) el.textContent = p.text; break; }
      case 'event': onEvent(p); break;
      case 'back': onBack(); break;
    }
  },
};
function pushHist(id, v) { const a = S.hist[id] || (S.hist[id] = []); a.push([v.ts || Date.now(), v.s ? null : v.v]); if (a.length > 900) a.splice(0, a.length - 900); }
function fire(id) { const set = listeners.tele.get(id); if (set) for (const f of set) f(); }

// ───────────────────────── formatting (units never mixed; null ≠ 0) ─────────────────────────
function fmt(v, unit, dec = 0, status = 'OK') {
  if (status && status !== 'OK' && status !== 'WAITING') return ({ UNSUPPORTED: '미지원', PERMISSION_REQUIRED: '권한 필요', STALE: '지연됨', DISCONNECTED: '연결 끊김', ERROR: '오류', UNAVAILABLE: 'N/A' })[status] || status;
  if (v == null) return status === 'WAITING' ? '…' : 'N/A';
  const f = (x, d) => x.toFixed(d);
  switch (unit) {
    case 'B': return Math.abs(v) >= 2 ** 30 ? f(v / 2 ** 30, 1) + ' GiB' : Math.abs(v) >= 2 ** 20 ? f(v / 2 ** 20, 0) + ' MiB' : f(v / 1024, 0) + ' KiB';
    case 'B/s': return v >= 1e9 ? f(v / 1e9, 2) + ' GB/s' : v >= 1e6 ? f(v / 1e6, 1) + ' MB/s' : v >= 1e3 ? f(v / 1e3, 0) + ' KB/s' : f(v, 0) + ' B/s';
    case 's': { const s = Math.floor(v); return s >= 86400 ? `${Math.floor(s / 86400)}일 ${Math.floor(s % 86400 / 3600)}시간` : s >= 3600 ? `${Math.floor(s / 3600)}시간 ${Math.floor(s % 3600 / 60)}분` : `${Math.floor(s / 60)}분 ${s % 60}초`; }
    case 'bool': return v ? '예' : '아니오';
    case '%': return f(v, dec) + '%';
    case '': case 'count': case 'level': case undefined: return f(v, dec);
    default: return f(v, dec) + ' ' + unit;
  }
}
const mmss = s => { s = Math.max(0, Math.floor(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

// ───────────────────────── toasts / dialogs / sheets ─────────────────────────
function toast(msg, kind = '') {
  const t = h('div', `toast glass ${kind}`, esc(msg));
  $('#toasts').append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 400); }, 3600);
}
let overlays = 0;
function setOverlay(d) { overlays = Math.max(0, overlays + d); call('setBackState', overlays > 0); }
function closeTop() { const all = $('#overlay').children; if (!all.length) return false; const last = [...all].reverse().find(e => e.dataset.close); if (last) last._close(); return true; }
function onBack() { if (!closeTop() && S.ambient) exitAmbient(); }

function sheet(title, bodyEl) {
  const scrim = h('div', 'scrim'); const sh = h('div', 'sheet glass');
  sh.append(h('h3', null, esc(title)), bodyEl);
  const close = () => { scrim.remove(); sh.style.animation = 'sheetUp .3s reverse both'; setTimeout(() => sh.remove(), 280); setOverlay(-1); };
  scrim.onclick = close; sh.dataset.close = '1'; sh._close = close;
  $('#overlay').append(scrim, sh); setOverlay(1);
  return close;
}
function dialog({ title, body, okText = '실행', cancelText = '취소', danger = false, countdown = 0 }) {
  return new Promise(res => {
    const scrim = h('div', 'scrim'); const d = h('div', 'dialog glass');
    d.innerHTML = `<div class="ic">${icon('warn')}</div><h3>${esc(title)}</h3><p>${esc(body)}</p>` +
      (countdown ? `<div class="countdown" style="--cd:${countdown}s"><span>안전 확인</span><i></i></div>` : '') +
      `<div class="row"><button class="btn ghost" data-v="0">${esc(cancelText)}</button><button class="btn ${danger ? 'danger' : 'primary'}" data-v="1">${esc(okText)}</button></div>`;
    const ok = d.querySelector('[data-v="1"]');
    if (countdown) { ok.disabled = true; ok.style.opacity = .5; setTimeout(() => { ok.disabled = false; ok.style.opacity = 1; }, countdown * 1000); }
    const done = v => { scrim.remove(); d.remove(); setOverlay(-1); res(v); };
    d.querySelectorAll('[data-v]').forEach(b => b.onclick = () => !b.disabled && done(b.dataset.v === '1'));
    scrim.onclick = () => done(false); d.dataset.close = '1'; d._close = () => done(false);
    $('#overlay').append(scrim, d); setOverlay(1);
  });
}
// ripple on all .btn
document.addEventListener('pointerdown', e => {
  const b = e.target.closest('.btn'); if (!b) return;
  const r = b.getBoundingClientRect(), s = Math.max(r.width, r.height) * 2;
  const rp = h('span', 'ripple'); rp.style.cssText = `width:${s}px;height:${s}px;left:${e.clientX - r.left - s / 2}px;top:${e.clientY - r.top - s / 2}px`;
  b.append(rp); setTimeout(() => rp.remove(), 650);
}, true);

// ───────────────────────── screens ─────────────────────────
function show(id) { for (const s of ['pair', 'deck']) $('#' + s).classList.toggle('hidden', s !== id); }
function applyMotion() { document.documentElement.classList.toggle('rm', !!(S.prefs.reduceMotion || S.profile?.settings?.reduceMotion || S.profile?.settings?.animationLevel === 'none')); }

function onLink(was) {
  if (!S.link.paired && !S.profile) { const m = $('#pair').dataset.mode; if (m !== 'working' && m !== 'manual') renderPair(); show('pair'); return; }
  if ($('#pair').dataset.mode === 'working' && S.link.paired) { /* paired → deck */ }
  if (!S.profile) { renderWaiting(); show('pair'); return; }
  show('deck'); drawTop(); drawOffline();
  if (was && was.canControl !== S.link.canControl && richFx()) { const tb = $('#deck .topbar'); if (tb) { tb.classList.remove('linkflash', 'ok', 'bad'); void tb.offsetWidth; tb.classList.add('linkflash', S.link.canControl ? 'ok' : 'bad'); } }
  if (S.link.state === 'REVOKED' && !S.link.paired) dialog({ title: '연결이 해제되었습니다', body: 'PC에서 이 기기의 연결을 해제했습니다. 다시 사용하려면 새로 페어링해 주세요.', okText: '새로 페어링', cancelText: '닫기' }).then(v => { if (v) { call('unpair'); S.profile = null; renderPair(); show('pair'); } });
  if (was && !was.canControl && S.link.canControl) refreshAllTiles();
  if (was && was.canControl && !S.link.canControl) refreshAllTiles();
}

// ── pairing ──
function renderPair(mode = 'intro', err = null) {
  const el = $('#pair'); el.dataset.mode = mode; el.innerHTML = '';
  const hero = h('div', 'pair-hero', `<div class="logo"><b></b><b></b><b></b><b></b></div><h1>TRAY CONTROL DECK</h1><p>PC와 같은 Wi‑Fi/LAN에서 바로 연결되는 무선 스트림덱</p>
    <div class="chips"><span class="chip">${icon('shield')}TLS 암호화</span><span class="chip">${icon('wifi')}외부 서버 없음</span><span class="chip">${icon('zap')}회원가입 없음</span></div>`);
  const card = h('div', 'pair-card glass');
  el.append(hero, card);
  if (mode === 'intro') {
    card.innerHTML = `<h2>처음 연결하기</h2><div class="steps">
      <div class="step"><div class="n">1</div><div><b>PC에서 Studio 열기</b><span>연결 · 기기 → <b style="display:inline">QR 코드 만들기</b></span></div></div>
      <div class="step"><div class="n">2</div><div><b>QR 스캔</b><span>120초 동안 한 번만 쓸 수 있는 일회용 코드입니다</span></div></div>
      <div class="step"><div class="n">3</div><div><b>PC에서 승인</b><span>이후에는 앱을 열면 자동으로 연결됩니다</span></div></div></div>
      <div class="actions"><button class="btn primary glow-pulse" id="bScan">${icon('qr')}QR로 연결</button><button class="btn ghost" id="bManual">${icon('keyboard')}수동 연결</button></div>
      <div style="text-align:center;margin-top:12px"><button class="btn link" id="bDiag">연결 문제 진단</button></div>`;
    $('#bScan').onclick = async () => {
      const r = await callAsync('scanQr');
      if (!r || r.cancelled) return;
      if (r.denied) { renderPair('manual', '카메라 권한이 거부되었습니다. 수동 연결을 사용할 수 있습니다.'); return; }
      startPair(() => callAsync('pair', r.text));
    };
    $('#bManual').onclick = () => renderPair('manual');
    $('#bDiag').onclick = openDiagnostics;
  } else if (mode === 'manual') {
    card.innerHTML = `<h2>수동 연결</h2><p style="color:var(--dim);font-size:13px;margin:-8px 0 18px;line-height:1.5">PC Studio → 연결 → QR 아래 '수동 연결 정보'를 입력합니다. IP만으로는 인증하지 않고 보안 지문으로 PC를 확인합니다.</p>
      <label class="field"><span>PC 주소</span><input id="mAddr" inputmode="decimal" placeholder="192.168.0.10"></label>
      <label class="field"><span>포트</span><input id="mPort" inputmode="numeric" value="43728"></label>
      <label class="field"><span>보안 지문 (26자)</span><input id="mFp" autocapitalize="characters" spellcheck="false"></label>
      <label class="field"><span>일회용 코드</span><input id="mCode" autocapitalize="characters" placeholder="XXXXX-XXXXX" spellcheck="false"></label>
      <div class="actions"><button class="btn primary" id="mGo">${icon('shield')}안전하게 연결</button><button class="btn ghost" id="mBack">${icon('back')}뒤로</button></div>`;
    $('#mBack').onclick = () => renderPair();
    $('#mGo').onclick = () => {
      const a = $('#mAddr').value.trim(), p = parseInt($('#mPort').value) || 43728, f = $('#mFp').value.trim(), c = $('#mCode').value.trim();
      if (!a || f.length < 20 || c.replace(/[^0-9A-Za-z]/g, '').length < 10) { toast('주소, 26자 보안 지문, 10자리 코드를 모두 입력해 주세요', 'warn'); return; }
      startPair(() => callAsync('pairManual', a, p, f, c));
    };
  } else if (mode === 'working') {
    card.innerHTML = `<div class="working"><div class="orbit"><i></i><i></i><i></i><b></b></div><p id="pairStatus">PC에 연결하는 중…</p><span style="color:var(--dim);font-size:13px;margin-top:6px">PC 화면에 승인 창이 뜨면 '예'를 눌러 주세요</span></div>`;
  }
  if (err) card.append(h('div', 'banner', esc(err)));
}
async function startPair(fn) {
  renderPair('working');
  const r = await fn();
  if (!r || !r.ok) renderPair('intro', r?.message || r?.code || '연결하지 못했습니다');
  else { toast('연결되었습니다 · 조작대를 받아오는 중', ''); call('haptic', 'confirm'); }
}
function renderWaiting() {
  const el = $('#pair'); el.dataset.mode = 'waiting'; el.innerHTML = '';
  const card = h('div', 'pair-card glass', `<div class="working"><div class="orbit"><i></i><i></i><i></i><b></b></div><p>${esc(S.link.ko || '연결 중')}</p>
    <span style="color:var(--dim);font-size:13px;margin-top:6px">${esc(S.link.error?.message || (S.sync ? `${S.sync.phase} ${Math.round(S.sync.received / 1024)} / ${Math.round(S.sync.total / 1024)} KiB` : 'PC에서 조작대를 받아오는 중입니다'))}</span></div>
    <div class="actions"><button class="btn primary" id="wRetry">${icon('refresh')}다시 연결</button><button class="btn ghost" id="wDiag">${icon('activity')}연결 진단</button></div>`);
  el.append(h('div', 'pair-hero', `<div class="logo spin"><b></b><b></b><b></b><b></b></div><h1>${esc(S.link.host || 'TRAY')}</h1>`), card);
  $('#wRetry').onclick = () => call('retry'); $('#wDiag').onclick = openDiagnostics;
}

// ───────────────────────── deck ─────────────────────────
// Themes: built-ins bundled with this APK (themes/builtin) win for known ids; unknown ids use the copy the PC embedded in the profile.
const BUILTIN = Object.fromEntries(BUILTIN_THEMES.map(t => [t.themeId, t]));
function themeOf(id) {
  const raw = BUILTIN[id] || S.profile?.themes?.find(x => x.themeId === id) || BUILTIN.classic;
  const t = normalizeTheme(raw), k = t.tokens;
  return Object.assign(t, { bg: k.background, surface: k.surface, text: k.text, dim: k.textDim, accent: k.accent, r: k.radius, glow: k.glow, rgb: k.rgb, light: k.light,
    tr: t.motion.pageTransition, dur: Math.max(160, t.motion.durationMs + 80), press: t.motion.pressScale });
}
const lowPower = () => !!(S.prefs.reduceMotion || (S.device.thermal ?? 0) >= 3 || (!S.device.charging && (S.device.battery ?? 100) <= 15));
let pageFx = null;
/** Rich motion allowed? (not reduced-motion, not graphics saver, animation level not none/light) */
const richFx = () => !document.documentElement.classList.contains('rm') && !document.documentElement.classList.contains('gfx-saver') && !['none', 'light'].includes(S.profile?.settings?.animationLevel);
// performance guard: the fx controller reports its level; saver/static also turns off blur + CSS loops
function onGfx(level, stats) {
  S.gfx = { level, ...stats };
  document.documentElement.classList.toggle('gfx-saver', level === 'saver' || level === 'static' || S.prefs.gfx === 'saver');
  const el = document.getElementById('gfxNow'); if (el) el.textContent = gfxText();
}
const GFX_KO = { max: '최고', balanced: '균형', saver: '절전', static: '정지 화면' };
function gfxText() { const g = S.gfx; return g ? `현재 ${GFX_KO[g.level] || g.level}${g.fps ? ` · ${g.fps} FPS · 그리기 ${g.cost} ms` : ''}` : '배경 효과가 없는 테마는 측정하지 않습니다'; }
function startPageFx(i) {
  pageFx?.destroy(); pageFx = null;
  const el = track?.children[i]; if (!el || !el._theme) return;
  const t = el._theme;
  if (t.fx.background === 'none' && !t.fx.assetHash && t.fx.overlay === 'none') return;
  pageFx = createFx(el, t, { assetUrl: h => '/files/' + h, isVideo: h => (S.profile?.assetMime?.[h] || '').startsWith('video/'), lowPower: lowPower(), reduced: document.documentElement.classList.contains('rm'),
    quality: S.prefs.gfx || 'auto', onQuality: onGfx });
  (el.querySelector('.scroller') || el.querySelector('.grid'))?.before(pageFx.layer);
  pageFx.start();
}
// gyro parallax: the animated background drifts opposite to the device tilt (rich motion only)
let gyro = { x: 0, y: 0, raf: 0 };
window.addEventListener('deviceorientation', e => {
  if (!richFx() || e.beta == null) return;
  gyro.x = Math.max(-1, Math.min(1, (e.gamma || 0) / 25)); gyro.y = Math.max(-1, Math.min(1, ((e.beta || 0) - 40) / 25));
  if (!gyro.raf) gyro.raf = requestAnimationFrame(() => { gyro.raf = 0; const d = document.getElementById('deck'); d?.style.setProperty('--gx', gyro.x.toFixed(3)); d?.style.setProperty('--gy', gyro.y.toFixed(3)); });
}, { passive: true });
document.addEventListener('visibilitychange', () => { if (document.hidden) pageFx?.stop(); else if (!S.ambient) pageFx?.start(); });
let PHONE = new URLSearchParams(location.search).get('form') === 'phone'; // set from the native build flavour at boot (?form= only for previews)
if (PHONE) document.documentElement.classList.add('phone');
const portrait = () => window.innerHeight > window.innerWidth * 1.1;
let lastPortrait = null;
window.addEventListener('resize', () => { const p = portrait(); if (S.profile && lastPortrait !== null && p !== lastPortrait) buildDeck(); lastPortrait = p; });
const pages = () => (S.profile?.pages || []).slice().sort((a, b) => a.order - b.order);
const action = id => S.profile?.actions?.find(a => a.actionId === id);
const tileRegistry = new Map(); // tileId → {el, tile, update()}
let track, viewport;

function buildDeck() {
  applyMotion(); lastPortrait = portrait();
  const el = $('#deck'); el.innerHTML = '';
  for (const [, set] of listeners.tele) set.clear();
  for (const r of tileRegistry.values()) clearInterval(r.timer); // widget/clock intervals of the previous build
  tileRegistry.clear();
  if (!S.profile) return;
  el.append(h('div', 'topbar glass', ''), h('div', 'offline hidden', ''), h('div', 'syncbar hidden', '<i></i>'));
  viewport = h('div', 'viewport'); track = h('div', 'track'); viewport.append(track); el.append(viewport, h('div', 'dots'));
  const ps = pages();
  ps.forEach((pg, pi) => track.append(buildPage(pg, pi)));
  const want = S.prefs.lastPage ?? S.profile.homePageId;
  S.page = Math.max(0, ps.findIndex(p => p.pageId === want));
  goTo(S.page, false);
  attachPager();
  drawTop(); drawOffline(); drawSync();
  show('deck');
  resubscribe();
  armIdle();
}

function buildPage(pg, pi) {
  const t = themeOf(pg.themeId);
  const page = h('div', 'page');
  page.dataset.page = pg.pageId;
  page.style.cssText = `--pbg:${t.bg};--surface-solid:${t.surface};--text:${t.text};--dim:${t.dim};--accent:${t.accent};--r:${t.r}px;--press:${t.press}`;
  applyTheme(page, t); page._theme = t;
  if (pg.background?.assetHash) {
    const src = '/files/' + pg.background.assetHash;
    page.append(pg.background.kind === 'video' ? Object.assign(h('video', 'bgimg'), { src, muted: true, loop: true, autoplay: true, playsInline: true }) : Object.assign(h('img', 'bgimg'), { src }));
    page.append(Object.assign(h('div', 'bgdim'), { style: `background:rgba(0,0,0,${pg.background.dim ?? .35})` }));
  } else if (pg.background?.color) page.style.setProperty('--pbg', pg.background.color);
  const grid = h('div', 'grid');
  // portrait reflow: a landscape grid (cols > rows) is transposed so tiles stay usable on a vertical screen; no overlap can occur
  if (PHONE) return buildPhonePage(page, pg, t, grid);
  const flip = portrait() && pg.grid.columns > pg.grid.rows; buildFlip = flip;
  const cols = flip ? pg.grid.rows : pg.grid.columns, rows = flip ? pg.grid.columns : pg.grid.rows;
  grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0,1fr))`;
  grid.style.gridTemplateRows = `repeat(${rows}, minmax(0,1fr))`;
  (pg.tiles || []).forEach((tile, i) => {
    if (tile.row + tile.rowSpan > pg.grid.rows || tile.col + tile.colSpan > pg.grid.columns) return;
    const te = buildTile(tile, i, t);
    const [r, c, rs, cs] = flip ? [tile.col, tile.row, tile.colSpan, tile.rowSpan] : [tile.row, tile.col, tile.rowSpan, tile.colSpan];
    te.style.gridArea = `${r + 1} / ${c + 1} / span ${rs} / span ${cs}`;
    grid.append(te);
  });
  page.append(grid);
  return page;
}

// ── phone-only APK: compact flow layout (reading order, 3 columns portrait / 5 landscape, page scrolls vertically) ──
const PHONE_WIDE = new Set(['sensor', 'nowPlaying', 'visualizer', 'video', 'touchpad', 'joystick', 'clock']);
function buildPhonePage(page, pg, t, grid) {
  buildFlip = false;
  const pc = innerWidth < 340 ? 2 : innerWidth > innerHeight ? 5 : 3;
  grid.classList.add('phone-flow');
  grid.style.gridTemplateColumns = `repeat(${pc}, minmax(0,1fr))`;
  const tiles = (pg.tiles || []).filter(x => x.row + x.rowSpan <= pg.grid.rows && x.col + x.colSpan <= pg.grid.columns).sort((a, b) => a.row - b.row || a.col - b.col);
  tiles.forEach((tile, i) => {
    const te = buildTile(tile, i, t);
    const wide = PHONE_WIDE.has(tile.kind) || tile.colSpan > 1;
    const cs = !wide ? 1 : pc >= 5 ? Math.min(3, Math.max(2, tile.colSpan)) : pc; // portrait: wide tiles take the full width (no holes)
    const rs = tile.kind === 'slider' && !tile.control?.vertical ? 1 : Math.min(2, Math.max(tile.rowSpan, tile.kind === 'slider' || tile.kind === 'touchpad' ? 2 : 1));
    te.style.gridColumn = `span ${cs}`; te.style.gridRow = `span ${rs}`;
    grid.append(te);
  });
  const scroller = h('div', 'scroller'); scroller.append(grid); page.append(scroller);
  return page;
}

/** Success confetti in the theme's colours (DOM particles, auto-removed). */
function confetti(el) {
  const th = el.closest('.page')?._theme, cols = th ? [th.tokens.accent, th.tokens.accent2 || '#fff', th.tokens.accent3 || th.tokens.success, '#ffffff'] : ['#5b8cff', '#3fd6e0', '#b26bff', '#fff'];
  const box = h('div', 'confetti');
  for (let k = 0; k < 22; k++) { const i = h('i'); const a = Math.random() * Math.PI * 2, d = 40 + Math.random() * 90;
    i.style.cssText = `--x:${Math.cos(a) * d}px;--y:${Math.sin(a) * d - 30}px;--r:${Math.random() * 720 - 360}deg;background:${cols[k % cols.length]};animation-delay:${Math.random() * 60}ms;width:${4 + Math.random() * 5}px;height:${6 + Math.random() * 8}px`; box.append(i); }
  el.append(box); setTimeout(() => box.remove(), 1200);
}

/** Advanced per-tile look (v1.3): gradient, border, radius, icon size, label position/weight, badge, idle override. */
function applyTileLook(el, st) {
  const S2 = el.style;
  if (st.background2) S2.setProperty('--tbg', `linear-gradient(${st.gradientAngle ?? 135}deg, ${st.background || 'var(--td-surface, var(--surface-solid))'}, ${st.background2})`);
  if (st.borderColor || (st.borderWidth ?? -1) >= 0) { S2.borderStyle = 'solid'; if (st.borderColor) S2.borderColor = st.borderColor; if ((st.borderWidth ?? -1) >= 0) S2.borderWidth = st.borderWidth + 'px'; }
  if ((st.radius ?? -1) >= 0) S2.borderRadius = st.radius + 'px';
  S2.setProperty('--is', st.iconScale ?? 1); S2.setProperty('--tfw', st.fontWeight ?? 700);
  el.classList.toggle('lp-top', st.labelPos === 'top'); el.classList.toggle('lp-bottom', st.labelPos === 'bottom');
  if (st.idle) el.dataset.idle = st.idle;
  if (st.badge) el.append(Object.assign(h('span', 'tbadge'), { textContent: st.badge.slice(0, 8) }));
}
/** Theme with the tile's press override applied (for press effects). */
function tileTheme(el, tile) { const th = el.closest('.page')?._theme; return th && tile?.style?.press ? { ...th, motion: { ...th.motion, press: tile.style.press } } : th; }

function tileShell(tile, i) {
  const el = h('div', 'tile tdt'); el.style.setProperty('--i', i); fxEnter(el, i);
  el.append(h('span', 'tdidle'));
  if (tile.style?.accent) el.style.setProperty('--ta', tile.style.accent);
  if (tile.style?.background) el.style.setProperty('--tbg', tile.style.background);
  if (tile.style?.foreground) el.style.setProperty('--tfg', tile.style.foreground);
  el.style.setProperty('--tfs', tile.style?.fontScale ?? 1);
  applyTileLook(el, tile.style || {});
  el.setAttribute('aria-label', tile.a11yLabel || tile.label);
  const inn = h('div', 'in'); el.append(inn);
  return { el, inn };
}

function buildTile(tile, i, theme) {
  const { el, inn } = tileShell(tile, i);
  const reg = { el, tile, update: () => {} };
  tileRegistry.set(tile.tileId, reg);
  switch (tile.kind) {
    case 'action': buildAction(reg, inn); break;
    case 'sensor': buildSensor(reg, inn); break;
    case 'slider': buildSlider(reg, inn); break;
    case 'dial': buildDial(reg, inn); break;
    case 'joystick': buildJoystick(reg, inn); break;
    case 'touchpad': buildTouchpad(reg, inn); break;
    case 'video': buildVideo(reg, inn); break;
    case 'image': buildImage(reg, inn); break;
    case 'clock': buildClock(reg, inn); break;
    case 'timer': buildTimer(reg, inn); break;
    case 'note': buildNote(reg, inn); break;
    case 'weather': buildWeather(reg, inn); break;
    case 'calendar': buildCalendar(reg, inn); break;
    case 'slideshow': buildSlideshow(reg, inn); break;
    case 'nowPlaying': buildNowPlaying(reg, inn); break;
    case 'visualizer': buildVisualizer(reg, inn); break;
    default: inn.innerHTML = `<div class="empty">${esc(tile.label)}</div>`;
  }
  reg.update();
  return el;
}

// ── action tile + gesture classifier ──
function stateActive(key) {
  if (key === 'audio.master.mute') return !!S.appState?.audio?.muted;
  if (key === 'audio.mic.mute') return !!S.appState?.mic?.muted;
  return false;
}
function buildAction(reg, inn) {
  const { tile, el } = reg;
  el.classList.add('act');
  const img = tile.style?.imageHash ? '/files/' + tile.style.imageHash : null;
  const iconRef = tile.iconRef || '';
  if (img && tile.style.imageMode !== 'icon') { el.prepend(Object.assign(h('img', 'cover'), { src: img, style: `opacity:${tile.style.imageOpacity ?? 1}` }), h('div', 'shade')); }
  const ico = iconRef.startsWith('asset:') ? `<img src="/files/${iconRef.slice(6)}">` : (img && tile.style.imageMode === 'icon') ? `<img src="${img}">` : icon(iconRef);
  inn.innerHTML = `<div class="ico tdi">${ico}</div>${tile.style?.showLabel !== false ? `<div class="lbl tdl">${esc(tile.label)}</div>` : ''}<div class="badge-off">오프라인</div>`;
  const status = h('div', 'status'); el.append(status);
  let lastRun = null;
  reg.update = () => {
    const tap = action(tile.bindings?.tap?.actionId);
    const local = tap && ['deck.page', 'deck.ambient', 'pc.wake'].includes(tap.type);
    el.classList.toggle('disabled', !S.link.canControl && !local);
    const act = stateActive(tile.stateKey); el.classList.toggle('active', act);
    const ss = tile.style?.states?.ACTIVE;
    if (ss) { // state-driven look: colour, icon and label swap while ACTIVE (e.g. muted → red mic-off)
      el.style.setProperty('--ta', act && ss.accent ? ss.accent : (tile.style?.accent || ''));
      if (!tile.style?.accent && !(act && ss.accent)) el.style.removeProperty('--ta');
      if (ss.background) el.style.setProperty('--tbg', act ? ss.background : (tile.style?.background || '')), (!act && !tile.style?.background) && el.style.removeProperty('--tbg');
      const ic = el.querySelector('.ico'); if (ic && ss.iconRef && !ic.querySelector('img')) ic.innerHTML = icon(act ? ss.iconRef : (tile.iconRef || ''));
      const lb = el.querySelector('.lbl'); if (lb && ss.label) lb.textContent = act ? ss.label : tile.label;
    }
    const run = S.runs[tile.tileId];
    if (run === lastRun) return; lastRun = run;
    el.classList.remove('running', 'fail'); status.innerHTML = ''; el.querySelector('.err')?.remove();
    if (!run) return;
    if (run.state === 'PENDING') status.innerHTML = '<div class="spin"></div>';
    else if (run.state === 'RUNNING') { el.classList.add('running'); status.innerHTML = '<div class="spin"></div>'; }
    else if (run.state === 'SUCCESS') { status.innerHTML = icon('ok'); const b = h('div', 'burst'); el.append(b); setTimeout(() => b.remove(), 800); call('haptic', 'confirm'); if (richFx()) confetti(el); }
    else if (run.state === 'FAILED' || run.state === 'UNKNOWN') {
      status.innerHTML = icon(run.state === 'FAILED' ? 'fail' : 'unknown');
      void el.offsetWidth; el.classList.add('fail'); if (richFx()) { el.classList.remove('tdp-glitching'); void el.offsetWidth; el.classList.add('tdp-glitching'); setTimeout(() => el.classList.remove('tdp-glitching'), 420); }
      el.append(h('div', `err ${run.state === 'UNKNOWN' ? 'warn' : ''}`, esc((run.message || run.code || '').split('\n')[0])));
      call('haptic', 'reject');
    }
  };
  gestures(el, tile, (g, e) => onGesture(tile, g, e));
}

function gestures(el, tile, cb) {
  const hasLong = !!tile.bindings?.longPress, hasDouble = !!tile.bindings?.doubleTap;
  const LP = S.profile?.settings?.longPressMs || 500, DT = S.profile?.settings?.doubleTapMs || 280;
  let down = null, lpTimer = null, waitSecond = null, lastTap = 0;
  el.addEventListener('pointerdown', e => {
    if (pager.swiping) return;
    down = { x: e.clientX, y: e.clientY, id: e.pointerId, fired: false };
    if (richFx()) { const r = el.getBoundingClientRect(); el.style.setProperty('--rx', (((e.clientY - r.top) / r.height - .5) * -14).toFixed(1) + 'deg'); el.style.setProperty('--ry', (((e.clientX - r.left) / r.width - .5) * 14).toFixed(1) + 'deg'); }
    el.classList.add('pressed');
    if (hasLong && richFx()) { el.querySelector('.lpring')?.remove(); const ring = h('span', 'lpring'); ring.style.setProperty('--lp', LP + 'ms'); el.append(ring); }
    const th = tileTheme(el, tile); if (th) fxPress(el, e.clientX, e.clientY, th); pageFx?.touch(e.clientX, e.clientY);
    if (waitSecond) { clearTimeout(waitSecond); waitSecond = null; down.second = true; }
    if (hasLong) lpTimer = setTimeout(() => { if (down) { down.fired = true; el.classList.remove('pressed'); el.querySelector('.lpring')?.classList.add('full'); setTimeout(() => el.querySelector('.lpring')?.remove(), 450); call('haptic', 'long'); cb('longPress', e); } }, LP);
  });
  const cancel = () => { clearTimeout(lpTimer); el.classList.remove('pressed'); el.querySelector('.lpring')?.remove(); down = null; };
  el.addEventListener('pointermove', e => { if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 12) cancel(); });
  el.addEventListener('pointercancel', cancel);
  el.addEventListener('pointerleave', cancel);
  el._cancelPress = cancel;
  el.addEventListener('pointerup', e => {
    if (!down) return;
    clearTimeout(lpTimer); el.classList.remove('pressed'); if (!down.fired) el.querySelector('.lpring')?.remove();
    const d = down; down = null;
    if (d.fired) return;
    if (d.second) { cb('doubleTap', e); return; }
    if (hasDouble) { waitSecond = setTimeout(() => { waitSecond = null; cb('tap', e); }, DT); return; }
    const now = Date.now(); if (now - lastTap < (tile.debounceMs ?? 250)) return; lastTap = now;
    call('haptic', 'tap'); cb('tap', e);
  });
}

async function onGesture(tile, g) {
  const a = action(tile.bindings?.[g]?.actionId);
  if (!a) return;
  if (a.type === 'deck.page') { const t = a.args?.pageId || 'home'; t === 'next' ? goTo(S.page + 1) : t === 'prev' ? goTo(S.page - 1) : goToId(t === 'home' ? S.profile.homePageId : t); return; }
  if (a.type === 'deck.ambient') { enterAmbient(); return; }
  if (a.type === 'pc.wake') { wake(); return; }
  if (!S.link.canControl) { toast('PC와 연결되어 있지 않아 실행하지 않았습니다 (명령은 저장되지 않습니다)', 'warn'); return; }
  if (a.confirm || a.riskClass === 'high') {
    const msg = { 'pc.shutdown': `PC를 ${Math.max(10, a.countdownSec || 10)}초 후 종료합니다. 저장하지 않은 문서가 있으면 Windows가 막을 수 있으며 '종료 취소'로 취소할 수 있습니다.`,
      'pc.restart': `PC를 ${Math.max(10, a.countdownSec || 10)}초 후 재부팅합니다. '종료 취소'로 취소할 수 있습니다.`, 'pc.sleep': 'PC를 절전 모드로 전환합니다. 연결이 끊어집니다.', 'pc.lock': 'PC를 잠급니다.' }[a.type] || '이 동작을 실행할까요?';
    if (!await dialog({ title: a.name || a.type, body: msg, danger: a.riskClass === 'high', countdown: a.riskClass === 'high' ? 2 : 0 })) return;
    call('invoke', tile.tileId, g, true); return;
  }
  call('invoke', tile.tileId, g, false);
}

async function wake() {
  if (!await dialog({ title: 'PC 켜기 (Wake‑on‑LAN)', body: '등록된 PC 네트워크 카드로 매직 패킷을 보냅니다. 패킷 전송은 부팅 성공이 아니며, 실제 인증 연결이 확인될 때만 "온라인"으로 표시합니다.', okText: '보내기' })) return;
  const r = await callAsync('wake'); toast(r?.text || '전송했습니다');
  const o = await callAsync('awaitOnline', 120000);
  toast(o?.online ? 'PC 온라인 확인됨 (인증된 연결 성공)' : 'PC 켜짐 미확인 — BIOS/NIC Wake‑on‑LAN 설정과 같은 LAN인지 확인해 주세요', o?.online ? '' : 'warn');
}

// ── sensor tile ──
function svgLine(points, win, min, max, w = 100, hgt = 40) {
  const now = points.length ? points[points.length - 1][0] : 0; if (!now) return { line: '', area: '' };
  const from = now - win * 1000;
  const vals = points.filter(p => p[0] >= from && p[1] != null).map(p => p[1]);
  const lo = min ?? (vals.length ? Math.min(0, Math.min(...vals)) : 0);
  const hi = max ?? (vals.length ? (Math.max(...vals) <= lo ? lo + 1 : Math.max(...vals) * 1.12) : lo + 1);
  let line = '', area = '', open = false, prevT = 0, startX = 0, lastX = 0;
  for (const [t, v] of points) {
    if (t < from) continue;
    const x = (t - from) / (win * 1000) * w;
    if (v == null || (open && t - prevT > 3000)) { if (open) { area += `L${lastX},${hgt}L${startX},${hgt}Z`; open = false; } if (v == null) continue; } // gaps stay gaps
    const y = hgt - clamp((v - lo) / (hi - lo), 0, 1) * hgt;
    if (!open) { line += `M${x.toFixed(1)},${y.toFixed(1)}`; area += `M${x.toFixed(1)},${hgt}L${x.toFixed(1)},${y.toFixed(1)}`; startX = x; open = true; }
    else { line += `L${x.toFixed(1)},${y.toFixed(1)}`; area += `L${x.toFixed(1)},${y.toFixed(1)}`; }
    prevT = t; lastX = x;
  }
  if (open) area += `L${lastX.toFixed(1)},${hgt}L${startX.toFixed(1)},${hgt}Z`;
  return { line, area };
}
let gid = 0, buildFlip = false;
function buildSensor(reg, inn) {
  const { tile } = reg; const c = tile.sensor || {}; const ids = c.sensorIds || []; const id = ids[0];
  const disp = c.display || 'number'; const gradId = 'g' + (++gid);
  inn.innerHTML = `<div class="s-head"><span class="t">${esc(tile.label)}</span><span class="st"></span></div>`;
  const val = h('div', 's-val ' + (['line', 'area', 'bar', 'vbar'].includes(disp) ? 'mid' : 'big'));
  let body = null;
  if (disp === 'line' || disp === 'area' || disp === 'netdual') {
    if (disp === 'netdual') { body = h('div', 'dual', '<span class="rx"></span><span class="tx"></span>'); inn.append(body); } else inn.append(val);
    const sp = h('div', 'spark', `<svg viewBox="0 0 100 40" preserveAspectRatio="none"><defs><linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--ta)" stop-opacity=".45"/><stop offset="1" stop-color="var(--ta)" stop-opacity="0"/></linearGradient></defs><path class="a" fill="url(#${gradId})"/><path class="l"/>${disp === 'netdual' ? '<path class="l2" fill="none" stroke="var(--warn)" stroke-width="2"/>' : ''}</svg>`);
    inn.append(sp);
  } else if (disp === 'gauge' || disp === 'semigauge') {
    const semi = disp === 'semigauge';
    const g = h('div', 'gauge', `<svg viewBox="0 0 100 100"><path class="trk" stroke-width="9" d="${semi ? 'M12,70 A38,38 0 0 1 88,70' : 'M25.1,82.4 A38,38 0 1 1 74.9,82.4'}"/><path class="val" stroke-width="9" d="${semi ? 'M12,70 A38,38 0 0 1 88,70' : 'M25.1,82.4 A38,38 0 1 1 74.9,82.4'}" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100"/></svg>`);
    g.append(val); inn.append(g); body = g;
  } else if (disp === 'bar' || disp === 'vbar') { inn.append(val, h('div', 'bar', '<i style="width:0"></i>')); }
  else if (disp === 'fps') { inn.append(val); body = h('div', 'sub'); inn.append(body); }
  else if (disp === 'topProcesses') { body = h('div', 'procs'); inn.append(body); }
  else inn.append(val);
  const st = inn.querySelector('.st');
  let shown = null;
  reg.update = () => {
    const v = S.tele[id] || { v: null, s: S.catalog[id] ? 'WAITING' : (Object.keys(S.catalog).length ? 'UNSUPPORTED' : 'WAITING') };
    reg.el.classList.toggle('warnhot', tile.sensor?.warn != null && v.v != null && v.v >= tile.sensor.warn);
    const status = v.s || 'OK'; const meta = S.catalog[id] || {}; const unit = c.unit ?? meta.unit ?? '';
    const warn = c.warn != null && status === 'OK' && v.v != null && v.v >= c.warn;
    st.innerHTML = status === 'STALE' || status === 'DISCONNECTED' ? icon('clock') : '';
    st.style.cssText = 'width:13px;height:13px;color:var(--warn)';
    const frac = status === 'OK' && v.v != null && c.max != null ? clamp((v.v - (c.min ?? 0)) / (c.max - (c.min ?? 0)), 0, 1) : null;
    const setVal = txt => { val.textContent = txt; val.classList.toggle('na', status !== 'OK'); val.classList.toggle('warn', warn); };
    // count-up animation of the displayed number (display only; data unchanged)
    if (status === 'OK' && v.v != null && typeof v.v === 'number' && !document.documentElement.classList.contains('rm')) {
      const from = shown ?? v.v, to = v.v, t0 = performance.now();
      shown = to;
      const step = now => { const p = Math.min(1, (now - t0) / 450), e = 1 - Math.pow(1 - p, 3); setVal(fmt(from + (to - from) * e, unit, c.decimals ?? 0, 'OK')); if (p < 1) requestAnimationFrame(step); };
      requestAnimationFrame(step);
    } else { shown = null; setVal(fmt(v.v, unit, c.decimals ?? 0, status)); }
    if (disp === 'gauge' || disp === 'semigauge') body.querySelector('.val').style.strokeDashoffset = frac == null ? 100 : (100 - frac * 100);
    if (disp === 'bar' || disp === 'vbar') {
      const s2 = ids[1] ? S.tele[ids[1]] : null;
      const f = s2?.v > 0 && v.v != null ? v.v / s2.v : frac;
      if (s2?.v != null) setVal(fmt(v.v, unit, c.decimals ?? 0, status) + ' / ' + fmt(s2.v, unit, c.decimals ?? 0));
      inn.querySelector('.bar i').style.width = ((f ?? 0) * 100) + '%';
    }
    if (disp === 'line' || disp === 'area' || disp === 'netdual') {
      const { line, area } = svgLine(S.hist[id] || [], c.windowSec || 60, c.min, c.max);
      inn.querySelector('path.l').setAttribute('d', line); inn.querySelector('path.a').setAttribute('d', area);
      if (disp === 'netdual') {
        const v2 = S.tele[ids[1]] || {}; const u2 = S.catalog[ids[1]]?.unit ?? unit;
        body.querySelector('.rx').textContent = '▼ ' + fmt(v.v, unit, 1, status); body.querySelector('.tx').textContent = '▲ ' + fmt(v2.v, u2, 1, v2.s || (v2.v == null ? 'UNAVAILABLE' : 'OK'));
        inn.querySelector('path.l2').setAttribute('d', svgLine(S.hist[ids[1]] || [], c.windowSec || 60, 0, null).line);
      }
    }
    if (disp === 'fps') { const low = S.tele[ids[1]] || {}; body.textContent = '1% LOW ' + fmt(low.v, '', 0, low.s || (low.v == null ? 'UNAVAILABLE' : 'OK')) + (v.t ? ' · ' + v.t : ''); }
    if (disp === 'topProcesses') { body.textContent = v.t || fmt(null, '', 0, status); }
  };
  for (const sid of ids) { if (!listeners.tele.has(sid)) listeners.tele.set(sid, new Set()); listeners.tele.get(sid).add(reg.update); }
}

// ── continuous controls (pointer captured: page swipe cannot steal them) ──
let seqThrottle = 0;
function controlValue(tile) {
  const c = tile.control;
  if (tile.stateKey === 'audio.master.volume' && S.appState?.audio?.volume != null) return c.min + S.appState.audio.volume / 100 * (c.max - c.min);
  if (tile.stateKey === 'media.position' && S.media?.durationSec > 0 && S.media.positionSec != null) return c.min + S.media.positionSec / S.media.durationSec * (c.max - c.min);
  return S.readback[tile.tileId] ?? null;
}
function captureDrag(el, { start, move, end }) {
  el.addEventListener('pointerdown', e => {
    if (!S.link.canControl) { toast('PC와 연결되어 있지 않습니다', 'warn'); return; }
    e.stopPropagation(); el.setPointerCapture(e.pointerId); el._drag = true; start(e);
  });
  el.addEventListener('pointermove', e => { if (el._drag) { e.stopPropagation(); move(e); } });
  const fin = e => { if (!el._drag) return; el._drag = false; end(e); };
  el.addEventListener('pointerup', fin); el.addEventListener('pointercancel', fin);
}
function buildSlider(reg, inn) {
  const { tile } = reg; const c = tile.control; const vert = !!c.vertical !== buildFlip;
  inn.innerHTML = `<div class="s-head"><span style="width:16px;height:16px;color:var(--ta)">${icon(tile.iconRef)}</span><span class="t">${esc(tile.label)}</span><b class="sv" style="color:var(--text);font-size:15px"></b></div>`;
  const ctl = h('div', `ctl ${vert ? 'v' : 'h'}`, '<div class="fill"></div><div class="knobline"></div>'); inn.append(ctl);
  let local = null, dragging = false;
  const draw = v => {
    const f = v == null ? 0 : clamp((v - c.min) / (c.max - c.min), 0, 1);
    ctl.querySelector('.fill').style[vert ? 'height' : 'width'] = f * 100 + '%';
    const k = ctl.querySelector('.knobline'); k.style[vert ? 'bottom' : 'left'] = `calc(${f * 100}% - 2px)`;
    const svEl = inn.querySelector('.sv'), nv = v == null ? '—' : String(Math.round(v)); if (svEl.textContent !== nv) { svEl.textContent = nv; if (richFx()) { svEl.classList.remove('bump'); void svEl.offsetWidth; svEl.classList.add('bump'); } }
  };
  const valAt = e => { const r = ctl.getBoundingClientRect(); const f = vert ? 1 - (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width; let v = c.min + clamp(f, 0, 1) * (c.max - c.min); if (c.step > 0) v = c.min + Math.round((v - c.min) / c.step) * c.step; return v; };
  captureDrag(ctl, {
    start: e => { dragging = true; local = valAt(e); draw(local); call('control', tile.tileId, 'start', { value: local }); },
    move: e => { local = valAt(e); draw(local); const n = performance.now(); if (n - seqThrottle > 33) { seqThrottle = n; call('control', tile.tileId, 'move', { value: local }); } },
    end: () => { dragging = false; call('control', tile.tileId, 'end', { value: local }); },
  });
  reg.update = () => { if (!dragging) draw(controlValue(tile)); };
}
function buildDial(reg, inn) {
  const { tile } = reg; const c = tile.control;
  const d = h('div', 'dial', `<svg viewBox="0 0 100 100"><path d="M25.1,82.4 A38,38 0 1 1 74.9,82.4" fill="none" stroke="rgba(255,255,255,.08)" stroke-width="9" stroke-linecap="round"/><path class="dv" d="M25.1,82.4 A38,38 0 1 1 74.9,82.4" fill="none" stroke="var(--ta)" stroke-width="9" stroke-linecap="round" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" style="filter:drop-shadow(0 0 8px var(--ta))"/></svg><div style="position:relative;text-align:center"><div class="s-val dvv" style="font-size:24px"></div><div class="sub">${esc(tile.label)}</div></div>`);
  inn.append(d);
  let local = null, dragging = false, prevA = 0;
  const draw = v => { const f = v == null ? 0 : clamp((v - c.min) / (c.max - c.min), 0, 1); d.querySelector('.dv').style.strokeDashoffset = 100 - f * 100; d.querySelector('.dvv').textContent = v == null ? '—' : Math.round(v); };
  const ang = e => { const r = d.getBoundingClientRect(); return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)) * 180 / Math.PI; };
  captureDrag(d, {
    start: e => { dragging = true; local = controlValue(tile) ?? c.min; prevA = ang(e); call('control', tile.tileId, 'start', { value: local }); },
    move: e => { const a = ang(e); let dd = a - prevA; if (dd > 180) dd -= 360; if (dd < -180) dd += 360; prevA = a; local = clamp(local + dd / 270 * (c.max - c.min), c.min, c.max); if (c.step > 0) local = c.min + Math.round((local - c.min) / c.step) * c.step; draw(local); const n = performance.now(); if (n - seqThrottle > 40) { seqThrottle = n; call('control', tile.tileId, 'move', { value: local }); } },
    end: () => { dragging = false; call('control', tile.tileId, 'end', { value: local }); },
  });
  reg.update = () => { if (!dragging) draw(controlValue(tile)); };
}
function buildJoystick(reg, inn) {
  const { tile } = reg; const c = tile.control;
  inn.innerHTML = `<div class="s-head"><span class="t">${esc(tile.label)} · ${c.target === 'arrows' ? '방향키' : '마우스'}</span></div>`;
  const j = h('div', 'joy', '<div class="base"><div class="knob"></div></div>'); inn.append(j);
  const knob = j.querySelector('.knob'), base = j.querySelector('.base');
  let x = 0, y = 0, beat = null;
  const upd = e => { const r = base.getBoundingClientRect(); let dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2), dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2); const m = Math.hypot(dx, dy); if (m > 1) { dx /= m; dy /= m; } x = dx; y = dy; knob.style.transform = `translate(${dx * r.width * .31}px, ${dy * r.height * .31}px)`; };
  captureDrag(j, {
    start: e => { j.classList.add('drag'); upd(e); beat = setInterval(() => call('control', tile.tileId, 'move', { x, y }), 120); call('control', tile.tileId, 'move', { x, y }); },
    move: e => upd(e),
    end: () => { clearInterval(beat); j.classList.remove('drag'); knob.style.transform = ''; x = y = 0; call('control', tile.tileId, 'end', {}); },
  });
}
function buildTouchpad(reg, inn) {
  const { tile } = reg;
  inn.innerHTML = `<div class="s-head"><span class="t">${esc(tile.label)}</span></div>`;
  const pad = h('div', 'pad', '1손가락: 이동 · 탭<br>2손가락: 스크롤 · 우클릭'); inn.append(pad);
  const pts = new Map(); let t0 = 0, moved = 0, maxP = 0, acc = { x: 0, y: 0, s: 0 }, last = 0, dot = null;
  pad.addEventListener('pointerdown', e => {
    if (!S.link.canControl) { toast('PC와 연결되어 있지 않습니다', 'warn'); return; }
    e.stopPropagation(); pad.setPointerCapture(e.pointerId);
    if (!pts.size) { t0 = performance.now(); moved = 0; maxP = 0; dot = h('div', 'touchdot'); pad.append(dot); }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); maxP = Math.max(maxP, pts.size);
  });
  pad.addEventListener('pointermove', e => {
    const p = pts.get(e.pointerId); if (!p) return; e.stopPropagation();
    const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY; moved += Math.abs(dx) + Math.abs(dy);
    const r = pad.getBoundingClientRect(); if (dot) { dot.style.left = (e.clientX - r.left) + 'px'; dot.style.top = (e.clientY - r.top) + 'px'; }
    if (pts.size >= 2) acc.s += dy / 2; else { acc.x += dx; acc.y += dy; }
    const n = performance.now(); if (n - last > 16) { last = n; if (acc.x || acc.y) { call('control', tile.tileId, 'move', { dx: acc.x, dy: acc.y }); acc.x = acc.y = 0; } if (Math.abs(acc.s) >= 8) { call('control', tile.tileId, 'scroll', { dy: -acc.s * 6 }); acc.s = 0; } }
  });
  const up = e => { if (!pts.delete(e.pointerId) || pts.size) return; dot?.remove(); if (performance.now() - t0 < 250 && moved < 24) call('control', tile.tileId, maxP >= 2 ? 'tap2' : 'tap', {}); call('control', tile.tileId, 'end', {}); };
  pad.addEventListener('pointerup', up); pad.addEventListener('pointercancel', up);
}

// ── media tiles ──
function buildVideo(reg, inn) {
  const { tile, el } = reg; const m = tile.media || {};
  if (!m.assetHash) { inn.innerHTML = '<div class="empty">영상 동기화 필요</div>'; return; }
  const v = Object.assign(h('video'), { src: '/files/' + m.assetHash, muted: m.muted !== false, loop: m.loop !== false && m.mode === 'tileLoop', playsInline: true, preload: 'metadata' });
  if (m.posterHash) v.poster = '/files/' + m.posterHash;
  v.onerror = () => { v.remove(); inn.innerHTML = `<div class="empty">${icon('warn')}<br>이 기기에서 재생할 수 없는 영상 형식입니다<br>(H.264/AAC MP4 권장)</div>`; };
  el.prepend(v);
  if (m.mode !== 'tileLoop') {
    inn.innerHTML = `<div style="margin:auto;width:56px;height:56px;color:#fff;filter:drop-shadow(0 4px 20px var(--ta))">${icon('play')}</div><div class="lbl" style="text-align:center">${esc(tile.label)}</div>`;
    el.onclick = () => { if (m.mode === 'player') { v.muted = false; v.controls = true; v.requestFullscreen?.(); } inn.style.display = 'none'; v.play().catch(() => {}); };
    v.onended = () => { inn.style.display = ''; };
  }
  reg.video = v;
}
function buildImage(reg, inn) {
  const { tile, el } = reg;
  if (!tile.style?.imageHash) { inn.innerHTML = `<div class="empty">${esc(tile.label || '이미지 없음')}</div>`; return; }
  el.prepend(Object.assign(h('img', 'cover'), { src: '/files/' + tile.style.imageHash, style: `object-fit:${tile.style.imageMode === 'fit' ? 'contain' : 'cover'};opacity:${tile.style.imageOpacity ?? 1}` }));
  if (tile.style.showLabel !== false && tile.label) inn.innerHTML = `<div class="lbl" style="margin-top:auto;color:#fff;text-shadow:0 2px 8px #000">${esc(tile.label)}</div>`;
}
function digits(str, prev) { return [...str].map((ch, i) => (prev && prev[i] === ch) ? ch : `<span class="digit">${ch}</span>`).join(''); }
function buildClock(reg, inn) {
  reg.el.classList.add('clock');
  inn.innerHTML = '<div class="hm"></div><div class="dt"></div>';
  let prev = '';
  const tick = () => { const d = new Date(); const s = d.toTimeString().slice(0, 5); if (s !== prev) { inn.querySelector('.hm').innerHTML = digits(s, prev); prev = s; } inn.querySelector('.dt').textContent = d.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' }); };
  tick(); reg.timer = setInterval(tick, 1000);
}
// ───────────────────────── widgets (run on the tablet; work while the PC is offline) ─────────────────────────
// Timer state survives page rebuilds (profile sync) but not an app restart — it is a local convenience, not PC state.
const TIMERS = new Map();
function buildTimer(reg, inn) {
  const { tile, el } = reg, w = tile.widget || {}, mode = w.timerMode || 'countdown';
  el.classList.add('widget', 'timer');
  const work = (w.workMin || 25) * 60, brk = (w.breakMin || 5) * 60, lbrk = (w.longBreakMin || 15) * 60, rounds = w.rounds || 4;
  const st = TIMERS.get(tile.tileId) || { running: false, base: 0, at: 0, phase: 'work', round: 1 };
  TIMERS.set(tile.tileId, st);
  const total = () => mode === 'stopwatch' ? 0 : mode === 'pomodoro' ? (st.phase === 'work' ? work : st.phase === 'long' ? lbrk : brk) : (w.durationSec || 300);
  const elapsed = () => st.base + (st.running ? (Date.now() - st.at) / 1000 : 0);
  const R = 46, C = 2 * Math.PI * R;
  inn.innerHTML = `<div class="tm-ring"><svg viewBox="0 0 100 100"><circle class="bg" cx="50" cy="50" r="${R}"/><circle class="fg" cx="50" cy="50" r="${R}" stroke-dasharray="${C}"/></svg>
    <div class="tm-mid"><div class="tm-time"></div><div class="tm-sub"></div></div></div>
    <div class="tm-btns"><button class="ctl tm-go"></button><button class="ctl tm-reset">${icon('refresh')}</button></div>`;
  const $t = inn.querySelector('.tm-time'), $s = inn.querySelector('.tm-sub'), $fg = inn.querySelector('.fg'), $go = inn.querySelector('.tm-go');
  const fmtT = sec => { sec = Math.max(0, Math.round(sec)); const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), x = sec % 60; return (h ? h + ':' + String(m).padStart(2, '0') : String(m).padStart(2, '0')) + ':' + String(x).padStart(2, '0'); };
  const draw = () => {
    const T = total(), e = elapsed();
    if (T && e >= T && st.running) finish();
    const left = T ? Math.max(0, T - elapsed()) : elapsed();
    $t.textContent = fmtT(left);
    $s.textContent = mode === 'stopwatch' ? '스톱워치' : mode === 'pomodoro' ? `${st.phase === 'work' ? '집중' : st.phase === 'long' ? '긴 휴식' : '휴식'} · ${st.round}/${rounds}` : '타이머';
    $fg.style.strokeDashoffset = T ? C * (elapsed() / T) : C * (1 - (elapsed() % 60) / 60);
    $go.innerHTML = icon(st.running ? 'pause' : 'play');
    el.classList.toggle('running-timer', st.running); el.classList.toggle('brk', mode === 'pomodoro' && st.phase !== 'work');
  };
  function finish() {
    st.running = false; st.base = total();
    el.classList.remove('tm-done'); void el.offsetWidth; el.classList.add('tm-done'); setTimeout(() => el.classList.remove('tm-done'), 3200);
    call('haptic', 'confirm'); setTimeout(() => call('haptic', 'confirm'), 350); setTimeout(() => call('haptic', 'confirm'), 700);
    const th = el.closest('.page')?._theme; if (th) fxPress(el, null, null, th);
    if (mode === 'pomodoro') {
      const next = st.phase === 'work' ? (st.round % rounds === 0 ? 'long' : 'break') : 'work';
      if (next === 'work') st.round = st.round % rounds + 1;
      toast(next === 'work' ? '휴식 끝 — 다시 집중!' : next === 'long' ? `${rounds}라운드 완료 — 긴 휴식` : '집중 끝 — 잠깐 쉬세요');
      st.phase = next; st.base = 0; st.running = true; st.at = Date.now(); // phases chain automatically
    } else toast(`${tile.label || '타이머'} 완료`);
    if (w.onFinishActionId && S.link.canControl) call('invoke', tile.tileId, 'timerEnd', false);
  }
  $go.onclick = e => { e.stopPropagation(); if (st.running) { st.base = elapsed(); st.running = false; } else { if (total() && st.base >= total()) st.base = 0; st.at = Date.now(); st.running = true; } call('haptic', 'tick'); draw(); };
  inn.querySelector('.tm-reset').onclick = e => { e.stopPropagation(); Object.assign(st, { running: false, base: 0, phase: 'work', round: 1 }); call('haptic', 'tick'); draw(); };
  for (const b of inn.querySelectorAll('.tm-btns button')) b.addEventListener('pointerdown', e => e.stopPropagation());
  draw(); reg.timer = setInterval(draw, 250);
}
function buildNote(reg, inn) {
  const w = reg.tile.widget || {};
  reg.el.classList.add('widget', 'note');
  // tiny, safe markdown: # heading, - bullet, [ ] / [x] checklist, **bold** (text is escaped first)
  const html = esc(w.text || '').split('\n').map(l => {
    l = l.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
    if (/^#\s/.test(l)) return `<h4>${l.slice(2)}</h4>`;
    if (/^- \[( |x)\]\s/.test(l)) return `<div class="ck ${l[3] === 'x' ? 'on' : ''}"><i></i><span>${l.slice(6)}</span></div>`;
    if (/^-\s/.test(l)) return `<div class="li">${l.slice(2)}</div>`;
    return l ? `<p>${l}</p>` : '<br>';
  }).join('');
  inn.innerHTML = `${reg.tile.label ? `<div class="nt-title">${icon('paste')}<span>${esc(reg.tile.label)}</span></div>` : ''}<div class="nt-body" style="text-align:${w.align === 'center' ? 'center' : 'left'}">${html || '<p class="dimtx">(빈 메모)</p>'}</div>`;
}
const WEATHER_IDS = ['weather.temp', 'weather.feels', 'weather.humidity', 'weather.wind', 'weather.code', 'weather.isDay', 'weather.max', 'weather.min'];
function wxIcon(code, day) {
  if (code == null) return 'cloudoff';
  if (code === 0 || code === 1) return day ? 'sun' : 'moon';
  if (code === 2 || code === 3 || code === 45 || code === 48) return 'wxcloud';
  if (code >= 95) return 'bolt';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'wxsnow';
  return 'wxrain';
}
function buildWeather(reg, inn) {
  const { el, tile } = reg, compact = tile.widget?.weatherStyle === 'compact';
  el.classList.add('widget', 'weather');
  reg.update = () => {
    const g = id => S.tele[id] || {}, temp = g('weather.temp'), code = g('weather.code');
    const ok = temp.s === 'OK' || (temp.v != null && !temp.s);
    if (!ok) { inn.innerHTML = `<div class="wx-off">${icon('cloudoff')}<b>날씨 꺼짐</b><span>${S.link.canControl ? 'PC Studio 설정 › 날씨에서 위치를 켜 주세요' : 'PC 연결 후 표시'}</span></div>`; return; }
    const day = g('weather.isDay').v !== 0, c = code.v, kind = wxIcon(c, day);
    el.dataset.wx = kind;
    inn.innerHTML = `<div class="wx-sky"></div><div class="wx-main"><span class="wx-ic">${icon(kind)}</span><div><div class="wx-t">${Math.round(temp.v)}°</div><div class="wx-d">${esc(code.t || '')}</div></div></div>` +
      (compact ? '' : `<div class="wx-row"><span>${esc(temp.t || '')}</span><span>최고 ${fmtNum(g('weather.max').v)}° · 최저 ${fmtNum(g('weather.min').v)}°</span><span>체감 ${fmtNum(g('weather.feels').v)}° · 습도 ${fmtNum(g('weather.humidity').v)}% · 바람 ${fmtNum(g('weather.wind').v)}km/h</span></div><div class="wx-src">Open‑Meteo</div>`);
  };
  for (const sid of WEATHER_IDS) { if (!listeners.tele.has(sid)) listeners.tele.set(sid, new Set()); listeners.tele.get(sid).add(reg.update); }
}
const fmtNum = v => v == null ? '—' : Math.round(v);
function buildCalendar(reg, inn) {
  const { el, tile } = reg, first = tile.widget?.firstDay === 1 ? 1 : 0;
  el.classList.add('widget', 'cal');
  let shown = '';
  const draw = () => {
    const now = new Date(), key = now.toDateString(); if (key === shown) return; shown = key;
    const y = now.getFullYear(), m = now.getMonth(), start = (new Date(y, m, 1).getDay() - first + 7) % 7, days = new Date(y, m + 1, 0).getDate();
    const names = ['일', '월', '화', '수', '목', '금', '토']; const head = [...names.slice(first), ...names.slice(0, first)];
    let cells = '';
    for (let i = 0; i < start; i++) cells += '<i></i>';
    for (let d = 1; d <= days; d++) { const wd = (start + d - 1) % 7, real = (wd + first) % 7; cells += `<i class="${d === now.getDate() ? 'today' : ''} ${real === 0 ? 'sun' : real === 6 ? 'sat' : ''}" style="--i:${d}">${d}</i>`; }
    inn.innerHTML = `<div class="cal-h"><b>${m + 1}월</b><span>${y}</span></div><div class="cal-g">${head.map((n, i) => `<u class="${(i + first) % 7 === 0 ? 'sun' : (i + first) % 7 === 6 ? 'sat' : ''}">${n}</u>`).join('')}${cells}</div>`;
  };
  draw(); reg.timer = setInterval(draw, 30000);
}
function buildSlideshow(reg, inn) {
  const { el, tile } = reg, w = tile.widget || {}, list = (w.assetHashes || []).filter(Boolean);
  el.classList.add('widget', 'slides', 'tr-' + (w.transition || 'kenburns'));
  if (!list.length) { inn.innerHTML = `<div class="empty">${icon('image')}<span>사진 없음</span></div>`; return; }
  let i = 0;
  const show = () => {
    const img = h('img', 'sl'); img.src = '/files/' + list[i % list.length]; img.style.objectFit = w.fit === 'contain' ? 'contain' : 'cover';
    img.onload = () => { el.querySelectorAll('img.sl.on').forEach(o => { o.classList.remove('on'); o.classList.add('off'); setTimeout(() => o.remove(), 1400); }); requestAnimationFrame(() => img.classList.add('on')); };
    el.prepend(img); i++;
  };
  show();
  if (list.length > 1) reg.timer = setInterval(() => { if (!document.hidden && el.isConnected) show(); }, Math.max(2, w.intervalSec || 8) * 1000);
  if (tile.label && tile.style?.showLabel !== false) inn.innerHTML = `<div class="lbl tdl" style="margin-top:auto;color:#fff;text-shadow:0 2px 8px #000">${esc(tile.label)}</div>`;
}

function buildNowPlaying(reg, inn) {
  inn.classList.add('np');
  inn.innerHTML = `<div class="art"></div><div class="meta"><div class="title"></div><div class="artist"></div><div class="prog"><i></i></div><div class="time"></div></div>`;
  reg.update = () => {
    const m = S.media; const playing = m?.status === 'Playing';
    inn.querySelector('.title').textContent = m?.title || (S.link.canControl ? '재생 중인 미디어 없음' : 'PC 연결 필요');
    inn.querySelector('.artist').textContent = m?.artist || '';
    const art = inn.querySelector('.art');
    art.innerHTML = S.mediaThumb && m?.thumbHash === S.mediaThumbHash ? `<img src="${S.mediaThumb}">` : `<span style="width:40%;color:var(--dim)">${icon('music')}</span>`;
    art.classList.toggle('spin', playing && !!S.mediaThumb);
    reg.progress = () => {
      const m2 = S.media; if (!m2?.durationSec) { inn.querySelector('.prog').style.display = 'none'; inn.querySelector('.time').textContent = m2?.status && m2.status !== 'None' ? (m2.status === 'Playing' ? '재생 중' : m2.status === 'Paused' ? '일시정지' : m2.status) : ''; return; }
      inn.querySelector('.prog').style.display = '';
      const at = m2.positionAt ? Date.parse(m2.positionAt) : Date.now();
      const pos = m2.positionSec + (m2.status === 'Playing' ? (Date.now() - at) / 1000 * (m2.rate || 1) : 0); // extrapolated only while PC reports Playing
      inn.querySelector('.prog i').style.width = clamp(pos / m2.durationSec, 0, 1) * 100 + '%';
      inn.querySelector('.time').textContent = `${mmss(pos)} / ${mmss(m2.durationSec)} · ${m2.status === 'Playing' ? '재생 중' : '일시정지'}`;
    };
    reg.progress();
  };
  reg.timer = setInterval(() => reg.progress?.(), 500);
}
function buildVisualizer(reg, inn) {
  inn.innerHTML = `<div class="s-head"><span class="t">${esc(reg.tile.label || 'PC 오디오')}</span></div><div class="eq"></div><div class="empty vz-empty"></div>`;
  const eq = inn.querySelector('.eq'); for (let i = 0; i < 32; i++) eq.append(h('i'));
  reg.update = () => {
    const b = S.spectrum; const bars = eq.children;
    inn.querySelector('.vz-empty').textContent = b ? '' : (S.link.canControl ? '소리 없음 / 시각화 꺼짐 (PC Studio에서 동의 시 표시)' : 'PC 연결 필요');
    eq.style.display = b ? '' : 'none';
    if (b) for (let i = 0; i < bars.length; i++) bars[i].style.height = clamp(b[i] ?? 0, 0, 1) * 100 + '%'; // real band levels only
  };
}

// ───────────────────────── refreshers ─────────────────────────
function refreshAllTiles() { for (const r of tileRegistry.values()) r.update(); }
function refreshRuns() { for (const r of tileRegistry.values()) if (r.tile.kind === 'action') r.update(); }
function refreshStateful() { for (const r of tileRegistry.values()) if (r.tile.stateKey || r.tile.kind === 'action') r.update(); drawTop(); }
function refreshControls() { for (const r of tileRegistry.values()) if (['slider', 'dial'].includes(r.tile.kind)) r.update(); }
function refreshMedia() { for (const r of tileRegistry.values()) if (r.tile.kind === 'nowPlaying' || r.tile.stateKey === 'media.position') r.update(); if (S.ambient) drawAmbient(); }
function refreshAllSensors() { for (const r of tileRegistry.values()) if (r.tile.kind === 'sensor') r.update(); }
function drawSpectrum() { for (const r of tileRegistry.values()) if (r.tile.kind === 'visualizer') r.update(); if (S.ambient) drawAmbientEq(); }
async function loadThumb(hash) { S.mediaThumbHash = hash; const r = await callAsync('thumb', hash); if (r?.dataUrl && S.mediaThumbHash === hash) { S.mediaThumb = r.dataUrl; refreshMedia(); } }

// ───────────────────────── top bar / offline / sync ─────────────────────────
function drawTop() {
  const bar = $('#deck .topbar'); if (!bar || !S.profile) return;
  if (S.profile.settings?.showStatusBar === false) { bar.classList.add('hidden'); return; }
  const ps = pages(); const pg = ps[S.page];
  const col = S.link.state === 'ONLINE' ? 'var(--ok)' : ['DEGRADED', 'SYNCING', 'CONNECTING', 'AUTHENTICATING', 'DISCOVERING', 'RECONNECTING'].includes(S.link.state) ? 'var(--warn)' : 'var(--bad)';
  const rtt = S.prefs.showRtt && S.profile.settings?.showRtt !== false && S.rtt?.median != null ? `<span class="rtt">${Math.round(S.rtt.median)} ms</span>` : '';
  const bat = S.device?.battery != null ? `<span class="rtt">${S.device.charging ? '⚡' : ''}${S.device.battery}%</span>` : '';
  bar.innerHTML = `<span class="pill"><span class="dot" style="--c:${col}"></span>${esc(S.link.host || 'PC')} · ${esc(S.link.ko)}</span>${rtt}<span class="sp"></span>
    <button class="pagename" id="tPages">${esc(pg?.name || '')} <span style="color:var(--dim);font-weight:500;margin-left:6px">${S.page + 1}/${ps.length}</span></button>${bat}
    <button class="ibtn" id="tHome" aria-label="홈">${icon('home')}</button>
    <button class="ibtn ${S.prefs.pinned ? 'on' : ''}" id="tPin" aria-label="${S.prefs.pinned ? '페이지 고정 해제' : '페이지 고정'}">${icon('pin')}</button>
    <button class="ibtn" id="tSet" aria-label="설정">${icon('settings')}</button>`;
  $('#tPages').onclick = openPages; $('#tHome').onclick = () => goToId(S.profile.homePageId);
  $('#tPin').onclick = () => { S.prefs.pinned = !S.prefs.pinned; call('setPref', 'pinned', S.prefs.pinned); call('setPinned', S.prefs.pinned); toast(S.prefs.pinned ? '페이지 고정: PC 자동화가 페이지를 바꾸지 않습니다' : '페이지 고정 해제'); drawTop(); };
  $('#tSet').onclick = openSettings;
  const dots = $('#deck .dots'); if (dots) dots.innerHTML = ps.length > 12 ? `<span>${S.page + 1} / ${ps.length}</span>` : ps.map((_, i) => `<i class="${i === S.page ? 'on' : ''}"></i>`).join('');
}
function drawOffline() {
  const o = $('#deck .offline'); if (!o) return;
  if (S.link.canControl) { o.classList.add('hidden'); return; }
  o.classList.remove('hidden');
  const terminal = ['REVOKED', 'HOST_KEY_CHANGED', 'VERSION_MISMATCH'].includes(S.link.state);
  o.innerHTML = `<span style="width:18px;height:18px;color:var(--bad)">${icon('cloudoff')}</span><span class="msg">${esc(S.link.ko)} — PC 조작이 비활성화되었습니다. ${esc(S.link.error?.message || '')}</span>${terminal ? '' : '<button class="btn link" id="oRetry">재시도</button>'}<button class="btn link" id="oDiag">진단</button>`;
  $('#oRetry') && ($('#oRetry').onclick = () => call('retry')); $('#oDiag').onclick = openDiagnostics;
}
function drawSync() {
  const s = $('#deck .syncbar'); if (!s) { if (!S.profile && S.link.paired) renderWaiting(); return; }
  s.classList.toggle('hidden', !S.sync); if (S.sync) s.firstChild.style.width = (S.sync.total > 0 ? S.sync.received / S.sync.total * 100 : 0) + '%';
}

// ───────────────────────── pager ─────────────────────────
const pager = { swiping: false };
function loop() { return S.prefs.loopPages ?? !!S.profile?.loopPages; }
function goTo(i, anim = true) {
  const n = pages().length; if (!n) return;
  if (loop()) i = (i + n) % n; else i = clamp(i, 0, n - 1);
  const changed = i !== S.page; S.page = i;
  if (changed && anim && richFx()) pageSplash(pages()[i]?.name, themeOf(pages()[i].themeId));
  const t = themeOf(pages()[i].themeId);
  track.style.setProperty('--dur', (t.dur || 300) + 'ms');
  track.classList.toggle('anim', anim);
  track.style.transform = `translateX(${-i * 100}%)`;
  track.style.transitionTimingFunction = t.tr === 'spring' ? 'cubic-bezier(.2,1.35,.35,1)' : '';
  [...track.children].forEach((p, k) => {
    const off = k - i, side = Math.sign(off);
    const tf = off === 0 ? '' : { parallax: 'scale(.92)', zoom: 'scale(.78)', cube: `perspective(1400px) rotateY(${-side * 38}deg) scale(.9)`, flip: `perspective(1400px) rotateY(${-side * 80}deg)`, glitch: 'scale(.97)' }[t.tr] || '';
    p.style.opacity = (t.tr === 'fade' || t.tr === 'zoom' || t.tr === 'flip') && off !== 0 ? 0 : 1;
    p.style.transform = tf; p.style.transformOrigin = side > 0 ? 'left center' : 'right center';
    p.style.transition = `opacity ${t.dur}ms, transform ${t.dur}ms var(--out)`;
    // only the visible page (±1) plays media; others release decoders
    p.querySelectorAll('video').forEach(v => { if (Math.abs(off) === 0 && v.closest('.tile') && (v.loop || v.classList.contains('bgimg'))) v.play().catch(() => {}); else if (Math.abs(off) > 0) v.pause(); });
  });
  if (changed && anim) {
    // replay entrance animation on the newly shown page
    track.children[i].querySelectorAll('.tile').forEach((el, k) => fxEnter(el, k));
    if (t.tr === 'glitch') { const pe = track.children[i]; pe.classList.remove('tdp-glitching'); void pe.offsetWidth; pe.classList.add('tdp-glitching'); setTimeout(() => pe.classList.remove('tdp-glitching'), 420); }
  }
  if (changed || !pageFx) startPageFx(i);
  const pg = pages()[i]; S.prefs.lastPage = pg.pageId; call('setPref', 'lastPage', pg.pageId); call('pageSelected', pg.pageId, true);
  drawTop(); resubscribe();
}
function pageSplash(name, t) {
  if (!name) return;
  $('#deck .pgsplash')?.remove();
  const sp = h('div', 'pgsplash'); sp.textContent = name; sp.style.setProperty('--sa', t.accent);
  $('#deck').append(sp); setTimeout(() => sp.remove(), 1300);
}
function goToId(id) { const i = pages().findIndex(p => p.pageId === id); if (i >= 0) goTo(i); }
function attachPager() {
  let sx = 0, sy = 0, active = false, decided = false, w = 1, pointer = null;
  viewport.addEventListener('pointerdown', e => { if (e.target.closest('.ctl,.dial,.joy,.pad')) return; active = true; decided = false; pager.swiping = false; sx = e.clientX; sy = e.clientY; w = viewport.clientWidth; pointer = e.pointerId; });
  viewport.addEventListener('pointermove', e => {
    if (!active || e.pointerId !== pointer) return;
    const dx = e.clientX - sx, dy = e.clientY - sy;
    if (!decided) { if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.2) { decided = true; pager.swiping = true; track.classList.remove('anim'); viewport.setPointerCapture(pointer); document.querySelectorAll('.tile.pressed').forEach(t => t._cancelPress?.()); } else if (Math.abs(dy) > 20) active = false; return; }
    const n = pages().length; let off = dx; if (!loop() && ((S.page === 0 && dx > 0) || (S.page === n - 1 && dx < 0))) off = dx * .3; // rubber band
    track.style.transform = `translateX(calc(${-S.page * 100}% + ${off}px))`;
  });
  const up = e => {
    if (!active || e.pointerId !== pointer) return; active = false;
    if (!decided) return;
    const dx = e.clientX - sx; setTimeout(() => pager.swiping = false, 50);
    if (Math.abs(dx) > w * .18) { call('haptic', 'tick'); goTo(S.page + (dx < 0 ? 1 : -1)); } else goTo(S.page);
  };
  viewport.addEventListener('pointerup', up); viewport.addEventListener('pointercancel', up);
}

// ───────────────────────── subscriptions & idle ─────────────────────────
function resubscribe() {
  const ps = pages(); const ids = new Set(); let spectrum = false;
  for (const k of [S.page - 1, S.page, S.page + 1]) { const pg = ps[k]; if (!pg) continue; for (const t of pg.tiles) { (t.sensor?.sensorIds || []).forEach(x => ids.add(x)); if (t.kind === 'weather') WEATHER_IDS.forEach(x => ids.add(x)); if (t.kind === 'visualizer' && k === S.page) spectrum = true; } }
  if (S.ambient) { (S.profile?.ambient?.sensorIds || []).forEach(x => ids.add(x)); if (S.profile?.ambient?.mode === 'media') spectrum = true; }
  call('subscribe', [...ids], spectrum);
}
let idleTimer = null;
function armIdle() {
  clearTimeout(idleTimer);
  const sec = S.prefs.ambientSec >= 0 ? S.prefs.ambientSec : (S.profile?.ambient?.enabled ? S.profile.ambient.timeoutSec : 0);
  if (sec > 0 && !S.ambient) idleTimer = setTimeout(enterAmbient, sec * 1000);
}
document.addEventListener('pointerdown', () => { if (!S.ambient) armIdle(); }, true);

// ───────────────────────── ambient (LIVING DECK) ─────────────────────────
let ambTimer = null, shiftTimer = null, slideTimer = null, ambFx = null;
function isNight(a) { try { const n = new Date(); const m = n.getHours() * 60 + n.getMinutes(); const [sh, sm] = a.nightStart.split(':').map(Number), [eh, em] = a.nightEnd.split(':').map(Number); const s = sh * 60 + sm, e = eh * 60 + em; return s <= e ? m >= s && m < e : m >= s || m < e; } catch { return false; } }
function enterAmbient() {
  if (S.ambient || !S.profile) return;
  S.ambient = true; call('reportAmbient', 'enter'); resubscribe();
  const el = $('#ambient'); el.classList.remove('hidden'); el.innerHTML = ''; if (richFx()) { el.style.animation = 'ambIn 1.1s cubic-bezier(.16,1,.3,1) both'; setTimeout(() => el.style.animation = '', 1150); }
  el.append(h('div', 'aurora', '<i></i><i></i><i></i>'), h('div', 'content'), h('div', 'amb-status'));
  pageFx?.stop();
  const at = themeOf(S.profile.ambient.themeId); applyTheme(el, at);
  if (at.fx.background !== 'none') { ambFx = createFx(el, at, { assetUrl: h => '/files/' + h, lowPower: true, maxFps: 30, reduced: document.documentElement.classList.contains('rm') }); el.querySelector('.aurora').classList.add('hidden'); ambFx.start(); }
  // the first touch only dismisses — the whole gesture is swallowed
  el.onpointerdown = e => { e.stopPropagation(); e.preventDefault(); el.onpointerup = ev => { ev.stopPropagation(); exitAmbient(); }; };
  drawAmbient();
  ambTimer = setInterval(drawAmbientClock, 1000);
  const a = S.profile.ambient;
  if (a.burnInShift) { let k = 0; shiftTimer = setInterval(() => { const s = [[0, 0], [8, 5], [-6, 7], [5, -6], [-7, -4]][++k % 5]; $('#ambient .content').style.transform = `translate(${s[0]}px, ${s[1]}px)`; }, 60000); }
  setOverlay(1);
}
function exitAmbient() {
  if (!S.ambient) return;
  S.ambient = false; clearInterval(ambTimer); clearInterval(shiftTimer); clearInterval(slideTimer);
  ambFx?.destroy(); ambFx = null; pageFx?.start();
  const el = $('#ambient'); el.style.animation = richFx() ? 'ambOut .45s cubic-bezier(.16,1,.3,1) both' : 'fade .25s reverse both'; setTimeout(() => { el.classList.add('hidden'); el.style.animation = ''; el.innerHTML = ''; }, richFx() ? 440 : 240);
  call('setScreen', false, -1); call('reportAmbient', 'exit'); resubscribe(); armIdle(); setOverlay(-1);
}
function drawAmbient() {
  const a = S.profile.ambient; const c = $('#ambient .content'); if (!c) return;
  const night = isNight(a); const lowBat = !S.device.charging && (S.device.battery ?? 100) <= a.lowBatteryPercent; const hot = (S.device.thermal ?? 0) >= 3;
  call('setScreen', true, night ? a.nightBrightness : (lowBat || hot) ? Math.min(a.brightness, .25) : a.brightness);
  $('#ambient').classList.toggle('night', night);
  $('#ambient .aurora').classList.toggle('hidden', night || hot || lowBat || !!ambFx);
  if (ambFx) (night || hot || lowBat) ? ambFx.stop() : ambFx.start();
  $('#ambient .amb-status').textContent = (S.link.canControl ? 'PC 연결됨' : 'PC 오프라인 · 마지막 값 표시') + (hot ? ' · 기기 과열로 효과 축소' : '') + (lowBat ? ' · 저전력' : '') + ' · 화면을 터치하면 돌아갑니다';
  c.innerHTML = '';
  const mode = a.mode;
  if (mode === 'media') {
    const m = S.media;
    c.innerHTML = `<div class="amb-media"><div class="art">${S.mediaThumb && m?.thumbHash === S.mediaThumbHash ? `<img src="${S.mediaThumb}">` : '♪'}</div><div style="flex:1;min-width:0"><div class="amb-clk" style="font-size:28px;color:var(--dim)"></div><div style="font-size:min(6vw,44px);font-weight:800;margin:8px 0">${esc(m?.title || '재생 중인 미디어 없음')}</div><div style="color:var(--accent2);font-size:22px">${esc(m?.artist || '')}</div><div class="eq" style="height:22vh;margin-top:4vh"></div></div></div>`;
    const eq = c.querySelector('.eq'); for (let i = 0; i < 32; i++) eq.append(h('i')); drawAmbientEq();
  } else if (mode === 'sensor') {
    c.innerHTML = `<div class="amb-time" style="font-size:min(14vw,16vh)"></div><div class="amb-cards"></div>`;
    for (const id of (a.sensorIds || []).slice(0, 4)) {
      const card = h('div', 'glass'); const fake = { tileId: 'amb-' + id, kind: 'sensor', label: S.catalog[id]?.name || id, sensor: { sensorIds: [id], display: 'area', windowSec: 300 } };
      const reg = { el: card, tile: fake, update: () => {} }; const inn = h('div', 'in'); inn.style.cssText = 'position:relative;display:flex;flex-direction:column;flex:1;padding:0'; card.append(inn); card.style.setProperty('--ta', 'var(--accent2)');
      buildSensor(reg, inn); reg.update(); c.querySelector('.amb-cards').append(card);
    }
  } else if (mode === 'slideshow' && a.photoHashes?.length) {
    c.innerHTML = '<div class="slides" style="position:absolute;inset:0"></div><div class="amb-time" style="position:absolute;right:5vw;bottom:6vh;font-size:min(12vw,14vh);text-shadow:0 4px 30px #000"></div>';
    const sl = c.querySelector('.slides'); a.photoHashes.forEach((hsh, i) => sl.append(Object.assign(h('img'), { src: '/files/' + hsh, style: `opacity:${i ? 0 : 1}` })));
    let k = 0; slideTimer = setInterval(() => { const imgs = sl.children; imgs[k].style.opacity = 0; k = (k + 1) % imgs.length; imgs[k].style.opacity = 1; }, clamp(a.slideSec || 10, 3, 600) * 1000);
  } else if (mode === 'video' && a.videoHash && !(S.device.thermal >= 3)) {
    c.innerHTML = `<div class="slides" style="position:absolute;inset:0"><video src="/files/${a.videoHash}" autoplay muted loop playsinline></video></div><div class="amb-time" style="position:absolute;right:5vw;bottom:6vh;font-size:min(10vw,12vh)"></div>`;
  } else {
    c.innerHTML = `<div class="amb-time"></div><div class="amb-date"></div>`;
  }
  drawAmbientClock(true);
}
let ambPrev = '';
function drawAmbientClock(force) {
  const d = new Date(); const s = d.toTimeString().slice(0, 5);
  const t = $('#ambient .amb-time'); if (t && (force || s !== ambPrev)) t.innerHTML = digits(s, force ? '' : ambPrev).replace(':', '<span class="colon">:</span>');
  ambPrev = s;
  const dt = $('#ambient .amb-date'); if (dt) dt.textContent = d.toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });
  const clk = $('#ambient .amb-clk'); if (clk) clk.textContent = s;
}
function drawAmbientEq() { const eq = $('#ambient .eq'); if (!eq) return; const b = S.spectrum; [...eq.children].forEach((bar, i) => bar.style.height = (b ? clamp(b[i] ?? 0, 0, 1) * 100 : 0) + '%'); }

// ───────────────────────── sheets: pages / settings / diagnostics ─────────────────────────
function openPages() {
  const g = h('div', 'pagegrid');
  pages().forEach((p, i) => { const b = h('button', `pg ${i === S.page ? 'on' : ''}`, `<b>${esc(p.name)}</b><span>${p.grid.columns}×${p.grid.rows} · 타일 ${p.tiles.length}</span>`); b.style.animationDelay = i * 30 + 'ms'; b.onclick = () => { close(); goTo(i); }; g.append(b); });
  const close = sheet('페이지', g);
}
function seg(opts, cur, onPick) { const s = h('div', 'seg'); opts.forEach(([v, l]) => { const b = h('button', v === cur ? 'on' : '', esc(l)); b.onclick = () => { s.querySelectorAll('button').forEach(x => x.classList.remove('on')); b.classList.add('on'); onPick(v); }; s.append(b); }); return s; }
function sw(on, onChange) { const s = h('button', `switch ${on ? 'on' : ''}`); s.onclick = () => { s.classList.toggle('on'); onChange(s.classList.contains('on')); }; return s; }
function row(title, sub, ctl) { const r = h('div', 'setrow', `<div>${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ''}</div>`); r.append(ctl); return r; }
function openSettings() {
  const info = call('info') || {}; const b = h('div');
  const set = (k, v) => { S.prefs[k] = v; call('setPref', k, v); };
  b.append(
    row('화면 켜짐 유지', '앱이 화면에 있을 때만 적용', seg([['always', '항상'], ['charging', '충전 중'], ['never', '시스템']], S.prefs.keepOn, v => set('keepOn', v))),
    row('애니메이션 줄이기', '저모션 — 정보와 조작은 그대로', sw(S.prefs.reduceMotion, v => { set('reduceMotion', v); applyMotion(); })),
    (() => { const r = row('그래픽 품질', '자동: 실제 FPS를 재서 버벅이면 효과를 낮추고, 여유가 생기면 다시 올립니다. 배터리 15% 이하·과열 시에는 절전으로 제한됩니다.',
      seg([['auto', '자동'], ['max', '최고'], ['balanced', '균형'], ['saver', '절전']], S.prefs.gfx || 'auto', v => { set('gfx', v); startPageFx(S.page); onGfx(pageFx?.level?.() || v, pageFx?.stats?.() || {}); }));
      const now = h('span'); now.id = 'gfxNow'; now.textContent = gfxText(); r.querySelector('small').prepend(now, h('br')); return r; })(),
    row('RTT 표시', '상태 표시줄의 응답 시간', sw(S.prefs.showRtt, v => { set('showRtt', v); drawTop(); })),
    row('터치 햅틱', null, sw(S.prefs.haptics, v => set('haptics', v))),
    row('페이지 순환', '마지막 → 첫 페이지', sw(!!loop(), v => set('loopPages', v))),
    row('대기 화면', null, seg([[-1, 'PC'], [60, '1분'], [300, '5분'], [600, '10분'], [0, '끔']], S.prefs.ambientSec, v => { set('ambientSec', v); armIdle(); })),
  );
  const kv = h('dl', 'kv', `<dt>PC</dt><dd>${esc(info.hostName || '-')}</dd><dt>주소</dt><dd>${esc(info.addresses || '-')}</dd><dt>보안 지문</dt><dd>${esc(info.fingerprint || '-')}</dd><dt>Wake‑on‑LAN</dt><dd>${esc(info.wol || '정보 없음')}</dd><dt>앱</dt><dd>${esc(info.app || '')}</dd><dt>기기</dt><dd>${esc(info.device || '')}</dd><dt>화면</dt><dd>${esc(info.display || '')}</dd><dt>캐시</dt><dd>${esc(info.cache || '')}</dd>`);
  kv.style.margin = '18px 4px';
  const acts = h('div', 'actions');
  const d = h('button', 'btn ghost', icon('activity') + '연결 진단'); d.onclick = () => { close(); openDiagnostics(); };
  const u = h('button', 'btn danger', icon('x') + '이 PC와 연결 해제');
  u.onclick = async () => { if (await dialog({ title: '연결 해제', body: '이 태블릿의 인증 정보와 조작대 캐시를 삭제합니다. 다시 사용하려면 QR로 다시 페어링해야 합니다.', okText: '해제', danger: true })) { close(); call('unpair'); S.profile = null; renderPair(); show('pair'); } };
  acts.append(d, u); b.append(kv, acts);
  const close = sheet('설정', b);
}
async function openDiagnostics() {
  const list = h('ul', 'diag', '<li><b>진단 중…</b>네트워크 → 같은 LAN → TCP 포트 → TLS 키 → 인증 순서로 확인합니다</li>');
  sheet('연결 진단', list);
  const r = await callAsync('diagnostics');
  list.innerHTML = '';
  (r?.rows || []).forEach(([a, b], i) => { const li = h('li', null, `<b>${esc(a)}</b>${esc(b)}`); li.style.animationDelay = i * 60 + 'ms'; list.append(li); });
  if (r?.logs?.length) list.append(h('li', null, `<b>최근 로그</b><div class="procs" style="white-space:pre-wrap">${esc(r.logs.slice(-30).join('\n'))}</div>`));
}

// ───────────────────────── events ─────────────────────────
async function onEvent(e) {
  switch (e.kind) {
    case 'toast': toast(e.message, 'warn'); break;
    case 'alert': toast((e.state === 'RECOVERED' ? '✓ 복구: ' : '⚠ ') + e.message, e.state === 'RECOVERED' ? '' : 'warn'); break;
    case 'pageSuggest': if (!S.prefs.pinned) { if (e.relative === 'next') goTo(S.page + 1); else if (e.relative === 'prev') goTo(S.page - 1); else if (e.pageId) goToId(e.pageId === 'home' ? S.profile.homePageId : e.pageId); } break;
    case 'ambient': enterAmbient(); break;
    case 'confirm': { const ok = await dialog({ title: '매크로 확인', body: e.message, okText: '계속', cancelText: '중단' }); call('answerConfirm', e.confirmId, ok); break; }
  }
}

// ───────────────────────── boot ─────────────────────────
function boot() {
  const init = call('ready');
  if (init?.formFactor === 'phone') { PHONE = true; document.documentElement.classList.add('phone'); }
  if (init) {
    Object.assign(S.prefs, init.prefs || {});
    S.link = init.link || S.link; S.catalog = init.catalog || {}; S.appState = init.appState; S.media = init.media; S.device = init.device || {};
    S.profile = init.profile || null;
  }
  applyMotion();
  setTimeout(() => {
    $('#splash').classList.add('out'); setTimeout(() => $('#splash').remove(), 700);
    if (S.profile) buildDeck(); else onLink(null);
  }, document.documentElement.classList.contains('rm') ? 150 : 1500);
}
boot();
