// Studio views (everything except the deck editor). Live data comes only from the Engine; nothing here is simulated.
import { S, doc, E, T, host, h, ic, svg, btn, card, cardH, row, field, text, num, select, toggle, color, seg, dim, toast, ask, info, modal, keepFocus,
  mk, newId, addTile, actionFor, assetUrl, refreshCache, bytes, fmtValue, statusText, hhmmss, ymdhm, stamp, countTo, sparkPath } from './core.js';

const go = k => window.studioNavigate(k);
const head = (eyebrow, title, sub, ...right) => h('div', { class: 'page-head' }, h('div', null, h('div', { class: 'eyebrow' }, eyebrow), h('h1', null, title), sub ? h('p', null, sub) : null), right.length ? h('div', { class: 'row' }, ...right) : null);
const stagger = (...kids) => { const w = h('div', { class: 'stagger' }); kids.flat().forEach((k, i) => { if (!k) return; k.style?.setProperty('--i', i); w.append(k); }); return w; };
const P = () => doc.P;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const sevClass = s => /err|crit|fail/i.test(s || '') ? 'error' : /warn/i.test(s || '') ? 'warn' : '';

// ════════════════════════ HOME ════════════════════════
function sparkCard(label, iconName, colorVar) {
  const val = h('div', { class: 'val' }, '—'), sp = svg(`<svg class="spark" viewBox="0 0 200 54" preserveAspectRatio="none"><defs><linearGradient id="sg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".55"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs><path class="a"/><path class="l"/></svg>`);
  const sub = h('div', { class: 'dim tiny' }, '');
  const c = h('div', { class: 'card hover stat', style: { '--c': `var(${colorVar})`, color: `var(${colorVar})` } }, h('div', { class: 'lbl', style: { color: 'var(--dim)' } }, ic(iconName), label), h('div', { style: { color: 'var(--text)' } }, val), sp, sub);
  const hist = [];
  return {
    el: c,
    push(v, unit, st, note) {
      hist.push(st === 'OK' ? v : null); if (hist.length > 60) hist.shift();
      if (st === 'OK') { val.className = 'val'; const small = h('small', null, unit === '%' ? '%' : unit); val.textContent = ''; const n = h('span'); val.append(n, small); countTo(n, v, x => unit === '%' ? x.toFixed(1) : fmtValue(x, '').trim()); }
      else { val.className = 'val na'; val.textContent = st ? statusText(st) : '센서 없음'; }
      const { l, a } = sparkPath(hist, 200, 54, 0, unit === '%' ? 100 : null);
      sp.querySelector('.l').setAttribute('d', l); sp.querySelector('.a').setAttribute('d', a);
      sub.textContent = note || '';
    },
  };
}
async function HomeView(root, scope) {
  const st0 = await E('status.get');
  const ids = { cpu: 'cpu.usage.total', mem: 'mem.load', gpu: (S.sensors.find(s => /^gpu\..*\.load$/.test(s.id))?.id) || 'gpu.nv.0.load' };
  const cpu = sparkCard('CPU 사용률', 'chip', '--accent'), mem = sparkCard('메모리', 'database', '--accent2'), gpu = sparkCard('GPU 사용률', 'monitor', '--accent3');
  const tabletsVal = h('div', { class: 'val' }, '0'), tabletsSub = h('div', { class: 'dim tiny' });
  const tablets = h('div', { class: 'card hover stat' }, h('div', { class: 'lbl' }, ic('tablet'), '연결된 태블릿'), tabletsVal, h('div', { style: { height: '54px', display: 'flex', alignItems: 'flex-end' } }, btn('새 기기 연결', () => go('connect'), { cls: 'sm primary', icon: 'qr' })), tabletsSub);
  const engineKv = h('dl', { class: 'kv' }), devList = h('div', { class: 'list' }), provs = h('div', { class: 'pills' }), tl = h('div', { class: 'timeline' });
  const heroInfo = h('div', { class: 'dim', style: { marginTop: '4px' } });
  const hour = new Date().getHours();
  const hero = h('div', { class: 'card hero-main' }, h('div', { class: 'eyebrow' }, 'TRAY CONTROL DECK'),
    h('h1', null, hour < 6 ? '늦은 밤에도 반가워요' : hour < 12 ? '좋은 아침입니다' : hour < 18 ? '좋은 오후입니다' : '좋은 저녁입니다'),
    h('div', { class: 'dim' }, 'Windows PC ↔ 태블릿 직접 무선 연결 (외부 서버 없음). 이 창을 닫아도 엔진은 트레이에서 계속 실행됩니다.'), heroInfo,
    h('div', { class: 'hero-tiles' }, ['play', 'volume', 'chip', 'gamepad', 'globe', 'record', 'moon', 'zap'].map((n, i) => h('b', { style: { '--i': i } }, ic(n)))),
    h('div', { class: 'row', style: { marginTop: '20px' } }, btn('조작대 편집', () => go('editor'), { cls: 'primary', icon: 'grid' }), btn('버튼 라이브러리', () => go('library'), { icon: 'layers' })));
  root.append(head('OVERVIEW', '홈 · 연결 상태', null),
    stagger(h('div', { class: 'hero' }, hero, h('div', { class: 'card' }, h('h3', null, ic('activity'), '엔진'), engineKv)),
      h('div', { class: 'grid g4' }, cpu.el, mem.el, gpu.el, tablets),
      h('div', { class: 'grid g2', style: { marginTop: '14px' } },
        h('div', { class: 'card' }, h('h3', null, ic('tablet'), '태블릿 세션'), devList),
        h('div', { class: 'card' }, h('h3', null, ic('chip'), '센서 공급자 상태'), h('p', { class: 'sub' }, '지원되지 않는 값은 0이 아니라 미지원으로 표시됩니다.'), provs)),
      h('div', { class: 'card', style: { marginTop: '14px' } }, h('h3', null, ic('list'), '최근 작업 · 이벤트'), tl)));

  scope.timer(async () => {
    const st = await E('status.get');
    engineKv.innerHTML = '';
    const kv = (k, v) => engineKv.append(h('dt', null, k), h('dd', null, v));
    kv('버전', `${st.version} · 프로토콜 v${st.protocol}`); kv('호스트', `${st.hostName} · 포트 ${st.port}`); kv('LAN 주소', (st.addresses || []).join(', ') || '—');
    kv('원격 조작', st.remotePaused ? '일시정지' : '활성'); kv('자동화', st.automationPaused ? '일시정지' : '활성');
    kv('활성 프로필', `${st.activeName} · r${st.revision}`); kv('현재 페이지', `${st.currentPage ?? '—'}${st.manualPinned ? ' (수동 고정)' : ''}`);
    if (st.serverError) engineKv.append(h('dt', null, '⚠'), h('dd', { style: { color: 'var(--bad)' } }, st.serverError));
    heroInfo.textContent = `${st.activeName} · 적용 r${st.revision} · ${(st.sessions || []).length}대 연결`;
    const ses = st.sessions || [];
    countTo(tabletsVal, ses.length);
    tabletsSub.textContent = ses.length ? ses.map(s => s.name).join(', ') : '연결된 태블릿 없음';
    devList.innerHTML = '';
    if (!ses.length) devList.append(h('div', { class: 'empty' }, ic('tablet'), '연결된 태블릿이 없습니다. 태블릿 앱을 열면 자동으로 연결됩니다.'));
    ses.forEach((s, i) => devList.append(h('div', { class: 'devcard', style: { '--i': i } }, h('span', { class: 'dv on' }), h('div', { class: 'tx', style: { flex: 1 } },
      h('strong', null, `${s.name}`), h('div', { class: 'dim small' }, `${s.address} · RTT ${num1(s.rttMedian)} ms (p95 ${num1(s.rttP95)}) · r${s.ackRevision} · 페이지 ${s.page ?? '—'}`),
      h('div', { class: 'dim small' }, `배터리 ${s.deviceState?.battery ?? '—'}% ${s.deviceState?.charging ? '· 충전 중' : ''}`)))));
  }, 2000);
  scope.timer(async () => {
    const snap = await E('sensors.snapshot', { ids: [ids.cpu, ids.mem, ids.gpu] });
    const by = Object.fromEntries((snap?.sensors || []).map(s => [s.id, s]));
    const put = (card, id) => { const s = by[id]; card.push(s?.v, '%', s?.status, s?.status && s.status !== 'OK' ? s.reason || id : id); };
    put(cpu, ids.cpu); put(mem, ids.mem); put(gpu, ids.gpu);
  }, 1500);
  scope.timer(async () => {
    const health = await E('sensors.health');
    provs.innerHTML = '';
    for (const p of health || []) provs.append(h('span', { class: 'pill', title: p.message || '' }, ic(p.ok ? 'ok' : 'fail'), `${p.provider} · ${p.sensorCount}개`));
    const audit = await E('audit.recent', { n: 14 });
    tl.innerHTML = '';
    (audit || []).forEach((a, i) => tl.append(h('div', { class: 'tl', style: { '--i': i } }, h('time', null, hhmmss(a.ts)), h('i', { class: sevClass(a.severity) }), h('span', null, h('b', null, a.category), `${a.code} ${a.details ?? ''}`))));
    if (!audit?.length) tl.append(dim('기록된 이벤트가 없습니다.'));
  }, 5000);
}
const num1 = v => v == null ? '—' : Number(v).toFixed(1);

// ════════════════════════ LIBRARY ════════════════════════
const PRESETS = [
  ['브라우저', 'url.open', { url: 'https://www.google.com/' }, 'globe'], ['파일 탐색기', 'app.launch', { path: 'explorer.exe' }, 'folder'],
  ['Windows 설정', 'url.open', { url: 'ms-settings:' }, 'settings'], ['작업 관리자', 'app.launch', { path: 'taskmgr.exe' }, 'activity'],
  ['터미널', 'app.launch', { path: 'wt.exe', fallback: 'cmd.exe' }, 'terminal'], ['YouTube', 'url.open', { url: 'https://www.youtube.com/' }, 'youtube'],
  ['Spotify', 'url.open', { url: 'spotify:', fallbackUrl: 'https://open.spotify.com/' }, 'music'], ['계산기', 'app.launch', { path: 'calc.exe' }, 'app'],
  ['화면 캡처', 'system.screenshot', {}, 'camera'], ['음소거', 'audio.master.mute', { mode: 'toggle' }, 'mute'], ['재생/정지', 'media.toggle', {}, 'play'],
  ['PC 잠금', 'pc.lock', {}, 'lock'], ['Game Bar', 'keyboard.hotkey', { keys: ['WIN', 'G'] }, 'gamepad'], ['OBS 녹화', 'obs.record', { mode: 'toggle' }, 'record'],
];
function addButton(name, type, args, iconRef, imageHash) {
  addTile({ kind: 'action', label: name, iconRef, style: { imageHash, imageMode: 'icon' } }, actionFor(type, name, args));
}
async function LibraryView(root, scope) {
  let apps = (await E('apps.list')) || [];
  await refreshCache().catch(() => { });
  const picked = new Set();
  const list = h('div', { class: 'list scrollbox', style: { '--h': '520px', padding: '8px' } });
  const search = text('', () => { }, { placeholder: '앱 이름 검색' }); search.addEventListener('input', () => fill());
  const count = h('span', { class: 'dim small' });
  const fill = () => {
    list.innerHTML = '';
    const q = search.value.trim().toLowerCase();
    const shown = apps.filter(a => !q || a.name.toLowerCase().includes(q));
    count.textContent = `${shown.length}개 표시 · ${picked.size}개 선택`;
    if (!shown.length) list.append(h('div', { class: 'empty' }, ic('search'), apps.length ? '검색 결과가 없습니다.' : "'앱 검색'을 눌러 설치된 앱을 찾으세요."));
    for (const a of shown.slice(0, 500)) {
      const key = a.launchTarget;
      const li = h('div', { class: 'li' + (picked.has(key) ? ' sel' : '') + (a.installed ? '' : ' off') }, h('span', { class: 'check' }),
        h('span', { class: 'ic' }, a.iconHash ? h('img', { src: assetUrl(a.iconHash), alt: '', loading: 'lazy' }) : ic('app')),
        h('span', { class: 'tx' }, h('strong', null, a.name), h('small', null, `${a.launchType} · ${a.launchTarget}${a.installed ? '' : ' · 미설치'}`)));
      li.onclick = () => { picked.has(key) ? picked.delete(key) : picked.add(key); li.classList.toggle('sel'); count.textContent = `${shown.length}개 표시 · ${picked.size}개 선택`; };
      list.append(li);
    }
  };
  const presetGrid = h('div', { class: 'grid gauto', style: { '--min': '150px' } }, PRESETS.map(([name, type, args, iconName], i) =>
    h('button', { class: 'card hover', style: { padding: '16px', textAlign: 'left', '--i': i }, onclick: () => { addButton(name, type, structuredClone(args), 'builtin:' + iconName, null); toast(`'${name}' 버튼을 추가했습니다 — '태블릿에 적용'으로 반영`, 'ok'); } },
      h('div', { class: 'li', style: { padding: 0, background: 'none', pointerEvents: 'none' } }, h('span', { class: 'ic' }, ic(iconName)), h('span', { class: 'tx' }, h('strong', null, name), h('small', null, type))))));
  root.append(head('LIBRARY', '버튼 라이브러리', '선택한 페이지(조작대 편집에서 선택)의 빈 칸에 추가됩니다. 자리가 없으면 새 페이지를 만듭니다.'),
    stagger(cardH('기본 버튼', 'star', '클릭 한 번으로 추가', presetGrid),
      cardH('설치된 앱', 'app', '시작 메뉴 바로가기와 등록된 앱(Get-StartApps)에서 찾습니다. 디스크 전체를 검색하지 않습니다. 여러 개를 선택해 한 번에 버튼을 만들 수 있습니다.',
        h('div', { class: 'row', style: { marginBottom: '10px' } },
          btn('앱 검색 / 새로고침', async () => { apps = (await E('apps.scan', null, 120000)) || []; await refreshCache().catch(() => { }); fill(); toast(`${apps.length}개 앱을 찾았습니다`, 'ok'); }, { cls: 'primary', icon: 'search' }),
          h('div', { class: 'search', style: { width: '280px' } }, ic('search'), search),
          btn('선택 앱으로 버튼 만들기', () => {
            const sel = apps.filter(a => picked.has(a.launchTarget));
            if (!sel.length) return info('버튼 만들기', '앱을 선택해 주세요.', { icon: 'warn' });
            for (const a of sel) addButton(a.name, 'app.launch', a.launchType === 'aumid' ? { aumid: a.launchTarget } : { path: a.launchTarget }, a.iconHash ? null : 'builtin:app', a.iconHash || null);
            picked.clear(); fill();
            toast(`${sel.length}개 버튼을 만들었습니다. '태블릿에 적용'을 눌러 반영하세요.`, 'ok');
          }, { icon: 'plus' }), count), list)));
  fill();
}

// ════════════════════════ SENSORS ════════════════════════
async function SensorsView(root, scope) {
  const cat = await E('sensors.catalog');
  const all = (cat?.sensors || []).map(s => ({ id: s.id, name: s.name, group: s.group, unit: s.unit, status: s.status, reason: s.reason }));
  let recorded = new Set((await E('sensors.recorded.get')) || []);
  let selId = null;
  const cells = new Map();
  const tbody = h('tbody');
  const search = text('', () => { }, { placeholder: 'id 또는 이름' }); search.addEventListener('input', () => fill());
  const chartTitle = dim('센서를 선택하면 최근 1시간 기록을 표시합니다 (기록 대상 센서만).');
  const chart = h('div');
  const helper = dim('');
  const fill = () => {
    tbody.innerHTML = ''; cells.clear();
    const q = search.value.trim().toLowerCase();
    const groups = {};
    for (const c of all) if (!q || c.id.toLowerCase().includes(q) || (c.name || '').toLowerCase().includes(q)) (groups[c.group] ||= []).push(c);
    for (const g of Object.keys(groups).sort()) {
      tbody.append(h('tr', { class: 'grp' }, h('td', { colspan: 3 }, g)));
      for (const c of groups[g].sort((a, b) => a.id.localeCompare(b.id)).slice(0, 400)) {
        const v = h('td', { class: 'v na' }, '…'); cells.set(c.id, v);
        const tr = h('tr', { class: 'r' + (c.id === selId ? ' on' : '') }, v, h('td', null, recorded.has(c.id) ? h('span', { class: 'rec', title: '기록 중' }) : null, c.name), h('td', { class: 'dim tiny mono' }, c.id + (c.reason ? ' · ' + c.reason : '')));
        tr.onclick = () => { selId = c.id; tbody.querySelectorAll('tr.on').forEach(x => x.classList.remove('on')); tr.classList.add('on'); drawHistory(); };
        tbody.append(tr);
      }
    }
  };
  const need = () => { if (!selId) { info('센서', '센서를 선택해 주세요.', { icon: 'warn' }); return false; } return true; };
  root.append(head('TELEMETRY', '센서', `실제 하드웨어에서 읽은 값만 표시합니다. 지원되지 않거나 권한이 필요한 값은 0이 아니라 '미지원/권한 필요'로 표시됩니다. 현재 ${all.length}개 지표.`),
    stagger(h('div', { class: 'card' },
      h('div', { class: 'row', style: { marginBottom: '12px' } }, h('div', { class: 'search', style: { width: '260px' } }, ic('search'), search),
        btn('센서 타일 만들기', () => {
          if (!need()) return; const c = all.find(x => x.id === selId);
          addTile({ kind: 'sensor', label: c.name.slice(0, 24), iconRef: 'builtin:chip', sensor: mk.sensor({ sensorIds: [c.id], display: c.unit === '%' ? 'gauge' : 'line', min: c.unit === '%' ? 0 : null, max: c.unit === '%' ? 100 : null, decimals: ['°C', 'W'].includes(c.unit) ? 0 : 1 }) });
          toast('센서 타일을 현재 페이지에 추가했습니다.', 'ok');
        }, { cls: 'primary', icon: 'plus' }),
        btn('기록 켜기/끄기', async () => { if (!need()) return; recorded.has(selId) ? recorded.delete(selId) : recorded.add(selId); await E('sensors.recorded.set', { ids: [...recorded] }); fill(); }, { icon: 'record' }),
        btn('CSV 내보내기 (24시간)', async () => {
          if (!need()) return; const path = await host('dialog.save', { fileName: `${selId}_${stamp()}.csv`, filter: 'CSV|*.csv' }); if (!path) return;
          const n = await E('sensors.exportCsv', { sensorId: selId, path }); toast(`${n}행을 저장했습니다. 기록이 없는 구간은 GAP으로 표시됩니다.`, 'ok');
        }, { icon: 'download' })),
      h('div', { class: 'scrollbox', style: { '--h': '470px' } }, h('table', { class: 'table' }, h('thead', null, h('tr', null, h('th', null, '값'), h('th', null, '이름'), h('th', null, 'ID'))), tbody))),
      cardH('기록', 'activity', null, chartTitle, chart),
      cardH('관리자 권한 센서 도우미 (선택)', 'shield', 'CPU 패키지 온도·전력, 보드 팬/전압 등은 관리자 권한이 필요합니다. 엔진 전체를 관리자로 실행하지 않고, 읽기 전용 센서 도우미만 로그인 시 관리자 권한으로 실행되도록 등록합니다 (UAC 1회). LHM 0.9.5+는 CPU 센서에 별도 PawnIO 드라이버가 필요할 수 있습니다.',
        helper, row(btn('도우미 설치/시작 (UAC)', () => helperOp(false), { cls: 'primary', icon: 'shield' }), btn('도우미 제거', () => helperOp(true), { cls: 'danger', icon: 'trash' })))));
  async function helperOp(remove) {
    const r = await T('helper.install', { remove }, 60000);
    info('센서 도우미', r === true ? '완료했습니다. 센서 목록은 몇 초 후 갱신됩니다.' : '취소되었거나 실패했습니다 (UAC 거부 등).', { icon: r === true ? 'check' : 'warn' });
    refreshHelper();
  }
  async function refreshHelper() { const hs = await E('helper.status').catch(() => null); helper.textContent = hs ? `설치: ${hs.installed ? '예' : '아니오'} · 실행 중: ${hs.running ? '예' : '아니오'}` : ''; }
  async function drawHistory() {
    chart.innerHTML = '';
    const raw = (await E('sensors.history', { sensorId: selId })) || [];
    const pts = raw.map(p => ({ ts: p[0], v: p[1] }));
    chartTitle.textContent = pts.length === 0 ? `${selId}: 기록 없음 — '기록 켜기/끄기'로 저장 대상에 추가하세요` : `${selId}: 최근 1시간 ${pts.length}개 표본 (공백은 측정 안 된 구간)`;
    if (pts.length < 2) return;
    const vals = pts.filter(p => p.v != null).map(p => p.v); if (!vals.length) return;
    const W = 1000, H = 200, t0 = pts[0].ts, t1 = pts[pts.length - 1].ts, lo = Math.min(0, ...vals), hi0 = Math.max(...vals), hi = hi0 <= lo ? lo + 1 : hi0 * 1.05;
    let d = '', area = '', segPts = [], prev = 0;
    const flush = () => { if (segPts.length > 1) { d += 'M' + segPts.join('L'); area += `M${segPts[0].split(',')[0]},${H}L${segPts.join('L')}L${segPts[segPts.length - 1].split(',')[0]},${H}Z`; } segPts = []; };
    for (const { ts, v } of pts) { if (v == null || ts - prev > 3000) flush(); prev = ts; if (v == null) continue; segPts.push(`${((ts - t0) / Math.max(1, t1 - t0) * W).toFixed(1)},${(H - (v - lo) / (hi - lo) * (H - 10) - 5).toFixed(1)}`); }
    flush();
    const unit = all.find(x => x.id === selId)?.unit || '';
    const el = svg(`<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><defs><linearGradient id="cg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity=".45"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>
      ${[0.25, 0.5, 0.75].map(k => `<line class="gl" x1="0" x2="${W}" y1="${H * k}" y2="${H * k}"/>`).join('')}<path class="ar" d="${area}"/><path class="ln draw" d="${d}"/></svg>`);
    chart.append(el, h('div', { class: 'row between dim tiny mono' }, h('span', null, new Date(t0).toLocaleTimeString('ko-KR', { hour12: false })), h('span', null, `max ${fmtValue(hi0, unit)} · min ${fmtValue(Math.min(...vals), unit)}`), h('span', null, new Date(t1).toLocaleTimeString('ko-KR', { hour12: false }))));
    const ln = el.querySelector('.ln'); ln.style.setProperty('--len', Math.ceil(ln.getTotalLength?.() || 3000));
  }
  fill(); refreshHelper();
  scope.timer(async () => {
    if (!cells.size) return;
    const snap = await E('sensors.snapshot', { ids: [...cells.keys()].slice(0, 600) });
    for (const s of snap?.sensors || []) {
      const cell = cells.get(s.id); if (!cell) continue;
      const unit = all.find(c => c.id === s.id)?.unit || '';
      const t = s.status === 'OK' ? fmtValue(s.v, unit) : statusText(s.status);
      if (cell.textContent !== t) { cell.textContent = t; cell.className = 'v' + (s.status === 'OK' ? ' flash' : ' na'); }
    }
  }, 1000);
}

// ════════════════════════ MEDIA ════════════════════════
async function MediaView(root, scope) {
  const grid = h('div', { class: 'grid gauto', style: { '--min': '250px' } });
  const fill = async () => {
    await refreshCache();
    grid.innerHTML = '';
    if (!S.assets.length) grid.append(h('div', { class: 'empty', style: { gridColumn: '1/-1' } }, ic('image'), "가져온 파일이 없습니다. '파일 가져오기'로 이미지·GIF·영상·음원을 추가하세요."));
    S.assets.forEach((a, i) => {
      const isImg = a.mime.startsWith('image/'), isVid = a.mime.startsWith('video/'), isAud = a.mime.startsWith('audio/');
      const thumb = h('div', { class: 'thumb' }, h('span', { class: 'kind' }, isVid ? '영상' : isAud ? '음원' : a.mime === 'image/gif' ? 'GIF' : a.mime === 'image/svg+xml' ? 'SVG' : '이미지'));
      if (isImg) thumb.prepend(h('img', { src: assetUrl(a.hash), alt: '', loading: 'lazy' }));
      else if (isVid) { const v = h('video', { src: assetUrl(a.hash) + '#t=0.5', muted: true, loop: true, preload: 'metadata', playsInline: true }); thumb.prepend(v); thumb.onmouseenter = () => v.play().catch(() => { }); thumb.onmouseleave = () => v.pause(); }
      else thumb.prepend(ic('music', 'big'));
      const base = a.name.replace(/\.[^.]+$/, '');
      const acts = h('div', { class: 'row', style: { marginTop: '10px' } });
      if (isVid) acts.append(
        btn('태블릿 영상 타일', () => { addTile({ kind: 'video', label: base, media: mk.media({ assetHash: a.hash, mode: 'tileLoop' }) }); toast('영상 타일을 추가했습니다', 'ok'); }, { cls: 'xs', icon: 'tablet' }),
        btn('PC에서 재생 버튼', () => pcPlay(a), { cls: 'xs', icon: 'monitor' }));
      if (isImg) acts.append(btn('이미지 버튼', () => { addTile({ kind: 'image', label: '', style: { imageHash: a.hash, imageMode: 'fill', showLabel: false } }); toast('이미지 타일을 추가했습니다', 'ok'); }, { cls: 'xs', icon: 'image' }));
      acts.append(btn('', async () => {
        const used = await E('assets.usage', { hash: a.hash });
        if (used?.length) return info('삭제할 수 없음', '사용 중인 프로필: ' + used.join(', ') + '\n먼저 해당 타일에서 제거해 주세요.', { icon: 'warn' });
        if (!await ask('자산 삭제', `'${a.name}'을(를) 삭제할까요?`, { danger: true, ok: '삭제' })) return;
        const r = await E('assets.delete', { hash: a.hash }); if (!r?.ok) toast(r?.reason || '삭제 실패', 'err'); await fill();
      }, { cls: 'xs icon danger', icon: 'trash', tip: '삭제' }));
      grid.append(h('div', { class: 'card hover media-card', style: { '--i': i } }, thumb, h('div', { class: 'body' }, h('strong', null, a.name), h('div', { class: 'dim tiny mono' }, `${a.mime} · ${bytes(a.bytes)} · ${a.hash.slice(0, 10)}`), acts)));
    });
  };
  async function pcPlay(a) {
    const r = await host('dialog.open', { title: 'PC에서 재생할 원본 파일 위치를 선택하세요', fileName: a.name, filter: '영상|*.mp4;*.mkv;*.webm;*.mov;*.avi|모든 파일|*.*' });
    if (!r?.length) return;
    addTile({ kind: 'action', label: a.name.replace(/\.[^.]+$/, ''), iconRef: 'builtin:video' }, mk.action({ type: 'media.open', name: 'PC 재생: ' + a.name, args: { path: r[0], player: 'default' } }));
    info('PC 재생 버튼', 'PC 재생 버튼을 만들었습니다. 조작대 편집에서 VLC/전체화면/모니터를 설정할 수 있습니다.');
  }
  root.append(head('ASSETS', '미디어', '이미지(PNG/JPEG/WebP/SVG), GIF, 영상(MP4/MKV/WebM/MOV), 음원을 해시 기반 저장소로 가져옵니다. 같은 파일은 한 번만 저장됩니다. 상한: 이미지 20MiB, GIF 50MiB, 영상 1GiB.',
    btn('파일 가져오기…', async () => {
      const files = await host('dialog.open', { multi: true, filter: '미디어|*.png;*.jpg;*.jpeg;*.webp;*.svg;*.gif;*.mp4;*.mkv;*.webm;*.mov;*.mp3;*.flac;*.wav;*.ogg|모든 파일|*.*' });
      if (!files?.length) return;
      const errors = []; let ok = 0;
      for (const f of files) { try { await E('assets.import', { path: f }, 300000); ok++; } catch (e) { errors.push(`${f.split(/[\\/]/).pop()}: ${e.message}`); } }
      if (ok) toast(`${ok}개 파일을 가져왔습니다`, 'ok');
      if (errors.length) info('일부 파일을 가져오지 못했습니다', errors.join('\n'), { danger: true, icon: 'warn' });
      await fill();
    }, { cls: 'primary', icon: 'upload' })), grid);
  await fill();
}

// ════════════════════════ MACROS ════════════════════════
const STEP_KINDS = [['action', '액션 실행', 'zap', '#5b8cff'], ['delay', '지연', 'clock', '#7a8bb0'], ['condition', '조건 분기', 'code', '#b26bff'], ['loop', '반복', 'refresh', '#3fd6e0'],
  ['waitProcess', '프로세스 대기', 'activity', '#f5b23c'], ['waitMedia', '미디어 상태 대기', 'music', '#f5b23c'], ['page', '페이지 전환', 'grid', '#37d58a'], ['log', '로그 기록', 'list', '#7a8bb0'],
  ['confirm', '사용자 확인', 'bell', '#ff8a5b'], ['group', '그룹', 'layers', '#3fd6e0'], ['macro', '다른 매크로', 'star', '#b26bff'], ['stop', '중단', 'x', '#ff5a64']];
const countSteps = l => (l || []).reduce((n, s) => n + 1 + countSteps(s.then) + countSteps(s.else) + countSteps(s.body), 0);
function parseVal(v) { const s = String(v).trim(); if (s === '') return null; const d = Number(s); if (Number.isFinite(d)) return d; if (s === 'true' || s === 'false') return s === 'true'; return s.replace(/^"|"$/g, ''); }
async function MacrosView(root, scope) {
  let macroId = null, path = [], stepIndex = -1;
  const listEl = h('div', { class: 'list' }), editor = h('div'), runbar = h('div');
  scope.on('macro.state', b => {
    runbar.innerHTML = '';
    const pct = b.total ? Math.round(b.completed / b.total * 100) : 0;
    runbar.append(h('div', { class: 'runbar' }, ic('zap'), h('strong', null, b.name), h('span', { class: 'dim small' }, `${b.state} (${b.completed}/${b.total})`), h('div', { class: 'bar' }, h('i', { style: { width: pct + '%' } }))));
  });
  root.append(head('AUTOMATION', '매크로', '액션·지연·조건·반복·프로세스/미디어 대기·페이지 전환·로그·사용자 확인·그룹·중단 단계를 순서대로 실행합니다. 조건은 정해진 연산자만 사용하며 임의 코드를 실행하지 않습니다. 최대 100단계, 반복 100회, 기본 전체 5분.'),
    runbar, h('div', { class: 'split2' }, h('div', { class: 'card' }, btn('새 매크로', () => { const id = newId('m'); doc.mutate('매크로 추가', p => p.macros.push(mk.macro({ macroId: id, name: '새 매크로' }))); macroId = id; path = []; stepIndex = -1; }, { cls: 'primary', icon: 'plus' }), h('div', { style: { height: '12px' } }), listEl), h('div', { class: 'card' }, editor)));
  const M = () => P().macros.find(m => m.macroId === macroId);
  const listAt = (m, pth) => pth.reduce((l, seg) => { const s = l[seg.index]; return s[seg.key] ||= []; }, m.steps);
  const edit = (what, f) => { const id = macroId, pth = path.slice(); doc.mutate(what, p => { const m = p.macros.find(x => x.macroId === id); f(m, listAt(m, pth)); }); };
  const describe = s => {
    const p = P();
    switch (s.kind) {
      case 'action': return '액션: ' + (p.actions.find(a => a.actionId === s.actionId)?.name || s.actionId || '(선택 안 됨)') + ` [${s.onFailure}]`;
      case 'delay': return `지연 ${s.delayMs} ms`;
      case 'condition': return `조건: ${s.condition?.field ?? ''} ${s.condition?.op ?? ''} ${JSON.stringify(s.condition?.value ?? null)} → 참 ${s.then?.length ?? 0} / 거짓 ${s.else?.length ?? 0}`;
      case 'loop': return `반복 ${s.count}회 (${s.body?.length ?? 0}단계)`;
      case 'waitProcess': return `프로세스 '${s.processName ?? ''}' ${s.processState === 'exited' ? '종료' : '실행'} 대기 (최대 ${Math.round((s.timeoutMs || 0) / 1000)}s)`;
      case 'waitMedia': return `미디어 ${s.mediaStatus ?? ''} 대기`;
      case 'page': return '페이지 → ' + (p.pages.find(x => x.pageId === s.pageId)?.name || s.pageId || '');
      case 'log': return '로그: ' + (s.message ?? '');
      case 'confirm': return '사용자 확인: ' + (s.message ?? '');
      case 'group': return `그룹 (${s.body?.length ?? 0}단계)`;
      case 'macro': return '매크로 호출: ' + (p.macros.find(m => m.macroId === s.macroId)?.name || s.macroId || '');
      default: return '중단';
    }
  };
  const render = () => {
    listEl.innerHTML = '';
    if (!P().macros.length) listEl.append(h('div', { class: 'empty' }, ic('zap'), '매크로가 없습니다.'));
    P().macros.forEach(m => { const li = h('div', { class: 'li' + (m.macroId === macroId ? ' on' : '') }, h('span', { class: 'ic' }, ic('zap')), h('span', { class: 'tx' }, h('strong', null, m.name), h('small', null, `${countSteps(m.steps)}단계 · 제한 ${m.timeoutSec}s`))); li.onclick = () => { macroId = m.macroId; path = []; stepIndex = -1; render(); }; listEl.append(li); });
    keepFocus(editor, renderEditor);
  };
  const renderEditor = () => {
    editor.innerHTML = '';
    const m = M(); if (!m) { editor.append(h('div', { class: 'empty' }, ic('zap'), '왼쪽에서 매크로를 선택하거나 새로 만드세요.')); return; }
    editor.append(field('이름', text(m.name, v => edit('매크로 이름', mm => mm.name = v))),
      field('전체 제한(초)', num(m.timeoutSec, v => edit('제한 시간', mm => mm.timeoutSec = Math.round(clamp(v ?? 300, 1, 86400))))),
      field('장시간 실행', toggle('5분 초과 허용', m.allowLongRunning, v => edit('장시간', mm => mm.allowLongRunning = v))),
      row(btn('저장 후 실제 테스트 실행', async () => {
        if (!await ask('매크로 테스트', `'${m.name}' 매크로를 이 PC에서 실제로 실행합니다. 계속할까요?`, { ok: '실행', icon: 'test' })) return;
        await doc.save();
        const r = await T('action.test', { action: mk.action({ actionId: 'studio-test', type: 'macro.run', args: { macroId: m.macroId }, riskClass: 'medium' }) }, 3600000);
        if (r) info('매크로 결과', `${r.status} ${r.code ?? ''}\n${r.message ?? ''}\n${r.data ? JSON.stringify(r.data) : ''}`, { icon: r.status === 'SUCCESS' ? 'check' : 'warn' });
      }, { cls: 'primary', icon: 'test' }),
        btn('실행 중 취소', () => T('macro.cancel', { macroId: m.macroId }), { icon: 'x' }),
        btn('버튼으로 만들기', () => { addTile({ kind: 'action', label: m.name, iconRef: 'builtin:star' }, mk.action({ type: 'macro.run', name: m.name, args: { macroId: m.macroId }, riskClass: 'medium' })); toast('매크로 버튼을 추가했습니다', 'ok'); }, { icon: 'plus' }),
        btn('삭제', async () => { if (await ask('매크로 삭제', `'${m.name}'을(를) 삭제할까요?`, { danger: true, ok: '삭제' })) { const id = macroId; doc.mutate('매크로 삭제', p => p.macros = p.macros.filter(x => x.macroId !== id)); macroId = null; } }, { cls: 'danger', icon: 'trash' })));
    const crumbs = h('div', { class: 'crumbs', style: { margin: '16px 0 10px' } }, h('button', { onclick: () => { path = []; stepIndex = -1; renderEditor(); } }, '단계'));
    path.forEach((s, i) => crumbs.append(ic('chevron'), h('button', { onclick: () => { path = path.slice(0, i + 1); stepIndex = -1; renderEditor(); } }, s.label)));
    editor.append(h('div', { class: 'sep' }), crumbs);
    const steps = listAt(m, path);
    const sl = h('div', { class: 'steps' });
    if (!steps.length) sl.append(h('div', { class: 'empty' }, '단계가 없습니다. 아래에서 단계를 추가하세요.'));
    steps.forEach((s, i) => { const k = STEP_KINDS.find(x => x[0] === s.kind) || STEP_KINDS[0]; const el = h('div', { class: 'step' + (i === stepIndex ? ' on' : ''), style: { '--i': i } }, h('span', { class: 'n' }, i + 1), h('span', { class: 'k', style: { background: k[3] } }, ic(k[2])), h('span', { class: 'd' }, describe(s))); el.onclick = () => { stepIndex = i; renderEditor(); }; sl.append(el); });
    editor.append(sl, h('div', { class: 'row', style: { marginTop: '10px' } },
      select([['', '＋ 단계 추가…'], ...STEP_KINDS.map(k => [k[0], k[1]])], '', v => {
        if (!v) return;
        edit('단계 추가', (_, l) => l.push(mk.step({ kind: v, actionId: v === 'action' ? P().actions[0]?.actionId ?? null : null, delayMs: v === 'delay' ? 1000 : 0, then: v === 'condition' ? [] : undefined, else: v === 'condition' ? [] : undefined, body: v === 'loop' || v === 'group' ? [] : undefined, count: v === 'loop' ? 2 : 1 })));
        stepIndex = steps.length;
      }),
      btn('', () => moveStep(-1), { cls: 'sm icon', icon: 'up', tip: '위로' }), btn('', () => moveStep(1), { cls: 'sm icon', icon: 'down', tip: '아래로' }),
      btn('단계 삭제', () => { const i = stepIndex; if (i >= 0) edit('단계 삭제', (_, l) => l.splice(i, 1)); stepIndex = -1; }, { cls: 'sm danger', icon: 'trash' })));
    if (stepIndex >= 0 && stepIndex < steps.length) stepEditor(steps[stepIndex], stepIndex);
  };
  const moveStep = d => { const i = stepIndex, j = i + d; edit('단계 순서', (_, l) => { if (i >= 0 && j >= 0 && j < l.length) [l[i], l[j]] = [l[j], l[i]]; }); stepIndex = Math.max(0, j); };
  const enter = (label, index, key) => { edit('하위 단계', (_, l) => { l[index][key] ||= []; }); path = [...path, { index, key, label: `${index + 1}.${label}` }]; stepIndex = -1; renderEditor(); };
  const stepEditor = (s, index) => {
    const E2 = (w, f) => edit(w, (_, l) => f(l[index]));
    const box = h('div', { class: 'actbox', style: { marginTop: '14px' } }, h('div', { class: 'eyebrow', style: { marginBottom: '10px' } }, '선택한 단계'));
    const p = P();
    switch (s.kind) {
      case 'action':
        box.append(field('액션', select(p.actions.map(a => [a.actionId, `${a.name || a.actionId} · ${a.type}`]), s.actionId ?? null, v => E2('단계 액션', x => x.actionId = v))),
          field('실패 시', select([['STOP', '중단 (STOP)'], ['CONTINUE', '계속 (CONTINUE)'], ['RETRY_SAFE', '안전 재시도 (멱등 동작만)']], s.onFailure, v => E2('실패 정책', x => x.onFailure = v))),
          field('재시도 횟수', num(s.retries, v => E2('재시도', x => x.retries = Math.round(clamp(v ?? 2, 0, 5))))),
          field('단계 제한 ms', num(s.timeoutMs, v => E2('단계 제한', x => x.timeoutMs = Math.round(clamp(v ?? 30000, 100, 3600000))))));
        if (!p.actions.length) box.append(dim('먼저 조작대 편집에서 버튼 동작을 만들어 주세요.'));
        break;
      case 'delay': box.append(field('지연 ms', num(s.delayMs, v => E2('지연', x => x.delayMs = Math.round(clamp(v ?? 1000, 0, 600000)))))); break;
      case 'condition':
        box.append(field('필드', text(s.condition?.field, v => E2('조건 필드', x => (x.condition ||= { op: 'eq' }).field = v))),
          dim('예: sensor:cpu.usage.total, process.running:chrome, media.status, audio.muted, foreground.app, time.hour, device.online'),
          field('연산자', select(['eq', 'ne', 'gt', 'ge', 'lt', 'le', 'contains', 'exists'].map(o => [o, o]), s.condition?.op ?? 'eq', v => E2('연산자', x => (x.condition ||= { field: '' }).op = v))),
          field('값', text(s.condition?.value == null ? '' : JSON.stringify(s.condition.value), v => E2('조건 값', x => (x.condition ||= { field: '', op: 'eq' }).value = parseVal(v)))),
          row(btn('참일 때 단계 →', () => enter('참', index, 'then'), { cls: 'sm' }), btn('거짓일 때 단계 →', () => enter('거짓', index, 'else'), { cls: 'sm' })));
        break;
      case 'loop': box.append(field('반복 횟수', num(s.count, v => E2('반복', x => x.count = Math.round(clamp(v ?? 1, 0, 100))))), btn('반복할 단계 편집 →', () => enter('반복', index, 'body'), { cls: 'sm' })); break;
      case 'group': box.append(btn('그룹 단계 편집 →', () => enter('그룹', index, 'body'), { cls: 'sm' })); break;
      case 'waitProcess':
        box.append(field('프로세스 이름', text(s.processName, v => E2('프로세스', x => x.processName = v))),
          field('기다릴 상태', select([['running', '실행됨'], ['exited', '종료됨']], s.processState ?? 'running', v => E2('상태', x => x.processState = v))),
          field('최대 대기 ms', num(s.timeoutMs, v => E2('대기', x => x.timeoutMs = Math.round(clamp(v ?? 30000, 500, 3600000)))))); break;
      case 'waitMedia':
        box.append(field('미디어 상태', select([['Playing', '재생 중'], ['Paused', '일시정지'], ['Stopped', '정지']], s.mediaStatus ?? 'Playing', v => E2('미디어', x => x.mediaStatus = v))),
          field('최대 대기 ms', num(s.timeoutMs, v => E2('대기', x => x.timeoutMs = Math.round(clamp(v ?? 30000, 500, 3600000)))))); break;
      case 'page': box.append(field('페이지', select(doc.pagesSorted().map(x => [x.pageId, x.name]), s.pageId ?? null, v => E2('페이지', x => x.pageId = v)))); break;
      case 'log': case 'confirm': box.append(field('메시지', text(s.message, v => E2('메시지', x => x.message = v)))); break;
      case 'macro': box.append(field('매크로', select(p.macros.filter(m => m.macroId !== macroId).map(m => [m.macroId, m.name]), s.macroId ?? null, v => E2('매크로', x => x.macroId = v)))); break;
      default: box.append(dim('이 단계에서 매크로 실행을 멈춥니다.'));
    }
    editor.append(box);
  };
  scope.onDoc(render);
  render();
}

// ════════════════════════ AUTOMATION ════════════════════════
const TRIGGERS = [['foreground.app.changed', '전면 앱 변경'], ['process.started', '프로세스 시작'], ['process.exited', '프로세스 종료'], ['media.playback.changed', '미디어 재생 상태'], ['sensor.threshold', '센서 임계값'],
  ['time.schedule', '시각/요일'], ['session.locked', 'PC 잠김'], ['session.unlocked', 'PC 잠금 해제'], ['device.connected', '태블릿 연결'], ['device.disconnected', '태블릿 연결 끊김'], ['tablet.charging.changed', '태블릿 충전 변경'], ['script.exited', '등록 스크립트 종료']];
function parseCond(line) {
  const m = line.trim().match(/^(\S+)\s+(eq|ne|gt|ge|lt|le|contains|exists)\s*(.*)$/); if (!m) return null;
  return { field: m[1], op: m[2], value: parseVal(m[3]) };
}
async function AutomationView(root, scope) {
  await refreshCache().catch(() => { });
  const st = await E('status.get');
  let ruleId = null;
  const listEl = h('div', { class: 'list' }), editor = h('div'), log = h('div', { class: 'timeline' });
  root.append(head('AUTOMATION', '자동화', '실제 Windows 이벤트(전면 앱, 프로세스, 미디어, 센서, 시간, 잠금, 태블릿 연결·충전, 스크립트 종료)로 동작하는 결정론적 규칙 엔진입니다. AI/인터넷 불필요. 직접 활성화하지 않은 규칙은 PC를 변경하지 않습니다.'),
    h('div', { class: 'card', style: { marginBottom: '14px' } }, h('div', { class: 'row', style: { gap: '28px' } },
      toggle('자동화 일시정지', st?.automationPaused === true, v => T('automation.setPaused', { paused: v })),
      toggle('페이지 수동 고정 (자동 전환 금지)', st?.manualPinned === true, v => T('deck.setPinned', { pinned: v })))),
    h('div', { class: 'split2' }, h('div', { class: 'card' }, btn('새 규칙', () => { const id = newId('r'); doc.mutate('규칙 추가', p => p.rules.push(mk.rule({ ruleId: id, name: '새 규칙', actions: [{ type: 'deck.page.select', pageId: p.homePageId }] }))); ruleId = id; }, { cls: 'primary', icon: 'plus' }), h('div', { style: { height: '12px' } }), listEl), h('div', { class: 'card' }, editor)),
    cardH('규칙 실행 로그 (감지 · 결정 · 결과)', 'list', null, log));
  const R = () => P().rules.find(r => r.ruleId === ruleId);
  const E2 = (w, f) => { const id = ruleId; doc.mutate(w, p => f(p.rules.find(r => r.ruleId === id))); };
  const render = () => {
    listEl.innerHTML = '';
    if (!P().rules.length) listEl.append(h('div', { class: 'empty' }, ic('refresh'), '규칙이 없습니다.'));
    [...P().rules].sort((a, b) => b.priority - a.priority).forEach(r => {
      const sw = toggle('', r.enabled, v => { const id = r.ruleId; doc.mutate('활성', p => { const x = p.rules.find(q => q.ruleId === id); x.enabled = v; if (v) x.needsReview = false; }); });
      sw.onclick = e => e.stopPropagation();
      const li = h('div', { class: 'li' + (r.ruleId === ruleId ? ' on' : '') + (r.enabled ? '' : ' off') }, h('span', { class: 'tx' }, h('strong', null, r.name), h('small', null, `${TRIGGERS.find(t => t[0] === r.trigger.type)?.[1] || r.trigger.type} · 우선순위 ${r.priority}${r.needsReview ? ' · 검토 필요' : ''}`)), sw);
      li.onclick = () => { ruleId = r.ruleId; render(); };
      listEl.append(li);
    });
    keepFocus(editor, renderEditor);
  };
  const renderEditor = () => {
    editor.innerHTML = '';
    const r = R(); if (!r) { editor.append(h('div', { class: 'empty' }, ic('refresh'), '규칙을 선택하거나 새로 만드세요.')); return; }
    const tr = r.trigger;
    editor.append(field('이름', text(r.name, v => E2('이름', x => x.name = v))),
      h('div', { class: 'row', style: { gap: '22px', margin: '4px 0 12px' } },
        toggle('활성화', r.enabled, v => E2('활성', x => { x.enabled = v; if (v) x.needsReview = false; })),
        toggle('수동 페이지 선택 존중 (30초 유예)', r.respectManualOverride, v => E2('수동 존중', x => x.respectManualOverride = v)),
        toggle('고위험 동작 허용 (종료·스크립트 등)', r.allowHighRisk, async (v, inp) => { if (v && !await ask('고위험 자동화', '이 규칙이 확인 없이 고위험 동작을 실행하도록 허용할까요?', { danger: true, ok: '허용' })) { inp.checked = false; return; } E2('고위험', x => x.allowHighRisk = v); })),
      field('우선순위', num(r.priority, v => E2('우선순위', x => x.priority = Math.round(v ?? 50)))),
      field('디바운스 ms', num(r.debounceMs, v => E2('디바운스', x => x.debounceMs = Math.round(clamp(v ?? 1500, 0, 60000))))),
      field('쿨다운 ms', num(r.cooldownMs, v => E2('쿨다운', x => x.cooldownMs = Math.round(clamp(v ?? 10000, 0, 3600000))))),
      h('div', { class: 'sep' }), h('div', { class: 'eyebrow', style: { marginBottom: '10px' } }, '트리거'),
      field('종류', select(TRIGGERS, tr.type, v => E2('트리거', x => x.trigger = { type: v, durationSec: 0 }))));
    switch (tr.type) {
      case 'foreground.app.changed': case 'process.started': case 'process.exited':
        editor.append(field('프로세스 이름', text(tr.processName, v => E2('프로세스', x => x.trigger.processName = v || null))), dim('예: chrome, Code, eldenring (확장자 생략 가능)')); break;
      case 'media.playback.changed': editor.append(field('상태', select([['Playing', '재생 시작'], ['Paused', '일시정지'], ['Stopped', '정지']], tr.mediaStatus ?? 'Playing', v => E2('미디어', x => x.trigger.mediaStatus = v)))); break;
      case 'sensor.threshold':
        editor.append(field('센서', select(S.sensors.map(s => [s.id, `${s.id} — ${s.name}`]), tr.sensorId ?? '', v => E2('센서', x => x.trigger.sensorId = v))),
          field('조건', select([['gt', '초과'], ['lt', '미만']], tr.op ?? 'gt', v => E2('연산', x => x.trigger.op = v))),
          field('임계값', num(tr.threshold, v => E2('임계', x => x.trigger.threshold = v))),
          field('지속(초)', num(tr.durationSec, v => E2('지속', x => x.trigger.durationSec = Math.round(clamp(v ?? 0, 0, 3600)))))); break;
      case 'time.schedule':
        editor.append(field('시각 HH:mm', text(tr.time, v => E2('시각', x => x.trigger.time = v))),
          field('요일', h('div', { class: 'row' }, ['일', '월', '화', '수', '목', '금', '토'].map((d, i) => { const on = (tr.days || []).includes(i); return btn(d, () => E2('요일', x => { const s = new Set(x.trigger.days || []); s.has(i) ? s.delete(i) : s.add(i); x.trigger.days = [...s].sort(); }), { cls: 'xs ' + (on ? 'primary' : '') }); }))),
          dim('PC 절전 중 지나간 시각은 실행하지 않습니다 (현지 시간 기준, DST 반영). 요일을 비우면 매일.')); break;
      case 'script.exited':
        editor.append(field('스크립트 동작', select(P().actions.filter(a => a.type === 'script.run').map(a => [a.actionId, a.name || a.actionId]), tr.actionId ?? null, v => E2('스크립트', x => x.trigger.actionId = v))),
          field('종료 코드 (비우면 모두)', num(tr.exitCode, v => E2('종료 코드', x => x.trigger.exitCode = v == null ? null : Math.round(v))))); break;
    }
    editor.append(h('div', { class: 'sep' }), h('div', { class: 'eyebrow', style: { marginBottom: '10px' } }, '추가 조건'),
      field('결합', seg([['AND', '모두 (AND)'], ['OR', '하나라도 (OR)']], r.conditionMode, v => E2('결합', x => x.conditionMode = v))),
      field('조건 (줄 단위)', text(r.conditions.map(c => `${c.field} ${c.op} ${c.value == null ? '' : JSON.stringify(c.value)}`.trim()).join('\n'), v => E2('조건', x => x.conditions = v.split('\n').map(parseCond).filter(Boolean)), { multi: true }), 'top'),
      dim('형식: 필드 연산자 값 — 예: device.online eq true / sensor:gpu.nv.0.load gt 50 / time.hour ge 22'),
      h('div', { class: 'sep' }), h('div', { class: 'eyebrow', style: { marginBottom: '10px' } }, '실행할 작업'));
    r.actions.forEach((a, idx) => {
      const rw = h('div', { class: 'row', style: { marginBottom: '8px', flexWrap: 'nowrap' } },
        select([['deck.page.select', '태블릿 페이지 전환'], ['action.run', '동작 실행'], ['macro.run', '매크로 실행'], ['notify', '알림 표시']], a.type, v => E2('작업 종류', x => x.actions[idx] = { type: v, pageId: v === 'deck.page.select' ? P().homePageId : null })));
      if (a.type === 'deck.page.select') rw.append(select(doc.pagesSorted().map(p => [p.pageId, p.name]), a.pageId ?? null, v => E2('페이지', x => x.actions[idx].pageId = v)));
      if (a.type === 'action.run') rw.append(select(P().actions.map(x => [x.actionId, `${x.name || x.actionId} · ${x.type}`]), a.actionId ?? null, v => E2('동작', x => x.actions[idx].actionId = v)));
      if (a.type === 'macro.run') rw.append(select(P().macros.map(x => [x.macroId, x.name]), a.macroId ?? null, v => E2('매크로', x => x.actions[idx].macroId = v)));
      if (a.type === 'notify') rw.append(text(a.message, v => E2('메시지', x => x.actions[idx].message = v)));
      rw.append(btn('', () => E2('작업 삭제', x => x.actions.splice(idx, 1)), { cls: 'sm icon danger', icon: 'x' }));
      editor.append(rw);
    });
    editor.append(row(btn('작업 추가', () => E2('작업 추가', x => x.actions.push({ type: 'notify', message: r.name })), { cls: 'sm', icon: 'plus' }),
      btn('테스트 이벤트 (매칭만)', async () => {
        const res = await T('automation.testEvent', { type: tr.type, processName: tr.processName ?? null, mediaStatus: tr.mediaStatus ?? null });
        if (res) info('테스트 이벤트', '이 이벤트와 일치하는 적용 중 규칙: ' + (res.map(x => x.name).join(', ') || '(없음)') + "\n(적용 전 초안 변경 사항은 '태블릿에 적용' 후 반영됩니다)");
      }, { cls: 'sm', icon: 'test' }),
      btn('규칙 삭제', async () => { if (!await ask('규칙 삭제', `'${r.name}'을(를) 삭제할까요?`, { danger: true, ok: '삭제' })) return; const id = ruleId; doc.mutate('규칙 삭제', p => p.rules = p.rules.filter(x => x.ruleId !== id)); ruleId = null; }, { cls: 'sm danger', icon: 'trash' })));
  };
  scope.onDoc(render); render();
  scope.timer(async () => {
    const l = await E('automation.log');
    log.innerHTML = '';
    (l || []).slice(0, 40).forEach((x, i) => log.append(h('div', { class: 'tl', style: { '--i': i } }, h('time', null, hhmmss(x.utc)), h('i', { class: /reject|skip|block|fail/i.test(x.decision) ? 'warn' : '' }), h('span', null, h('b', null, x.ruleName), `${x.event} → ${x.decision} ${x.detail ?? ''}`))));
    if (!l?.length) log.append(dim('아직 기록이 없습니다.'));
  }, 3000);
}

// ════════════════════════ THEMES ════════════════════════
function themePreview(t) {
  const k = t.tokens;
  const tiles = [['play', 0], ['volume', 0], ['chip', 1], ['moon', 0], ['gamepad', 0], ['globe', 0], ['record', 0]];
  return h('div', { class: 'tprev', style: { background: k.background, '--tr': Math.min(k.radius, 18) + 'px' } }, tiles.map(([n, wide], i) =>
    h('i', { class: wide ? 'wide' : '', style: { background: k.surface, color: i === 2 ? k.success : k.accent, boxShadow: k.glow || k.outline ? `0 0 0 1.5px ${k.accent}88${k.glow ? `, 0 0 14px -4px ${k.accent}` : ''}` : '0 6px 14px -8px rgba(0,0,0,.5)' } }, ic(n))));
}
async function ThemesView(root, scope) {
  const wrap = h('div');
  root.append(head('APPEARANCE', '테마', '페이지마다 다른 테마를 적용할 수 있습니다. 우선순위: 타일 스타일 > 페이지 테마 > 기본 테마. 색상만으로 상태를 표현하지 않도록 태블릿은 아이콘·텍스트도 함께 표시합니다.'), wrap);
  const render = () => {
    wrap.innerHTML = '';
    const all = new Map(S.catalog.themes.map(t => [t.themeId, t])); for (const t of P().themes || []) all.set(t.themeId, t);
    const usedOn = id => P().pages.filter(p => p.themeId === id).length;
    const grid = h('div', { class: 'grid g2' });
    [...all.values()].forEach((t, i) => {
      const id = t.themeId, builtin = S.catalog.themeIds.includes(id);
      const k = t.tokens;
      const c = h('div', { class: 'card hover', style: { '--i': i } }, h('div', { class: 'row between' }, h('h3', null, ic('palette'), t.name), h('span', { class: 'chip' + (usedOn(id) ? ' accent' : '') }, usedOn(id) ? `${usedOn(id)}개 페이지 사용 중` : builtin ? '기본 제공' : '사용자 테마')),
        themePreview(t),
        h('div', { class: 'row between' }, h('div', { class: 'swatches' }, [k.background, k.surface, k.accent, k.text, k.success, k.warning, k.danger].map(cv => h('i', { style: { background: cv }, title: cv }))),
          h('span', { class: 'dim tiny' }, `radius ${k.radius} · ${t.motion.pageTransition} ${t.motion.durationMs}ms${k.glow ? ' · glow' : ''}${k.rgb ? ' · RGB' : ''}`)),
        h('div', { class: 'row', style: { marginTop: '12px' } },
          btn('현재 페이지에 적용', () => { const pid = doc.pageId; doc.mutate('테마 적용', p => p.pages.find(x => x.pageId === pid).themeId = id); toast(`'${doc.page?.name}'에 ${t.name} 적용`, 'ok'); }, { cls: 'sm primary' }),
          btn('모든 페이지', () => doc.mutate('전체 테마', p => p.pages.forEach(x => x.themeId = id)), { cls: 'sm' }),
          btn('복제하여 편집', () => { const cpy = structuredClone(t); cpy.themeId = newId('th'); cpy.name = t.name + ' 사용자'; doc.mutate('테마 복제', p => (p.themes ||= []).push(cpy)); }, { cls: 'sm', icon: 'dup' })));
      if (!builtin) {
        const E2 = (w, f) => doc.mutate(w, p => f(p.themes.find(x => x.themeId === id)));
        const ed = h('details', { class: 'adv', open: i === all.size - 1 && !builtin }, h('summary', null, '테마 편집'));
        ed.append(field('이름', text(t.name, v => E2('테마 이름', x => x.name = v))));
        for (const [label, key] of [['배경', 'background'], ['표면', 'surface'], ['표면2', 'surfaceAlt'], ['글자', 'text'], ['보조 글자', 'textDim'], ['액센트', 'accent'], ['성공', 'success'], ['경고', 'warning'], ['위험', 'danger']])
          ed.append(field(label, color(k[key], v => E2('테마 색', x => x.tokens[key] = v || '#000000'))));
        ed.append(field('모서리 radius', num(k.radius, v => E2('radius', x => x.tokens.radius = Math.round(clamp(v ?? 18, 4, 32))))),
          field('간격', num(k.spacing, v => E2('간격', x => x.tokens.spacing = Math.round(clamp(v ?? 10, 4, 24))))),
          field('글자 배율', num(k.fontScale, v => E2('글자', x => x.tokens.fontScale = clamp(v ?? 1, .7, 1.6)))),
          h('div', { class: 'row', style: { gap: '18px', margin: '6px 0 10px' } }, toggle('글로우', k.glow, v => E2('글로우', x => x.tokens.glow = v)), toggle('RGB', k.rgb, v => E2('RGB', x => x.tokens.rgb = v)), toggle('윤곽선', k.outline, v => E2('윤곽', x => x.tokens.outline = v)), toggle('밝은 테마', k.light, v => E2('밝은', x => x.tokens.light = v))),
          field('페이지 전환', select([['slide', '슬라이드'], ['fade', '페이드'], ['spring', '스프링'], ['parallax', '패럴랙스'], ['flip', '3D 플립']], t.motion.pageTransition, v => E2('전환', x => x.motion.pageTransition = v))),
          field('전환 시간 ms', num(t.motion.durationMs, v => E2('시간', x => x.motion.durationMs = Math.round(clamp(v ?? 220, 120, 400))))),
          field('눌림 배율', num(t.motion.pressScale, v => E2('눌림', x => x.motion.pressScale = clamp(v ?? .96, .9, 1)))),
          btn('테마 삭제', () => { if (usedOn(id)) return info('테마 삭제', '사용 중인 페이지가 있습니다.', { icon: 'warn' }); doc.mutate('테마 삭제', p => p.themes = p.themes.filter(x => x.themeId !== id)); }, { cls: 'sm danger', icon: 'trash' }));
        c.append(ed);
      }
      grid.append(c);
    });
    grid.className = 'grid g2 stagger';
    wrap.append(grid);
  };
  scope.onDoc(() => keepFocus(root, render)); render();
}

// ════════════════════════ AMBIENT ════════════════════════
async function AmbientView(root, scope) {
  await refreshCache().catch(() => { });
  const left = h('div', { class: 'card' }), prev = h('div', { class: 'amb-prev' }), photos = h('div', { class: 'photos' });
  root.append(head('LIVING DECK', '대기 화면', '일정 시간 입력이 없으면 태블릿이 시계·센서·미디어·사진 화면으로 전환됩니다. 처음 터치는 조작대 복귀만 하며 PC 명령을 보내지 않습니다.'),
    h('div', { class: 'grid', style: { gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', alignItems: 'start' } }, left,
      h('div', { class: 'col', style: { gap: '14px', position: 'sticky', top: '0' } }, h('div', { class: 'card' }, h('h3', null, ic('eye'), '미리보기'), h('p', { class: 'sub' }, '태블릿의 실제 렌더링과 색·밝기를 근사한 미리보기입니다.'), prev), cardH('사진 (슬라이드쇼)', 'image', '선택한 사진이 순서대로 표시됩니다.', photos))));
  const E2 = (w, f) => doc.mutate(w, p => f(p.ambient));
  const render = () => {
    const a = P().ambient;
    left.innerHTML = '';
    const themes = [...S.catalog.themes, ...(P().themes || [])].filter((t, i, arr) => arr.findIndex(x => x.themeId === t.themeId) === i);
    left.append(h('h3', null, ic('moon'), '설정'),
      field('대기 화면 사용', toggle('', a.enabled, v => E2('대기 사용', x => x.enabled = v))),
      field('전환 시간', select([[60, '1분'], [180, '3분'], [300, '5분'], [600, '10분'], [1800, '30분']], a.timeoutSec, v => E2('전환 시간', x => x.timeoutSec = v))),
      field('모드', seg([['clock', '시계'], ['sensor', '센서'], ['media', '미디어'], ['slideshow', '사진'], ['video', '영상']], a.mode, v => E2('모드', x => x.mode = v))),
      field('대기 영상', select([[null, '(없음)'], ...S.assets.filter(x => x.mime.startsWith('video/')).map(x => [x.hash, x.name])], a.videoHash ?? null, v => E2('대기 영상', x => x.videoHash = v))),
      field('시계 스타일', seg([['digital', '디지털'], ['analog', '아날로그']], a.clockStyle, v => E2('시계', x => x.clockStyle = v))),
      field('센서 (최대 4)', text(a.sensorIds.join(', '), v => E2('센서', x => x.sensorIds = v.split(',').map(s => s.trim()).filter(Boolean).slice(0, 4)))),
      dim('예: cpu.usage.total, mem.load, gpu.nv.0.load, gpu.nv.0.temp', 'tiny'),
      field('슬라이드 간격(초)', num(a.slideSec, v => E2('슬라이드', x => x.slideSec = Math.round(clamp(v ?? 10, 3, 600))))),
      field('테마', select(themes.map(t => [t.themeId, t.name]), a.themeId, v => E2('테마', x => x.themeId = v))),
      field('밝기', rangeIn(a.brightness, .02, 1, v => E2('밝기', x => x.brightness = v))),
      field('야간 시작', text(a.nightStart, v => E2('야간 시작', x => x.nightStart = v))),
      field('야간 끝', text(a.nightEnd, v => E2('야간 끝', x => x.nightEnd = v))),
      field('야간 밝기', rangeIn(a.nightBrightness, .02, 1, v => E2('야간 밝기', x => x.nightBrightness = v))),
      field('저전력 기준 %', num(a.lowBatteryPercent, v => E2('저전력', x => x.lowBatteryPercent = Math.round(clamp(v ?? 20, 5, 80))))),
      field('화면 보호 이동', toggle('잔상 방지', a.burnInShift, v => E2('이동', x => x.burnInShift = v))),
      field('충전 중 켜짐', toggle('태블릿 설정과 함께 적용', a.keepOnWhileCharging, v => E2('충전 켜짐', x => x.keepOnWhileCharging = v))));
    photos.innerHTML = '';
    const imgs = S.assets.filter(x => x.mime.startsWith('image/'));
    if (!imgs.length) photos.append(h('div', { class: 'empty', style: { gridColumn: '1/-1' } }, "'미디어'에서 사진을 가져오세요."));
    for (const im of imgs) {
      const on = a.photoHashes.includes(im.hash);
      photos.append(h('div', { class: 'photo' + (on ? ' on' : ''), onclick: () => E2('사진', x => { const i = x.photoHashes.indexOf(im.hash); i >= 0 ? x.photoHashes.splice(i, 1) : x.photoHashes.push(im.hash); }) }, h('img', { src: assetUrl(im.hash), alt: '', loading: 'lazy' }), h('span', { class: 'check' + (on ? ' on' : '') })));
    }
    drawPreview();
  };
  let sensorVals = {};
  const drawPreview = () => {
    const a = P().ambient, t = [...S.catalog.themes, ...(P().themes || [])].find(x => x.themeId === a.themeId) || S.catalog.themes[0], k = t.tokens;
    prev.innerHTML = ''; prev.style.background = k.background; prev.style.color = k.text;
    const now = new Date(), hh = String(now.getHours()).padStart(2, '0'), mm = String(now.getMinutes()).padStart(2, '0');
    const content = h('div', { class: a.burnInShift ? 'shift' : '' });
    if (a.mode === 'slideshow' && a.photoHashes.length) { prev.append(h('img', { src: assetUrl(a.photoHashes[Math.floor(now / 1000 / a.slideSec) % a.photoHashes.length]), style: { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' } })); }
    else if (a.mode === 'video' && a.videoHash) prev.append(h('video', { src: assetUrl(a.videoHash), muted: true, autoplay: true, loop: true, style: { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' } }));
    else if (a.mode === 'sensor') content.append(h('div', { class: 'grid g2', style: { gap: '22px' } }, a.sensorIds.map(id => { const s = sensorVals[id]; const unit = S.sensors.find(x => x.id === id)?.unit || ''; return h('div', { style: { textAlign: 'center' } }, h('div', { style: { fontSize: '30px', fontWeight: 300, color: k.accent } }, s?.status === 'OK' ? fmtValue(s.v, unit) : s ? statusText(s.status) : '—'), h('div', { style: { fontSize: '11px', opacity: .6, letterSpacing: '.1em' } }, id)); })));
    else if (a.clockStyle === 'analog' || a.mode === 'clock' && a.clockStyle === 'analog') {
      const hr = (now.getHours() % 12 + now.getMinutes() / 60) * 30, mn = now.getMinutes() * 6, sc = now.getSeconds() * 6;
      content.append(svg(`<svg class="analog" viewBox="0 0 100 100"><circle cx="50" cy="50" r="46" fill="none" stroke="${k.textDim}" stroke-opacity=".35" stroke-width="1.5"/>${Array.from({ length: 12 }, (_, i) => `<line x1="50" y1="7" x2="50" y2="${i % 3 ? 10 : 13}" stroke="${k.text}" stroke-width="${i % 3 ? 1 : 2}" transform="rotate(${i * 30} 50 50)"/>`).join('')}<line x1="50" y1="50" x2="50" y2="27" stroke="${k.text}" stroke-width="3" stroke-linecap="round" transform="rotate(${hr} 50 50)"/><line x1="50" y1="50" x2="50" y2="15" stroke="${k.text}" stroke-width="2" stroke-linecap="round" transform="rotate(${mn} 50 50)"/><line x1="50" y1="56" x2="50" y2="12" stroke="${k.accent}" stroke-width="1" transform="rotate(${sc} 50 50)"/><circle cx="50" cy="50" r="2.4" fill="${k.accent}"/></svg>`));
    } else content.append(h('div', { class: 'clk' }, `${hh}:${mm}`, h('small', null, now.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' }))));
    if (a.mode === 'media') content.append(h('div', { class: 'dim small', style: { textAlign: 'center', marginTop: '14px', color: k.textDim } }, '♪ 현재 재생 정보 + 음악 시각화 (태블릿에서 실제 데이터로 표시)'));
    prev.append(content, h('div', { class: 'dimmer', style: { opacity: (1 - a.brightness) * .85 } }));
  };
  scope.onDoc(() => keepFocus(left, render)); render();
  scope.timer(async () => { const a = P().ambient; if (a.mode === 'sensor' && a.sensorIds.length) { const s = await E('sensors.snapshot', { ids: a.sensorIds }); sensorVals = Object.fromEntries((s?.sensors || []).map(x => [x.id, x])); } drawPreview(); }, 1000, false);
}
function rangeIn(v, lo, hi, commit) {
  const r = h('input', { type: 'range', min: lo, max: hi, step: .01, style: { flex: 1, accentColor: 'var(--accent)' } }); r.value = v;
  const out = h('span', { class: 'mono small', style: { width: '42px', textAlign: 'right' } }, Math.round(v * 100) + '%');
  r.addEventListener('input', () => out.textContent = Math.round(r.value * 100) + '%');
  r.addEventListener('change', () => commit(Number(r.value)));
  return h('div', { class: 'row', style: { flexWrap: 'nowrap' } }, r, out);
}

// ════════════════════════ CONNECT ════════════════════════
async function ConnectView(root, scope) {
  const wol = (await E('wol.adapters')) || [];
  const curWol = await E('settings.get', { key: 'wol.adapterId' });
  let expires = 0, total = 120;
  const qr = h('div', { class: 'qrbox' }, h('div', { class: 'ph' }, ic('qr'), 'QR 코드를 만들어 주세요'));
  const cdNum = h('span', null, '—');
  const cd = h('div', { class: 'cd' }, svg(`<svg viewBox="0 0 88 88"><defs><linearGradient id="cdg"><stop offset="0" stop-color="var(--accent)"/><stop offset="1" stop-color="var(--accent3)"/></linearGradient></defs><circle class="bgc" cx="44" cy="44" r="38"/><circle class="fg" cx="44" cy="44" r="38" stroke-dasharray="238.8" stroke-dashoffset="238.8"/></svg>`), cdNum);
  const manual = h('div', { class: 'col' });
  const devs = h('div', { class: 'col' }), net = h('dl', { class: 'kv' });
  const makeQr = async () => {
    const r = await E('pairing.start'); if (!r) return;
    qr.className = 'qrbox'; qr.innerHTML = '';
    qr.append(h('img', { src: await host('qr', { text: r.qr }), alt: '페어링 QR' }), h('div', { class: 'scan' }));
    expires = new Date(r.expiresAt).getTime(); total = Math.max(1, (expires - Date.now()) / 1000);
    manual.innerHTML = '';
    manual.append(h('div', { class: 'dim small' }, '카메라를 쓸 수 없으면 태블릿 ‘수동 연결’에 입력하세요 (QR과 같은 120초·1회용)'),
      h('dl', { class: 'kv', style: { marginTop: '6px' } }, h('dt', null, 'PC 주소'), h('dd', { class: 'mono' }, (r.addresses || []).join(' 또는 ')), h('dt', null, '포트'), h('dd', { class: 'mono' }, r.port), h('dt', null, '보안 지문'), h('dd', { class: 'mono tiny' }, r.fingerprint)),
      h('div', { style: { marginTop: '8px' } }, h('div', { class: 'dim tiny' }, '일회용 코드'), h('span', { class: 'code' }, r.shortCode)));
  };
  root.append(head('PAIRING', '연결 · 기기', null),
    stagger(h('div', { class: 'card' }, h('h3', null, ic('qr'), '새 태블릿 연결'), h('p', { class: 'sub' }, "태블릿 앱에서 'QR 스캔'을 누르고 아래 코드를 비추세요. QR은 120초 동안 한 번만 사용할 수 있으며 장기 비밀은 들어 있지 않습니다. 스캔 후 이 PC에 승인 창이 뜹니다."),
      h('div', { class: 'qrwrap' }, qr, h('div', { class: 'col', style: { gap: '16px' } }, h('div', { class: 'row', style: { gap: '18px' } }, cd, btn('QR 코드 만들기 / 새로 만들기', makeQr, { cls: 'primary', icon: 'qr' })), manual))),
      h('div', { class: 'grid g2', style: { marginTop: '14px' } }, cardH('등록된 기기', 'tablet', null, devs),
        h('div', { class: 'col', style: { gap: '14px' } }, cardH('네트워크 진단', 'wifi', null, net, h('div', { style: { height: '10px' } }), btn('방화벽·네트워크 프로필 확인', async () => {
          const r = await E('firewall.check', null, 30000);
          info('네트워크 진단', `[방화벽 규칙]\n${r?.rule}\n\n[네트워크 프로필]\n${r?.profiles}\n\n'Public(공용)'이면 집 네트워크인 경우에만 Windows 설정 > 네트워크에서 '개인'으로 바꿔 주세요. 방화벽 전체를 끄지 마세요.`, { icon: 'shield' });
        }, { icon: 'shield' })),
          cardH('Wake-on-LAN (PC 켜기)', 'power', "태블릿이 PC를 켤 때 사용할 유선 네트워크 카드를 선택하세요. BIOS의 'Wake on LAN/PCIe' 및 Windows 장치 관리자 NIC 전원 관리 옵션을 켜야 하며, 빠른 시작/ErP 설정에 따라 동작하지 않을 수 있습니다. WOL 패킷은 암호화되지 않는 LAN 신호입니다.",
            field('어댑터', select([['', '(자동: 연결된 유선 어댑터)'], ...wol.map(n => [n.id, `${n.name} · ${n.mac} · ${n.type} · ${n.iPv4 ?? ''}`])], curWol ?? '', v => T('settings.set', { key: 'wol.adapterId', value: v || null }))))))));
  const refreshDevices = async () => {
    const list = (await E('devices.list')) || [];
    devs.innerHTML = '';
    if (!list.length) devs.append(h('div', { class: 'empty' }, ic('tablet'), '등록된 기기가 없습니다.'));
    list.forEach((d, i) => {
      const revoked = d.revokedAt != null;
      devs.append(h('div', { class: 'devcard', style: { '--i': i } }, h('span', { class: 'dv' + (d.online ? ' on' : '') }),
        h('div', { style: { flex: 1, minWidth: 0 } }, h('strong', null, d.name, ' ', h('span', { class: 'chip ' + (d.online ? 'ok' : revoked ? 'danger' : '') }, d.online ? '연결됨' : revoked ? '해제됨' : '오프라인')),
          h('div', { class: 'dim tiny' }, `${d.model ?? ''} · 페어링 ${String(d.pairedAt ?? '').slice(0, 10)} · 최근 ${ymdhm(d.lastSeen)} · ${d.lastAddress ?? ''}`)),
        revoked ? btn('목록에서 삭제', async () => { await T('devices.forget', { deviceId: d.deviceId }); refreshDevices(); }, { cls: 'sm' })
          : btn('연결 해제', async () => {
            if (!await ask('기기 해제', `'${d.name}'의 인증을 철회할까요? 현재 연결이 즉시 끊기고, 다시 쓰려면 QR 페어링이 필요합니다.`, { danger: true, ok: '인증 철회' })) return;
            await T('devices.revoke', { deviceId: d.deviceId }); refreshDevices();
          }, { cls: 'sm danger', icon: 'logout' })));
    });
    const nd = await E('network.diagnostics');
    net.innerHTML = '';
    net.append(h('dt', null, '수신 포트'), h('dd', null, `TCP ${nd?.port} `, nd?.serverError ? h('span', { style: { color: 'var(--bad)' } }, '⚠ ' + nd.serverError) : h('span', { class: 'chip ok' }, '정상')),
      h('dt', null, 'LAN 주소'), h('dd', { class: 'mono' }, (nd?.addresses || []).join(', ')), h('dt', null, '서비스 검색'), h('dd', null, String(nd?.mdns ?? '')), h('dt', null, '활성 연결'), h('dd', null, String(nd?.sessions ?? 0)));
  };
  await refreshDevices();
  scope.timer(() => {
    if (!expires) return;
    const left = Math.max(0, (expires - Date.now()) / 1000);
    cdNum.textContent = left > 0 ? Math.ceil(left) : '만료';
    cd.querySelector('.fg').style.strokeDashoffset = String(238.8 * (1 - left / total));
    qr.classList.toggle('expired', left <= 0);
  }, 1000);
  scope.timer(refreshDevices, 3000, false);
  scope.on('device.connected', refreshDevices); scope.on('device.disconnected', refreshDevices);
}

// ════════════════════════ DATA ════════════════════════
async function DataView(root, scope) {
  const usage = h('div'), list = h('div', { class: 'list' });
  const fill = async () => {
    const u = await E('storage.usage');
    const parts = [['DB', u?.db, 'var(--accent)'], ['자산', u?.assets, 'var(--accent3)'], ['백업', u?.backups, 'var(--accent2)'], ['로그', u?.logs, 'var(--warn)']];
    const tot = parts.reduce((s, p) => s + (p[1] || 0), 0) || 1;
    usage.innerHTML = '';
    const bar = h('div', { class: 'bar', style: { height: '14px' } }, parts.map(p => h('i', { style: { width: '0%', background: p[2] } })));
    usage.append(h('div', { class: 'row between', style: { marginBottom: '10px' } }, h('div', { class: 'stat' }, h('div', { class: 'val' }, bytes(tot))), btn('폴더 열기', () => host('shell.reveal', { path: u?.dataRoot }), { cls: 'sm', icon: 'folder' })),
      bar, h('div', { class: 'legend' }, parts.map(p => h('span', { style: { '--c': p[2] } }, `${p[0]} ${bytes(p[1])}`)), h('span', { style: { '--c': 'var(--faint)' } }, `센서 기록 ${u?.telemetryRows ?? 0}행`)),
      dim('위치: ' + (u?.dataRoot ?? ''), 'tiny mono'));
    requestAnimationFrame(() => [...bar.children].forEach((el, i) => el.style.width = ((parts[i][1] || 0) / tot * 100) + '%'));
    list.innerHTML = '';
    const backups = (await E('backup.list')) || [];
    if (!backups.length) list.append(h('div', { class: 'empty' }, ic('backup'), '백업이 없습니다.'));
    backups.forEach((b, i) => list.append(h('div', { class: 'li', style: { cursor: 'default', animation: 'rise .4s var(--out) both', animationDelay: i * 30 + 'ms' } }, h('span', { class: 'ic' }, ic('backup')),
      h('span', { class: 'tx' }, h('strong', null, `${ymdhm(b.createdAt)} · ${b.kind}`), h('small', null, `${bytes(b.bytes)}${b.ok ? '' : ' · 파일 없음'}`)),
      h('span', { class: 'act' },
        btn('검증', async () => { const ok = await E('backup.verify', { backupId: b.backupId }); ok === true ? toast('무결성 확인됨 (SHA-256 일치)', 'ok') : toast('손상되었거나 파일이 없습니다', 'err'); }, { cls: 'xs', icon: 'shield' }),
        btn('복구…', async () => {
          const pv = await E('backup.preview', { backupId: b.backupId });
          if (!await ask('복구 미리보기', `이 백업으로 프로필을 복구할까요?\n\n${(pv?.profiles || []).map(p => '• ' + p).join('\n')}\n자산 ${pv?.assets}개\n\n현재 상태는 먼저 자동 백업됩니다. 기기 페어링은 유지됩니다.`, { danger: true, ok: '복구' })) return;
          const n = await T('backup.restore', { backupId: b.backupId }, 600000);
          if (n != null) { await doc.load(); info('복구 완료', `${n}개 프로필을 복구했습니다. 확인 후 '태블릿에 적용'을 누르세요.`); }
          await fill();
        }, { cls: 'xs', icon: 'refresh' }),
        btn('', async () => { if (await ask('백업 삭제', '백업 파일을 삭제할까요?', { danger: true, ok: '삭제' })) { await E('backup.delete', { backupId: b.backupId }); await fill(); } }, { cls: 'xs icon danger', icon: 'trash' })))));
  };
  root.append(head('DATA', '데이터 · 백업', null),
    stagger(cardH('저장 공간', 'database', null, usage),
      cardH('백업', 'backup', 'SQLite 일관성 스냅샷 + 사용 중 자산을 보존합니다. 기기 인증 정보·개인키·OBS 비밀번호는 백업에서 제외됩니다. 자동: 변경 시 하루 1회, 최근 7일 + 4주 보존. 복구 전 현재 상태를 자동 백업합니다.',
        h('div', { style: { marginBottom: '12px' } }, btn('지금 백업', async () => { await E('backup.create', null, 600000); toast('백업을 만들었습니다', 'ok'); await fill(); }, { cls: 'primary', icon: 'backup' })), list),
      cardH('프로필 내보내기 / 가져오기 (.traydeck)', 'download', '가져온 프로필의 스크립트·전원 동작·절대 경로·자동화 규칙은 검토 전까지 비활성화됩니다. 경로 순회·압축 폭탄·알 수 없는 항목은 거부합니다.',
        row(btn('현재 프로필 내보내기…', async () => {
          const path = await host('dialog.save', { fileName: `${P().name}_${stamp().slice(0, 8)}.traydeck`, filter: 'TRAY 프로필|*.traydeck' }); if (!path) return;
          await doc.save(); await E('profile.export', { path }, 600000); toast('내보냈습니다 (인증 정보·개인키 제외).', 'ok');
        }, { icon: 'download' }),
          btn('프로필 가져오기…', async () => {
            const f = await host('dialog.open', { filter: 'TRAY 프로필|*.traydeck' }); if (!f?.length) return;
            const r = await T('profile.import', { path: f[0] }, 600000); if (!r) return;
            info('가져오기 결과', `새 프로필로 가져왔습니다 (id ${r.profileId}).\n\n검토 전 비활성화된 항목:\n${(r.disabled || []).map(x => '• ' + x).join('\n') || '(없음)'}\n\n미설치 앱: ${(r.missingApps || []).join(', ') || '(없음)'}\n\n설정 > 프로필에서 전환할 수 있습니다.`);
          }, { icon: 'upload' })))));
  await fill();
}

// ════════════════════════ LOGS ════════════════════════
async function LogsView(root, scope) {
  let mode = 'audit', category = '';
  const out = h('div', { class: 'logview' });
  const search = text('', () => { }, { placeholder: '검색' }); search.addEventListener('input', () => tick());
  const line = (cls, ...parts) => h('div', { class: cls }, ...parts);
  const tick = async () => {
    const q = search.value.trim();
    const atBottom = out.scrollTop < 4;
    let rows = [];
    if (mode === 'audit') rows = ((await E('audit.recent', { n: 400, category: category || null, search: q || null })) || []).map(x => line(sevClass(x.severity) === 'error' ? 'e' : sevClass(x.severity) === 'warn' ? 'w' : '', h('span', { class: 't' }, new Date(x.ts).toLocaleString('ko-KR', { hour12: false }) + '  '), `${String(x.severity).padEnd(5)} `, h('span', { class: 'c' }, `[${x.category}] `), `${x.code} ${x.details ?? ''}`));
    else if (mode === 'engine') rows = ((await E('logs.tail', { lines: 500 })) || []).filter(s => !q || s.toLowerCase().includes(q.toLowerCase())).reverse().map(s => line(/"(Error|Critical)"|\berror\b/i.test(s) ? 'e' : /"Warning"/.test(s) ? 'w' : '', s));
    else if (mode === 'ledger') rows = ((await E('ledger.recent', { n: 200 })) || []).map(x => line(/FAIL|REJECT/.test(x.state) ? 'e' : '', h('span', { class: 't' }, x.ts + '  '), `${String(x.state).padEnd(16)} ${x.requestId} ${x.resultJson ?? ''}`));
    else rows = ((await E('sensors.health')) || []).map(x => line(x.ok ? '' : 'w', `${String(x.provider).padEnd(12)} ok=${x.ok} sensors=${x.sensorCount} readMs=${x.lastReadMs} ${x.message ?? ''}`));
    out.replaceChildren(...rows);
    if (!rows.length) out.append(line('t', '(기록 없음)'));
    if (atBottom) out.scrollTop = 0;
  };
  root.append(head('DIAGNOSTICS', '진단 · 로그', '토큰·개인키·입력 텍스트는 로그에 기록되지 않습니다. 진단 내보내기는 이 PC에 파일로만 저장되며 인터넷으로 업로드되지 않습니다.',
    btn('진단 내보내기…', async () => {
      const mask = await modal({ title: '진단 내보내기', msg: 'IP 주소와 사용자 경로를 가릴까요? (권장)', icon: 'download', cancelValue: null, buttons: [{ label: '취소', value: null, cls: 'ghost' }, { label: '가리지 않음', value: false }, { label: '가리기 (권장)', value: true, cls: 'primary' }] });
      if (mask == null) return;
      const path = await host('dialog.save', { fileName: `TRAY_diagnostics_${stamp()}.zip`, filter: 'ZIP|*.zip' }); if (!path) return;
      await host('diag.export', { path, mask }); toast('저장했습니다: ' + path, 'ok');
    }, { icon: 'download' })),
    h('div', { class: 'card', style: { marginBottom: '14px' } }, h('div', { class: 'row', style: { gap: '12px' } },
      seg([['audit', '이벤트 (감사)'], ['engine', '엔진 로그'], ['ledger', '명령 원장'], ['sensors', '센서 공급자']], mode, v => { mode = v; tick(); }),
      h('div', { style: { width: '160px' } }, select([['', '모든 분류'], ['pairing', '페어링'], ['sync', '동기화'], ['profile', '프로필'], ['alert', '경고'], ['security', '보안'], ['network', '네트워크'], ['backup', '백업']], '', v => { category = v; tick(); })),
      h('div', { class: 'search', style: { width: '220px' } }, ic('search'), search),
      toggle('상세 로그 (1시간 후 자동 해제)', false, v => T('logs.setVerbose', { enabled: v })))), out);
  scope.timer(tick, 3000);
}

// ════════════════════════ SETTINGS ════════════════════════
/** Weather (opt-in): Open-Meteo, free, no key. Only rounded coordinates are sent, every 15 min, while enabled. */
function weatherCard() {
  const box = h('div');
  (async () => {
    const [en, lat, lon, place] = await Promise.all(['weather.enabled', 'weather.lat', 'weather.lon', 'weather.place'].map(k => E('settings.get', { key: k })));
    const cur = h('div', { class: 'dim small', style: { margin: '6px 0 10px' } }, place ? `현재 위치: ${place} (${(+lat).toFixed(2)}, ${(+lon).toFixed(2)})` : '위치가 지정되지 않았습니다');
    const results = h('div', { class: 'list', style: { marginTop: '8px' } });
    const q = text('', () => { }, { placeholder: '도시 이름 (예: 서울, 부산, Tokyo)' });
    const search = async () => {
      if (!q.value.trim()) return;
      results.innerHTML = '';
      const r = await T('weather.geocode', { query: q.value.trim() }, 20000);
      if (!r?.length) { results.append(dim(r ? '검색 결과가 없습니다' : 'PC가 인터넷에 연결되어 있는지 확인해 주세요')); return; }
      for (const x of r) results.append(h('div', { class: 'li', onclick: async () => {
        const label = [x.name, x.admin, x.country].filter(Boolean).join(', ');
        await T('settings.set', { key: 'weather.lat', value: x.lat }); await T('settings.set', { key: 'weather.lon', value: x.lon });
        await T('settings.set', { key: 'weather.place', value: x.name }); await T('settings.set', { key: 'weather.enabled', value: true });
        cur.textContent = `현재 위치: ${label} (${x.lat.toFixed(2)}, ${x.lon.toFixed(2)})`; results.innerHTML = ''; toast(`날씨 위치를 ${x.name}(으)로 설정했습니다`, 'ok');
      } }, h('span', { class: 'ic' }, ic('pin')), h('span', { class: 'tx' }, h('strong', null, x.name), h('small', null, [x.admin, x.country].filter(Boolean).join(', ') + ` · ${x.lat.toFixed(2)}, ${x.lon.toFixed(2)}`))));
    };
    q.addEventListener('keydown', e => { if (e.key === 'Enter') search(); });
    box.append(toggle('날씨 사용 (PC가 15분마다 Open‑Meteo에 현재 날씨를 요청)', en === true, v => T('settings.set', { key: 'weather.enabled', value: v })), cur,
      h('div', { class: 'row', style: { flexWrap: 'nowrap' } }, h('div', { class: 'search', style: { flex: 1 } }, ic('search'), q), btn('검색', search, { cls: 'primary', icon: 'search' })), results);
  })();
  return cardH('날씨', 'wxcloud', '날씨 타일·대기 화면에 쓰입니다. 무료(Open‑Meteo, API 키·가입 불필요)이며, 켠 경우에만 고른 위치의 좌표(약 1km 단위로 반올림)만 전송합니다. 데이터 출처: Open‑Meteo.com (CC BY 4.0)', box);
}

async function SettingsView(root, scope) {
  const get = k => E('settings.get', { key: k });
  const set = (k, v) => T('settings.set', { key: k, value: v });
  const [auto, obs0, vis, port, grace, rawH, aggD, shot] = await Promise.all([E('autostart.get'), get('obs'), get('visualizer.enabled'), get('network.port'), get('automation.manualGraceSec'), get('history.rawHours'), get('history.aggDays'), get('screenshot.dir')]);
  const obs = obs0 && typeof obs0 === 'object' ? obs0 : { host: '127.0.0.1', port: 4455, password: null, enabled: false };
  const profBox = h('div', { class: 'list' });
  const fillProfiles = async () => {
    const profiles = (await E('profile.list')) || [];
    profBox.innerHTML = '';
    for (const p of profiles) profBox.append(h('div', { class: 'li' + (p.active ? ' on' : ''), style: { cursor: 'default' } }, h('span', { class: 'ic' }, ic(p.active ? 'check' : 'grid')), h('span', { class: 'tx' }, h('strong', null, p.name), h('small', null, `r${p.activeRevision}${p.active ? ' · 사용 중' : ''}`)),
      p.active ? null : h('span', { class: 'act' },
        btn('전환', async () => { await T('profile.switch', { profileId: p.profileId }); await doc.load(); toast('전환했습니다. 태블릿에 즉시 반영됩니다.', 'ok'); fillProfiles(); }, { cls: 'xs primary' }),
        btn('', async () => { if (await ask('프로필 삭제', `'${p.name}' 프로필을 삭제할까요?`, { danger: true, ok: '삭제' })) { await T('profile.delete', { profileId: p.profileId }); fillProfiles(); } }, { cls: 'xs icon danger', icon: 'trash' }))));
  };
  const intIn = (cur, lo, hi, key, def) => text(String(cur ?? def), async v => { const n = parseInt(v, 10); if (Number.isFinite(n)) { await set(key, clamp(n, lo, hi)); toast('저장했습니다', 'ok', 1500); } });
  root.append(head('PREFERENCES', '설정', null), stagger(
    h('div', { class: 'grid g2' },
      cardH('시작', 'power', 'Studio 창을 닫아도 엔진은 트레이에서 계속 동작합니다. 트레이 아이콘 메뉴에서 엔진을 종료할 수 있습니다.',
        toggle('Windows 로그인 시 엔진 자동 시작 (트레이)', auto === true, async (v, inp) => { const r = await E('autostart.set', { enabled: v }); if (r === v) toast('적용했습니다.', 'ok'); else { toast('적용하지 못했습니다.', 'err'); inp.checked = !v; } })),
      cardH('네트워크', 'wifi', '공개 인터넷에서의 원격 조작, 자동 포트 개방(UPnP)은 지원하지 않습니다. 사설 LAN 주소에서 온 연결만 허용합니다.',
        field('수신 포트 (TCP)', text(String(port ?? S.info.defaultPort), async v => { const n = parseInt(v, 10); if (n > 1024 && n < 65536) { await set('network.port', n); info('포트 변경', '엔진을 다시 시작하면 적용됩니다. 방화벽 규칙도 같은 포트로 맞춰야 합니다 (설치 프로그램이 43728을 등록).'); } else toast('1025~65535 사이로 입력하세요', 'err'); })))),
    cardH('OBS Studio 연동 (선택)', 'record', 'OBS > 도구 > WebSocket 서버 설정에서 서버를 켜고 비밀번호를 확인하세요. 비밀번호는 이 PC에만 저장되며 백업·내보내기에서 제외됩니다.',
      field('사용', toggle('', obs.enabled === true, async v => { obs.enabled = v; await set('obs', { ...obs }); })),
      field('호스트', text(obs.host, async v => { obs.host = v; await set('obs', { ...obs }); })),
      field('포트', text(String(obs.port ?? 4455), async v => { obs.port = parseInt(v, 10) || 4455; await set('obs', { ...obs }); })),
      field('비밀번호', text(obs.password == null ? '' : '********', async v => { if (v !== '********') { obs.password = v || null; await set('obs', { ...obs }); } }, { type: 'password' }))),
    h('div', { class: 'grid g2' },
      cardH('음악 시각화', 'wave', '동의한 경우에만, 태블릿에 시각화 타일이 보일 때만 분석합니다. 오디오는 녹음·저장하지 않고 32개 대역 레벨만 전송합니다. 무음이면 아무것도 그리지 않습니다.',
        toggle('PC 오디오 분석 허용 (WASAPI loopback)', vis === true, v => T('visualizer.setConsent', { enabled: v }))),
      cardH('자동화 · 기록', 'activity', '일부 설정은 엔진 재시작 후 적용됩니다.',
        field('수동 선택 후 유예(초)', intIn(grace, 0, 3600, 'automation.manualGraceSec', 30)),
        field('센서 상세 기록(시간)', intIn(rawH, 1, 720, 'history.rawHours', 24)),
        field('1분 집계 보존(일)', intIn(aggD, 1, 3650, 'history.aggDays', 30)),
        field('화면 캡처 폴더', text(shot ?? '', v => set('screenshot.dir', v || null))))),
    weatherCard(),
    cardH('프로필', 'grid', null, profBox, h('div', { class: 'row', style: { marginTop: '12px' } },
      btn('새 프로필 (기본 템플릿)', async () => { await T('profile.create', { name: '새 프로필', template: 'default' }); fillProfiles(); }, { icon: 'plus' }),
      btn('새 빈 프로필', async () => { await T('profile.create', { name: '빈 프로필', template: 'empty' }); fillProfiles(); }, { icon: 'plus' }))),
    cardH('정보', 'sparkle', null, h('dl', { class: 'kv' }, h('dt', null, 'Studio'), h('dd', null, `TRAY Control Deck Studio ${S.info.studioVersion} (HTML · WebView2)`), h('dt', null, '프로토콜'), h('dd', null, 'v' + S.info.protocol),
      h('dt', null, '무결성'), h('dd', null, '서명되지 않은 개인용 빌드일 수 있습니다 — 배포 SHA256SUMS.txt로 확인하세요.'), h('dt', null, '라이선스'), h('dd', null, '설치 폴더의 THIRD_PARTY_NOTICES.md'),
      h('dt', null, '클래식 UI'), h('dd', null, '문제가 있으면 바로가기 대상에 --classic 을 붙여 기존 화면으로 실행할 수 있습니다.')))));
  await fillProfiles();
}

export const VIEWS = {
  home: { render: HomeView }, library: { render: LibraryView }, sensors: { render: SensorsView }, media: { render: MediaView }, macros: { render: MacrosView },
  automation: { render: AutomationView }, themes: { render: ThemesView }, ambient: { render: AmbientView }, connect: { render: ConnectView },
  data: { render: DataView }, logs: { render: LogsView }, settings: { render: SettingsView },
};
