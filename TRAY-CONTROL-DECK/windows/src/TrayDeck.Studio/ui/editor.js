// Deck editor: page list (drag to reorder), tablet canvas (drag/resize/marquee/arrow keys, collision ghost),
// properties panel (tile / action / sensor / control / media / page). Every edit goes through doc.mutate (undoable).
import { createFx, applyTheme } from './fx/themefx.js';
import { S, doc, E, T, h, ic, btn, field, text, num, select, toggle, color, dim, toast, ask, info, modal, popover, keepFocus, mk, newId, freeCell, assetUrl, refreshCache, host } from './core.js';

export const ICONS = ['globe', 'folder', 'activity', 'settings', 'terminal', 'volume', 'mute', 'mic', 'play', 'next', 'prev', 'copy', 'paste', 'chip', 'rewind', 'clock',
  'youtube', 'music', 'code', 'hammer', 'check', 'gamepad', 'record', 'video', 'camera', 'lock', 'moon', 'refresh', 'power', 'x', 'zap', 'monitor', 'sun', 'sun-dim', 'home', 'open', 'keyboard', 'mouse', 'star', 'app'];
const KINDS = [['action', '버튼', 'app'], ['sensor', '센서', 'chip'], ['slider', '슬라이더', 'sliders'], ['dial', '다이얼', 'dial'], ['joystick', '조이스틱', 'joystick'], ['touchpad', '터치패드', 'touchpad'],
  ['video', '영상', 'video'], ['image', '이미지/GIF', 'image'], ['clock', '시계', 'clock'], ['nowPlaying', '현재 재생', 'nowplaying'], ['visualizer', '음악 시각화', 'wave'], ['label', '라벨', 'type'],
  ['timer', '타이머·포모도로', 'timer'], ['note', '메모', 'note'], ['weather', '날씨', 'wxcloud'], ['calendar', '달력', 'calendar'], ['slideshow', '사진 슬라이드', 'image']];
const KIND_ICON = Object.fromEntries(KINDS.map(k => [k[0], k[2]]));
const RATIOS = [[[2000, 1200], '갤럭시 탭 S6 Lite 가로 (2000×1200)'], [[2560, 1600], '2560×1600 가로'], [[1920, 1200], '1920×1200 가로'], [[1280, 800], '1280×800 가로'], [[1200, 2000], 'S6 Lite 세로 (1200×2000)']];

const ed = { sel: new Set(), primary: null, ratio: [2000, 1200], swap: true, clip: null, styleClip: null, seen: new Set(), lastPage: null, fx: false, fxCtl: null, fxKey: '', grid: true };
const P = () => doc.P;
const page = () => doc.page;
const themeOf = pg => (P().themes || []).find(t => t.themeId === pg.themeId) || S.catalog.themes.find(t => t.themeId === pg.themeId) || S.catalog.themes[0];
const isBuiltinTheme = id => S.catalog.themeIds.includes(id);
const assets = (prefix) => S.assets.filter(a => a.mime.startsWith(prefix));

export async function EditorView(root, scope) {
  await refreshCache().catch(() => { });
  const pagesCol = h('aside', { class: 'ed-pages' });
  const toolbar = h('div', { class: 'toolbar' });
  const screen = h('div', { class: 'screen' });
  const device = h('div', { class: 'device' }, screen);
  const stage = h('div', { class: 'stage' }, device);
  const props = h('aside', { class: 'ed-props' });
  root.append(h('div', { class: 'editor' }, pagesCol, h('div', { class: 'ed-center' }, toolbar, stage,
    h('div', { class: 'stage-hint' }, '드래그로 이동 · 노란 핸들로 크기 조절 · 빈 칸 클릭으로 추가 · Ctrl+클릭/드래그로 다중 선택 · 방향키로 이동. 실제 PC 동작은 ‘실행 테스트’로만 실행됩니다.')), props));

  let geo = null;
  let raf = 0;
  const renderAll = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { if (!scope.alive) return; renderPages(); renderStage(); keepFocus(props, renderProps); }); };
  scope.onDoc(renderAll);
  const ro = new ResizeObserver(() => renderStage()); ro.observe(stage); scope.add(() => ro.disconnect());
  window.editorShowIssues = () => { ed.sel.clear(); ed.primary = null; renderStage(); renderProps(); props.querySelector('.issues')?.scrollIntoView({ behavior: 'smooth' }); };

  // ───────── toolbar ─────────
  const addBtn = btn('타일 추가', () => openAdd(addBtn), { cls: 'sm primary', icon: 'plus' });
  toolbar.append(
    select(RATIOS.map(([v, l]) => [v.join('x'), l]), ed.ratio.join('x'), v => { ed.ratio = v.split('x').map(Number); renderStage(); }),
    h('span', { class: 'tsep' }), addBtn,
    btn('', copy, { cls: 'sm icon', icon: 'copy', tip: '복사 (Ctrl+C)' }), btn('', paste, { cls: 'sm icon', icon: 'paste', tip: '붙여넣기 (Ctrl+V)' }),
    btn('', () => { copy(); paste(); }, { cls: 'sm icon', icon: 'dup', tip: '복제 (Ctrl+D)' }), btn('', deleteSel, { cls: 'sm icon danger', icon: 'trash', tip: '삭제 (Delete)' }),
    h('span', { class: 'tsep' }), btn('', copyStyle, { cls: 'sm icon', icon: 'palette', tip: '스타일 복사 (Ctrl+Shift+C)' }), btn('', pasteStyle, { cls: 'sm icon', icon: 'sparkle', tip: '스타일 붙여넣기 — 선택한 모든 타일 (Ctrl+Shift+V)' }),
    h('span', { class: 'tsep' }), (() => { const b = btn('목록', () => tileList(b), { cls: 'sm', icon: 'list', tip: '이 페이지의 타일 목록 · 검색' }); return b; })(),
    (() => { const b = btn('기록', () => historyPanel(b), { cls: 'sm', icon: 'backup', tip: '편집 기록 — 원하는 지점으로 되돌리기' }); return b; })(),
    btn('폰 미리보기', phonePreview, { cls: 'sm', icon: 'tablet', tip: '폰 전용 앱에서 이 페이지가 재배치되는 모습' }),
    toggle('효과', ed.fx, v => { ed.fx = v; ed.fxKey = ''; renderStage(); }), toggle('격자', ed.grid, v => { ed.grid = v; renderStage(); }),
    h('span', { class: 'tsep' }), btn('실행 테스트', testSelected, { cls: 'sm', icon: 'test', tip: '선택한 버튼의 탭 동작을 PC에서 실제로 실행 (확인 후)' }),
    h('span', { class: 'tsep' }), toggle('충돌 시 자리 교체', ed.swap, v => ed.swap = v));
  scope.add(() => { ed.fxCtl?.destroy(); ed.fxCtl = null; ed.fxKey = ''; });

  function openAdd(anchor, at) {
    const close = popover(anchor, h('div', { class: 'pop-grid' }, KINDS.map(([k, l, i]) => h('button', { class: 'pop-item', onclick: () => { close(); addKind(k, at); } }, ic(i), l))));
  }

  // ───────── keyboard ─────────
  const onKey = e => {
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || document.querySelector('.scrim')) return;
    const k = e.key;
    if (k === 'Delete') { deleteSel(); e.preventDefault(); }
    else if (e.ctrlKey && e.shiftKey && k.toLowerCase() === 'c') { copyStyle(); e.preventDefault(); }
    else if (e.ctrlKey && e.shiftKey && k.toLowerCase() === 'v') { pasteStyle(); e.preventDefault(); }
    else if (e.ctrlKey && k.toLowerCase() === 'c') { copy(); e.preventDefault(); }
    else if (e.ctrlKey && k.toLowerCase() === 'v') { paste(); e.preventDefault(); }
    else if (e.ctrlKey && k.toLowerCase() === 'd') { copy(); paste(); e.preventDefault(); }
    else if (e.ctrlKey && k.toLowerCase() === 'a') { ed.sel = new Set(page()?.tiles.map(t => t.tileId)); ed.primary = [...ed.sel][0] || null; renderStage(); renderProps(); e.preventDefault(); }
    else if (k === 'Escape') { ed.sel.clear(); ed.primary = null; renderStage(); renderProps(); }
    else if (k.startsWith('Arrow') && ed.primary) {
      const t = sel(); if (!t) return;
      const [dr, dc] = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[k];
      moveTile(t.tileId, t.row + dr, t.col + dc); e.preventDefault();
    }
  };
  document.addEventListener('keydown', onKey); scope.add(() => document.removeEventListener('keydown', onKey));

  // ───────── pages ─────────
  function renderPages() {
    if (!P()) return;
    const sorted = doc.pagesSorted();
    pagesCol.innerHTML = '';
    pagesCol.append(h('header', null, h('h3', null, 'PAGES'),
      h('div', { class: 'row' }, btn('추가', addPage, { cls: 'xs primary', icon: 'plus' }), btn('복제', dupPage, { cls: 'xs', icon: 'dup' }), btn('', delPage, { cls: 'xs icon danger', icon: 'trash', tip: '페이지 삭제' })),
      h('div', { class: 'row', style: { marginTop: '6px' } }, btn('', () => movePage(-1), { cls: 'xs icon', icon: 'up', tip: '앞으로' }), btn('', () => movePage(1), { cls: 'xs icon', icon: 'down', tip: '뒤로' }), btn('홈 지정', setHome, { cls: 'xs', icon: 'home' }))));
    const list = h('div', { class: 'ed-plist' });
    sorted.forEach((pg, i) => {
      const th = themeOf(pg).tokens;
      const mini = h('div', { class: 'mini', style: { background: pg.background?.color || th.background, gridTemplateColumns: `repeat(${pg.grid.columns},1fr)`, gridTemplateRows: `repeat(${pg.grid.rows},1fr)` } });
      for (const t of pg.tiles) mini.append(h('i', { style: { gridRow: `${t.row + 1} / span ${t.rowSpan}`, gridColumn: `${t.col + 1} / span ${t.colSpan}`, background: t.style?.background || th.surface, boxShadow: `inset 0 -2px 0 ${t.style?.accent || th.accent}` } }));
      const c = h('div', { class: 'pcard' + (pg.pageId === doc.pageId ? ' on' : ''), style: { '--i': i }, draggable: true }, mini,
        h('strong', null, pg.pageId === P().homePageId ? ic('home') : null, pg.name), h('small', null, `${pg.grid.columns}×${pg.grid.rows} · 타일 ${pg.tiles.length} · ${themeOf(pg).name}`));
      c.onclick = () => { if (doc.pageId === pg.pageId) return; doc.pageId = pg.pageId; ed.sel.clear(); ed.primary = null; renderPages(); renderStage(); renderProps(); };
      c.addEventListener('dragstart', e => { e.dataTransfer.setData('text/x-page', pg.pageId); c.classList.add('drag'); });
      c.addEventListener('dragend', () => c.classList.remove('drag'));
      c.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('text/x-page')) { e.preventDefault(); c.classList.add('over'); } });
      c.addEventListener('dragleave', () => c.classList.remove('over'));
      c.addEventListener('drop', e => {
        e.preventDefault(); c.classList.remove('over');
        const from = e.dataTransfer.getData('text/x-page'); if (!from || from === pg.pageId) return;
        doc.mutate('페이지 순서 변경', p => { const l = [...p.pages].sort((a, b) => a.order - b.order); const a = l.findIndex(x => x.pageId === from); const [m] = l.splice(a, 1); l.splice(l.findIndex(x => x.pageId === pg.pageId) + (a <= l.findIndex(x => x.pageId === pg.pageId) ? 1 : 0), 0, m); l.forEach((x, k) => x.order = k); });
      });
      list.append(c);
    });
    pagesCol.append(list);
  }
  function addPage() {
    const id = newId('pg');
    doc.mutate('페이지 추가', p => p.pages.push(mk.page({ pageId: id, name: 'PAGE ' + (p.pages.length + 1), order: p.pages.length ? Math.max(...p.pages.map(x => x.order)) + 1 : 0, themeId: page()?.themeId || 'classic' })));
    doc.pageId = id; renderAll();
  }
  function dupPage() {
    const src = page(); if (!src) return; const id = newId('pg');
    doc.mutate('페이지 복제', p => {
      const c = structuredClone(src); c.pageId = id; c.name = src.name + ' 복사'; c.order = src.order + 1;
      for (const pg of p.pages) if (pg.order > src.order) pg.order++;
      for (const t of c.tiles) t.tileId = newId('t'); // tile ids are unique profile-wide
      p.pages.push(c);
    });
    doc.pageId = id; renderAll();
  }
  async function delPage() {
    const pg = page(); if (!pg) return;
    if (P().pages.length <= 1) return info('페이지 삭제', '마지막 페이지는 삭제할 수 없습니다.', { icon: 'warn' });
    const refs = P().actions.filter(a => a.type === 'deck.page' && a.args?.pageId === pg.pageId).length + P().rules.filter(r => r.actions.some(a => a.pageId === pg.pageId)).length;
    if (!await ask('페이지 삭제', `'${pg.name}' 페이지를 삭제할까요?\n\n포함된 타일: ${pg.tiles.length}개\n이 페이지를 참조하는 동작/규칙: ${refs}개 (홈으로 이동하도록 바뀝니다)`, { danger: true, ok: '삭제' })) return;
    doc.mutate('페이지 삭제', p => {
      p.pages = p.pages.filter(x => x.pageId !== pg.pageId);
      if (p.homePageId === pg.pageId) p.homePageId = [...p.pages].sort((a, b) => a.order - b.order)[0].pageId;
      for (const a of p.actions) if (a.type === 'deck.page' && a.args?.pageId === pg.pageId) a.args.pageId = 'home';
      for (const r of p.rules) r.actions = r.actions.filter(a => a.pageId !== pg.pageId);
      [...p.pages].sort((a, b) => a.order - b.order).forEach((x, i) => x.order = i);
    });
    doc.pageId = doc.pagesSorted()[0].pageId; renderAll();
  }
  function movePage(d) {
    const id = page()?.pageId; if (!id) return;
    doc.mutate('페이지 순서 변경', p => { const l = [...p.pages].sort((a, b) => a.order - b.order); const i = l.findIndex(x => x.pageId === id), j = i + d; if (j < 0 || j >= l.length) return;[l[i], l[j]] = [l[j], l[i]]; l.forEach((x, k) => x.order = k); });
  }
  function setHome() { const pg = page(); if (pg) doc.mutate('홈 페이지 지정', p => p.homePageId = pg.pageId); }

  // ───────── tiles: add/copy/paste/delete/test ─────────
  const sel = () => page()?.tiles.find(t => t.tileId === ed.primary) || null;
  function addKind(kind, at) {
    const pg = page(); if (!pg) return;
    const label = { timer: '타이머', note: '메모', weather: '날씨', calendar: '', slideshow: '사진', action: '새 버튼', sensor: 'CPU', slider: '볼륨', dial: '다이얼', joystick: '방향키', touchpad: '터치패드', video: '영상', image: '이미지', clock: '시계', nowPlaying: '현재 재생', visualizer: 'PC 오디오' }[kind] || '라벨';
    const t = mk.tile({ kind, label });
    if (['slider', 'dial', 'joystick', 'touchpad'].includes(kind)) t.control = mk.control({ target: kind === 'joystick' ? 'arrows' : kind === 'touchpad' ? 'mouse' : 'audio.master', vertical: kind === 'slider' });
    if (kind === 'slider' || kind === 'dial') t.stateKey = 'audio.master.volume';
    if (kind === 'sensor') t.sensor = mk.sensor({ sensorIds: ['cpu.usage.total'], display: 'gauge', min: 0, max: 100 });
    if (kind === 'video') { const v = assets('video/')[0]; if (!v) return info('영상 타일', "먼저 '미디어' 화면에서 영상 파일을 가져와 주세요.", { icon: 'video' }); t.media = mk.media({ assetHash: v.hash }); }
    if (kind === 'timer') t.widget = { timerMode: 'pomodoro', durationSec: 300, workMin: 25, breakMin: 5, longBreakMin: 15, rounds: 4 };
    if (kind === 'note') t.widget = { text: '# 메모\n- [ ] 할 일', align: 'left' };
    if (kind === 'weather') t.widget = { weatherStyle: 'detail' };
    if (kind === 'calendar') t.widget = { firstDay: 0 };
    if (kind === 'slideshow') { const ims = assets('image/').slice(0, 12); if (!ims.length) return info('사진 슬라이드', "먼저 '미디어' 화면에서 사진을 가져와 주세요.", { icon: 'image' }); t.widget = { assetHashes: ims.map(x => x.hash), intervalSec: 8, fit: 'cover', transition: 'kenburns' }; }
    if (kind === 'image') { const im = assets('image/')[0]; if (im) t.style = mk.style({ imageHash: im.hash, imageMode: 'fill', showLabel: false }); }
    const act = kind === 'action' ? mk.action({ type: 'url.open', name: '새 동작', args: { url: 'https://www.google.com/' } }) : null;
    const pid = pg.pageId;
    if (at && !pg.tiles.some(o => at.r >= o.row && at.r < o.row + o.rowSpan && at.c >= o.col && at.c < o.col + o.colSpan)) {
      doc.mutate('타일 추가: ' + label, p => { const x = p.pages.find(q => q.pageId === pid); Object.assign(t, { row: at.r, col: at.c }); if (act) { p.actions.push(act); t.bindings.tap = { actionId: act.actionId }; } x.tiles.push(t); });
    } else {
      doc.mutate('타일 추가: ' + label, p => {
        let x = p.pages.find(q => q.pageId === pid); let cell = freeCell(x);
        if (!cell) { x = mk.page({ name: 'PAGE ' + (p.pages.length + 1), order: Math.max(...p.pages.map(q => q.order)) + 1, themeId: x.themeId }); p.pages.push(x); doc.pageId = x.pageId; cell = { r: 0, c: 0 }; }
        Object.assign(t, { row: cell.r, col: cell.c }); if (act) { p.actions.push(act); t.bindings.tap = { actionId: act.actionId }; } x.tiles.push(t);
      });
    }
    ed.sel = new Set([t.tileId]); ed.primary = t.tileId;
  }
  function deleteSel() {
    const pg = page(); if (!pg || !ed.sel.size) return;
    const ids = [...ed.sel], pid = pg.pageId;
    doc.mutate(`타일 ${ids.length}개 삭제`, p => { const x = p.pages.find(q => q.pageId === pid); x.tiles = x.tiles.filter(t => !ids.includes(t.tileId)); });
    ed.sel.clear(); ed.primary = null;
  }
  function copy() { const tiles = page()?.tiles.filter(t => ed.sel.has(t.tileId)); if (tiles?.length) { ed.clip = JSON.stringify(tiles); toast(`타일 ${tiles.length}개 복사됨`, 'info', 1600); } }
  function paste() {
    if (!ed.clip || !page()) return;
    const tiles = JSON.parse(ed.clip), pid = page().pageId, added = [];
    doc.mutate('붙여넣기', p => {
      const pg = p.pages.find(x => x.pageId === pid);
      for (const t of tiles) {
        const cell = freeCell(pg); if (!cell) break; // never overwrite or delete existing tiles automatically
        Object.assign(t, { tileId: newId('t'), row: cell.r, col: cell.c, rowSpan: 1, colSpan: 1 }); pg.tiles.push(t); added.push(t.tileId);
      }
    });
    if (added.length < tiles.length) info('붙여넣기', '빈 칸이 부족해 일부만 붙여넣었습니다. 격자를 키우거나 새 페이지를 만들어 주세요.', { icon: 'warn' });
    ed.sel = new Set(added); ed.primary = added[0] || null;
  }
  async function testSelected() {
    const t = sel(); const b = t?.bindings?.tap;
    if (!b) return info('실행 테스트', '탭 동작이 연결된 버튼을 선택해 주세요.', { icon: 'warn' });
    const a = P().actions.find(x => x.actionId === b.actionId); if (!a) return;
    if (!await ask('실행 테스트', `'${a.name || a.type}' (${a.type})을(를) 이 PC에서 실제로 실행합니다. 계속할까요?`, { danger: a.riskClass === 'high', ok: '실행', icon: 'test' })) return;
    await doc.save();
    const r = await T('action.test', { action: a }, 600000);
    if (r) info('실행 테스트 결과', `결과: ${r.status}\n${r.code ?? ''}\n${r.message ?? ''}`, { icon: r.status === 'SUCCESS' ? 'check' : 'warn', danger: r.status !== 'SUCCESS' });
  }

  // ───────── stage ─────────
  function metrics() {
    const pg = page(); const [rw, rh] = ed.ratio; const a = rw / rh;
    const aw = stage.clientWidth - 40, ah = stage.clientHeight - 34;
    let sw = Math.min(aw, ah * a), sh = sw / a; sw = Math.max(200, sw); sh = Math.max(120, sh);
    const k = sw / (rw / 2), gap = 10 * k;
    return { sw, sh, k, gap, cw: (sw - gap * (pg.grid.columns + 1)) / pg.grid.columns, ch: (sh - gap * (pg.grid.rows + 1)) / pg.grid.rows };
  }
  const posOf = (g, r, c, rs = 1, cs = 1) => ({ left: g.gap + c * (g.cw + g.gap), top: g.gap + r * (g.ch + g.gap), width: cs * g.cw + (cs - 1) * g.gap, height: rs * g.ch + (rs - 1) * g.gap });
  const place = (el, p) => { el.style.left = p.left + 'px'; el.style.top = p.top + 'px'; el.style.width = p.width + 'px'; el.style.height = p.height + 'px'; };
  const cellAt = (g, x, y) => { const pg = page(); return { r: Math.max(0, Math.min(pg.grid.rows - 1, Math.floor((y - g.gap / 2) / (g.ch + g.gap)))), c: Math.max(0, Math.min(pg.grid.columns - 1, Math.floor((x - g.gap / 2) / (g.cw + g.gap)))) }; };
  const overlaps = (t, r, c, rs, cs) => page().tiles.filter(o => o.tileId !== t.tileId && r < o.row + o.rowSpan && o.row < r + rs && c < o.col + o.colSpan && o.col < c + cs);

  function renderStage() {
    const pg = page(); if (!pg || !stage.clientWidth) return;
    if (ed.lastPage !== pg.pageId) { ed.seen.clear(); ed.lastPage = pg.pageId; }
    const g = geo = metrics();
    device.style.width = g.sw + 28 + 'px'; device.style.height = g.sh + 28 + 'px';
    const thFull = themeOf(pg), th = thFull.tokens;
    screen.innerHTML = '';
    applyTheme(screen, thFull); // same CSS the tablet uses: surfaces, shapes, glow/RGB, idle motion
    screen.style.background = pg.background?.color || th.background;
    screen.style.color = th.text;
    screen.classList.toggle('nogrid', !ed.grid);
    if (ed.fx) { // live animated background (same runtime as the tablet), reused across re-renders
      const key = pg.pageId + JSON.stringify(thFull.fx || {}) + thFull.themeId + g.sw;
      if (ed.fxKey !== key) { ed.fxCtl?.destroy(); ed.fxCtl = createFx(screen, thFull, { quality: 'balanced', maxFps: 40, assetUrl, isVideo: h => (S.assets.find(a => a.hash === h)?.mime || '').startsWith('video/') }); ed.fxKey = key; ed.fxCtl.start(); }
      else screen.prepend(ed.fxCtl.layer);
    } else if (ed.fxCtl) { ed.fxCtl.destroy(); ed.fxCtl = null; ed.fxKey = ''; }
    const bh = pg.background?.assetHash, ba = bh && S.assets.find(a => a.hash === bh);
    if (ba) screen.append(ba.mime.startsWith('video/') ? h('video', { class: 'bgimg', src: assetUrl(bh), muted: true, autoplay: true, loop: true, playsInline: true }) : h('img', { class: 'bgimg', src: assetUrl(bh), alt: '' }), h('div', { class: 'bgdim', style: { background: `rgba(0,0,0,${pg.background.dim ?? .35})` } }));
    const cells = h('div', { class: 'cells' });
    for (let r = 0; r < pg.grid.rows; r++) for (let c = 0; c < pg.grid.columns; c++) {
      const cell = h('div', { class: 'cell' }, h('span', { class: 'plus' }, ic('plus'))); place(cell, posOf(g, r, c));
      cell.dataset.r = r; cell.dataset.c = c; cells.append(cell);
    }
    const tiles = h('div', { class: 'tiles' });
    pg.tiles.forEach((t, i) => tiles.append(tileEl(t, th, g, i)));
    screen.append(cells, tiles);
    for (const t of pg.tiles) ed.seen.add(t.tileId);
    screen.onpointerdown = e => { if (e.target.closest('.etile')) return; marquee(e, g); };
  }

  function subOf(t) {
    switch (t.kind) {
      case 'action': { const b = t.bindings?.tap, a = b && P().actions.find(x => x.actionId === b.actionId); return a ? { s: a.type + (a.enabled ? '' : ' (비활성)') } : { s: '⚠ 동작 없음', bad: true }; }
      case 'sensor': return { s: (t.sensor?.sensorIds || []).join(', ') + ' · ' + (t.sensor?.display || '') };
      case 'slider': case 'dial': case 'joystick': case 'touchpad': return { s: t.control?.target || '' };
      case 'video': return { s: '영상 ' + (t.media?.mode || '') };
      case 'timer': return { s: { countdown: '카운트다운', stopwatch: '스톱워치', pomodoro: '포모도로' }[t.widget?.timerMode || 'countdown'] };
      case 'note': return { s: (t.widget?.text || '').split('\n')[0].replace(/^#\s*/, '').slice(0, 30) || '메모' };
      case 'slideshow': return { s: `사진 ${t.widget?.assetHashes?.length || 0}장 · ${t.widget?.intervalSec || 8}초`, bad: !(t.widget?.assetHashes?.length) };
      case 'weather': return { s: '날씨 (설정에서 위치 지정)' };
      default: return { s: t.kind };
    }
  }
  function tileEl(t, th, g, i) {
    const st = t.style || {};
    const accent = st.accent || th.accent, bg = st.background || th.surface;
    const selected = ed.sel.has(t.tileId);
    const el = h('div', { class: 'etile tdt' + (selected ? ' sel' : '') + (ed.seen.has(t.tileId) ? '' : ' new') + (st.labelPos === 'top' ? ' lp-top' : st.labelPos === 'bottom' ? ' lp-bottom' : ''), title: `${t.label} (${t.kind}) r${t.row} c${t.col} ${t.rowSpan}×${t.colSpan}`,
      style: { '--i': i, '--ta': accent, '--is': st.iconScale ?? 1, color: st.foreground || th.text, fontWeight: st.fontWeight || 700 } });
    if (st.background2) el.style.setProperty('--tbg', `linear-gradient(${st.gradientAngle ?? 135}deg, ${st.background || th.surface}, ${st.background2})`);
    else if (st.background) el.style.setProperty('--tbg', st.background);
    if (st.borderColor) { el.style.borderColor = st.borderColor; el.style.borderStyle = 'solid'; }
    if ((st.borderWidth ?? -1) >= 0) el.style.borderWidth = st.borderWidth * g.k + 'px';
    if ((st.radius ?? -1) >= 0) el.style.borderRadius = st.radius * g.k + 'px';
    if (st.idle) el.dataset.idle = st.idle;
    if (st.badge) el.append(h('span', { class: 'tbadge' }, st.badge));
    place(el, posOf(g, t.row, t.col, t.rowSpan, t.colSpan));
    if (st.imageHash && st.imageMode !== 'icon') el.append(h('img', { class: 'tbg', src: assetUrl(st.imageHash), alt: '', style: { objectFit: st.imageMode === 'fit' ? 'contain' : 'cover', opacity: st.imageOpacity ?? 1 } }));
    if (t.kind === 'video' && t.media?.assetHash) el.append(h('video', { class: 'tbg', src: assetUrl(t.media.assetHash), muted: true, autoplay: t.media.mode === 'tileLoop', loop: true, playsInline: true, style: { objectFit: 'cover' } }));
    const icoBox = h('span', { class: 'ti', style: { color: accent } });
    if (st.imageHash && st.imageMode === 'icon') icoBox.append(h('img', { src: assetUrl(st.imageHash), alt: '', style: { opacity: st.imageOpacity ?? 1 } }));
    else if (!(st.imageHash && st.imageMode !== 'icon')) icoBox.innerHTML = window.trayIcon(t.iconRef || ('builtin:' + (KIND_ICON[t.kind] || 'app')));
    if (icoBox.childNodes.length) el.append(icoBox);
    if (st.showLabel !== false && t.label) el.append(h('span', { class: 'tl2', style: { fontSize: `clamp(9px, ${13 * (st.fontScale || 1)}cqmin, 22px)` } }, t.label));
    const sub = subOf(t); el.append(h('span', { class: 'ts' + (sub.bad ? ' bad' : '') }, sub.s));
    const handle = h('span', { class: 'rh', title: '크기 조절' }); el.append(handle);
    el.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.stopPropagation();
      if (e.target === handle) return resize(e, t, el, g);
      if (e.ctrlKey) { ed.sel.has(t.tileId) ? ed.sel.delete(t.tileId) : ed.sel.add(t.tileId); }
      else if (!ed.sel.has(t.tileId)) ed.sel = new Set([t.tileId]);
      ed.primary = t.tileId;
      document.querySelectorAll('.etile').forEach(x => x.classList.toggle('sel', false));
      renderSelectionMarks();
      keepFocus(props, renderProps);
      drag(e, t, el, g);
    });
    el.dataset.id = t.tileId;
    return el;
  }
  function renderSelectionMarks() { screen.querySelectorAll('.etile').forEach(x => x.classList.toggle('sel', ed.sel.has(x.dataset.id))); }

  function ghostEl(g, t, r, c, rs, cs, kind) {
    let gh = screen.querySelector('.ghost'); if (!gh) { gh = h('div', { class: 'ghost' }); screen.append(gh); }
    gh.className = 'ghost ' + kind; place(gh, posOf(g, r, c, rs, cs)); return gh;
  }
  function drag(e, t, el, g) {
    const sx = e.clientX, sy = e.clientY, ox = parseFloat(el.style.left), oy = parseFloat(el.style.top);
    let moved = false, target = null;
    el.setPointerCapture(e.pointerId);
    const mv = ev => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true; el.classList.add('dragging');
      el.style.left = ox + dx + 'px'; el.style.top = oy + dy + 'px';
      const { r, c } = cellAt(g, ox + dx + g.cw / 2, oy + dy + g.ch / 2);
      const pg = page(), fits = r + t.rowSpan <= pg.grid.rows && c + t.colSpan <= pg.grid.columns;
      const hits = fits ? overlaps(t, r, c, t.rowSpan, t.colSpan) : [];
      ghostEl(g, t, r, c, t.rowSpan, t.colSpan, !fits ? 'no' : hits.length === 0 ? 'ok' : ed.swap && hits.length === 1 ? 'swap' : 'no');
      target = { r, c };
    };
    const up = () => {
      el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
      screen.querySelector('.ghost')?.remove(); el.classList.remove('dragging');
      if (!moved || !target || (target.r === t.row && target.c === t.col)) { place(el, posOf(g, t.row, t.col, t.rowSpan, t.colSpan)); return; }
      if (!moveTile(t.tileId, target.r, target.c)) place(el, posOf(g, t.row, t.col, t.rowSpan, t.colSpan));
    };
    el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  }
  /** Move with collision rules: free → move; one hit + swap on → swap; otherwise rejected (nothing is deleted or overwritten). */
  function moveTile(tileId, r, c) {
    const pg = page(), t = pg.tiles.find(x => x.tileId === tileId);
    if (r < 0 || c < 0 || r + t.rowSpan > pg.grid.rows || c + t.colSpan > pg.grid.columns) return false;
    const hits = overlaps(t, r, c, t.rowSpan, t.colSpan);
    if (hits.length > 1 || (hits.length === 1 && !ed.swap)) { toast(hits.length > 1 ? '여러 타일과 겹쳐 이동할 수 없습니다' : '자리가 차 있습니다 (자리 교체가 꺼져 있음)', 'err', 2200); return false; }
    const pid = pg.pageId;
    doc.mutate(hits.length === 1 ? '타일 자리 교체' : '타일 이동', p => {
      const x = p.pages.find(q => q.pageId === pid), a = x.tiles.find(q => q.tileId === tileId);
      if (hits.length === 1) { const o = x.tiles.find(q => q.tileId === hits[0].tileId); o.row = a.row; o.col = a.col; if (o.row + o.rowSpan > x.grid.rows || o.col + o.colSpan > x.grid.columns) { o.rowSpan = 1; o.colSpan = 1; } }
      a.row = r; a.col = c;
    });
    return true;
  }
  function resize(e, t, el, g) {
    const sx = e.clientX, sy = e.clientY, ow = parseFloat(el.style.width), oh = parseFloat(el.style.height);
    const pg = page(); let cs = t.colSpan, rs = t.rowSpan;
    el.classList.add('resizing'); el.setPointerCapture(e.pointerId);
    const mv = ev => {
      const w = Math.max(g.cw * .6, ow + ev.clientX - sx), hh = Math.max(g.ch * .6, oh + ev.clientY - sy);
      el.style.width = w + 'px'; el.style.height = hh + 'px';
      cs = Math.max(1, Math.min(pg.grid.columns - t.col, Math.round((w + g.gap) / (g.cw + g.gap))));
      rs = Math.max(1, Math.min(pg.grid.rows - t.row, Math.round((hh + g.gap) / (g.ch + g.gap))));
      ghostEl(g, t, t.row, t.col, rs, cs, overlaps(t, t.row, t.col, rs, cs).length ? 'no' : 'ok');
    };
    const up = () => {
      el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
      el.classList.remove('resizing'); screen.querySelector('.ghost')?.remove();
      if (overlaps(t, t.row, t.col, rs, cs).length) { toast('다른 타일과 겹쳐 크기를 바꿀 수 없습니다. 먼저 자리를 비워 주세요.', 'err'); place(el, posOf(g, t.row, t.col, t.rowSpan, t.colSpan)); return; }
      if (cs === t.colSpan && rs === t.rowSpan) { place(el, posOf(g, t.row, t.col, t.rowSpan, t.colSpan)); return; }
      const id = t.tileId, pid = pg.pageId;
      doc.mutate('타일 크기 변경', p => { const x = p.pages.find(q => q.pageId === pid).tiles.find(q => q.tileId === id); x.colSpan = cs; x.rowSpan = rs; });
    };
    el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  }
  function marquee(e, g) {
    const r0 = screen.getBoundingClientRect(), sx = e.clientX - r0.left, sy = e.clientY - r0.top;
    let box = null, moved = false;
    screen.setPointerCapture(e.pointerId);
    const mv = ev => {
      const x = ev.clientX - r0.left, y = ev.clientY - r0.top;
      if (!moved && Math.hypot(x - sx, y - sy) < 5) return;
      moved = true; if (!box) { box = h('div', { class: 'marquee' }); screen.append(box); }
      const L = Math.min(x, sx), T = Math.min(y, sy), W = Math.abs(x - sx), H = Math.abs(y - sy);
      Object.assign(box.style, { left: L + 'px', top: T + 'px', width: W + 'px', height: H + 'px' });
      const base = ev.ctrlKey ? new Set(ed.sel) : new Set();
      for (const t of page().tiles) { const p = posOf(g, t.row, t.col, t.rowSpan, t.colSpan); if (p.left < L + W && p.left + p.width > L && p.top < T + H && p.top + p.height > T) base.add(t.tileId); }
      ed.sel = base; renderSelectionMarks();
    };
    const up = ev => {
      screen.removeEventListener('pointermove', mv); screen.removeEventListener('pointerup', up);
      box?.remove();
      if (moved) { ed.primary = [...ed.sel][0] || null; keepFocus(props, renderProps); return; }
      const cell = ev.target.closest?.('.cell');
      ed.sel.clear(); ed.primary = null; renderSelectionMarks(); keepFocus(props, renderProps);
      if (cell) openAdd(cell, { r: +cell.dataset.r, c: +cell.dataset.c });
    };
    screen.addEventListener('pointermove', mv); screen.addEventListener('pointerup', up);
  }

  // ───────── properties ─────────
  const editTile = (what, f) => { const id = ed.primary, pid = page()?.pageId; if (!id || !pid) return; doc.mutate(what, p => f(p.pages.find(x => x.pageId === pid).tiles.find(x => x.tileId === id))); };
  const editAction = (actionId, what, f) => doc.mutate(what, p => { const a = p.actions.find(x => x.actionId === actionId); if (a) f(a); });
  const sec = (title, iconName, i, ...kids) => h('div', { class: 'psec', style: { '--i': i } }, h('h4', null, iconName ? ic(iconName) : null, title), ...kids);

  function renderProps() {
    props.innerHTML = '';
    if (!P()) return;
    const t = sel();
    if (!t) { pageProps(); return; }
    props.append(h('div', { class: 'eyebrow' }, KINDS.find(k => k[0] === t.kind)?.[1] || t.kind), h('h2', null, t.label || '(이름 없음)'),
      dim(`행 ${t.row + 1}, 열 ${t.col + 1} · ${t.colSpan}×${t.rowSpan} · id ${t.tileId}${ed.sel.size > 1 ? ` · ${ed.sel.size}개 선택됨` : ''}`));
    for (const i of doc.issues.filter(i => i.path.includes(t.tileId))) props.append(h('div', { class: 'warnline' }, ic('warn'), i.message));
    const st = t.style || (t.style = mk.style());
    const iconGrid = h('div', { class: 'iconpick' }, h('button', { class: !t.iconRef ? 'on' : '', title: '(없음)', onclick: () => editTile('아이콘', x => x.iconRef = null) }, ic('x')),
      ICONS.map(n => h('button', { class: t.iconRef === 'builtin:' + n ? 'on' : '', title: n, onclick: () => editTile('아이콘', x => x.iconRef = 'builtin:' + n) }, ic(n))));
    props.append(sec('기본', 'type', 0,
      field('라벨', text(t.label, v => editTile('라벨', x => x.label = v.slice(0, 80)))),
      field('접근성 설명', text(t.a11yLabel, v => editTile('접근성 라벨', x => x.a11yLabel = v || null))),
      field('아이콘', iconGrid, 'top'),
      field('상태 연동', select([[null, '(없음)'], ['audio.master.mute', '마스터 음소거'], ['audio.mic.mute', '마이크 음소거'], ['audio.master.volume', '마스터 볼륨 값'], ['media.position', '재생 위치']], t.stateKey ?? null, v => editTile('상태 연동', x => x.stateKey = v)))));
    if (t.kind === 'action') actionProps(t);
    if (t.kind === 'sensor') sensorProps(t);
    if (['slider', 'dial', 'joystick', 'touchpad'].includes(t.kind)) controlProps(t);
    if (t.kind === 'video') mediaProps(t);
    if (['timer', 'note', 'weather', 'calendar', 'slideshow'].includes(t.kind)) widgetProps(t);
    const images = [[null, '(없음)'], ...assets('image/').map(a => [a.hash, `${a.name} (${a.mime.slice(6)})`])];
    const multi = ed.sel.size > 1 ? ` · 선택 ${ed.sel.size}개에 적용` : '';
    props.append(sec('모양' + multi, 'palette', 3,
      field('액센트 색', color(st.accent, v => editStyle('액센트', x => x.style.accent = v))),
      field('배경 색', color(st.background, v => editStyle('배경', x => x.style.background = v))),
      field('배경 색 2', color(st.background2, v => editStyle('그라디언트', x => x.style.background2 = v))),
      st.background2 ? rangeF('그라디언트 각도', st.gradientAngle ?? 135, 0, 360, 5, v => editStyle('그라디언트 각도', x => x.style.gradientAngle = v), v => v + '°') : null,
      field('글자 색', color(st.foreground, v => editStyle('글자색', x => x.style.foreground = v))),
      field('이미지/GIF', select(images, st.imageHash ?? null, v => editStyle('이미지', x => x.style.imageHash = v))),
      field('이미지 방식', select([['icon', '아이콘 크기'], ['fill', '꽉 채우기'], ['fit', '맞추기']], st.imageMode, v => editStyle('이미지 방식', x => x.style.imageMode = v))),
      rangeF('이미지 투명도', st.imageOpacity ?? 1, .05, 1, .05, v => editStyle('투명도', x => x.style.imageOpacity = v), v => Math.round(v * 100) + '%'),
      field('라벨 표시', toggle('', st.showLabel !== false, v => editStyle('라벨 표시', x => x.style.showLabel = v))),
      field('터치 디바운스 ms', num(t.debounceMs, v => editStyle('디바운스', x => x.debounceMs = Math.round(clamp(v ?? 250, 0, 5000)))))));
    props.append(sec('고급 스타일' + multi, 'sliders', 4,
      rangeF('아이콘 크기', st.iconScale ?? 1, .3, 2, .05, v => editStyle('아이콘 크기', x => x.style.iconScale = v), v => Math.round(v * 100) + '%'),
      rangeF('글자 크기', st.fontScale ?? 1, .6, 2.5, .05, v => editStyle('글자 크기', x => x.style.fontScale = v), v => Math.round(v * 100) + '%'),
      rangeF('글자 굵기', st.fontWeight ?? 700, 300, 900, 100, v => editStyle('글자 굵기', x => x.style.fontWeight = v)),
      field('라벨 위치', select([['center', '가운데 (아이콘 아래)'], ['top', '위 (아이콘 위)'], ['bottom', '아래 끝']], st.labelPos || 'center', v => editStyle('라벨 위치', x => x.style.labelPos = v))),
      field('배지', text(st.badge, v => editStyle('배지', x => x.style.badge = v.trim().slice(0, 8) || null), { placeholder: '예: NEW, F13 (8자)' })),
      field('테두리 색', color(st.borderColor, v => editStyle('테두리 색', x => x.style.borderColor = v))),
      rangeF('테두리 두께', st.borderWidth ?? -1, -1, 12, .5, v => editStyle('테두리 두께', x => x.style.borderWidth = v), v => v < 0 ? '테마' : v + 'px'),
      rangeF('모서리', st.radius ?? -1, -1, 64, 1, v => editStyle('모서리', x => x.style.radius = v), v => v < 0 ? '테마' : v + 'px'),
      field('터치 효과', select([[null, '테마 기본'], ...['scale', 'ripple', 'burst', 'shockwave', 'glitch', 'web', 'spark', 'pixel'].map(v => [v, { scale: '눌림만', ripple: '물결', burst: '폭발', shockwave: '충격파', glitch: '글리치', web: '거미줄', spark: '스파크', pixel: '픽셀' }[v]])], st.press ?? null, v => editStyle('터치 효과', x => x.style.press = v))),
      field('대기 모션', select([[null, '테마 기본'], ...['none', 'float', 'breathe', 'shimmer', 'scan', 'pulse'].map(v => [v, { none: '없음', float: '둥실', breathe: '숨쉬기', shimmer: '반짝임', scan: '스캔', pulse: '맥동' }[v]])], st.idle ?? null, v => editStyle('대기 모션', x => x.style.idle = v))),
      field('효과 (구형)', select([['default', '테마 기본'], ['none', '없음'], ['glow', '글로우'], ['rgb', 'RGB'], ['pulse', '펄스']], st.animation || 'default', v => editStyle('애니메이션', x => x.style.animation = v))),
      h('div', { class: 'row', style: { marginTop: '6px' } }, btn('스타일 복사', copyStyle, { cls: 'xs', icon: 'palette' }), btn('붙여넣기', pasteStyle, { cls: 'xs', icon: 'sparkle' }), btn('스타일 초기화', () => editStyle('스타일 초기화', x => { const keep = { imageHash: x.style.imageHash, imageMode: x.style.imageMode, showLabel: x.style.showLabel }; x.style = { imageOpacity: 1, fontScale: 1, animation: 'default', ...keep }; }), { cls: 'xs danger' }))));
    if (t.kind === 'action' || t.stateKey) {
      const a = st.states?.ACTIVE || {};
      const es = (what, f) => editStyle(what, x => { x.style.states ||= {}; x.style.states.ACTIVE ||= {}; f(x.style.states.ACTIVE); if (!Object.values(x.style.states.ACTIVE).some(v => v != null && v !== '')) { delete x.style.states.ACTIVE; if (!Object.keys(x.style.states).length) x.style.states = null; } });
      props.append(sec('활성 상태 스타일', 'zap', 5,
        dim(t.stateKey ? `'상태 연동'(${t.stateKey})이 켜져 있을 때 적용됩니다. 예: 마이크 음소거 → 빨간색 + 다른 아이콘 + "음소거됨"` : "먼저 기본 섹션의 '상태 연동'을 선택하세요. 상태가 켜질 때 아래 모양으로 바뀝니다."),
        field('활성 액센트', color(a.accent, v => es('활성 액센트', o => o.accent = v))),
        field('활성 배경', color(a.background, v => es('활성 배경', o => o.background = v))),
        field('활성 라벨', text(a.label, v => es('활성 라벨', o => o.label = v.slice(0, 80) || null), { placeholder: '비우면 그대로' })),
        field('활성 아이콘', select([[null, '(그대로)'], ...ICONS.map(n => ['builtin:' + n, n])], a.iconRef ?? null, v => es('활성 아이콘', o => o.iconRef = v)))));
    }
  }

  // ───────── bulk editing / style clipboard / panels ─────────
  /** Style edits apply to every selected tile on the page (multi-select bulk edit). */
  function editStyle(what, f) {
    const pid = page()?.pageId; if (!pid) return;
    const ids = ed.sel.size > 1 && ed.sel.has(ed.primary) ? [...ed.sel] : [ed.primary];
    doc.mutate(ids.length > 1 ? `${what} (${ids.length}개)` : what, p => { for (const t of p.pages.find(x => x.pageId === pid).tiles.filter(x => ids.includes(x.tileId))) { t.style ||= mk.style(); f(t); } });
  }
  function rangeF(label, val, min, max, step, onDone, fmt = v => v) {
    const out = h('span', { class: 'mono small', style: { width: '52px', textAlign: 'right', color: 'var(--dim)' } }, fmt(val));
    const r = h('input', { type: 'range', min, max, step, style: { flex: 1, accentColor: 'var(--accent)' } }); r.value = val;
    r.addEventListener('input', () => out.textContent = fmt(+r.value));
    r.addEventListener('change', () => onDone(+r.value));
    return field(label, h('div', { class: 'row', style: { flexWrap: 'nowrap' } }, r, out));
  }
  function copyStyle() { const t = sel(); if (!t) return toast('스타일을 복사할 타일을 선택하세요', 'info', 1800); ed.styleClip = structuredClone(t.style || {}); toast('스타일 복사됨 — 다른 타일들을 선택하고 붙여넣기', 'info', 2000); }
  function pasteStyle() {
    if (!ed.styleClip) return toast('먼저 스타일을 복사하세요 (Ctrl+Shift+C)', 'info', 1800);
    const pid = page()?.pageId, ids = [...ed.sel]; if (!ids.length) return;
    doc.mutate(`스타일 붙여넣기 (${ids.length}개)`, p => { for (const t of p.pages.find(x => x.pageId === pid).tiles.filter(x => ids.includes(x.tileId))) t.style = structuredClone(ed.styleClip); });
  }
  function tileList(anchor) {
    const pg = page(); if (!pg) return;
    const q = h('input', { class: 'inp', placeholder: '타일 검색 (라벨·종류·동작)' });
    const list = h('div', { class: 'list', style: { maxHeight: '360px', overflow: 'auto', marginTop: '6px' } });
    const fill = () => {
      list.innerHTML = ''; const s = q.value.trim().toLowerCase();
      for (const t of [...pg.tiles].sort((a, b) => a.row - b.row || a.col - b.col)) {
        const sub = subOf(t).s; if (s && !`${t.label} ${t.kind} ${sub}`.toLowerCase().includes(s)) continue;
        list.append(h('div', { class: 'li' + (ed.sel.has(t.tileId) ? ' on' : ''), onclick: e => { if (e.ctrlKey) ed.sel.add(t.tileId); else ed.sel = new Set([t.tileId]); ed.primary = t.tileId; renderSelectionMarks(); keepFocus(props, renderProps); fill(); } },
          h('span', { class: 'ic' }, ic((t.iconRef || '').replace('builtin:', '') || KIND_ICON[t.kind] || 'app')), h('span', { class: 'tx' }, h('strong', null, t.label || '(이름 없음)'), h('small', null, `${KINDS.find(k => k[0] === t.kind)?.[1] || t.kind} · ${t.row + 1}행 ${t.col + 1}열 · ${sub}`))));
      }
      if (!list.children.length) list.append(dim('일치하는 타일이 없습니다'));
    };
    q.addEventListener('input', fill); fill();
    popover(anchor, h('div', { style: { width: '360px', padding: '6px' } }, q, list)); setTimeout(() => q.focus(), 30);
  }
  function historyPanel(anchor) {
    const labels = [...doc.undoLabels].reverse();
    const close = popover(anchor, h('div', { style: { width: '320px', padding: '6px', maxHeight: '420px', overflow: 'auto' } },
      h('div', { class: 'dim small', style: { padding: '4px 6px 8px' } }, labels.length ? '항목을 누르면 그 편집 이전 상태로 돌아갑니다 (다시 실행 가능)' : '편집 기록이 없습니다'),
      labels.map((l, i) => h('div', { class: 'li', onclick: () => { close(); doc.undoSteps(i + 1); } }, h('span', { class: 'ic' }, ic('undo')), h('span', { class: 'tx' }, h('strong', null, l || '편집'), h('small', null, i === 0 ? '가장 최근' : `${i + 1}단계 전`))))));
  }
  function phonePreview() {
    const pg = page(); if (!pg) return;
    const th = themeOf(pg), wrap = h('div', { class: 'phone-prev' }), scr = h('div', { class: 'phone-scr' }); applyTheme(scr, th);
    scr.style.background = pg.background?.color || th.tokens.background;
    const g = h('div', { class: 'phone-grid' });
    const WIDE = new Set(['sensor', 'nowPlaying', 'visualizer', 'video', 'touchpad', 'joystick', 'clock']);
    for (const t of [...pg.tiles].sort((a, b) => a.row - b.row || a.col - b.col)) {
      const wide = WIDE.has(t.kind) || t.colSpan > 1, rs = t.kind === 'slider' && !t.control?.vertical ? 1 : Math.min(2, Math.max(t.rowSpan, t.kind === 'slider' || t.kind === 'touchpad' ? 2 : 1));
      const st = t.style || {};
      const el = h('div', { class: 'tdt', style: { gridColumn: `span ${wide ? 3 : 1}`, gridRow: `span ${rs}`, '--ta': st.accent || th.tokens.accent, color: st.foreground || th.tokens.text } },
        h('span', { class: 'tdi' }, ic((t.iconRef || '').replace('builtin:', '') || KIND_ICON[t.kind] || 'app')), st.showLabel !== false && t.label ? h('span', { class: 'tdl' }, t.label) : null);
      if (st.background) el.style.setProperty('--tbg', st.background);
      g.append(el);
    }
    scr.append(g); wrap.append(h('div', { class: 'phone-frame' }, scr));
    modal({ title: `폰 미리보기 — ${pg.name}`, icon: 'tablet', body: h('div', null, dim('폰 전용 앱(세로)은 타일을 읽는 순서대로 3열로 재배치하고, 넓은 타일은 한 줄 전체를 씁니다. 스크롤로 아래 타일을 봅니다.'), wrap), buttons: [{ label: '닫기', value: true, cls: 'primary' }], wide: true });
  }

  function actionProps(t) {
    const s = sec('동작 · 탭 / 길게 누르기 / 두 번 탭', 'zap', 1);
    for (const [gname, label] of [['tap', '탭'], ['longPress', '길게 누르기'], ['doubleTap', '두 번 탭']]) {
      const cur = t.bindings?.[gname]?.actionId ?? null;
      const items = [[null, '(없음)'], ...P().actions.map(a => [a.actionId, `${a.name || a.actionId} · ${a.type}${a.enabled ? '' : ' (비활성)'}`]), ['__new__', '＋ 새 동작 만들기']];
      s.append(field(label, select(items, cur, v => {
        if (v === '__new__') {
          const na = mk.action({ type: 'url.open', name: `${t.label} ${label}`, args: { url: 'https://' } }), tid = t.tileId;
          doc.mutate('동작 생성', p => { p.actions.push(na); p.pages.flatMap(x => x.tiles).find(x => x.tileId === tid).bindings[gname] = { actionId: na.actionId }; });
        } else editTile('동작 연결', x => { if (v == null) delete x.bindings[gname]; else x.bindings[gname] = { actionId: v }; });
      })));
    }
    props.append(s);
    for (const [gname, title] of [['tap', '탭 동작'], ['longPress', '길게 누르기 동작'], ['doubleTap', '두 번 탭 동작']]) {
      const a = P().actions.find(x => x.actionId === t.bindings?.[gname]?.actionId);
      if (a) props.append(sec(title, 'settings', 2, actionEditor(a)));
    }
  }

  /** Action editor: typed fields for common types + raw JSON args for everything (schema-validated on apply). */
  function actionEditor(a) {
    const id = a.actionId, infoT = S.catalog.actions.find(x => x.type === a.type);
    const box = h('div', { class: 'actbox' });
    const sArg = k => a.args?.[k] == null ? '' : String(a.args[k]);
    const setArg = (k, v) => editAction(id, '인수 ' + k, x => { x.args ||= {}; if (v == null) delete x.args[k]; else x.args[k] = v; });
    const pathF = (k, folder) => {
      const tb = text(sArg(k), v => setArg(k, v));
      return h('div', { class: 'row', style: { flexWrap: 'nowrap' } }, tb, btn('', async () => { const r = await host('dialog.open', folder ? { folder: true } : {}); if (r?.length) setArg(k, r[0]); }, { cls: 'sm icon', icon: 'folder', tip: '찾아보기' }));
    };
    const lines = (k) => text(((a.args?.[k]) || []).join('\n'), v => setArg(k, v.split('\n').map(s => s.replace(/\r$/, '')).filter(s => s.length)), { multi: true });
    box.append(field('동작 이름', text(a.name, v => editAction(id, '동작 이름', x => x.name = v))));
    const cats = S.catalog.actions.map(c => [c.type, `[${c.category}] ${c.nameKo} — ${c.type}`]);
    box.append(field('종류', select(cats, a.type, v => editAction(id, '동작 종류', x => { x.type = v; const ci = S.catalog.actions.find(c => c.type === v); x.riskClass = ci.risk; x.confirm = ci.risk === 'high'; x.args = {}; }))));
    if (infoT) box.append(h('div', { class: 'row small dim', style: { margin: '-2px 0 10px' } }, h('span', { class: 'risk ' + infoT.risk }, '위험도 ' + infoT.risk), infoT.idempotent ? '재시도 안전' : '재실행 주의', infoT.argsHint ? '· 인수: ' + infoT.argsHint : ''));
    switch (a.type) {
      case 'app.launch': box.append(field('실행 파일', pathF('path')), field('인수 (줄 단위)', lines('args'), 'top'), field('작업 폴더', pathF('workingDir', true))); break;
      case 'url.open': box.append(field('URL', text(sArg('url'), v => setArg('url', v))), dim('http/https 및 허용된 앱 URI(ms-settings:, spotify: 등)만 열립니다.')); break;
      case 'file.open': box.append(field('파일', pathF('path'))); break;
      case 'folder.open': box.append(field('폴더', pathF('path', true))); break;
      case 'keyboard.hotkey': case 'discord.mute': case 'discord.deafen':
        box.append(field('키 조합', text((a.args?.keys || []).join('+'), v => setArg('keys', v.split('+').map(s => s.trim().toUpperCase()).filter(Boolean)))), dim('예: CTRL+SHIFT+ESC, WIN+G, ALT+TAB, F13. 누른 순서대로 누르고 역순으로 뗍니다.')); break;
      case 'keyboard.text': box.append(field('입력할 텍스트', text(sArg('text'), v => setArg('text', v), { multi: true }), 'top'), dim('본문은 로그에 기록되지 않습니다.')); break;
      case 'script.run':
        box.append(field('실행 파일', pathF('exe')), field('argv (줄 단위)', lines('argv'), 'top'), field('작업 폴더', pathF('workingDir', true)),
          field('제한 시간(초)', num(a.args?.timeoutSec ?? 300, v => setArg('timeoutSec', v ?? 300))), dim('셸 문자열이 아니라 실행 파일 + 인수 목록으로 실행됩니다. 종료 코드 0만 성공으로 표시합니다.')); break;
      case 'media.open':
        box.append(field('파일 또는 URL', pathF('path')), field('플레이어', select([['default', '기본 프로그램'], ['vlc', 'VLC (전체화면/속도/모니터 지원)']], sArg('player') || 'default', v => setArg('player', v))),
          field('전체화면 (VLC)', toggle('', a.args?.fullscreen === true, v => setArg('fullscreen', v))), field('모니터 번호 (VLC)', text(sArg('monitor'), v => setArg('monitor', v || null)))); break;
      case 'obs.scene': box.append(field('OBS 장면 이름', text(sArg('scene'), v => setArg('scene', v)))); break;
      case 'audio.app.set': case 'audio.app.mute':
        box.append(field('프로세스 이름', text(sArg('process'), v => setArg('process', v)))); if (a.type === 'audio.app.set') box.append(field('볼륨 %', num(a.args?.value, v => setArg('value', v)))); break;
      case 'audio.master.set': box.append(field('볼륨 %', num(a.args?.value, v => setArg('value', v)))); break;
      case 'audio.master.step': box.append(field('증감 %', num(a.args?.delta, v => setArg('delta', v)))); break;
      case 'display.brightness': box.append(field('모니터', text(sArg('monitor') || 'all', v => setArg('monitor', v))), field('값 % (또는 비움)', num(a.args?.value, v => setArg('value', v))), field('증감', num(a.args?.delta, v => setArg('delta', v)))); break;
      case 'deck.page': box.append(field('이동할 페이지', select([['home', '홈'], ['prev', '이전 페이지'], ['next', '다음 페이지'], ...doc.pagesSorted().map(x => [x.pageId, x.name])], sArg('pageId') || 'home', v => setArg('pageId', v)))); break;
      case 'macro.run': case 'macro.cancel': box.append(field('매크로', select(P().macros.map(m => [m.macroId, m.name]), sArg('macroId'), v => setArg('macroId', v)))); break;
      case 'pc.shutdown': case 'pc.restart': box.append(field('카운트다운(초)', num(a.args?.countdownSec ?? 10, v => editAction(id, '카운트다운', x => { const s = clamp(v ?? 10, 5, 3600); x.args.countdownSec = s; x.countdownSec = Math.round(s); })))); break;
      case 'pc.schedule': box.append(field('시각 HH:mm', text(sArg('at'), v => setArg('at', v))), field('종류', select([['shutdown', '종료'], ['restart', '재부팅']], sArg('kind') || 'shutdown', v => setArg('kind', v)))); break;
    }
    const json = text(JSON.stringify(a.args || {}, null, 2), v => {
      try { const o = JSON.parse(v); if (!o || typeof o !== 'object' || Array.isArray(o)) throw 0; editAction(id, '인수 JSON', x => x.args = o); }
      catch { json.classList.add('bad'); toast('올바른 JSON 객체가 아닙니다.', 'err'); }
    }, { multi: true });
    box.append(h('details', { class: 'adv' }, h('summary', null, '고급: 인수 JSON'), json));
    box.append(h('div', { class: 'row', style: { marginTop: '10px', gap: '18px' } }, toggle('활성', a.enabled, v => editAction(id, '활성', x => x.enabled = v)), toggle('실행 전 확인', a.confirm, v => editAction(id, '확인', x => x.confirm = v))));
    return box;
  }

  function sensorProps(t) {
    const s = t.sensor || (t.sensor = mk.sensor());
    const opts = S.sensors.map(x => [x.id, `${x.id} — ${x.name} [${x.unit}] ${x.status === 'OK' ? '' : x.status}`]);
    props.append(sec('센서', 'chip', 1,
      opts.length ? null : dim('센서 카탈로그를 불러오지 못했습니다.'),
      field('센서 1', select(opts, s.sensorIds[0] ?? '', v => editTile('센서', x => { x.sensor.sensorIds = [v, ...x.sensor.sensorIds.slice(1)]; }))),
      field('센서 2 (선택)', select([['', '(없음)'], ...opts], s.sensorIds[1] ?? '', v => editTile('센서 2', x => { const l = x.sensor.sensorIds.slice(0, 1); if (v) l.push(v); x.sensor.sensorIds = l; }))),
      field('표시 방식', select([['number', '숫자'], ['line', '선 그래프'], ['area', '영역 그래프'], ['gauge', '원형 게이지'], ['semigauge', '반원 게이지'], ['bar', '가로 막대'], ['vbar', '세로 막대'], ['netdual', 'RX/TX 이중'], ['fps', 'FPS + 1% LOW'], ['topProcesses', 'Top 프로세스']], s.display, v => editTile('표시 방식', x => x.sensor.display = v))),
      field('최소', num(s.min, v => editTile('최소', x => x.sensor.min = v))),
      field('최대', num(s.max, v => editTile('최대', x => x.sensor.max = v))),
      field('경고 임계', num(s.warn, v => editTile('경고', x => x.sensor.warn = v))),
      field('소수 자릿수', num(s.decimals, v => editTile('소수', x => x.sensor.decimals = Math.round(clamp(v ?? 0, 0, 4))))),
      field('그래프 구간(초)', num(s.windowSec, v => editTile('구간', x => x.sensor.windowSec = Math.round(clamp(v ?? 60, 10, 900))))),
      field('단위 덮어쓰기', text(s.unit, v => editTile('단위', x => x.sensor.unit = v || null)))));
  }

  function controlProps(t) {
    const c = t.control || (t.control = mk.control());
    const targets = t.kind === 'joystick' ? [['arrows', '방향키 (누르고 있음)'], ['mouse', '마우스 이동']] : t.kind === 'touchpad' ? [['mouse', '마우스 (이동/탭/2손가락 스크롤)']]
      : [['audio.master', '마스터 볼륨'], ['audio.app', '앱별 볼륨'], ['display.brightness', '모니터 밝기'], ['media.seek', '재생 위치']];
    const s = sec('컨트롤', 'sliders', 1, field('대상', select(targets, c.target, v => editTile('대상', x => x.control.target = v))));
    if (c.target === 'audio.app' || c.target === 'display.brightness') s.append(field(c.target === 'audio.app' ? '프로세스 이름' : '모니터 번호/all', text(c.targetArg, v => editTile('대상 인수', x => x.control.targetArg = v))));
    if (t.kind === 'slider' || t.kind === 'dial') {
      s.append(field('최소', num(c.min, v => editTile('최소', x => x.control.min = v ?? 0))), field('최대', num(c.max, v => editTile('최대', x => x.control.max = v ?? 100))), field('단계', num(c.step, v => editTile('단계', x => x.control.step = Math.max(0, v ?? 1)))));
      if (t.kind === 'slider') s.append(field('세로 방향', toggle('', c.vertical, v => editTile('방향', x => x.control.vertical = v))));
    } else {
      s.append(field('감도', num(c.sensitivity, v => editTile('감도', x => x.control.sensitivity = clamp(v ?? 1, .1, 10)))));
      if (t.kind === 'joystick') s.append(field('데드존 (0~0.9)', num(c.deadZone, v => editTile('데드존', x => x.control.deadZone = clamp(v ?? .15, 0, .9)))));
    }
    props.append(s);
  }

  /** Widget tiles run on the tablet and keep working while the PC is offline. */
  function widgetProps(t) {
    const w = t.widget || (t.widget = {});
    const ew = (what, f) => editTile(what, x => { x.widget ||= {}; f(x.widget); });
    const s = sec('위젯', KIND_ICON[t.kind], 1);
    if (t.kind === 'timer') {
      s.append(field('방식', select([['pomodoro', '포모도로 (집중/휴식 자동 반복)'], ['countdown', '카운트다운'], ['stopwatch', '스톱워치']], w.timerMode || 'countdown', v => ew('타이머 방식', x => x.timerMode = v))));
      if ((w.timerMode || 'countdown') === 'countdown') s.append(field('시간(초)', num(w.durationSec ?? 300, v => ew('타이머 시간', x => x.durationSec = Math.round(clamp(v ?? 300, 1, 86400))))));
      if (w.timerMode === 'pomodoro') s.append(
        field('집중(분)', num(w.workMin ?? 25, v => ew('집중', x => x.workMin = Math.round(clamp(v ?? 25, 1, 240))))),
        field('휴식(분)', num(w.breakMin ?? 5, v => ew('휴식', x => x.breakMin = Math.round(clamp(v ?? 5, 1, 120))))),
        field('긴 휴식(분)', num(w.longBreakMin ?? 15, v => ew('긴 휴식', x => x.longBreakMin = Math.round(clamp(v ?? 15, 1, 180))))),
        field('라운드', num(w.rounds ?? 4, v => ew('라운드', x => x.rounds = Math.round(clamp(v ?? 4, 1, 12))))));
      if (w.timerMode !== 'stopwatch') s.append(field('끝나면 PC 동작', select([[null, '(없음 — 태블릿 진동·알림만)'], ...P().actions.map(a => [a.actionId, `${a.name || a.actionId} · ${a.type}`])], w.onFinishActionId ?? null, v => ew('종료 동작', x => x.onFinishActionId = v))),
        dim('PC가 연결되어 있을 때만 실행됩니다. 태블릿 타이머는 PC가 꺼져 있어도 동작합니다.'));
    }
    if (t.kind === 'note') s.append(field('내용', text(w.text ?? '', v => ew('메모', x => x.text = v.slice(0, 4000)), { multi: true }), 'top'),
      dim('# 제목 · - 목록 · - [ ] 체크 · - [x] 완료 · **굵게** (최대 4000자)'),
      field('정렬', select([['left', '왼쪽'], ['center', '가운데']], w.align || 'left', v => ew('정렬', x => x.align = v))));
    if (t.kind === 'weather') s.append(field('표시', select([['detail', '자세히'], ['compact', '간단히']], w.weatherStyle || 'detail', v => ew('날씨 표시', x => x.weatherStyle = v))),
      dim('위치와 켜기/끄기는 설정 › 날씨에서 지정합니다 (Open‑Meteo, 무료·키 불필요, 켠 경우에만 PC가 인터넷에 요청).'),
      btn('날씨 설정 열기', () => window.studioNavigate('settings'), { cls: 'sm', icon: 'settings' }));
    if (t.kind === 'calendar') s.append(field('주 시작', select([[0, '일요일'], [1, '월요일']], w.firstDay ?? 0, v => ew('주 시작', x => x.firstDay = v))));
    if (t.kind === 'slideshow') {
      const sel = new Set(w.assetHashes || []);
      const grid = h('div', { class: 'photos', style: { gridTemplateColumns: 'repeat(4, 1fr)', marginBottom: '10px' } });
      for (const im of assets('image/')) grid.append(h('div', { class: 'photo' + (sel.has(im.hash) ? ' on' : ''), onclick: () => ew('사진 선택', x => { const l = x.assetHashes ||= []; const i = l.indexOf(im.hash); i >= 0 ? l.splice(i, 1) : l.push(im.hash); }) },
        h('img', { src: assetUrl(im.hash), alt: '', loading: 'lazy' }), h('span', { class: 'check' + (sel.has(im.hash) ? ' on' : '') })));
      s.append(dim(`선택 ${sel.size}장 (사진을 눌러 넣고 빼기)`), grid,
        field('간격(초)', num(w.intervalSec ?? 8, v => ew('간격', x => x.intervalSec = Math.round(clamp(v ?? 8, 2, 3600))))),
        field('전환', select([['kenburns', '켄 번스 (천천히 확대)'], ['fade', '페이드'], ['slide', '슬라이드']], w.transition || 'kenburns', v => ew('전환', x => x.transition = v))),
        field('맞춤', select([['cover', '꽉 채우기'], ['contain', '전체 보이기']], w.fit || 'cover', v => ew('맞춤', x => x.fit = v))));
    }
    props.append(s);
  }

  function mediaProps(t) {
    const m = t.media || (t.media = mk.media());
    props.append(sec('태블릿 영상 재생', 'video', 1,
      field('영상 파일', select(assets('video/').map(a => [a.hash, a.name]), m.assetHash ?? null, v => editTile('영상', x => x.media.assetHash = v))),
      field('포스터 이미지', select([[null, '(없음)'], ...assets('image/').map(a => [a.hash, a.name])], m.posterHash ?? null, v => editTile('포스터', x => x.media.posterHash = v))),
      field('재생 방식', select([['tileLoop', '타일에서 반복 재생'], ['tapPlay', '터치 시 한 번 재생'], ['player', '터치 시 전체화면 플레이어']], m.mode, v => editTile('재생 방식', x => x.media.mode = v))),
      field('음소거', toggle('', m.muted, v => editTile('음소거', x => x.media.muted = v))),
      field('반복', toggle('', m.loop, v => editTile('반복', x => x.media.loop = v))),
      dim('영상은 PC에서 태블릿으로 해시 검증 후 전송되어 오프라인에서도 재생됩니다. H.264/AAC MP4 권장.')));
  }

  function pageProps() {
    const pg = page(); if (!pg) return;
    const id = pg.pageId, p = P();
    const editPage = (w, f) => doc.mutate(w, pp => f(pp.pages.find(x => x.pageId === id)));
    const themes = [...S.catalog.themes, ...(p.themes || []).filter(t => !isBuiltinTheme(t.themeId))].map(t => [t.themeId, t.name]);
    const range = n => Array.from({ length: n }, (_, i) => [i + 1, String(i + 1)]);
    const bg = pg.background || {};
    props.append(h('div', { class: 'eyebrow' }, 'PAGE'), h('h2', null, pg.name), dim('타일을 클릭하면 타일 속성이 표시됩니다.'),
      sec('페이지', 'grid', 0,
        field('이름', text(pg.name, v => editPage('페이지 이름', x => x.name = v))),
        field('열 (가로)', select(range(12), pg.grid.columns, v => changeGrid(v, pg.grid.rows))),
        field('행 (세로)', select(range(12), pg.grid.rows, v => changeGrid(pg.grid.columns, v))),
        field('테마', select(themes, pg.themeId, v => editPage('페이지 테마', x => x.themeId = v)))),
      sec('배경', 'image', 1,
        field('배경 색', color(bg.color, v => editPage('배경 색', x => { x.background ||= { kind: 'color', dim: .35 }; x.background.color = v; if (!x.background.assetHash) x.background.kind = 'color'; }))),
        field('이미지/GIF/영상', select([[null, '(없음)'], ...S.assets.filter(a => a.mime.startsWith('image/') || a.mime.startsWith('video/')).map(a => [a.hash, a.name])], bg.assetHash ?? null, v => editPage('배경 자산', x => {
          x.background ||= { kind: 'color', dim: .35 }; x.background.assetHash = v;
          const mime = S.assets.find(a => a.hash === v)?.mime || '';
          x.background.kind = v == null ? 'color' : mime.startsWith('video/') ? 'video' : mime === 'image/gif' ? 'gif' : 'image';
        }))),
        field('어둡게 (0~0.9)', num(bg.dim ?? .35, v => editPage('배경 어둡게', x => { x.background ||= { kind: 'color', dim: .35 }; x.background.dim = clamp(v ?? .35, 0, .9); })))),
      sec('프로필 공통', 'settings', 2,
        field('프로필 이름', text(p.name, v => doc.mutate('프로필 이름', q => q.name = v))),
        field('페이지 순환', toggle('마지막 → 첫 페이지', p.loopPages, v => doc.mutate('순환', q => q.loopPages = v))),
        field('길게 누르기 ms', num(p.settings.longPressMs, v => doc.mutate('길게 누르기', q => q.settings.longPressMs = Math.round(clamp(v ?? 500, 250, 2000))))),
        field('두 번 탭 ms', num(p.settings.doubleTapMs, v => doc.mutate('두 번 탭', q => q.settings.doubleTapMs = Math.round(clamp(v ?? 280, 150, 600))))),
        field('애니메이션', select([['none', '없음'], ['light', '가벼움'], ['standard', '표준'], ['advanced', '고급']], p.settings.animationLevel, v => doc.mutate('애니메이션', q => q.settings.animationLevel = v))),
        field('상태 표시줄', toggle('', p.settings.showStatusBar, v => doc.mutate('상태 표시줄', q => q.settings.showStatusBar = v))),
        field('RTT 표시', toggle('', p.settings.showRtt, v => doc.mutate('RTT 표시', q => q.settings.showRtt = v))),
        field('햅틱', toggle('', p.settings.haptics, v => doc.mutate('햅틱', q => q.settings.haptics = v)))));
    if (doc.issues.length) props.append(h('div', { class: 'psec issues' }, h('h4', null, ic('warn'), `검증 결과 (${doc.issues.length})`),
      doc.issues.slice(0, 40).map(i => h('div', { class: i.severity === 'error' ? 'warnline' : 'dim tiny', style: { marginBottom: '4px' } }, i.severity === 'error' ? ic('warn') : null, `${i.path}: ${i.message}`))));
  }

  async function changeGrid(cols, rows) {
    const pg = page();
    const outside = pg.tiles.filter(t => t.row + t.rowSpan > rows || t.col + t.colSpan > cols);
    if (outside.length && !await ask('격자 변경', `격자를 줄이면 타일 ${outside.length}개가 범위를 벗어납니다.\n벗어나는 타일을 빈 칸으로 옮기고, 자리가 없으면 새 페이지로 이동합니다 (삭제하지 않음). 계속할까요?`, { ok: '계속' })) { renderProps(); return; }
    const id = pg.pageId;
    doc.mutate('격자 변경', p => {
      const x = p.pages.find(q => q.pageId === id); x.grid = { columns: cols, rows };
      const moved = x.tiles.filter(t => t.row + t.rowSpan > rows || t.col + t.colSpan > cols);
      x.tiles = x.tiles.filter(t => !moved.includes(t));
      let overflow = null;
      for (const t of moved) {
        const cell = freeCell(x);
        if (cell) { Object.assign(t, { row: cell.r, col: cell.c, rowSpan: 1, colSpan: 1 }); x.tiles.push(t); continue; }
        if (!overflow) { overflow = mk.page({ name: x.name + ' (넘침)', order: x.order + 1, grid: { columns: cols, rows }, themeId: x.themeId }); for (const q of p.pages) if (q.order > x.order) q.order++; p.pages.push(overflow); }
        const c2 = freeCell(overflow) || { r: 0, c: 0 }; Object.assign(t, { row: c2.r, col: c2.c, rowSpan: 1, colSpan: 1 }); overflow.tiles.push(t);
      }
    });
  }

  renderPages(); renderStage(); renderProps();
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
