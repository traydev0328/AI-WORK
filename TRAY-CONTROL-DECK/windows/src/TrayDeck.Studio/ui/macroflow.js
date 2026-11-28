// Macro flow editor: steps as connected nodes, condition branches side by side, loops/groups as containers.
// Drag a node onto any drop slot (also into other branches), ＋ between nodes inserts, live run highlight via macro.state.
// Every edit is doc.mutate (undo/redo/autosave). Steps are addressed by their stable stepId, never by index paths.
import { S, doc, E, T, h, ic, btn, field, text, num, select, toggle, dim, toast, ask, info, popover, keepFocus, mk, newId, addTile } from './core.js';

const KINDS = [['action', '액션 실행', 'zap', '#5b8cff'], ['delay', '지연', 'clock', '#7a8bb0'], ['condition', '조건 분기', 'code', '#b26bff'], ['loop', '반복', 'refresh', '#3fd6e0'],
  ['waitProcess', '프로세스 대기', 'activity', '#f5b23c'], ['waitMedia', '미디어 대기', 'music', '#f5b23c'], ['page', '페이지 전환', 'grid', '#37d58a'], ['log', '로그 기록', 'list', '#7a8bb0'],
  ['confirm', '사용자 확인', 'bell', '#ff8a5b'], ['group', '그룹', 'layers', '#3fd6e0'], ['macro', '다른 매크로', 'star', '#b26bff'], ['stop', '중단', 'x', '#ff5a64']];
const K = Object.fromEntries(KINDS.map(k => [k[0], k]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const parseVal = v => { const s = String(v).trim(); if (s === '') return null; const d = Number(s); if (Number.isFinite(d)) return d; if (s === 'true' || s === 'false') return s === 'true'; return s.replace(/^"|"$/g, ''); };
const countSteps = l => (l || []).reduce((n, s) => n + 1 + countSteps(s.then) + countSteps(s.else) + countSteps(s.body), 0);

/** Finds a step anywhere in the tree: returns { list, index, step } (list = the array that contains it). */
function locate(list, id) {
  for (let i = 0; i < (list || []).length; i++) {
    const s = list[i]; if (s.stepId === id) return { list, index: i, step: s };
    for (const k of ['then', 'else', 'body']) { const r = locate(s[k], id); if (r) return r; }
  }
  return null;
}
function contains(step, id) { return ['then', 'else', 'body'].some(k => (step[k] || []).some(c => c.stepId === id || contains(c, id))); }

export async function MacroFlow(root, scope) {
  let macroId = doc.P.macros[0]?.macroId || null, selId = null, run = null, zoom = 1;
  const seen = new Set(); // nodes already shown → only new nodes play the entrance animation
  const listEl = h('div', { class: 'list' }), canvas = h('div', { class: 'mf-canvas' }), inspector = h('div', { class: 'mf-insp' }), runbar = h('div');
  scope.on('macro.state', b => { run = b.macroId === macroId ? b : run; drawRun(); if (b.macroId === macroId) markRunning(); });
  root.classList.add('split');
  root.append(h('div', { class: 'mf' },
    h('aside', { class: 'mf-list' }, h('div', { class: 'eyebrow' }, 'MACROS'), h('h2', { style: { margin: '4px 0 10px' } }, '매크로'),
      btn('새 매크로', () => { const id = newId('m'); doc.mutate('매크로 추가', p => p.macros.push(mk.macro({ macroId: id, name: '새 매크로' }))); macroId = id; selId = null; }, { cls: 'primary', icon: 'plus' }),
      h('div', { style: { height: '12px' } }), listEl),
    h('div', { class: 'mf-main' }, h('div', { class: 'toolbar mf-tools' }), runbar, h('div', { class: 'mf-scroll' }, canvas)),
    inspector));
  const tools = root.querySelector('.mf-tools');
  const M = () => doc.P.macros.find(m => m.macroId === macroId);
  const mutateMacro = (what, f) => { const id = macroId; doc.mutate(what, p => f(p.macros.find(m => m.macroId === id))); };
  const mutateStep = (what, sid, f) => mutateMacro(what, m => { const r = locate(m.steps, sid); if (r) f(r.step, r); });

  function drawTools() {
    tools.innerHTML = '';
    const m = M(); if (!m) return;
    tools.append(
      btn('실제 테스트 실행', async () => {
        if (!await ask('매크로 테스트', `'${m.name}' 매크로를 이 PC에서 실제로 실행합니다. 계속할까요?`, { ok: '실행', icon: 'test' })) return;
        await doc.save();
        const r = await T('action.test', { action: mk.action({ actionId: 'studio-test', type: 'macro.run', args: { macroId: m.macroId }, riskClass: 'medium' }) }, 3600000);
        if (r) toast(`${r.status} ${r.code ?? ''} ${r.message ?? ''}`, r.status === 'SUCCESS' ? 'ok' : 'err', 6000);
      }, { cls: 'sm primary', icon: 'test' }),
      btn('취소', () => T('macro.cancel', { macroId: m.macroId }), { cls: 'sm', icon: 'x' }),
      h('span', { class: 'tsep' }),
      btn('버튼으로 만들기', () => { addTile({ kind: 'action', label: m.name, iconRef: 'builtin:star' }, mk.action({ type: 'macro.run', name: m.name, args: { macroId: m.macroId }, riskClass: 'medium' })); toast('매크로 버튼을 현재 페이지에 추가했습니다', 'ok'); }, { cls: 'sm', icon: 'plus' }),
      btn('복제', () => { const c = structuredClone(m); c.macroId = newId('m'); c.name = m.name + ' 복사'; const re = l => (l || []).forEach(s => { s.stepId = newId('').slice(0, 8); re(s.then); re(s.else); re(s.body); }); re(c.steps); doc.mutate('매크로 복제', p => p.macros.push(c)); macroId = c.macroId; }, { cls: 'sm', icon: 'dup' }),
      btn('삭제', async () => { if (await ask('매크로 삭제', `'${m.name}'을(를) 삭제할까요?`, { danger: true, ok: '삭제' })) { const id = macroId; doc.mutate('매크로 삭제', p => p.macros = p.macros.filter(x => x.macroId !== id)); macroId = doc.P.macros[0]?.macroId || null; selId = null; } }, { cls: 'sm danger', icon: 'trash' }),
      h('span', { class: 'tsep' }),
      btn('', () => { zoom = clamp(zoom - .1, .5, 1.4); canvas.style.zoom = zoom; }, { cls: 'sm icon', icon: 'down', tip: '축소' }),
      btn('', () => { zoom = clamp(zoom + .1, .5, 1.4); canvas.style.zoom = zoom; }, { cls: 'sm icon', icon: 'up', tip: '확대' }),
      h('span', { class: 'dim small' }, `${countSteps(m.steps)}단계 · 제한 ${m.timeoutSec}s`));
  }
  function drawRun() {
    runbar.innerHTML = '';
    if (!run) return;
    const pct = run.total ? Math.round(run.completed / run.total * 100) : 0;
    const live = !['SUCCESS', 'FAILED', 'CANCELLED', 'PARTIAL'].includes(run.state);
    runbar.append(h('div', { class: 'runbar' + (live ? ' live' : '') }, ic('zap'), h('strong', null, run.name), h('span', { class: 'dim small' }, `${run.state} (${run.completed}/${run.total})`), h('div', { class: 'bar' }, h('i', { style: { width: pct + '%' } }))));
  }
  function markRunning() {
    canvas.querySelectorAll('.mf-node.running').forEach(n => n.classList.remove('running'));
    const live = run && !['SUCCESS', 'FAILED', 'CANCELLED', 'PARTIAL'].includes(run.state);
    if (live && run.currentStep) canvas.querySelector(`.mf-node[data-id="${CSS.escape(run.currentStep)}"]`)?.classList.add('running');
  }

  // ───────── list ─────────
  function drawList() {
    listEl.innerHTML = '';
    if (!doc.P.macros.length) listEl.append(h('div', { class: 'empty' }, ic('zap'), '매크로가 없습니다'));
    doc.P.macros.forEach(m => {
      const li = h('div', { class: 'li' + (m.macroId === macroId ? ' on' : '') }, h('span', { class: 'ic' }, ic('zap')), h('span', { class: 'tx' }, h('strong', null, m.name), h('small', null, `${countSteps(m.steps)}단계`)));
      li.onclick = () => { macroId = m.macroId; selId = null; run = null; seen.clear(); drawAll(); };
      listEl.append(li);
    });
  }

  // ───────── flow canvas ─────────
  let dragId = null;
  function describe(s) {
    const p = doc.P;
    switch (s.kind) {
      case 'action': { const a = p.actions.find(a => a.actionId === s.actionId); return [a?.name || '(액션 선택 안 됨)', a ? `${a.type} · 실패 시 ${s.onFailure}` : '오른쪽에서 액션을 고르세요']; }
      case 'delay': return [`${(s.delayMs / 1000).toFixed(s.delayMs % 1000 ? 1 : 0)}초 기다림`, `${s.delayMs} ms`];
      case 'condition': return [`${s.condition?.field || '(필드)'} ${s.condition?.op || 'eq'} ${JSON.stringify(s.condition?.value ?? null)}`, '참이면 왼쪽, 거짓이면 오른쪽'];
      case 'loop': return [`${s.count}회 반복`, `${s.body?.length || 0}단계`];
      case 'waitProcess': return [`'${s.processName || '?'}' ${s.processState === 'exited' ? '종료' : '실행'} 대기`, `최대 ${Math.round((s.timeoutMs || 0) / 1000)}초`];
      case 'waitMedia': return [`미디어 ${s.mediaStatus || 'Playing'} 대기`, `최대 ${Math.round((s.timeoutMs || 0) / 1000)}초`];
      case 'page': return ['페이지 → ' + (p.pages.find(x => x.pageId === s.pageId)?.name || '(선택)'), '태블릿 화면 전환'];
      case 'log': return ['로그: ' + (s.message || ''), '진단 로그에 기록'];
      case 'confirm': return ['확인: ' + (s.message || ''), '예/아니오를 물어봄'];
      case 'group': return ['그룹', `${s.body?.length || 0}단계`];
      case 'macro': return ['매크로: ' + (p.macros.find(m => m.macroId === s.macroId)?.name || '(선택)'), '다른 매크로 호출'];
      default: return ['여기서 중단', '이후 단계는 실행 안 함'];
    }
  }
  /** Drop slot between nodes: ＋ inserts here, dragged nodes land here. */
  function slot(parentId, key, index) {
    const el = h('div', { class: 'mf-slot' }, h('button', { class: 'mf-plus', type: 'button', title: '여기에 단계 추가' }, ic('plus')));
    el.querySelector('button').onclick = e => palette(e.currentTarget, kind => insert(parentId, key, index, kind));
    el.addEventListener('dragover', e => { if (dragId) { e.preventDefault(); el.classList.add('over'); } });
    el.addEventListener('dragleave', () => el.classList.remove('over'));
    el.addEventListener('drop', e => { e.preventDefault(); el.classList.remove('over'); if (dragId) moveTo(dragId, parentId, key, index); });
    return el;
  }
  function listFor(m, parentId, key) { if (!parentId) return m.steps; const r = locate(m.steps, parentId); return r ? (r.step[key] ||= []) : null; }
  function insert(parentId, key, index, kind) {
    const st = mk.step({ kind, actionId: kind === 'action' ? doc.P.actions[0]?.actionId ?? null : null, delayMs: kind === 'delay' ? 1000 : 0,
      then: kind === 'condition' ? [] : undefined, else: kind === 'condition' ? [] : undefined, body: kind === 'loop' || kind === 'group' ? [] : undefined, count: kind === 'loop' ? 2 : 1,
      condition: kind === 'condition' ? { field: 'time.hour', op: 'ge', value: 9 } : undefined });
    mutateMacro('단계 추가: ' + K[kind][1], m => listFor(m, parentId, key)?.splice(index, 0, st));
    selId = st.stepId;
  }
  function moveTo(sid, parentId, key, index) {
    const m = M(); const src = locate(m.steps, sid); if (!src) return;
    if (parentId && (parentId === sid || contains(src.step, parentId))) return toast('단계를 자기 자신 안으로 옮길 수는 없습니다', 'err');
    mutateMacro('단계 이동', mm => {
      const from = locate(mm.steps, sid); const [st] = from.list.splice(from.index, 1);
      const target = listFor(mm, parentId, key); let i = index;
      if (target === from.list && from.index < index) i--; // removal shifted the target index
      target.splice(Math.max(0, Math.min(i, target.length)), 0, st);
    });
    dragId = null;
  }
  function palette(anchor, pick) {
    const close = popover(anchor, h('div', { class: 'pop-grid' }, KINDS.map(([k, l, i, c]) => h('button', { class: 'pop-item', type: 'button', onclick: () => { close(); pick(k); } }, h('span', { style: { color: c } }, ic(i)), l))));
  }
  function nodeList(list, parentId, key, depth) {
    const col = h('div', { class: 'mf-col' });
    col.append(slot(parentId, key, 0));
    list.forEach((s, i) => { col.append(node(s, depth, i)); col.append(slot(parentId, key, i + 1)); });
    if (!list.length) col.append(h('div', { class: 'mf-empty' }, depth ? '비어 있음 — ＋로 추가' : '＋를 눌러 첫 단계를 추가하세요'));
    return col;
  }
  function node(s, depth, i) {
    const [, label, iconName, color] = K[s.kind] || K.stop, [title, sub] = describe(s);
    const isNew = !seen.has(s.stepId); seen.add(s.stepId);
    const card = h('div', { class: 'mf-node' + (s.stepId === selId ? ' sel' : '') + (isNew ? ' new' : ''), draggable: true, style: { '--c': color, '--i': i }, dataset: { id: s.stepId } },
      h('div', { class: 'mf-head' }, h('span', { class: 'mf-ic' }, ic(iconName)), h('span', { class: 'mf-kind' }, label),
        h('span', { class: 'mf-acts' },
          h('button', { type: 'button', title: '복제', onclick: e => { e.stopPropagation(); dup(s.stepId); } }, ic('dup')),
          h('button', { type: 'button', title: '삭제', onclick: e => { e.stopPropagation(); mutateStep('단계 삭제', s.stepId, (_, r) => r.list.splice(r.index, 1)); if (selId === s.stepId) selId = null; } }, ic('trash')))),
      h('div', { class: 'mf-title' }, title), h('div', { class: 'mf-sub' }, sub));
    card.addEventListener('click', e => { e.stopPropagation(); selId = s.stepId; canvas.querySelectorAll('.mf-node.sel').forEach(n => n.classList.remove('sel')); card.classList.add('sel'); drawInspector(); });
    card.addEventListener('dragstart', e => { dragId = s.stepId; e.dataTransfer.setData('text/x-step', s.stepId); e.dataTransfer.effectAllowed = 'move'; setTimeout(() => card.classList.add('dragging'), 0); canvas.classList.add('dragging'); });
    card.addEventListener('dragend', () => { card.classList.remove('dragging'); canvas.classList.remove('dragging'); dragId = null; });
    const wrap = h('div', { class: 'mf-wrap' }, card);
    if (s.kind === 'condition') wrap.append(h('div', { class: 'mf-branches' },
      h('div', { class: 'mf-branch yes' }, h('div', { class: 'mf-btag' }, '참'), nodeList(s.then || [], s.stepId, 'then', depth + 1)),
      h('div', { class: 'mf-branch no' }, h('div', { class: 'mf-btag' }, '거짓'), nodeList(s.else || [], s.stepId, 'else', depth + 1))));
    if (s.kind === 'loop' || s.kind === 'group') wrap.append(h('div', { class: 'mf-container ' + s.kind }, h('div', { class: 'mf-btag' }, s.kind === 'loop' ? `↻ ${s.count}회` : '그룹'), nodeList(s.body || [], s.stepId, 'body', depth + 1)));
    return wrap;
  }
  function dup(sid) {
    mutateStep('단계 복제', sid, (st, r) => { const c = structuredClone(st); const re = x => { x.stepId = newId('').slice(0, 8); for (const k of ['then', 'else', 'body']) (x[k] || []).forEach(re); }; re(c); r.list.splice(r.index + 1, 0, c); selId = c.stepId; });
  }
  function drawCanvas() {
    canvas.innerHTML = '';
    const m = M();
    if (!m) { canvas.append(h('div', { class: 'empty', style: { margin: '40px' } }, ic('zap'), '왼쪽에서 매크로를 선택하거나 새로 만드세요.')); return; }
    canvas.append(h('div', { class: 'mf-start' }, ic('test'), '시작 · ' + m.name), nodeList(m.steps, null, 'steps', 0), h('div', { class: 'mf-end' }, '끝'));
    canvas.onclick = e => { if (e.target === canvas) { selId = null; canvas.querySelectorAll('.mf-node.sel').forEach(n => n.classList.remove('sel')); drawInspector(); } };
    markRunning();
  }

  // ───────── inspector ─────────
  function drawInspector() {
    keepFocus(inspector, () => {
      inspector.innerHTML = '';
      const m = M(); if (!m) return;
      const r = selId ? locate(m.steps, selId) : null;
      if (!r) {
        inspector.append(h('div', { class: 'eyebrow' }, 'MACRO'), h('h2', null, m.name),
          field('이름', text(m.name, v => mutateMacro('매크로 이름', x => x.name = v.slice(0, 80) || '매크로'), { key: 'm-name' })),
          field('전체 제한(초)', num(m.timeoutSec, v => mutateMacro('제한 시간', x => x.timeoutSec = Math.round(clamp(v ?? 300, 1, 86400))))),
          field('장시간 실행', toggle('5분 초과 허용', m.allowLongRunning, v => mutateMacro('장시간', x => x.allowLongRunning = v))),
          dim('노드를 눌러 단계를 편집하고, 끌어서 다른 위치(분기·반복 안 포함)로 옮기세요. 단계 사이의 ＋로 원하는 곳에 추가합니다. 조건은 정해진 연산자만 사용하며 임의 코드를 실행하지 않습니다. 최대 100단계 · 반복 100회.'));
        return;
      }
      const s = r.step, E2 = (w, f) => mutateStep(w, s.stepId, f), p = doc.P;
      inspector.append(h('div', { class: 'eyebrow', style: { color: K[s.kind]?.[3] } }, K[s.kind]?.[1] || s.kind), h('h2', null, describe(s)[0]),
        field('종류', select(KINDS.map(k => [k[0], k[1]]), s.kind, v => E2('단계 종류', x => { x.kind = v; if (v === 'condition') { x.then ||= []; x.else ||= []; x.condition ||= { field: 'time.hour', op: 'ge', value: 9 }; } if (v === 'loop' || v === 'group') x.body ||= []; }))));
      switch (s.kind) {
        case 'action':
          inspector.append(field('액션', select(p.actions.map(a => [a.actionId, `${a.name || a.actionId} · ${a.type}`]), s.actionId ?? null, v => E2('단계 액션', x => x.actionId = v))),
            field('실패 시', select([['STOP', '중단'], ['CONTINUE', '계속'], ['RETRY_SAFE', '안전 재시도 (멱등만)']], s.onFailure, v => E2('실패 정책', x => x.onFailure = v))),
            field('재시도', num(s.retries, v => E2('재시도', x => x.retries = Math.round(clamp(v ?? 2, 0, 5))))),
            field('단계 제한 ms', num(s.timeoutMs, v => E2('단계 제한', x => x.timeoutMs = Math.round(clamp(v ?? 30000, 100, 3600000))))));
          if (!p.actions.length) inspector.append(dim('먼저 조작대 편집에서 버튼 동작을 만들어 주세요.'));
          break;
        case 'delay': inspector.append(field('지연 ms', num(s.delayMs, v => E2('지연', x => x.delayMs = Math.round(clamp(v ?? 1000, 0, 600000))))),
          h('div', { class: 'row' }, [250, 500, 1000, 3000, 10000].map(ms => btn(ms >= 1000 ? ms / 1000 + '초' : ms + 'ms', () => E2('지연', x => x.delayMs = ms), { cls: 'xs' })))); break;
        case 'condition':
          inspector.append(field('필드', text(s.condition?.field, v => E2('조건 필드', x => (x.condition ||= { op: 'eq' }).field = v))),
            field('빠른 선택', select([['', '자주 쓰는 필드…'], ['time.hour', '시각(시) time.hour'], ['time.weekday', '요일 time.weekday'], ['device.online', '태블릿 연결 device.online'], ['media.status', '미디어 상태 media.status'], ['audio.muted', '음소거 audio.muted'], ['foreground.app', '전면 앱 foreground.app'], ['sensor:cpu.usage.total', 'CPU 사용률 sensor:…'], ['process.running:chrome', '프로세스 실행 process.running:…']], '', v => { if (v) E2('조건 필드', x => (x.condition ||= { op: 'eq' }).field = v); })),
            field('연산자', select(['eq', 'ne', 'gt', 'ge', 'lt', 'le', 'contains', 'exists'].map(o => [o, { eq: '같음 (eq)', ne: '다름 (ne)', gt: '초과 (gt)', ge: '이상 (ge)', lt: '미만 (lt)', le: '이하 (le)', contains: '포함', exists: '존재' }[o]]), s.condition?.op ?? 'eq', v => E2('연산자', x => (x.condition ||= { field: '' }).op = v))),
            field('값', text(s.condition?.value == null ? '' : JSON.stringify(s.condition.value), v => E2('조건 값', x => (x.condition ||= { field: '', op: 'eq' }).value = parseVal(v)))));
          break;
        case 'loop': inspector.append(field('반복 횟수', num(s.count, v => E2('반복', x => x.count = Math.round(clamp(v ?? 1, 0, 100)))))); break;
        case 'waitProcess': inspector.append(field('프로세스', text(s.processName, v => E2('프로세스', x => x.processName = v))),
          field('상태', select([['running', '실행됨'], ['exited', '종료됨']], s.processState ?? 'running', v => E2('상태', x => x.processState = v))),
          field('최대 대기 ms', num(s.timeoutMs, v => E2('대기', x => x.timeoutMs = Math.round(clamp(v ?? 30000, 500, 3600000)))))); break;
        case 'waitMedia': inspector.append(field('상태', select([['Playing', '재생 중'], ['Paused', '일시정지'], ['Stopped', '정지']], s.mediaStatus ?? 'Playing', v => E2('미디어', x => x.mediaStatus = v))),
          field('최대 대기 ms', num(s.timeoutMs, v => E2('대기', x => x.timeoutMs = Math.round(clamp(v ?? 30000, 500, 3600000)))))); break;
        case 'page': inspector.append(field('페이지', select(doc.pagesSorted().map(x => [x.pageId, x.name]), s.pageId ?? null, v => E2('페이지', x => x.pageId = v)))); break;
        case 'log': case 'confirm': inspector.append(field('메시지', text(s.message, v => E2('메시지', x => x.message = v.slice(0, 300)), { multi: true }), 'top')); break;
        case 'macro': inspector.append(field('매크로', select(p.macros.filter(x => x.macroId !== macroId).map(x => [x.macroId, x.name]), s.macroId ?? null, v => E2('매크로', x => x.macroId = v))), dim('순환 호출은 저장 시 검증 오류로 막힙니다.')); break;
      }
      inspector.append(h('div', { class: 'row', style: { marginTop: '14px' } }, btn('복제', () => dup(s.stepId), { cls: 'sm', icon: 'dup' }),
        btn('위로', () => E2('단계 순서', (_, rr) => { if (rr.index > 0) [rr.list[rr.index - 1], rr.list[rr.index]] = [rr.list[rr.index], rr.list[rr.index - 1]]; }), { cls: 'sm', icon: 'up' }),
        btn('아래로', () => E2('단계 순서', (_, rr) => { if (rr.index < rr.list.length - 1) [rr.list[rr.index + 1], rr.list[rr.index]] = [rr.list[rr.index], rr.list[rr.index + 1]]; }), { cls: 'sm', icon: 'down' }),
        btn('삭제', () => { E2('단계 삭제', (_, rr) => rr.list.splice(rr.index, 1)); selId = null; }, { cls: 'sm danger', icon: 'trash' })));
    });
  }

  // keyboard: Delete removes the selected step, Ctrl+D duplicates, Esc deselects
  const onKey = e => {
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || document.querySelector('.scrim') || !selId) return;
    if (e.key === 'Delete') { mutateStep('단계 삭제', selId, (_, r) => r.list.splice(r.index, 1)); selId = null; e.preventDefault(); }
    else if (e.ctrlKey && e.key.toLowerCase() === 'd') { dup(selId); e.preventDefault(); }
    else if (e.key === 'Escape') { selId = null; drawAll(); }
  };
  document.addEventListener('keydown', onKey); scope.add(() => document.removeEventListener('keydown', onKey));

  function drawAll() { drawList(); drawTools(); drawRun(); drawCanvas(); drawInspector(); }
  scope.onDoc(drawAll);
  drawAll();
}
