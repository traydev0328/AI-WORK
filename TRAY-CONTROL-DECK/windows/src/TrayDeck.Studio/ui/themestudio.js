// Theme Studio — gallery + deep theme editor. The preview uses the exact runtime the tablet uses (fx/themefx.js),
// so what you see here is what the tablet draws. Every edit is a doc.mutate (undo/redo, autosave, apply to tablet).
import { S, doc, E, T, host, h, ic, btn, field, text, num, select, toggle, seg, dim, toast, ask, info, modal, newId, assetUrl, refreshCache } from './core.js';
import { createFx, applyTheme, press, normalizeTheme, enter, BACKGROUNDS, OVERLAYS, SURFACES, SHAPES, ICON_STYLES, PRESSES, IDLES, TRANSITIONS, FONT_STACKS } from './fx/themefx.js';

const KO = {
  bg: { none: '없음', aurora: '오로라', stars: '별빛', warp: '워프', particles: '입자 네트워크', web: '거미줄', grid: '네온 그리드', matrix: '디지털 레인', rain: '비', snow: '눈', sakura: '벚꽃', embers: '불씨',
    bubbles: '기포', waves: '물결', hex: '헥사', circuit: '회로', nebula: '성운', lightning: '번개', plasma: '플라즈마', bokeh: '보케', fireflies: '반딧불', sunset: '레트로 선셋', glitch: '글리치', topo: '등고선' },
  ov: { none: '없음', scanlines: '스캔라인', vignette: '비네트', noise: '노이즈', crt: 'CRT', halftone: '하프톤' },
  surface: { solid: '단색', glass: '유리', gradient: '그라디언트', outline: '윤곽선', neon: '네온', holo: '홀로그램', metal: '금속', paper: '종이', comic: '코믹' },
  shape: { rounded: '둥근', pill: '알약', cut: '모서리 컷', sharp: '각진', blob: '블롭' },
  icon: { tint: '색조', glow: '발광', duotone: '듀오톤', mono: '단색' },
  press: { scale: '눌림만', ripple: '물결', burst: '폭발', shockwave: '충격파', glitch: '글리치', web: '거미줄', spark: '스파크', pixel: '픽셀' },
  idle: { none: '없음', float: '둥실', breathe: '숨쉬기', shimmer: '반짝임', scan: '스캔', pulse: '맥동' },
  tr: { slide: '슬라이드', fade: '페이드', spring: '스프링', flip: '3D 플립', parallax: '패럴랙스', zoom: '줌', cube: '큐브', glitch: '글리치' },
  font: { system: '기본', rounded: '둥근', mono: '고정폭', condensed: '좁은', serif: '명조', display: '디스플레이' },
};
const SAMPLE = [['play', '재생'], ['volume', '볼륨'], ['chip', 'CPU 42%', 2], ['gamepad', '게임'], ['globe', '브라우저'], ['record', '녹화'], ['moon', '절전'], ['zap', '매크로']];
const COLOR_KEYS = [['background', '배경'], ['surface', '타일 표면'], ['surfaceAlt', '표면 2'], ['text', '글자'], ['textDim', '보조 글자'], ['accent', '액센트'], ['accent2', '액센트 2'], ['accent3', '액센트 3'], ['success', '성공'], ['warning', '경고'], ['danger', '위험']];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const builtins = () => S.catalog.themes;
const isBuiltin = id => S.catalog.themeIds.includes(id);
const customs = () => (doc.P?.themes || []).filter(t => !isBuiltin(t.themeId));
const allThemes = () => [...builtins(), ...customs()];
const usage = id => (doc.P?.pages || []).filter(p => p.themeId === id).length + (doc.P?.ambient?.themeId === id ? 1 : 0);

export async function ThemeStudio(root, scope) {
  await refreshCache().catch(() => { });
  let editing = null; // themeId being edited (custom themes only)
  const fxs = [];
  scope.add(() => fxs.forEach(f => f.destroy()));
  const render = () => { fxs.forEach(f => f.destroy()); fxs.length = 0; root.innerHTML = ''; editing && customs().some(t => t.themeId === editing) ? editor(editing) : gallery(); };
  scope.onDoc(() => { if (!editing) render(); });

  // ───────── gallery ─────────
  function gallery() {
    editing = null;
    root.classList.remove('split');
    const q = text('', () => { }, { placeholder: '이름·태그 검색' });
    let tag = '';
    const tags = [...new Set(allThemes().flatMap(t => t.tags || []))].sort();
    const grid = h('div', { class: 'grid gauto', style: { '--min': '300px' } });
    const fill = () => {
      fxs.forEach(f => f.destroy()); fxs.length = 0; grid.innerHTML = '';
      const s = q.value.trim().toLowerCase();
      const list = allThemes().filter(t => (!tag || (t.tags || []).includes(tag)) && (!s || `${t.name} ${t.themeId} ${(t.tags || []).join(' ')}`.toLowerCase().includes(s)));
      list.forEach((t, i) => grid.append(card(t, i)));
      if (!list.length) grid.append(h('div', { class: 'empty', style: { gridColumn: '1/-1' } }, '검색 결과가 없습니다'));
    };
    q.addEventListener('input', fill);
    const tagBar = h('div', { class: 'row', style: { marginBottom: '14px' } }, [['', '전체'], ...tags.map(x => [x, x])].map(([v, l]) => {
      const b = btn(l, () => { tag = v; tagBar.querySelectorAll('.btn').forEach(x => x.classList.remove('primary')); b.classList.add('primary'); fill(); }, { cls: 'xs' + (v === tag ? ' primary' : '') }); return b;
    }));
    root.append(h('div', { class: 'page-head' }, h('div', null, h('div', { class: 'eyebrow' }, 'THEME STUDIO'), h('h1', null, '테마 스튜디오'),
      h('p', null, `내장 ${builtins().length}종 + 내 테마 ${customs().length}개. 카드에 마우스를 올리면 실제 애니메이션이 재생됩니다. 내장 테마는 '복제해 편집'으로 내 테마를 만들어 모든 값을 바꿀 수 있습니다.`)),
      h('div', { class: 'row' }, btn('랜덤 테마 생성', () => createFrom(randomTheme(), '랜덤 테마'), { icon: 'sparkle' }),
        btn('테마팩 가져오기…', importPack, { icon: 'upload' }), btn('새 테마', () => createFrom(builtins()[0], '새 테마'), { cls: 'primary', icon: 'plus' }))),
      h('div', { class: 'row', style: { marginBottom: '10px' } }, h('div', { class: 'search', style: { width: '280px' } }, ic('search'), q)), tagBar, grid);
    fill();
  }

  function card(t, i) {
    const nt = normalizeTheme(t), stage = h('div', { class: 'ts-stage' });
    applyTheme(stage, nt);
    stage.append(tilesEl(nt, true));
    let fx = createFx(stage, nt, { reduced: true, dpr: 1 }); fxs.push(fx); fx.start(); // one static frame
    stage.addEventListener('mouseenter', () => { fx.destroy(); fx = createFx(stage, nt, { dpr: 1, maxFps: 30, quality: 'balanced' }); fxs.push(fx); fx.start(); });
    stage.addEventListener('mouseleave', () => { fx.destroy(); fx = createFx(stage, nt, { reduced: true, dpr: 1 }); fxs.push(fx); fx.start(); });
    stage.addEventListener('pointerdown', e => { const tl = e.target.closest('.tdt'); if (tl) press(tl, e.clientX, e.clientY, nt); fx.touch(e.clientX, e.clientY); });
    const custom = !isBuiltin(t.themeId), used = usage(t.themeId);
    return h('div', { class: 'card hover ts-card', style: { '--i': i } }, stage,
      h('div', { class: 'ts-meta' }, h('div', null, h('strong', null, t.name), h('small', null, `${KO.bg[nt.fx.background]} · ${KO.surface[nt.tile.surface]} · ${KO.press[nt.motion.press]}${t.author && t.author !== 'TRAY' ? ' · by ' + t.author : ''}`)),
        h('span', { class: 'chip' + (used ? ' accent' : '') }, used ? `${used}곳 사용` : custom ? '내 테마' : '내장')),
      h('div', { class: 'row', style: { padding: '0 14px 14px' } },
        btn('현재 페이지에 적용', () => applyTo('page', t.themeId), { cls: 'xs primary' }),
        custom ? btn('편집', () => { editing = t.themeId; render(); }, { cls: 'xs', icon: 'settings' }) : btn('복제해 편집', () => createFrom(t, t.name + ' 커스텀'), { cls: 'xs', icon: 'dup' }),
        custom ? btn('', () => removeTheme(t), { cls: 'xs icon danger', icon: 'trash', tip: '삭제' }) : null));
  }

  function tilesEl(t, small) {
    const g = h('div', { class: 'ts-tiles' + (small ? ' small' : '') });
    SAMPLE.forEach(([icn, l, span], i) => {
      const el = h('div', { class: 'tdt', style: { '--i': i, gridColumn: span ? `span ${span}` : null } }, h('span', { class: 'tdi' }, ic(icn)), h('span', { class: 'tdl' }, l),
        t.motion.idle === 'shimmer' || t.motion.idle === 'scan' ? h('span', { class: 'tdidle' }) : null);
      el.addEventListener('pointerdown', e => { el.style.transform = `scale(${t.motion.pressScale})`; setTimeout(() => el.style.transform = '', 160); });
      g.append(el); enter(el, i);
    });
    return g;
  }

  // ───────── create / apply / delete ─────────
  function createFrom(base, name) {
    const t = structuredClone(normalizeTheme(base));
    t.themeId = newId('my-').slice(0, 14); t.name = name.slice(0, 60); t.author = t.author && t.author !== 'TRAY' ? t.author : '나'; t.formatVersion = 2;
    t.tags = [...new Set([...(base.tags || []), '커스텀'])].slice(0, 20);
    doc.mutate('테마 만들기', p => (p.themes ||= []).push(t));
    editing = t.themeId; render(); toast(`'${t.name}'을(를) 만들었습니다 — 모든 값을 바꿀 수 있습니다`, 'ok');
  }
  function applyTo(where, id) {
    const pid = doc.pageId;
    if (where === 'page') doc.mutate('테마 적용', p => { const pg = p.pages.find(x => x.pageId === pid); if (pg) pg.themeId = id; });
    else if (where === 'all') doc.mutate('전체 테마', p => p.pages.forEach(x => x.themeId = id));
    else doc.mutate('대기 화면 테마', p => p.ambient.themeId = id);
    toast(where === 'page' ? `'${doc.page?.name}' 페이지에 적용 — '태블릿에 적용'으로 반영` : where === 'all' ? '모든 페이지에 적용' : '대기 화면에 적용', 'ok');
  }
  async function removeTheme(t) {
    if (usage(t.themeId)) return info('테마 삭제', '이 테마를 쓰는 페이지(또는 대기 화면)가 있습니다. 먼저 다른 테마로 바꿔 주세요.', { icon: 'warn' });
    if (!await ask('테마 삭제', `'${t.name}'을(를) 삭제할까요? (실행 취소 가능)`, { danger: true, ok: '삭제' })) return;
    doc.mutate('테마 삭제', p => p.themes = p.themes.filter(x => x.themeId !== t.themeId)); render();
  }
  async function importPack() {
    const f = await host('dialog.open', { filter: 'TRAY 테마팩|*.traytheme|모든 파일|*.*' }); if (!f?.length) return;
    const r = await T('theme.importPack', { path: f[0] }, 600000); if (!r) return;
    const have = new Set((doc.P.themes || []).map(t => t.themeId).concat(S.catalog.themeIds));
    const added = [];
    doc.mutate('테마팩 가져오기', p => { for (const t of r.themes) { const c = structuredClone(t); if (have.has(c.themeId)) c.themeId = (c.themeId + '-' + newId('').slice(0, 4)).slice(0, 64); have.add(c.themeId); (p.themes ||= []).push(c); added.push(c.name); } });
    await refreshCache().catch(() => { });
    render();
    info('테마팩 가져오기 완료', `${r.meta?.name ?? ''}${r.meta?.author ? ' · ' + r.meta.author : ''}\n테마 ${added.length}개: ${added.join(', ')}\n자산 ${r.assetsImported}개 저장\n라이선스: ${r.meta?.license || '(표시 없음)'}${r.license ? '\n\n' + r.license.slice(0, 600) : ''}${(r.issues || []).length ? '\n\n경고:\n' + r.issues.slice(0, 6).map(i => '• ' + i.message).join('\n') : ''}`);
  }

  // ───────── editor ─────────
  function editor(id) {
    root.classList.add('split');
    let live = null; // working copy for instant preview while dragging
    const cur = () => customs().find(t => t.themeId === id);
    const commit = (what, f) => doc.mutate(what, p => { const t = p.themes.find(x => x.themeId === id); f(t); });
    const panel = h('div', { class: 'ts-panel' }), stageWrap = h('div', { class: 'ts-preview' });
    const stage = h('div', { class: 'ts-stage big' }); stageWrap.append(stage);
    let fx = null, form = 'tablet';
    root.append(h('div', { class: 'ts-editor' }, panel, h('div', { class: 'ts-right' }, h('div', { class: 'toolbar' },
      btn('갤러리', () => { editing = null; render(); }, { cls: 'sm', icon: 'back' }), h('span', { class: 'tsep' }),
      seg([['tablet', '태블릿'], ['phone', '폰']], form, v => { form = v; drawPreview(true); }), h('span', { class: 'tsep' }),
      btn('현재 페이지', () => applyTo('page', id), { cls: 'sm primary' }), btn('모든 페이지', () => applyTo('all', id), { cls: 'sm' }), btn('대기 화면', () => applyTo('ambient', id), { cls: 'sm' }),
      h('span', { class: 'tsep' }), btn('', () => createFrom(cur(), cur().name + ' 복사'), { cls: 'sm icon', icon: 'dup', tip: '복제' }),
      btn('', exportPack, { cls: 'sm icon', icon: 'download', tip: '.traytheme로 내보내기' })), stageWrap,
      h('div', { class: 'stage-hint' }, '미리보기는 태블릿과 같은 엔진입니다. 타일·배경을 눌러 터치 효과를 확인하세요. 슬라이더는 끄는 동안 미리보기만 바뀌고, 놓으면 저장(실행 취소 가능)됩니다.'))));
    stage.addEventListener('pointerdown', e => { const tl = e.target.closest('.tdt'); const t = normalizeTheme(live || cur()); if (tl) press(tl, e.clientX, e.clientY, t); fx?.touch(e.clientX, e.clientY); });
    scope.add(() => fx?.destroy());

    function drawPreview(rebuild) {
      const t = normalizeTheme(live || cur()); if (!t) return;
      stage.dataset.form = form;
      applyTheme(stage, t);
      if (rebuild || !stage.querySelector('.ts-tiles')) { stage.querySelector('.ts-tiles')?.remove(); stage.append(tilesEl(t, false)); }
      if (!fx) { fx = createFx(stage, t, { dpr: 1.5, maxFps: 60, quality: 'max', assetUrl, isVideo: h => (S.assets.find(a => a.hash === h)?.mime || '').startsWith('video/') }); fx.start(); }
      else fx.setTheme(t);
    }
    // instant preview helper: mutate a working copy, redraw, commit later
    const preview = f => { live = structuredClone(live || cur()); f(live); drawPreview(false); };
    const done = (what, f) => { live = null; commit(what, f); };

    // controls
    const sec = (title, iconName, open, ...kids) => h('details', { class: 'ts-sec', open }, h('summary', null, ic(iconName), title), h('div', { class: 'ts-body' }, ...kids));
    const range = (label, val, min, max, step, onPrev, onDone, fmt = v => v) => {
      const out = h('span', { class: 'mono small ts-val' }, fmt(val));
      const r = h('input', { type: 'range', min, max, step, class: 'ts-range' }); r.value = val;
      r.addEventListener('input', () => { out.textContent = fmt(+r.value); onPrev(+r.value); });
      r.addEventListener('change', () => onDone(+r.value));
      return field(label, h('div', { class: 'row', style: { flexWrap: 'nowrap' } }, r, out));
    };
    const colorRow = (label, val, onPrev, onDone, allowNull) => {
      const p = h('input', { type: 'color' }); p.value = /^#[0-9a-f]{6}/i.test(val || '') ? val.slice(0, 7) : '#808080';
      const t = h('input', { class: 'inp mono', value: val || '', placeholder: allowNull ? '자동' : '#RRGGBB', style: { width: '120px' } });
      p.addEventListener('input', () => { t.value = p.value.toUpperCase(); onPrev(t.value); });
      p.addEventListener('change', () => onDone(p.value.toUpperCase()));
      t.addEventListener('change', () => { const v = t.value.trim(); if (!v && allowNull) return onDone(null); if (!/^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(v)) { t.classList.add('bad'); return; } onDone(v.toUpperCase()); });
      return field(label, h('div', { class: 'color' }, p, t, allowNull && val ? btn('', () => onDone(null), { cls: 'xs ghost', icon: 'close', tip: '자동' }) : null));
    };
    const pick = (label, items, val, key, setter) => field(label, select(items.map(v => [v, key[v] || v]), val, v => done(label, x => setter(x, v))));
    const chips = (items, ko, val, setter, what) => h('div', { class: 'ts-chips' }, items.map(v => h('button', { class: 'ts-chip' + (v === val ? ' on' : ''), type: 'button', onclick: () => done(what, x => setter(x, v)) }, ko[v] || v)));

    function buildPanel() {
      const t = normalizeTheme(cur()); if (!t) return;
      const raw = cur(), k = t.tokens, f = t.fx, tl = t.tile, m = t.motion;
      const scroll = panel.scrollTop; panel.innerHTML = '';
      const pal = h('div', { class: 'ts-pal' });
      (f.colors || []).forEach((c, i) => pal.append(h('span', { class: 'ts-sw' }, h('input', { type: 'color', value: c.slice(0, 7), oninput: e => preview(x => { x.fx.colors[i] = e.target.value.toUpperCase(); }), onchange: e => done('효과 색', x => { x.fx.colors[i] = e.target.value.toUpperCase(); }) }),
        h('button', { type: 'button', title: '빼기', onclick: () => done('효과 색 빼기', x => x.fx.colors.splice(i, 1)) }, '×'))));
      if ((f.colors || []).length < 8) pal.append(btn('색 추가', () => done('효과 색 추가', x => { x.fx.colors ||= []; x.fx.colors.push(x.fx.colors.length ? x.fx.colors[x.fx.colors.length - 1] : k.accent); }), { cls: 'xs', icon: 'plus' }));
      const bgAssets = S.assets.filter(a => a.mime.startsWith('image/') || a.mime.startsWith('video/'));
      panel.append(
        h('div', { class: 'ts-title' }, h('div', { class: 'eyebrow' }, 'EDIT THEME'), text(raw.name, v => done('테마 이름', x => x.name = v.slice(0, 60) || 'THEME'), { key: 'ts-name' }),
          h('div', { class: 'row', style: { marginTop: '8px' } }, btn('랜덤으로 섞기', () => done('랜덤', x => Object.assign(x, { ...randomTheme(), themeId: x.themeId, name: x.name, author: x.author, tags: x.tags })), { cls: 'sm', icon: 'sparkle' }),
            btn('색만 랜덤', () => done('랜덤 색', x => { const r = randomTheme(); x.tokens = { ...x.tokens, ...Object.fromEntries(COLOR_KEYS.map(([c]) => [c, r.tokens[c]])), light: r.tokens.light }; x.fx.colors = r.fx.colors; }), { cls: 'sm' }),
            btn('효과만 랜덤', () => done('랜덤 효과', x => { const r = randomTheme(); x.fx = { ...x.fx, background: r.fx.background, overlay: r.fx.overlay, intensity: r.fx.intensity, speed: r.fx.speed }; x.motion = r.motion; x.tile = r.tile; }), { cls: 'sm' }))),
        sec('배경 효과', 'sparkle', true,
          chips(BACKGROUNDS, KO.bg, f.background, (x, v) => x.fx.background = v, '배경 효과'),
          range('강도', f.intensity, 0, 1, .01, v => preview(x => x.fx.intensity = v), v => done('효과 강도', x => x.fx.intensity = v), v => Math.round(v * 100) + '%'),
          range('속도', f.speed, 0, 4, .05, v => preview(x => x.fx.speed = v), v => done('효과 속도', x => x.fx.speed = v), v => (+v).toFixed(2) + '×'),
          field('효과 팔레트', pal, 'top'), dim('비우면 액센트 1~3을 씁니다. 최대 8색.'),
          pick('오버레이', OVERLAYS, f.overlay, KO.ov, (x, v) => x.fx.overlay = v),
          field('터치 반응', toggle('배경을 누르면 파동·불꽃', f.interactive, v => done('터치 반응', x => x.fx.interactive = v))),
          field('배경 이미지/영상', select([[null, '(없음)'], ...bgAssets.map(a => [a.hash, a.name])], f.assetHash ?? null, v => done('배경 자산', x => x.fx.assetHash = v))),
          f.assetHash ? range('자산 어둡게', f.assetDim, 0, .95, .01, v => preview(x => x.fx.assetDim = v), v => done('자산 어둡게', x => x.fx.assetDim = v), v => Math.round(v * 100) + '%') : null),
        sec('색상', 'palette', true, ...COLOR_KEYS.map(([key, label]) => colorRow(label, raw.tokens?.[key], v => preview(x => x.tokens[key] = v), v => done(label, x => x.tokens[key] = v), key.startsWith('accent') && key !== 'accent')),
          field('밝은 테마', toggle('라이트 모드용 대비', k.light, v => done('밝은 테마', x => x.tokens.light = v)))),
        sec('타일', 'grid', true,
          h('div', { class: 'dim tiny', style: { margin: '0 0 6px' } }, '재질'), chips(SURFACES, KO.surface, tl.surface, (x, v) => x.tile.surface = v, '타일 재질'),
          h('div', { class: 'dim tiny', style: { margin: '10px 0 6px' } }, '모양'), chips(SHAPES, KO.shape, tl.shape, (x, v) => x.tile.shape = v, '타일 모양'),
          range('모서리', k.radius, 0, 48, 1, v => preview(x => x.tokens.radius = v), v => done('모서리', x => x.tokens.radius = v), v => v + 'px'),
          range('테두리', tl.border, 0, 6, .5, v => preview(x => x.tile.border = v), v => done('테두리', x => x.tile.border = v), v => v + 'px'),
          range('유리 블러', tl.blur, 0, 40, 1, v => preview(x => x.tile.blur = v), v => done('블러', x => x.tile.blur = v), v => v + 'px'),
          range('그림자', k.shadow, 0, 5, 1, v => preview(x => x.tokens.shadow = v), v => done('그림자', x => x.tokens.shadow = v)),
          range('간격', k.spacing, 0, 32, 1, v => preview(x => x.tokens.spacing = v), v => done('간격', x => x.tokens.spacing = v), v => v + 'px'),
          pick('아이콘', ICON_STYLES, tl.iconStyle, KO.icon, (x, v) => x.tile.iconStyle = v),
          h('div', { class: 'row', style: { gap: '16px', margin: '6px 0' } }, toggle('글로우', k.glow, v => done('글로우', x => x.tokens.glow = v)), toggle('RGB 테두리', k.rgb, v => done('RGB', x => x.tokens.rgb = v)), toggle('윤곽선', k.outline, v => done('윤곽선', x => x.tokens.outline = v)))),
        sec('글자', 'type', false,
          pick('글꼴', Object.keys(FONT_STACKS), k.font, KO.font, (x, v) => x.tokens.font = v), dim('기기에 설치된 글꼴만 씁니다(다운로드 없음). 없으면 기본 글꼴로 표시됩니다.'),
          range('글자 크기', k.fontScale, .6, 2, .05, v => preview(x => x.tokens.fontScale = v), v => done('글자 크기', x => x.tokens.fontScale = v), v => Math.round(v * 100) + '%'),
          field('라벨', select([['none', '그대로'], ['upper', '대문자 (영문)']], k.labelCase, v => done('라벨 대소문자', x => x.tokens.labelCase = v)))),
        sec('모션', 'zap', true,
          h('div', { class: 'dim tiny', style: { margin: '0 0 6px' } }, '터치 효과'), chips(PRESSES, KO.press, m.press, (x, v) => x.motion.press = v, '터치 효과'),
          h('div', { class: 'dim tiny', style: { margin: '10px 0 6px' } }, '대기 모션'), chips(IDLES, KO.idle, m.idle, (x, v) => x.motion.idle = v, '대기 모션'),
          h('div', { class: 'dim tiny', style: { margin: '10px 0 6px' } }, '페이지 전환'), chips(TRANSITIONS, KO.tr, m.pageTransition, (x, v) => x.motion.pageTransition = v, '페이지 전환'),
          range('전환 시간', m.durationMs, 0, 1200, 10, v => preview(x => x.motion.durationMs = v), v => done('전환 시간', x => x.motion.durationMs = v), v => v + 'ms'),
          range('눌림 크기', m.pressScale, .8, 1, .01, v => preview(x => x.motion.pressScale = v), v => done('눌림 크기', x => x.motion.pressScale = v), v => Math.round(v * 100) + '%'),
          field('순차 등장', toggle('타일이 하나씩 등장', m.stagger, v => done('순차 등장', x => x.motion.stagger = v)))),
        sec('정보', 'list', false,
          field('작성자', text(raw.author, v => done('작성자', x => x.author = v.slice(0, 80) || null))),
          field('설명', text(raw.description, v => done('설명', x => x.description = v.slice(0, 500) || null), { multi: true }), 'top'),
          field('태그', text((raw.tags || []).join(', '), v => done('태그', x => x.tags = v.split(',').map(s => s.trim()).filter(Boolean).slice(0, 20).map(s => s.slice(0, 24))))),
          field('ID', h('code', { class: 'mono small' }, raw.themeId))),
        sec('JSON (고급)', 'code', false, jsonEditor()));
      panel.scrollTop = scroll;
    }
    function jsonEditor() {
      const ta = text(JSON.stringify(cur(), null, 2), () => { }, { multi: true });
      ta.style.minHeight = '320px';
      return h('div', null, dim('모든 값을 직접 고칠 수 있습니다. 모르는 필드도 보존되므로 포크·확장 렌더러용 값도 넣을 수 있습니다. 스키마: themes/schema/theme.schema.json'), ta,
        h('div', { class: 'row', style: { marginTop: '8px' } }, btn('JSON 적용', () => {
          let o; try { o = JSON.parse(ta.value); } catch (e) { ta.classList.add('bad'); return toast('JSON 형식 오류: ' + e.message, 'err'); }
          if (!o || typeof o !== 'object' || Array.isArray(o)) return toast('객체여야 합니다', 'err');
          o.themeId = id; // id is fixed while editing (use 복제 for a new id)
          done('테마 JSON', x => { for (const key of Object.keys(x)) delete x[key]; Object.assign(x, o); });
        }, { cls: 'sm primary' }), btn('되돌리기', () => { ta.value = JSON.stringify(cur(), null, 2); }, { cls: 'sm' })));
    }
    async function exportPack() {
      const t = cur();
      const path = await host('dialog.save', { fileName: `${t.name}.traytheme`, filter: 'TRAY 테마팩|*.traytheme' }); if (!path) return;
      await doc.save();
      const ok = await T('theme.exportPack', { themes: [t], meta: { name: t.name, author: t.author || null, description: t.description || null, license: 'CC-BY-4.0' }, path }, 600000);
      if (ok) toast('내보냈습니다 — 다른 PC의 Studio에서 테마팩 가져오기로 열 수 있습니다', 'ok');
    }
    scope.onDoc(() => { if (editing === id && cur()) { buildPanel(); drawPreview(true); } else if (editing === id) { editing = null; render(); } });
    buildPanel(); drawPreview(true);
  }
  render();
}

// ───────── random theme generator (harmonious HSL palettes) ─────────
function hsl(hh, s, l) {
  s /= 100; l /= 100; const k = n => (n + hh / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return '#' + [f(0), f(8), f(4)].map(x => Math.round(x * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
}
const pickr = a => a[Math.floor(Math.random() * a.length)];
export function randomTheme() {
  const base = Math.random() * 360, light = Math.random() < .2, scheme = pickr([[0, 40, -40], [0, 180, 30], [0, 120, 240], [0, 25, 50], [0, 150, 210]]);
  const acc = scheme.map(d => hsl((base + d + 360) % 360, 85, light ? 52 : 62));
  const bg = light ? hsl(base, 30, 95) : hsl(base, 45, 6), sf = light ? '#FFFFFF' : hsl(base, 35, 12), sf2 = light ? hsl(base, 25, 90) : hsl(base, 32, 17);
  return normalizeTheme({
    themeId: 'random', name: '랜덤', tags: ['랜덤'],
    tokens: { background: bg, surface: sf, surfaceAlt: sf2, text: light ? '#141A26' : '#F4F6FC', textDim: light ? '#5E6A80' : hsl(base, 15, 65), accent: acc[0], accent2: acc[1], accent3: acc[2],
      success: '#3CCB7F', warning: '#F5B23C', danger: '#F2545B', radius: pickr([4, 10, 16, 22, 28]), spacing: 10, shadow: light ? 3 : 2, glow: !light && Math.random() < .5, rgb: Math.random() < .12,
      outline: Math.random() < .3, fontScale: 1, light, font: pickr(Object.keys(FONT_STACKS)), labelCase: Math.random() < .3 ? 'upper' : 'none' },
    motion: { pageTransition: pickr(TRANSITIONS), durationMs: pickr([180, 240, 300, 360]), pressScale: pickr([.93, .95, .97]), press: pickr(PRESSES.slice(1)), idle: pickr(IDLES), stagger: true },
    fx: { background: pickr(BACKGROUNDS.slice(1)), intensity: +(.4 + Math.random() * .5).toFixed(2), speed: +(.6 + Math.random() * .8).toFixed(2), colors: acc, overlay: Math.random() < .3 ? pickr(OVERLAYS.slice(1)) : 'none', interactive: true, assetDim: .35 },
    tile: { surface: pickr(SURFACES), shape: pickr(SHAPES), border: pickr([1, 1.5, 2]), iconStyle: pickr(ICON_STYLES), blur: 14 },
  });
}
