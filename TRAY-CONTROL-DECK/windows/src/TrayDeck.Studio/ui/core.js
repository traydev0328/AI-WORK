// Core: host bridge (WebView2 postMessage), the draft document (undo/redo, autosave, apply), and a small UI kit.
import { icon } from './icons.js';
export { icon };
window.trayIcon = icon;

// ───────────────────────── host bridge ─────────────────────────
const wv = window.chrome?.webview;
const pending = new Map();
let seq = 0;
const evtHandlers = new Map();
export function onHost(ev, fn) { if (!evtHandlers.has(ev)) evtHandlers.set(ev, new Set()); evtHandlers.get(ev).add(fn); return () => evtHandlers.get(ev).delete(fn); }
wv?.addEventListener('message', e => {
  const m = e.data;
  if (m && m.id) { const p = pending.get(m.id); if (!p) return; pending.delete(m.id); m.ok ? p.res(m.result) : p.rej(new Error(m.error || '오류')); return; }
  if (m && m.event) for (const fn of evtHandlers.get(m.event) || []) { try { fn(m.body); } catch (err) { console.error(err); } }
});
export function host(op, args = {}) {
  if (!wv) return Promise.reject(new Error('Studio 호스트(WebView2) 없이 열렸습니다'));
  return new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); wv.postMessage({ id, op, args }); });
}
/** Engine IPC call (throws on error). */
export const E = (method, params = null, timeoutMs = 30000) => host('engine', { method, params, timeoutMs });
/** Engine IPC call that shows the error as a toast and returns null. */
export async function T(method, params = null, timeoutMs = 30000) {
  try { return await E(method, params, timeoutMs); } catch (e) { toast(e.message, 'err'); return null; }
}
const engineEvt = new Map();
export function onEngine(type, fn) { if (!engineEvt.has(type)) engineEvt.set(type, new Set()); engineEvt.get(type).add(fn); return () => engineEvt.get(type).delete(fn); }
onHost('engine.event', ({ type, body }) => { for (const fn of engineEvt.get(type) || []) { try { fn(body); } catch (e) { console.error(e); } } for (const fn of engineEvt.get('*') || []) fn(type, body); });

export const S = { catalog: null, info: null, sensors: [], assets: [], dataRoot: '', status: null };
export const assetUrl = h => h ? `https://asset.traydeck.local/${h}` : '';

/** Shared lookups (sensor catalog, assets, data root) — refreshed on entry to views that need them. */
export async function refreshCache() {
  const [st, cat, a] = await Promise.all([E('status.get'), E('sensors.catalog').catch(() => null), E('assets.list').catch(() => [])]);
  S.status = st; S.dataRoot = st?.dataRoot || '';
  S.sensors = (cat?.sensors || []).map(s => ({ id: s.id, name: s.name || '', unit: s.unit || '', status: s.status || '', group: s.group || '', reason: s.reason })).sort((x, y) => x.id.localeCompare(y.id));
  S.assets = (a || []).map(x => ({ hash: x.hash, mime: x.mime, name: x.originalName || x.hash.slice(0, 12), bytes: x.bytes }));
}

// ───────────────────────── draft document ─────────────────────────
export const doc = {
  P: null, pageId: null, dirty: false, saving: false, applied: 0, ack: 0, issues: [],
  undoStack: [], redoStack: [], undoLabels: [], redoLabels: [], subs: new Set(), statusSubs: new Set(),
  onChange(fn) { this.subs.add(fn); return () => this.subs.delete(fn); },
  emit() { for (const fn of this.subs) { try { fn(); } catch (e) { console.error(e); } } },
  status(s) { for (const fn of this.statusSubs) fn(s); },
  get page() { return this.P?.pages.find(p => p.pageId === this.pageId) || null; },
  pagesSorted() { return [...(this.P?.pages || [])].sort((a, b) => a.order - b.order); },
  async load() {
    this.P = await E('profile.getDraft');
    const st = await E('status.get');
    this.applied = st?.revision || 0;
    if (this.P && (!this.pageId || !this.P.pages.some(p => p.pageId === this.pageId))) this.pageId = this.pagesSorted()[0]?.pageId || null;
    this.undoStack = []; this.redoStack = []; this.undoLabels = []; this.redoLabels = []; this.dirty = false;
    await this.validateNow();
    this.emit();
  },
  /** Every edit goes through here so it is undoable and autosaved (meaningful units, 100 deep). */
  mutate(what, fn) {
    if (!this.P) return;
    this.undoStack.push(JSON.stringify(this.P)); this.undoLabels.push(what);
    if (this.undoStack.length > 100) { this.undoStack.shift(); this.undoLabels.shift(); }
    this.redoStack = []; this.redoLabels = [];
    fn(this.P);
    this.touch(what);
  },
  touch(what) {
    this.dirty = true; this.saving = true;
    clearTimeout(this._save); this._save = setTimeout(() => this.save(), 800);
    clearTimeout(this._val); this._val = setTimeout(() => this.validateNow().then(() => this.emit()), 200);
    this.status('편집: ' + what);
    this.emit();
  },
  get canUndo() { return this.undoStack.length > 0; },
  get canRedo() { return this.redoStack.length > 0; },
  undo() { if (!this.canUndo) return; const l = this.undoLabels.pop(); this.redoStack.push(JSON.stringify(this.P)); this.redoLabels.push(l); this.P = JSON.parse(this.undoStack.pop()); this.touch('실행 취소: ' + (l || '')); },
  redo() { if (!this.canRedo) return; const l = this.redoLabels.pop(); this.undoStack.push(JSON.stringify(this.P)); this.undoLabels.push(l); this.P = JSON.parse(this.redoStack.pop()); this.touch('다시 실행: ' + (l || '')); },
  /** Jump back n steps at once (history panel). */
  undoSteps(n) { for (let i = 0; i < n && this.canUndo; i++) { const l = this.undoLabels.pop(); this.redoStack.push(JSON.stringify(this.P)); this.redoLabels.push(l); this.P = JSON.parse(this.undoStack.pop()); } this.touch(`${n}단계 되돌림`); },
  async validateNow() {
    if (!this.P) { this.issues = []; return; }
    try { this.issues = await host('profile.validate', { profile: this.P }) || []; } catch { /* keep previous */ }
  },
  async save() {
    clearTimeout(this._save);
    if (!this.P) return;
    try { await E('profile.saveDraft', { profile: this.P }); this.saving = false; this.status(`초안 저장됨 ${new Date().toLocaleTimeString('ko-KR', { hour12: false })}`); this.emit(); }
    catch (e) { this.status('초안 저장 실패: ' + e.message); }
  },
  /** Validates on the engine, commits a new revision and pushes it to tablets. Success is final only after ACK. */
  async apply() {
    if (!this.P) return { ok: false, msg: '프로필 없음' };
    await this.save();
    const r = await E('profile.apply', { profile: this.P, note: 'Studio 적용' });
    if (r?.ok) { this.applied = r.revision; this.P.revision = r.revision; this.dirty = false; this.emit(); return { ok: true, msg: `r${r.revision} 적용됨 — 태블릿 수신 확인(ACK) 대기 중` }; }
    const issues = (r?.issues || []).slice(0, 12).map(i => `• ${i.path}: ${i.message}`);
    return { ok: false, msg: '검증 실패로 적용하지 않았습니다 (이전 정상 구성 유지):\n' + issues.join('\n') };
  },
};
export const newId = p => p + crypto.getRandomValues(new Uint8Array(4)).reduce((s, b) => s + b.toString(16).padStart(2, '0'), '');
export function freeCell(pg) {
  for (let r = 0; r < pg.grid.rows; r++) for (let c = 0; c < pg.grid.columns; c++)
    if (!pg.tiles.some(t => r >= t.row && r < t.row + t.rowSpan && c >= t.col && c < t.col + t.colSpan)) return { r, c };
  return null;
}
// Full-default factories (mirror TrayDeck.Core.Model so the JSON round-trips without surprises)
export const mk = {
  style: (o = {}) => ({ imageMode: 'icon', imageOpacity: 1, fontScale: 1, animation: 'default', showLabel: true, ...o }),
  tile: (o = {}) => ({ tileId: newId('t'), kind: 'action', row: 0, col: 0, rowSpan: 1, colSpan: 1, label: '', bindings: {}, debounceMs: 250, ...o, style: mk.style(o.style) }),
  action: (o = {}) => ({ actionId: newId('a'), type: 'url.open', args: {}, enabled: true, riskClass: 'low', confirm: false, countdownSec: 0, ...o }),
  page: (o = {}) => ({ pageId: newId('pg'), name: 'PAGE', order: 0, grid: { columns: 5, rows: 3 }, themeId: 'classic', tiles: [], ...o }),
  sensor: (o = {}) => ({ sensorIds: [], display: 'number', decimals: 0, windowSec: 60, ...o }),
  control: (o = {}) => ({ target: 'audio.master', min: 0, max: 100, step: 1, sensitivity: 1, deadZone: 0.15, vertical: false, ...o }),
  media: (o = {}) => ({ mode: 'tileLoop', muted: true, loop: true, ...o }),
  step: (o = {}) => ({ stepId: newId('').slice(0, 8), kind: 'action', delayMs: 0, count: 1, timeoutMs: 30000, onFailure: 'STOP', retries: 2, ...o }),
  macro: (o = {}) => ({ macroId: newId('m'), name: '매크로', steps: [], timeoutSec: 300, allowLongRunning: false, ...o }),
  rule: (o = {}) => ({ ruleId: newId('r'), name: '규칙', enabled: false, priority: 50, trigger: { type: 'foreground.app.changed', durationSec: 0 }, conditions: [], conditionMode: 'AND', actions: [], debounceMs: 1500, cooldownMs: 10000, respectManualOverride: true, allowHighRisk: false, needsReview: false, ...o }),
};
/** Adds a tile to the current page (or a new page if full), optionally with a tap action. Returns the tile id. */
export function addTile(t, action) {
  const tile = mk.tile(t);
  doc.mutate('타일 추가: ' + (tile.label || tile.kind), p => {
    let pg = p.pages.find(x => x.pageId === doc.pageId) || p.pages[0];
    let cell = freeCell(pg);
    if (!cell) {
      pg = mk.page({ name: 'PAGE ' + (p.pages.length + 1), order: Math.max(...p.pages.map(x => x.order)) + 1, themeId: pg.themeId });
      p.pages.push(pg); doc.pageId = pg.pageId; cell = { r: 0, c: 0 };
    }
    Object.assign(tile, { row: cell.r, col: cell.c, rowSpan: 1, colSpan: 1 });
    if (action) { p.actions.push(action); tile.bindings.tap = { actionId: action.actionId }; }
    pg.tiles.push(tile);
  });
  return tile.tileId;
}
export function actionFor(type, name, args = {}) {
  const info = S.catalog?.actions.find(a => a.type === type);
  const risk = info?.risk || 'low';
  return mk.action({ type, name, args, riskClass: risk, confirm: risk !== 'low' });
}

// ───────────────────────── DOM kit ─────────────────────────
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
}
export const svg = (markup) => { const t = document.createElement('template'); t.innerHTML = markup.trim(); return t.content.firstElementChild; };
export const ic = (name, cls) => svg(icon(name, cls));
export const $ = (s, r = document) => r.querySelector(s);
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function btn(label, onClick, opts = {}) {
  const b = h('button', { class: 'btn ' + (opts.cls || ''), title: opts.tip, type: 'button' }, opts.icon ? ic(opts.icon) : null, label ? h('span', null, label) : null);
  b.addEventListener('click', async e => {
    if (b.classList.contains('busy')) return;
    const r = onClick(e);
    if (r && typeof r.then === 'function') {
      b.classList.add('busy');
      try { await r; } catch (err) { toast(err.message, 'err'); } finally { b.classList.remove('busy'); }
    }
  });
  return b;
}
export const card = (...kids) => h('div', { class: 'card' }, ...kids);
export const cardH = (title, iconName, sub, ...kids) => h('div', { class: 'card' }, h('h3', null, iconName ? ic(iconName) : null, title), sub ? h('p', { class: 'sub' }, sub) : null, ...kids);
export const row = (...kids) => h('div', { class: 'row' }, ...kids);
export function field(label, el, cls = '') {
  const t = el.matches?.('input,select,textarea') ? el : el.querySelector?.('input:not([type=color]),select,textarea');
  if (t && !t.dataset.k) t.dataset.k = 'f:' + label;
  return h('div', { class: 'field ' + cls }, h('label', null, label), el);
}
/** Re-render while keeping keyboard focus/caret on the same logical field (data-k). */
export function keepFocus(root, render) {
  const a = document.activeElement, k = a && root.contains(a) ? a.dataset?.k : null;
  const sel = k && 'selectionStart' in a ? [a.selectionStart, a.selectionEnd] : null;
  const scroll = root.scrollTop;
  render();
  root.scrollTop = scroll;
  if (k) { const n = root.querySelector(`[data-k="${CSS.escape(k)}"]`); if (n) { n.focus({ preventScroll: true }); if (sel && n.setSelectionRange) try { n.setSelectionRange(...sel); } catch { } } }
}
export const dim = (t, cls = '') => h('div', { class: 'dim small ' + cls }, t);

/** Text input that commits on change (blur / Enter), like the classic editor. */
export function text(value, commit, opts = {}) {
  const el = h(opts.multi ? 'textarea' : 'input', { class: 'inp', placeholder: opts.placeholder || '', spellcheck: false });
  if (opts.key) el.dataset.k = opts.key;
  if (!opts.multi) el.type = opts.type || 'text';
  el.value = value ?? '';
  let start = el.value;
  const fire = () => { if (el.value !== start) { start = el.value; commit(el.value, el); } };
  el.addEventListener('change', fire);
  if (!opts.multi) el.addEventListener('keydown', e => { if (e.key === 'Enter') fire(); });
  return el;
}
export function num(value, commit, opts = {}) {
  const el = text(value ?? '', v => {
    const s = v.trim();
    if (s === '') return commit(null);
    const d = Number(s);
    if (!Number.isFinite(d)) { el.classList.add('bad'); setTimeout(() => el.classList.remove('bad'), 600); return; }
    commit(d);
  }, { ...opts, type: 'text' });
  el.inputMode = 'decimal';
  return el;
}
/** Select over [value,label] pairs; values may be null/non-string. */
export function select(items, cur, onChange, opts = {}) {
  const el = h('select', { class: 'inp' });
  if (opts.key) el.dataset.k = opts.key;
  items.forEach(([v, l], i) => el.append(h('option', { value: String(i) }, l)));
  const idx = items.findIndex(([v]) => v === cur || (v != null && cur != null && String(v) === String(cur)));
  el.value = String(idx >= 0 ? idx : -1);
  if (idx < 0) el.selectedIndex = -1;
  el.addEventListener('change', () => { const i = Number(el.value); if (i >= 0) onChange(items[i][0]); });
  return el;
}
export function toggle(label, checked, onChange) {
  const input = h('input', { type: 'checkbox' }); input.checked = !!checked;
  const el = h('label', { class: 'switch' }, input, h('span', { class: 'tr' }), label ? h('span', null, label) : null);
  input.addEventListener('change', () => onChange(input.checked, input));
  return el;
}
export function color(value, commit) {
  const valid = v => /^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(v || '');
  const pick = h('input', { type: 'color' }); pick.value = valid(value) ? value.slice(0, 7) : '#808080';
  const t = text(value ?? '', v => { const s = v.trim(); if (s && !valid(s)) { t.classList.add('bad'); setTimeout(() => t.classList.remove('bad'), 600); return; } commit(s || null); }, { placeholder: '#RRGGBB (비우면 테마 색)' });
  pick.addEventListener('change', () => { t.value = pick.value.toUpperCase(); commit(t.value); });
  return h('div', { class: 'color' }, pick, t, value ? btn('', () => commit(null), { cls: 'xs ghost clear', icon: 'close', tip: '테마 색 사용' }) : null);
}
export function seg(items, cur, onChange) {
  const el = h('div', { class: 'seg' }); const pill = h('span', { class: 'seg-pill' }); el.append(pill);
  const place = b => requestAnimationFrame(() => { pill.style.width = b.offsetWidth + 'px'; pill.style.transform = `translateX(${b.offsetLeft - 3}px)`; });
  for (const [v, l] of items) {
    const b = h('button', { type: 'button', class: v === cur ? 'on' : '' }, l);
    b.onclick = () => { el.querySelectorAll('button').forEach(x => x.classList.remove('on')); b.classList.add('on'); place(b); onChange(v); };
    el.append(b);
    if (v === cur) setTimeout(() => place(b), 0);
  }
  return el;
}

// ───────────────────────── feedback ─────────────────────────
export function toast(msg, kind = 'info', ms = 4200) {
  const t = h('div', { class: 'toast ' + kind }, ic(kind === 'ok' ? 'check' : kind === 'err' ? 'warn' : 'bell'), h('span', null, msg));
  $('#toasts').append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ms);
}
/** Modal dialog. buttons: [{label, value, cls}] → resolves to the clicked value (Esc/backdrop → cancelValue). */
export function modal({ title, msg, body, icon: iconName = 'bell', danger = false, buttons, cancelValue = null, wide = false }) {
  return new Promise(res => {
    const scrim = h('div', { class: 'scrim' });
    const close = v => { scrim.classList.add('out'); document.removeEventListener('keydown', key); setTimeout(() => scrim.remove(), 220); host('window.flash').catch(() => {}); res(v); };
    const key = e => { if (e.key === 'Escape') close(cancelValue); };
    const foot = h('div', { class: 'foot' }, buttons.map(b => btn(b.label, () => close(b.value), { cls: b.cls || '' })));
    scrim.append(h('div', { class: 'modal' + (wide ? ' wide' : '') }, h('h2', null, h('span', { class: 'mi' + (danger ? ' danger' : '') }, ic(iconName)), title), msg ? h('div', { class: 'msg' }, msg) : null, body || null, foot));
    scrim.addEventListener('mousedown', e => { if (e.target === scrim) close(cancelValue); });
    document.addEventListener('keydown', key);
    $('#modalRoot').append(scrim);
    setTimeout(() => foot.lastElementChild?.focus(), 50);
  });
}
export const ask = (title, msg, opts = {}) => modal({ title, msg, icon: opts.icon || (opts.danger ? 'warn' : 'bell'), danger: opts.danger, cancelValue: false,
  buttons: [{ label: opts.cancel || '취소', value: false, cls: 'ghost' }, { label: opts.ok || '확인', value: true, cls: opts.danger ? 'danger' : 'primary' }] });
export const info = (title, msg, opts = {}) => modal({ title, msg, icon: opts.icon || 'check', danger: opts.danger, cancelValue: true, buttons: [{ label: '확인', value: true, cls: 'primary' }] });

/** Popover anchored to an element; returns a close function. */
export function popover(anchor, content) {
  document.querySelectorAll('.pop').forEach(p => p.remove());
  const r = anchor.getBoundingClientRect();
  const p = h('div', { class: 'pop' }, content);
  document.body.append(p);
  const w = p.offsetWidth, hgt = p.offsetHeight;
  p.style.left = Math.min(r.left, innerWidth - w - 12) + 'px';
  p.style.top = (r.bottom + hgt + 8 > innerHeight ? Math.max(8, r.top - hgt - 8) : r.bottom + 8) + 'px';
  const off = e => { if (!p.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) close(); };
  const close = () => { p.remove(); document.removeEventListener('mousedown', off, true); };
  setTimeout(() => document.addEventListener('mousedown', off, true), 0);
  return close;
}

// global ripple for buttons
document.addEventListener('pointerdown', e => {
  const b = e.target.closest?.('.btn, .nav-item, .li, .pop-item');
  if (!b || b.disabled) return;
  const r = b.getBoundingClientRect(), d = Math.max(r.width, r.height) * 2.2;
  const s = h('span', { class: 'ripple', style: { width: d + 'px', height: d + 'px', left: (e.clientX - r.left - d / 2) + 'px', top: (e.clientY - r.top - d / 2) + 'px' } });
  if (getComputedStyle(b).position === 'static') b.style.position = 'relative';
  b.style.overflow = 'hidden'; b.append(s); setTimeout(() => s.remove(), 650);
});

// ───────────────────────── formatting ─────────────────────────
export function bytes(b) { b = Number(b) || 0; return b >= 2 ** 30 ? (b / 2 ** 30).toFixed(2) + ' GiB' : b >= 2 ** 20 ? (b / 2 ** 20).toFixed(1) + ' MiB' : (b / 1024).toFixed(0) + ' KiB'; }
export function fmtValue(v, unit) {
  if (v == null || !Number.isFinite(v)) return 'N/A';
  switch (unit) {
    case 'B': return bytes(v);
    case 'B/s': return v >= 1e6 ? (v / 1e6).toFixed(1) + ' MB/s' : (v / 1e3).toFixed(0) + ' KB/s';
    case 'bps': return (v / 1e6).toFixed(0) + ' Mbps';
    case '%': return v.toFixed(1) + '%';
    case 's': { const d = Math.floor(v / 86400), hh = Math.floor(v % 86400 / 3600), mm = Math.floor(v % 3600 / 60), ss = Math.floor(v % 60); return `${d}.${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`; }
    default: return (Math.round(v * 100) / 100) + (unit ? ' ' + unit : '');
  }
}
export const statusText = st => ({ UNSUPPORTED: '미지원', PERMISSION_REQUIRED: '권한 필요', STALE: '지연', UNAVAILABLE: 'N/A' }[st] || st);
export const hhmmss = iso => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleTimeString('ko-KR', { hour12: false }); };
export const ymdhm = iso => { const d = new Date(iso); if (isNaN(d)) return ''; const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
export const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`; };
/** Animated number count-up (respects reduced motion). */
export function countTo(el, to, fmt = v => v.toFixed(0)) {
  const from = Number(el.dataset.v ?? to); el.dataset.v = to;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || from === to) { el.textContent = fmt(to); return; }
  const t0 = performance.now(), dur = 600;
  const step = t => { const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3); el.textContent = fmt(from + (to - from) * e); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
/** Sparkline path for values (null = gap). */
export function sparkPath(vals, w, hgt, lo, hi) {
  const n = vals.length; if (n < 2) return { l: '', a: '' };
  hi = hi ?? Math.max(...vals.filter(v => v != null), 1); lo = lo ?? 0; if (hi <= lo) hi = lo + 1;
  let l = '', a = '', seg = [];
  const flush = () => { if (seg.length > 1) { l += 'M' + seg.map(p => p.join(',')).join('L'); a += `M${seg[0][0]},${hgt}L` + seg.map(p => p.join(',')).join('L') + `L${seg[seg.length - 1][0]},${hgt}Z`; } seg = []; };
  vals.forEach((v, i) => { if (v == null) { flush(); return; } seg.push([(i / (n - 1) * w).toFixed(1), (hgt - (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo) * (hgt - 4) - 2).toFixed(1)]); });
  flush();
  return { l, a };
}
