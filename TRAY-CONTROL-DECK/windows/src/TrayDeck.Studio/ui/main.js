// App shell: boot/connect, navigation with animated pill, top bar (draft/applied/ACK state), device approvals, shortcuts.
import { host, onHost, onEngine, E, T, S, doc, h, ic, $, btn, toast, modal, ask, info, refreshCache } from './core.js';
import { VIEWS } from './views.js';
import { EditorView } from './editor.js';
import { ThemeStudio } from './themestudio.js';
import { MacroFlow } from './macroflow.js';

VIEWS.editor = { title: '조작대 편집', icon: 'grid', render: EditorView };
VIEWS.themes = { title: '테마 스튜디오', icon: 'palette', render: ThemeStudio };
VIEWS.macros = { title: '매크로', icon: 'zap', render: MacroFlow };
const NAV = [
  ['home', '홈 · 연결 상태', 'home'], ['editor', '조작대 편집', 'grid'], ['library', '버튼 라이브러리', 'layers'], ['sensors', '센서', 'chip'],
  ['media', '미디어', 'image'], ['macros', '매크로', 'zap'], ['automation', '자동화', 'refresh'], ['themes', '테마 스튜디오', 'palette'], ['ambient', '대기 화면', 'moon'],
  '-', ['connect', '연결 · 기기', 'link'], ['data', '데이터 · 백업', 'database'], ['logs', '진단 · 로그', 'list'], ['settings', '설정', 'settings'],
];
let current = null, scope = null;

// ───────────────────────── theme (per-viewer convenience) ─────────────────────────
const themeKey = 'tray.studio.theme';
function setTheme(t) { document.documentElement.dataset.theme = t; try { localStorage.setItem(themeKey, t); } catch { } $('#themeBtn').innerHTML = ''; $('#themeBtn').append(ic(t === 'dark' ? 'sun' : 'moon')); }
try { setTheme(localStorage.getItem(themeKey) || 'dark'); } catch { setTheme('dark'); }
$('#themeBtn').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');

// ───────────────────────── nav ─────────────────────────
const nav = $('#nav'), pill = $('.nav-pill');
for (const n of NAV) {
  if (n === '-') { nav.append(h('div', { class: 'nav-sep' })); continue; }
  const [key, label, iconName] = n;
  nav.append(h('button', { class: 'nav-item', dataset: { key }, onclick: () => navigate(key) }, ic(iconName), h('span', null, label)));
}
function movePill(el) { if (!el) return; pill.style.transform = `translateY(${el.offsetTop}px)`; pill.style.height = el.offsetHeight + 'px'; }
addEventListener('resize', () => movePill(nav.querySelector('.nav-item.on')));

/** View scope: timers/subscriptions created by a view are disposed when leaving it. */
function makeScope() {
  const disposers = [];
  return {
    alive: true,
    timer(fn, ms, now = true) { let busy = false; const tick = async () => { if (busy || !this.alive) return; busy = true; try { await fn(); } catch (e) { console.warn(e); } busy = false; }; if (now) tick(); const id = setInterval(tick, ms); disposers.push(() => clearInterval(id)); },
    on(type, fn) { disposers.push(onEngine(type, fn)); },
    onDoc(fn) { disposers.push(doc.onChange(fn)); },
    add(fn) { disposers.push(fn); },
    dispose() { this.alive = false; disposers.forEach(d => { try { d(); } catch { } }); },
  };
}

export async function navigate(key) {
  if (!VIEWS[key]) key = 'home';
  if (!doc.P) return;
  current = key;
  nav.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('on', b.dataset.key === key));
  movePill(nav.querySelector('.nav-item.on'));
  scope?.dispose(); scope = makeScope();
  const root = $('#view'); root.innerHTML = '';
  const page = h('div', { class: 'page' + (key === 'editor' ? ' split' : '') });
  root.append(page);
  try { await VIEWS[key].render(page, scope); }
  catch (e) { console.error(e); page.innerHTML = ''; page.append(h('div', { class: 'page-head' }, h('div', null, h('h1', null, '오류'), h('p', null, e.message)))); }
}
window.studioNavigate = navigate;
onHost('navigate', ({ page }) => navigate(page));

// ───────────────────────── top bar ─────────────────────────
$('#undoBtn').append(ic('undo')); $('#redoBtn').append(ic('redo'));
$('#undoBtn').onclick = () => doc.undo(); $('#redoBtn').onclick = () => doc.redo();
const applyBtn = $('#applyBtn');
applyBtn.prepend(ic('upload'));
applyBtn.onclick = async () => {
  if (applyBtn.classList.contains('busy')) return;
  applyBtn.classList.add('busy');
  try {
    const { ok, msg } = await doc.apply();
    setStatus(msg);
    if (ok) { applyBtn.classList.remove('done'); void applyBtn.offsetWidth; applyBtn.classList.add('done'); toast(msg, 'ok'); }
    else await info('적용 실패', msg, { danger: true, icon: 'warn' });
  } catch (e) { await info('적용 실패', e.message, { danger: true, icon: 'warn' }); }
  finally { applyBtn.classList.remove('busy'); }
};
$('#issueChip').onclick = () => { navigate('editor'); setTimeout(() => window.editorShowIssues?.(), 80); };

function setStatus(s) { const el = $('#statusText'); el.textContent = s; el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
doc.statusSubs.add(setStatus);
function refreshTop() {
  const P = doc.P;
  $('#profileName').textContent = P?.name || '—';
  const sc = $('#saveChip');
  sc.className = 'chip' + (doc.saving ? ' saving' : doc.dirty ? ' warn' : ' ok');
  sc.textContent = doc.saving ? '저장 중…' : doc.dirty ? `초안 저장됨 · 미적용 (적용 r${doc.applied})` : `적용됨 r${doc.applied}`;
  const lc = $('#linkChip');
  if (doc.ack > 0) { lc.className = 'chip ' + (doc.ack === doc.applied ? 'ok' : 'warn'); lc.textContent = `태블릿 수신 r${doc.ack}` + (doc.ack === doc.applied ? ' ✓' : ' (갱신 대기)'); }
  else { lc.className = 'chip accent'; lc.textContent = '태블릿: 미연결/미확인'; }
  const errs = doc.issues.filter(i => i.severity === 'error').length;
  const chip = $('#issueChip'); chip.classList.toggle('hidden', errs === 0); chip.innerHTML = ''; chip.append(ic('warn'), `검증 오류 ${errs}건`);
  $('#undoBtn').disabled = !doc.canUndo; $('#redoBtn').disabled = !doc.canRedo;
  applyBtn.classList.toggle('dirty', doc.dirty);
}
doc.onChange(refreshTop);

setInterval(() => { $('#clockText').textContent = new Date().toLocaleString('ko-KR', { hour12: false }); }, 1000);

// ───────────────────────── keyboard ─────────────────────────
document.addEventListener('keydown', e => {
  const inField = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  if (e.ctrlKey && !e.shiftKey && !e.altKey) {
    const k = e.key.toLowerCase();
    if (k === 's') { e.preventDefault(); applyBtn.click(); }
    else if (k === 'z' && !inField) { e.preventDefault(); doc.undo(); }
    else if (k === 'y' && !inField) { e.preventDefault(); doc.redo(); }
  }
});

// ───────────────────────── engine events ─────────────────────────
onEngine('profile.ack', b => { doc.ack = b.revision || 0; setStatus(`태블릿이 r${doc.ack} 적용을 확인했습니다`); refreshTop(); });
onEngine('profile.nack', b => setStatus(`태블릿 적용 실패 r${b.revision}: ${b.code} ${b.reason} — 태블릿은 이전 화면을 유지합니다`));
onEngine('device.connected', b => { setStatus(`태블릿 연결됨: ${b.name} (${b.address})`); toast(`태블릿 연결됨 · ${b.name}`, 'ok'); });
onEngine('device.disconnected', b => { setStatus(`태블릿 연결 끊김: ${b.name}`); doc.ack = 0; refreshTop(); });
onEngine('action.result', b => setStatus(`[${b.device}] ${b.actionType} → ${b.status} ${b.code ?? ''} ${b.message ?? ''}`));
onEngine('confirm.request', async b => {
  const ok = await ask('매크로 확인 요청', b.message || '', { ok: '계속', cancel: '중단', icon: 'zap' });
  await T('confirm.answer', { confirmId: b.confirmId, accept: ok });
});
onEngine('pairing.request', b => askApprove(b));

const asked = new Set();
async function askApprove(req) {
  const id = req.claimId; if (!id || asked.has(id)) return; asked.add(id);
  host('window.flash').catch(() => { });
  const body = h('div', { class: 'device-ask' }, h('div', { class: 'tab' }), h('dl', { class: 'kv' },
    h('dt', null, '이름'), h('dd', null, req.deviceName ?? ''), h('dt', null, '모델'), h('dd', null, req.model ?? ''), h('dt', null, '주소'), h('dd', null, req.address ?? '')));
  const approve = await modal({ title: '새 태블릿이 연결을 요청했습니다', icon: 'tablet', body, msg: '방금 직접 QR을 스캔한 기기가 맞으면 승인하세요. 모르는 기기라면 거절하세요.', cancelValue: false,
    buttons: [{ label: '거절', value: false, cls: 'danger' }, { label: '승인', value: true, cls: 'primary' }] });
  const res = await T('pairing.decide', { claimId: id, approve });
  const m = res === true ? (approve ? '기기를 승인했습니다 — 태블릿이 자동으로 연결됩니다' : '연결을 거절했습니다') : '요청이 만료되었거나 이미 처리되었습니다';
  setStatus(m); toast(m, res === true && approve ? 'ok' : 'info');
}

// ───────────────────────── boot / connection ─────────────────────────
const boot = $('#boot');
let wasConnected = true;
function engineCard(state, title, sub) {
  const dot = $('#engineCard .dot'); dot.className = 'dot ' + state;
  $('#engineTitle').textContent = title; $('#engineSub').textContent = sub || '';
}
async function connect() {
  $('#bootRetry').classList.add('hidden');
  $('#bootMsg').textContent = '엔진에 연결하는 중…';
  $('#bootSub').textContent = '엔진이 실행 중이 아니면 자동으로 시작합니다.';
  wasConnected = true; // the connected event that ConnectAsync raises is handled here, not by the reconnect path
  const ok = await host('engine.connect').catch(() => false);
  if (!ok) {
    $('#bootMsg').textContent = '엔진에 연결하지 못했습니다';
    $('#bootSub').textContent = '설치 상태를 확인하거나 다시 시도해 주세요. (트레이에 TRAY Control Deck 아이콘이 있는지 확인)';
    $('#bootRetry').classList.remove('hidden');
    engineCard('bad', '엔진 연결 실패', '다시 시도해 주세요');
    return;
  }
  await afterConnect(true);
}
async function afterConnect(first) {
  await doc.load();
  await refreshCache().catch(() => { });
  const st = S.status;
  engineCard('ok', `엔진 v${st?.version ?? '?'} · 포트 ${st?.port ?? '?'}`, st?.hostName || '');
  boot.classList.add('out');
  if (first) navigate(S.info?.startPage || 'home'); else if (current) navigate(current);
  for (const p of (await E('pairing.pending').catch(() => [])) || []) askApprove(p);
}
$('#bootRetry').onclick = connect;
onHost('engine.state', async ({ connected }) => {
  if (!connected) {
    wasConnected = false;
    engineCard('bad', '엔진 연결 끊김', '재연결 중…');
    boot.classList.remove('out'); $('#bootMsg').textContent = '엔진 연결이 끊어졌습니다 — 재연결 중…'; $('#bootSub').textContent = '엔진이 다시 시작되면 자동으로 이어집니다. 오래 걸리면 다시 시도를 눌러 엔진을 시작하세요.';
    $('#bootRetry').classList.remove('hidden');
  } else if (!wasConnected) { wasConnected = true; await afterConnect(false); }
});

// flush the debounced draft before the window closes
window.studioBeforeClose = async () => { try { if (doc.saving) await doc.save(); } finally { host('flush.done').catch(() => { }); } };

(async () => {
  try { S.info = await host('init'); S.catalog = S.info.catalog; } catch (e) { $('#bootMsg').textContent = e.message; return; }
  refreshTop();
  setTimeout(connect, 600); // let the logo animation land
})();
