// TRAY themefx — theme runtime shared by the Android player and the Windows Studio (copied into both at build time).
// Canvas background effects, touch effects, tile looks and overlays driven purely by theme JSON (themes/README.md).
// Open source: add an effect by adding an entry to FX below (init + frame) and its name to the validator list.
// Performance rules: one canvas per visible page, DPR capped, frame-rate capped, paused when hidden, static under reduced motion.

export const BACKGROUNDS = ['none', 'aurora', 'stars', 'warp', 'particles', 'web', 'grid', 'matrix', 'rain', 'snow', 'sakura', 'embers', 'bubbles', 'waves',
  'hex', 'circuit', 'nebula', 'lightning', 'plasma', 'bokeh', 'fireflies', 'sunset', 'glitch', 'topo'];
export const OVERLAYS = ['none', 'scanlines', 'vignette', 'noise', 'crt', 'halftone'];
export const SURFACES = ['solid', 'glass', 'gradient', 'outline', 'neon', 'holo', 'metal', 'paper', 'comic'];
export const SHAPES = ['rounded', 'pill', 'cut', 'sharp', 'blob'];
export const ICON_STYLES = ['tint', 'glow', 'duotone', 'mono'];
export const PRESSES = ['scale', 'ripple', 'burst', 'shockwave', 'glitch', 'web', 'spark', 'pixel'];
export const IDLES = ['none', 'float', 'breathe', 'shimmer', 'scan', 'pulse'];
export const TRANSITIONS = ['slide', 'fade', 'spring', 'flip', 'parallax', 'zoom', 'cube', 'glitch'];
// local font stacks only (nothing is downloaded); Korean falls back to the system CJK font
export const FONT_STACKS = {
  system: 'system-ui, "Segoe UI Variable Text", "Segoe UI", Roboto, "Noto Sans KR", "Malgun Gothic", sans-serif',
  rounded: '"Nunito", "Quicksand", "Arial Rounded MT Bold", "Jua", system-ui, sans-serif',
  mono: '"Cascadia Mono", "JetBrains Mono", "Roboto Mono", "Droid Sans Mono", Consolas, monospace',
  condensed: '"Bahnschrift SemiCondensed", "Bahnschrift", "Roboto Condensed", "Arial Narrow", sans-serif-condensed, sans-serif',
  serif: '"Noto Serif KR", "Batang", Georgia, "Times New Roman", serif',
  display: '"Impact", "Bahnschrift", "Arial Black", "Roboto Black", sans-serif',
};

// ───────────────────────── theme normalisation ─────────────────────────
const D = {
  tokens: { background: '#11151F', surface: '#1A2030', surfaceAlt: '#232B3E', text: '#F2F5FA', textDim: '#9AA6BD', accent: '#4F7EFF', accent2: null, accent3: null,
    success: '#3CCB7F', warning: '#F5B23C', danger: '#F2545B', radius: 18, spacing: 10, shadow: 2, glow: false, rgb: false, outline: false, fontScale: 1, light: false, font: 'system', labelCase: 'none' },
  motion: { pageTransition: 'slide', durationMs: 220, pressScale: .96, press: 'ripple', idle: 'none', stagger: true },
  fx: { background: 'none', intensity: .6, speed: 1, colors: [], overlay: 'none', assetHash: null, assetDim: .35, interactive: true },
  tile: { surface: 'solid', shape: 'rounded', border: 1, iconStyle: 'tint', blur: 14 },
};
/** Fills every field (v1 themes and partial community themes become complete v2 themes). Never throws. */
export function normalizeTheme(t) {
  t = t || {};
  const n = { themeId: t.themeId || 'classic', name: t.name || 'THEME' };
  for (const k of Object.keys(D)) n[k] = { ...D[k], ...Object.fromEntries(Object.entries(t[k] || {}).filter(([, v]) => v != null)) };
  if (!Array.isArray(n.fx.colors)) n.fx.colors = [];
  const pick = (v, list, def) => list.includes(v) ? v : def;
  n.fx.background = pick(n.fx.background, BACKGROUNDS, 'none'); n.fx.overlay = pick(n.fx.overlay, OVERLAYS, 'none');
  n.tile.surface = pick(n.tile.surface, SURFACES, 'solid'); n.tile.shape = pick(n.tile.shape, SHAPES, 'rounded'); n.tile.iconStyle = pick(n.tile.iconStyle, ICON_STYLES, 'tint');
  n.motion.press = pick(n.motion.press, PRESSES, 'ripple'); n.motion.idle = pick(n.motion.idle, IDLES, 'none'); n.motion.pageTransition = pick(n.motion.pageTransition, TRANSITIONS, 'slide');
  n.tokens.font = FONT_STACKS[n.tokens.font] ? n.tokens.font : 'system';
  return n;
}

// ───────────────────────── colour helpers ─────────────────────────
export function rgb(hex) {
  const m = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(hex || ''); if (!m) return [128, 128, 128];
  const v = parseInt(m[1], 16); return [v >> 16 & 255, v >> 8 & 255, v & 255];
}
export const rgba = (hex, a) => { const [r, g, b] = rgb(hex); return `rgba(${r},${g},${b},${a})`; };
export function mix(a, b, k) { const x = rgb(a), y = rgb(b); return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * k).toString(16).padStart(2, '0')).join(''); }
function shift(hex, deg) { // hue rotate for derived accents
  let [r, g, b] = rgb(hex).map(v => v / 255); const mx = Math.max(r, g, b), mn = Math.min(r, g, b); let hh = 0, s = 0; const l = (mx + mn) / 2;
  if (mx !== mn) { const d = mx - mn; s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn); hh = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; hh /= 6; }
  hh = (hh + deg / 360 + 1) % 1;
  const f = (p, q, t) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  const q = l < .5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  return '#' + [f(p, q, hh + 1 / 3), f(p, q, hh), f(p, q, hh - 1 / 3)].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
}
export function accents(t) { const k = t.tokens; return [k.accent, k.accent2 || shift(k.accent, 40), k.accent3 || shift(k.accent, -60)]; }
export function palette(t) { return t.fx.colors?.length ? t.fx.colors : accents(t); }

/** Puts every theme value on an element as CSS variables + data attributes (read by themefx.css). */
export function applyTheme(el, theme) {
  const t = normalizeTheme(theme), k = t.tokens, [a1, a2, a3] = accents(t), s = el.style;
  const set = (n, v) => s.setProperty(n, String(v));
  set('--td-bg', k.background); set('--td-surface', k.surface); set('--td-surface2', k.surfaceAlt); set('--td-text', k.text); set('--td-dim', k.textDim);
  set('--td-accent', a1); set('--td-accent2', a2); set('--td-accent3', a3); set('--td-ok', k.success); set('--td-warn', k.warning); set('--td-bad', k.danger);
  set('--td-surface-glass', rgba(k.surface, k.light ? .62 : .5)); set('--td-surface-glass2', rgba(k.surfaceAlt, k.light ? .45 : .35));
  set('--td-accent-a', rgba(a1, .55)); set('--td-accent-soft', rgba(a1, .16)); set('--td-accent2-a', rgba(a2, .55)); set('--td-line', rgba(k.text, k.light ? .12 : .1));
  set('--td-r', `${k.radius}px`); set('--td-border', `${t.tile.border}px`); set('--td-blur', `${t.tile.blur}px`); set('--td-font', FONT_STACKS[k.font]);
  set('--td-fs', k.fontScale); set('--td-press', t.motion.pressScale); set('--td-dur', `${t.motion.durationMs}ms`); set('--td-shadow', k.shadow);
  Object.assign(el.dataset, { td: t.themeId, tdSurface: t.tile.surface, tdShape: t.tile.shape, tdIcon: t.tile.iconStyle, tdIdle: t.motion.idle, tdOverlay: t.fx.overlay,
    tdCase: k.labelCase, tdGlow: k.glow ? '1' : '0', tdRgb: k.rgb ? '1' : '0', tdOutline: k.outline ? '1' : '0', tdLight: k.light ? '1' : '0', tdPress: t.motion.press, tdStagger: t.motion.stagger ? '1' : '0' });
  return t;
}

// ───────────────────────── background effects ─────────────────────────
const TAU = Math.PI * 2;
const R = (a = 1, b) => b === undefined ? Math.random() * a : a + Math.random() * (b - a);
const pickc = c => c[(Math.random() * c.length) | 0];
const spriteCache = new Map();
/** Pre-rendered soft glow dot (cheap to draw thousands of times). */
function glow(color, size = 64, hard = .25) {
  const key = color + size + hard; if (spriteCache.has(key)) return spriteCache.get(key);
  const c = document.createElement('canvas'); c.width = c.height = size; const x = c.getContext('2d');
  const g = x.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, rgba(color, 1)); g.addColorStop(hard, rgba(color, .55)); g.addColorStop(1, rgba(color, 0));
  x.fillStyle = g; x.fillRect(0, 0, size, size); spriteCache.set(key, c); return c;
}
const count = (s, per100k, min = 6, max = 400) => Math.max(Math.ceil(min * (s.q ?? 1)), Math.min(max, Math.round(s.w * s.h / 1e5 * per100k * (.35 + s.i) * (s.q ?? 1))));

const FX = {
  aurora: {
    init(s) { s.bands = s.c.map((col, i) => ({ col, ph: R(TAU), f: R(.0015, .004), amp: R(.05, .11), y: .18 + i * .1, th: R(.22, .36) })); s.st = Array.from({ length: count(s, 4, 10, 120) }, () => [R(), R(.6), R(.3, 1.2), R(TAU)]); },
    frame(s, dt, t) {
      const { ctx: x, w, h } = s;
      for (const [sx, sy, r, ph] of s.st) { x.fillStyle = rgba('#ffffff', .25 + .25 * Math.sin(t * 1.5 + ph)); x.fillRect(sx * w, sy * h, r, r); }
      x.globalCompositeOperation = 'lighter';
      for (const b of s.bands) {
        const top = [], bot = [];
        for (let px = -20; px <= w + 20; px += 18) {
          const y = h * b.y + Math.sin(px * b.f + t * .4 * s.sp + b.ph) * h * b.amp + Math.sin(px * b.f * 2.3 - t * .7 * s.sp) * h * b.amp * .4;
          top.push([px, y]); bot.push([px, y + h * b.th * (.7 + .3 * Math.sin(px * .006 + t * .5))]);
        }
        const g = x.createLinearGradient(0, h * (b.y - .12), 0, h * (b.y + b.th + .1));
        g.addColorStop(0, rgba(b.col, 0)); g.addColorStop(.35, rgba(b.col, .32 * s.i)); g.addColorStop(.6, rgba(b.col, .12 * s.i)); g.addColorStop(1, rgba(b.col, 0));
        x.fillStyle = g; x.beginPath(); x.moveTo(top[0][0], top[0][1]); for (const p of top) x.lineTo(p[0], p[1]); for (const p of bot.reverse()) x.lineTo(p[0], p[1]); x.fill();
      }
      x.globalCompositeOperation = 'source-over';
    },
  },
  stars: {
    init(s) { s.st = Array.from({ length: count(s, 30, 40, 600) }, () => ({ x: R(), y: R(), z: R(.2, 1), ph: R(TAU), col: Math.random() < .2 ? pickc(s.c) : '#ffffff' })); s.shoot = null; s.next = 2; },
    frame(s, dt, t) {
      const { ctx: x, w, h } = s;
      for (const p of s.st) {
        p.x = (p.x + dt * .004 * p.z * s.sp) % 1;
        const a = (.35 + .65 * (.5 + .5 * Math.sin(t * (1 + p.z * 2) + p.ph))) * p.z;
        x.globalAlpha = a; const sz = p.z * 2.4 * s.dpr; x.drawImage(glow(p.col, 16, .5), p.x * w - sz, p.y * h - sz, sz * 2, sz * 2);
      }
      x.globalAlpha = 1;
      if ((s.next -= dt) < 0 && !s.shoot) { s.shoot = { x: R(.1, .8) * w, y: R(0, .35) * h, vx: R(500, 900) * s.dpr, vy: R(150, 300) * s.dpr, life: 1 }; s.next = R(2, 6) / s.i; }
      if (s.shoot) {
        const q = s.shoot; q.x += q.vx * dt; q.y += q.vy * dt; q.life -= dt * 1.4;
        const g = x.createLinearGradient(q.x, q.y, q.x - q.vx * .18, q.y - q.vy * .18); g.addColorStop(0, rgba('#ffffff', q.life)); g.addColorStop(1, rgba(s.c[0], 0));
        x.strokeStyle = g; x.lineWidth = 2 * s.dpr; x.beginPath(); x.moveTo(q.x, q.y); x.lineTo(q.x - q.vx * .18, q.y - q.vy * .18); x.stroke();
        if (q.life <= 0) s.shoot = null;
      }
    },
  },
  warp: {
    init(s) { s.st = Array.from({ length: count(s, 22, 60, 500) }, () => ({ x: R(-1, 1), y: R(-1, 1), z: R(.05, 1), col: Math.random() < .3 ? pickc(s.c) : '#ffffff' })); },
    frame(s, dt) {
      const { ctx: x, w, h } = s, cx = w / 2, cy = h / 2, f = Math.max(w, h) * .5;
      x.lineCap = 'round';
      for (const p of s.st) {
        const pz = p.z; p.z -= dt * .25 * s.sp * (.6 + s.i);
        if (p.z <= .02) { p.x = R(-1, 1); p.y = R(-1, 1); p.z = 1; continue; }
        const x1 = cx + p.x / pz * f * .5, y1 = cy + p.y / pz * f * .5, x2 = cx + p.x / p.z * f * .5, y2 = cy + p.y / p.z * f * .5;
        if (x2 < -50 || x2 > w + 50 || y2 < -50 || y2 > h + 50) { p.z = 1; p.x = R(-1, 1); p.y = R(-1, 1); continue; }
        x.strokeStyle = rgba(p.col, Math.min(1, (1 - p.z) * 1.4)); x.lineWidth = (1 - p.z) * 3 * s.dpr;
        x.beginPath(); x.moveTo(x1, y1); x.lineTo(x2, y2); x.stroke();
      }
    },
  },
  particles: {
    init(s) { s.p = Array.from({ length: count(s, 9, 20, 110) }, () => ({ x: R(s.w), y: R(s.h), vx: R(-20, 20), vy: R(-20, 20), col: pickc(s.c) })); },
    frame(s, dt) {
      const { ctx: x, w, h } = s, L = 140 * s.dpr, ps = s.p;
      for (const p of ps) {
        if (s.pointer) { const dx = s.pointer.x - p.x, dy = s.pointer.y - p.y, d = Math.hypot(dx, dy); if (d < 220 * s.dpr) { p.vx += dx / d * 60 * dt; p.vy += dy / d * 60 * dt; } }
        p.x += p.vx * dt * s.sp * s.dpr; p.y += p.vy * dt * s.sp * s.dpr; p.vx *= .995; p.vy *= .995;
        if (p.x < 0 || p.x > w) p.vx *= -1; if (p.y < 0 || p.y > h) p.vy *= -1;
      }
      x.lineWidth = 1 * s.dpr;
      for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
        const a = ps[i], b = ps[j], d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d < L) { x.strokeStyle = rgba(a.col, (1 - d / L) * .35 * s.i); x.beginPath(); x.moveTo(a.x, a.y); x.lineTo(b.x, b.y); x.stroke(); }
      }
      for (const p of ps) x.drawImage(glow(p.col, 24, .4), p.x - 6 * s.dpr, p.y - 6 * s.dpr, 12 * s.dpr, 12 * s.dpr);
    },
  },
  web: {
    init(s) {
      const make = (cx, cy, r, spokes) => ({ cx, cy, r, spokes, rot: R(TAU), ph: R(TAU), rings: 9 });
      s.webs = [make(0, 0, .55, 14), make(1, 1, .5, 13), make(1, .05, .3, 11)];
      s.lines = []; s.next = 1; s.dew = Array.from({ length: 40 }, () => [R(), R(), R(TAU)]);
    },
    frame(s, dt, t) {
      const { ctx: x, w, h } = s, M = Math.max(w, h), col = s.c[2] || '#ffffff';
      x.lineWidth = 1.1 * s.dpr;
      for (const wb of s.webs) {
        const cx = wb.cx * w, cy = wb.cy * h, sway = Math.sin(t * .6 * s.sp + wb.ph) * .03, R0 = wb.r * M * (1 + Math.sin(t * .5 + wb.ph) * .015);
        const ang = k => wb.rot + sway + k / wb.spokes * TAU;
        x.strokeStyle = rgba(col, .16 + .14 * s.i);
        x.beginPath();
        for (let k = 0; k < wb.spokes; k++) { x.moveTo(cx, cy); x.lineTo(cx + Math.cos(ang(k)) * R0, cy + Math.sin(ang(k)) * R0); }
        for (let r = 1; r <= wb.rings; r++) {
          const rr = R0 * (r / wb.rings) ** 1.15;
          for (let k = 0; k <= wb.spokes; k++) {
            const a1 = ang(k), a0 = ang(k - 1), sag = .92; // threads sag between spokes
            const p1 = [cx + Math.cos(a1) * rr, cy + Math.sin(a1) * rr], p0 = [cx + Math.cos(a0) * rr, cy + Math.sin(a0) * rr];
            const mid = (a0 + a1) / 2;
            if (k === 0) x.moveTo(...p1); else x.quadraticCurveTo(cx + Math.cos(mid) * rr * sag, cy + Math.sin(mid) * rr * sag, ...p1);
          }
        }
        x.stroke();
      }
      for (const [dx, dy, ph] of s.dew) { const a = (.5 + .5 * Math.sin(t * 2 + ph)) * .7 * s.i; x.globalAlpha = a; x.drawImage(glow('#ffffff', 16, .6), dx * w - 3 * s.dpr, dy * h - 3 * s.dpr, 6 * s.dpr, 6 * s.dpr); }
      x.globalAlpha = 1;
      // web lines slung across the screen
      if ((s.next -= dt * s.sp) < 0) { const fromLeft = Math.random() < .5; s.lines.push({ x0: fromLeft ? 0 : w, y0: R(h * .1, h * .5), x1: R(w * .25, w * .75), y1: R(-h * .1, h * .2), life: 0 }); s.next = R(1.2, 3.5) / (.4 + s.i); }
      for (const L of s.lines) {
        L.life += dt * 1.6; const k = Math.min(1, L.life * 2.2), fade = Math.max(0, 1 - Math.max(0, L.life - .6));
        x.strokeStyle = rgba(col, .85 * fade); x.lineWidth = 2 * s.dpr;
        x.beginPath(); x.moveTo(L.x0, L.y0); x.lineTo(L.x0 + (L.x1 - L.x0) * k, L.y0 + (L.y1 - L.y0) * k); x.stroke();
      }
      s.lines = s.lines.filter(L => L.life < 1.6);
    },
  },
  grid: {
    init() { },
    frame(s, dt, t) { drawFloor(s, t, .55, s.c[0]); },
  },
  matrix: {
    trails: true,
    init(s) { s.fs = Math.round(16 * s.dpr); s.cols = Array.from({ length: Math.ceil(s.w / s.fs) }, () => ({ y: R(-s.h, 0), v: R(.6, 1.4) })); s.glyphs = 'アイウエオカキクケコサシスセソタチツテトナニヌネノ0123456789ABCDEF<>/*+=$#'; },
    frame(s, dt) {
      const { ctx: x, fs } = s;
      x.font = `${fs}px "Cascadia Mono", "Roboto Mono", monospace`; x.textBaseline = 'top';
      s.cols.forEach((c, i) => {
        c.y += fs * dt * 8 * c.v * s.sp;
        const ch = s.glyphs[(Math.random() * s.glyphs.length) | 0];
        x.fillStyle = '#e8ffe8'; x.fillText(ch, i * fs, c.y);
        x.fillStyle = rgba(s.c[0], .9); x.fillText(s.glyphs[(Math.random() * s.glyphs.length) | 0], i * fs, c.y - fs);
        if (c.y > s.h + R(0, s.h * .6)) { c.y = R(-200, 0); c.v = R(.6, 1.4); }
      });
    },
    fade: .09,
  },
  rain: {
    init(s) { s.d = Array.from({ length: count(s, 40, 60, 700) }, () => ({ x: R(s.w * 1.2), y: R(s.h), l: R(10, 26), v: R(.8, 1.3) })); s.sp2 = []; },
    frame(s, dt) {
      const { ctx: x, w, h } = s, ang = .18;
      x.strokeStyle = rgba(s.c[0], .35 * (.4 + s.i)); x.lineWidth = 1.1 * s.dpr; x.beginPath();
      for (const d of s.d) {
        d.y += 900 * dt * d.v * s.sp * s.dpr; d.x -= 900 * dt * d.v * s.sp * ang * s.dpr;
        if (d.y > h) { if (Math.random() < .25) s.sp2.push({ x: d.x, y: h - R(2, 30) * s.dpr, r: 0 }); d.y = R(-40, 0); d.x = R(w * 1.2); }
        x.moveTo(d.x, d.y); x.lineTo(d.x + d.l * ang * s.dpr, d.y - d.l * s.dpr);
      }
      x.stroke();
      for (const p of s.sp2) { p.r += dt * 40 * s.dpr; x.strokeStyle = rgba(s.c[0], Math.max(0, .5 - p.r / 30 / s.dpr)); x.beginPath(); x.ellipse(p.x, p.y, p.r, p.r * .3, 0, 0, TAU); x.stroke(); }
      s.sp2 = s.sp2.filter(p => p.r < 15 * s.dpr);
    },
  },
  snow: {
    init(s) { s.f = Array.from({ length: count(s, 18, 30, 400) }, () => ({ x: R(s.w), y: R(s.h), z: R(.3, 1), ph: R(TAU) })); },
    frame(s, dt, t) {
      const { ctx: x, w, h } = s;
      for (const f of s.f) {
        f.y += 40 * f.z * dt * s.sp * s.dpr; f.x += Math.sin(t * .8 + f.ph) * 12 * f.z * dt * s.dpr;
        if (f.y > h + 5) { f.y = -5; f.x = R(w); }
        const r = (1 + f.z * 3) * s.dpr; x.globalAlpha = .4 + .6 * f.z; x.drawImage(glow('#ffffff', 24, .45), f.x - r * 2, f.y - r * 2, r * 4, r * 4);
      }
      x.globalAlpha = 1;
    },
  },
  sakura: {
    init(s) { s.p = Array.from({ length: count(s, 7, 14, 140) }, () => newPetal(s, true)); },
    frame(s, dt, t) {
      const { ctx: x, h } = s;
      for (const p of s.p) {
        p.y += p.vy * dt * s.sp * s.dpr; p.x += (p.vx + Math.sin(t * p.sw + p.ph) * 30) * dt * s.sp * s.dpr; p.rot += p.vr * dt; p.flip += p.vf * dt;
        if (p.y > h + 20) Object.assign(p, newPetal(s, false));
        x.save(); x.translate(p.x, p.y); x.rotate(p.rot); x.scale(Math.cos(p.flip), 1);
        x.fillStyle = p.col; x.beginPath(); const z = p.size * s.dpr;
        x.moveTo(0, -z); x.bezierCurveTo(z * .9, -z * .8, z * .7, z * .6, 0, z); x.bezierCurveTo(-z * .7, z * .6, -z * .9, -z * .8, 0, -z); x.fill();
        x.fillStyle = rgba('#ffffff', .35); x.beginPath(); x.ellipse(-z * .15, -z * .3, z * .18, z * .45, .3, 0, TAU); x.fill();
        x.restore();
      }
    },
  },
  embers: {
    init(s) { s.e = Array.from({ length: count(s, 14, 20, 260) }, () => newEmber(s, true)); },
    frame(s, dt, t) {
      const { ctx: x } = s; x.globalCompositeOperation = 'lighter';
      for (const e of s.e) {
        e.y -= e.v * dt * s.sp * s.dpr; e.x += Math.sin(t * 2 + e.ph) * 18 * dt * s.dpr; e.life -= dt * .25;
        if (e.y < -10 || e.life <= 0) Object.assign(e, newEmber(s, false));
        const flick = .6 + .4 * Math.sin(t * 13 + e.ph * 7), r = e.r * s.dpr * (.5 + e.life);
        x.globalAlpha = Math.min(1, e.life * 1.5) * flick; x.drawImage(glow(e.col, 32, .3), e.x - r * 3, e.y - r * 3, r * 6, r * 6);
      }
      x.globalAlpha = 1; x.globalCompositeOperation = 'source-over';
      const g = x.createLinearGradient(0, s.h, 0, s.h * .6); g.addColorStop(0, rgba(s.c[0], .22 * s.i)); g.addColorStop(1, rgba(s.c[0], 0)); x.fillStyle = g; x.fillRect(0, s.h * .6, s.w, s.h * .4);
    },
  },
  bubbles: {
    init(s) { s.b = Array.from({ length: count(s, 6, 12, 120) }, () => newBubble(s, true)); },
    frame(s, dt, t) {
      const { ctx: x } = s;
      for (const b of s.b) {
        b.y -= b.v * dt * s.sp * s.dpr; b.x += Math.sin(t * b.sw + b.ph) * 20 * dt * s.dpr;
        if (b.y < -b.r) Object.assign(b, newBubble(s, false));
        x.strokeStyle = rgba(b.col, .55); x.lineWidth = 1.4 * s.dpr; x.fillStyle = rgba(b.col, .08);
        x.beginPath(); x.arc(b.x, b.y, b.r, 0, TAU); x.fill(); x.stroke();
        x.fillStyle = rgba('#ffffff', .5); x.beginPath(); x.ellipse(b.x - b.r * .35, b.y - b.r * .4, b.r * .22, b.r * .12, -.6, 0, TAU); x.fill();
      }
    },
  },
  waves: {
    init(s) { s.layers = [0, 1, 2, 3].map(i => ({ col: s.c[i % s.c.length], amp: R(.02, .05), f: R(.003, .007), ph: R(TAU), y: .55 + i * .1, sp: R(.3, .8) })); },
    frame(s, dt, t) {
      const { ctx: x, w, h } = s;
      for (const L of s.layers) {
        x.fillStyle = rgba(L.col, .16 * (.4 + s.i)); x.beginPath(); x.moveTo(0, h);
        for (let px = 0; px <= w + 12; px += 12) x.lineTo(px, h * L.y + Math.sin(px * L.f / s.dpr + t * L.sp * s.sp + L.ph) * h * L.amp + Math.sin(px * L.f * 2.1 / s.dpr - t * L.sp * .6) * h * L.amp * .4);
        x.lineTo(w, h); x.fill();
      }
    },
  },
  hex: {
    init() { },
    frame(s, dt, t) {
      const { ctx: x, w, h } = s, r = 30 * s.dpr, hh = Math.sqrt(3) * r, cx = w / 2 + Math.cos(t * .3 * s.sp) * w * .3, cy = h / 2 + Math.sin(t * .4 * s.sp) * h * .3;
      x.lineWidth = 1 * s.dpr;
      for (let row = -1, y = 0; y < h + hh; row++, y = row * hh * .5) {
        for (let col = -1; col * r * 3 < w + r * 3; col++) {
          const px = col * r * 3 + (row % 2 ? r * 1.5 : 0), d = Math.hypot(px - cx, y - cy) / (Math.max(w, h) * .5);
          const pulse = Math.max(0, Math.sin(t * 2 * s.sp - d * 6)) ** 6;
          x.beginPath(); for (let k = 0; k < 6; k++) { const a = k / 6 * TAU; x.lineTo(px + Math.cos(a) * r * .94, y + Math.sin(a) * r * .94); } x.closePath();
          x.strokeStyle = rgba(s.c[0], .1 + .2 * s.i * (1 - d)); x.stroke();
          if (pulse > .02) { x.fillStyle = rgba(s.c[(row + col + 99) % s.c.length], pulse * .35 * s.i); x.fill(); }
        }
      }
    },
  },
  circuit: {
    init(s) {
      const g = 28 * s.dpr; s.tr = [];
      for (let n = 0; n < count(s, 3, 10, 60); n++) {
        let px = Math.round(R(s.w) / g) * g, py = Math.round(R(s.h) / g) * g; const pts = [[px, py]];
        for (let k = 0; k < R(3, 8); k++) { if (k % 2) px += (Math.random() < .5 ? -1 : 1) * g * Math.round(R(1, 6)); else py += (Math.random() < .5 ? -1 : 1) * g * Math.round(R(1, 5)); pts.push([px, py]); }
        let len = 0; for (let k = 1; k < pts.length; k++) len += Math.abs(pts[k][0] - pts[k - 1][0]) + Math.abs(pts[k][1] - pts[k - 1][1]);
        s.tr.push({ pts, len, p: R(), v: R(.15, .45), col: pickc(s.c) });
      }
    },
    frame(s, dt) {
      const { ctx: x } = s; x.lineWidth = 1.5 * s.dpr; x.lineJoin = 'round';
      for (const t of s.tr) {
        x.strokeStyle = rgba(t.col, .14 + .1 * s.i); x.beginPath(); t.pts.forEach((p, i) => i ? x.lineTo(p[0], p[1]) : x.moveTo(p[0], p[1])); x.stroke();
        const e = t.pts[t.pts.length - 1]; x.fillStyle = rgba(t.col, .4); x.beginPath(); x.arc(e[0], e[1], 3 * s.dpr, 0, TAU); x.fill();
        t.p = (t.p + dt * t.v * s.sp) % 1; let d = t.p * t.len;
        for (let k = 1; k < t.pts.length; k++) {
          const a = t.pts[k - 1], b = t.pts[k], L = Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]);
          if (d <= L) { const q = d / L, px = a[0] + (b[0] - a[0]) * q, py = a[1] + (b[1] - a[1]) * q; x.drawImage(glow(t.col, 32, .35), px - 10 * s.dpr, py - 10 * s.dpr, 20 * s.dpr, 20 * s.dpr); break; }
          d -= L;
        }
      }
    },
  },
  nebula: {
    init(s) { s.cl = Array.from({ length: 7 }, () => ({ x: R(), y: R(), r: R(.3, .6), col: pickc(s.c), ph: R(TAU), v: R(.05, .15) })); FX.stars.init(s); s.st = s.st.slice(0, 160); },
    frame(s, dt, t) {
      const { ctx: x, w, h } = s, M = Math.max(w, h);
      x.globalCompositeOperation = 'lighter';
      for (const c of s.cl) {
        const px = (c.x + Math.sin(t * c.v * s.sp + c.ph) * .08) * w, py = (c.y + Math.cos(t * c.v * .8 * s.sp + c.ph) * .08) * h, rr = c.r * M * (1 + .08 * Math.sin(t * .3 + c.ph));
        x.globalAlpha = .22 * s.i; x.drawImage(glow(c.col, 256, .05), px - rr, py - rr, rr * 2, rr * 2);
      }
      x.globalAlpha = 1; x.globalCompositeOperation = 'source-over';
      FX.stars.frame(s, dt, t);
    },
  },
  lightning: {
    init(s) { s.bolts = []; s.next = 1.2; s.flash = 0; FX.rain.init(s); s.d = s.d.slice(0, Math.round(s.d.length * .5)); },
    frame(s, dt, t) {
      const { ctx: x, w, h } = s;
      FX.rain.frame(s, dt, t);
      if ((s.next -= dt * s.sp) < 0) { s.bolts.push({ segs: bolt(R(w * .1, w * .9), -10, R(w * .2, w * .8), h * R(.6, 1), 0, s.dpr), life: 1 }); s.flash = .55 * s.i; s.next = R(1.5, 5) / (.4 + s.i); }
      if (s.flash > 0) { x.fillStyle = rgba(s.c[0], s.flash * .35); x.fillRect(0, 0, w, h); s.flash -= dt * 2.5; }
      x.lineCap = 'round';
      for (const b of s.bolts) {
        b.life -= dt * 2.2; const a = Math.max(0, b.life) * (Math.random() < .2 ? .4 : 1);
        for (const [x1, y1, x2, y2, wd] of b.segs) {
          x.strokeStyle = rgba(s.c[0], a * .5); x.lineWidth = wd * 6; x.beginPath(); x.moveTo(x1, y1); x.lineTo(x2, y2); x.stroke();
          x.strokeStyle = rgba('#ffffff', a); x.lineWidth = wd * 1.6; x.beginPath(); x.moveTo(x1, y1); x.lineTo(x2, y2); x.stroke();
        }
      }
      s.bolts = s.bolts.filter(b => b.life > 0);
    },
  },
  plasma: {
    init(s) { s.pw = 96; s.ph2 = Math.max(24, Math.round(96 * s.h / Math.max(1, s.w))); s.pc = document.createElement('canvas'); s.pc.width = s.pw; s.pc.height = s.ph2; s.px = s.pc.getContext('2d'); s.img = s.px.createImageData(s.pw, s.ph2); s.cols = s.c.map(rgb); },
    frame(s, dt, t) {
      const { pw, ph2, img, cols } = s, d = img.data, T = t * .6 * s.sp, a = Math.round(255 * (.25 + .5 * s.i));
      for (let y = 0; y < ph2; y++) for (let x2 = 0; x2 < pw; x2++) {
        const u = x2 / pw * 6, v = y / ph2 * 6;
        let k = Math.sin(u + T) + Math.sin(v * 1.3 - T * 1.2) + Math.sin((u + v) * .7 + T * .8) + Math.sin(Math.hypot(u - 3 + Math.sin(T) * 2, v - 3) * 1.4);
        k = (k + 4) / 8 * cols.length; const i0 = Math.floor(k) % cols.length, i1 = (i0 + 1) % cols.length, f = k - Math.floor(k), o = (y * pw + x2) * 4;
        d[o] = cols[i0][0] + (cols[i1][0] - cols[i0][0]) * f; d[o + 1] = cols[i0][1] + (cols[i1][1] - cols[i0][1]) * f; d[o + 2] = cols[i0][2] + (cols[i1][2] - cols[i0][2]) * f; d[o + 3] = a;
      }
      s.px.putImageData(img, 0, 0); s.ctx.imageSmoothingEnabled = true; s.ctx.drawImage(s.pc, 0, 0, s.w, s.h);
    },
  },
  bokeh: {
    init(s) { s.b = Array.from({ length: count(s, 3, 8, 60) }, () => ({ x: R(s.w), y: R(s.h), r: R(20, 90) * s.dpr, vx: R(-8, 8), vy: R(-6, 6), col: pickc(s.c), ph: R(TAU) })); },
    frame(s, dt, t) {
      const { ctx: x, w, h } = s; x.globalCompositeOperation = 'lighter';
      for (const b of s.b) {
        b.x = (b.x + b.vx * dt * s.sp * s.dpr + w) % w; b.y = (b.y + b.vy * dt * s.sp * s.dpr + h) % h;
        x.globalAlpha = (.12 + .12 * Math.sin(t * .8 + b.ph)) * (.4 + s.i); x.drawImage(glow(b.col, 128, .7), b.x - b.r, b.y - b.r, b.r * 2, b.r * 2);
      }
      x.globalAlpha = 1; x.globalCompositeOperation = 'source-over';
    },
  },
  fireflies: {
    init(s) { s.f = Array.from({ length: count(s, 5, 12, 90) }, () => ({ x: R(s.w), y: R(s.h), a: R(TAU), v: R(10, 30), ph: R(TAU), col: pickc(s.c) })); },
    frame(s, dt, t) {
      const { ctx: x, w, h } = s; x.globalCompositeOperation = 'lighter';
      for (const f of s.f) {
        f.a += (Math.sin(t * .7 + f.ph) * 1.6) * dt; f.x += Math.cos(f.a) * f.v * dt * s.sp * s.dpr; f.y += Math.sin(f.a) * f.v * dt * s.sp * s.dpr;
        if (f.x < 0 || f.x > w) f.a = Math.PI - f.a; if (f.y < 0 || f.y > h) f.a = -f.a;
        const blink = Math.max(0, Math.sin(t * 1.4 + f.ph)) ** 3; x.globalAlpha = .15 + blink * .85 * s.i;
        const r = 14 * s.dpr; x.drawImage(glow(f.col, 48, .2), f.x - r, f.y - r, r * 2, r * 2);
      }
      x.globalAlpha = 1; x.globalCompositeOperation = 'source-over';
    },
  },
  sunset: {
    init(s) { s.m = [0, 1].map(k => Array.from({ length: 14 }, (_, i) => [i / 13, R(.05, .16) * (k ? .7 : 1)])); },
    frame(s, dt, t) {
      const { ctx: x, w, h } = s, hy = h * .58, sr = Math.min(w, h) * .26, sx = w / 2, sy = hy - sr * .35;
      const g = x.createLinearGradient(0, sy - sr, 0, sy + sr); g.addColorStop(0, s.c[1] || '#ffb000'); g.addColorStop(1, s.c[0]);
      x.save(); x.beginPath(); x.arc(sx, sy, sr, 0, TAU); x.clip(); x.fillStyle = g; x.fillRect(sx - sr, sy - sr, sr * 2, sr * 2);
      x.globalCompositeOperation = 'destination-out';
      for (let i = 0; i < 7; i++) { const yy = sy + sr * (.05 + i * .14) + ((t * 12 * s.sp * s.dpr) % (sr * .14)); x.fillRect(sx - sr, yy, sr * 2, Math.max(1, sr * .025 * (i + 1))); }
      x.restore();
      x.globalAlpha = .9; x.drawImage(glow(s.c[0], 256, .2), sx - sr * 2.2, sy - sr * 2.2, sr * 4.4, sr * 4.4); x.globalAlpha = 1;
      s.m.forEach((pts, k) => { x.fillStyle = k ? '#0a0418' : '#140a2a'; x.beginPath(); x.moveTo(0, hy); for (const [px, ph] of pts) x.lineTo(px * w, hy - ph * h * (k ? 1 : 1.3) * (.6 + .4 * Math.abs(Math.sin(px * 9 + k)))); x.lineTo(w, hy); x.fill(); });
      drawFloor(s, t, .58, s.c[2] || s.c[0]);
    },
  },
  glitch: {
    init(s) { s.next = .5; s.burst = 0; s.slices = []; },
    frame(s, dt, t) {
      const { ctx: x, w, h } = s;
      x.fillStyle = rgba(s.c[1] || s.c[0], .05); for (let y = (t * 60 * s.dpr) % (4 * s.dpr); y < h; y += 4 * s.dpr) x.fillRect(0, y, w, 1);
      if ((s.next -= dt * s.sp) < 0) { s.burst = R(.15, .45); s.next = R(.8, 3.5) / (.4 + s.i); }
      if (s.burst > 0) {
        s.burst -= dt; x.globalCompositeOperation = 'lighter';
        for (let k = 0; k < 6 + s.i * 10; k++) { x.fillStyle = rgba(pickc(s.c), R(.15, .5)); x.fillRect(R(-w * .1, w), R(h), R(w * .05, w * .5), R(2, 26) * s.dpr); }
        x.globalCompositeOperation = 'source-over';
      }
      for (let k = 0; k < 3; k++) { x.fillStyle = rgba('#ffffff', R(.02, .06)); x.fillRect(R(w), R(h), R(2, 40) * s.dpr, 1 * s.dpr); }
    },
  },
  topo: {
    init(s) { s.cs = Array.from({ length: 4 }, () => ({ x: R(), y: R(), ph: R(TAU), n: Math.round(R(7, 12)) })); },
    frame(s, dt, t) {
      const { ctx: x, w, h } = s, M = Math.max(w, h); x.lineWidth = 1.1 * s.dpr;
      for (const c of s.cs) {
        for (let k = 1; k <= c.n; k++) {
          const base = k / c.n * M * .42; x.strokeStyle = rgba(s.c[k % s.c.length], (.1 + .18 * s.i) * (1 - k / (c.n + 3))); x.beginPath();
          for (let a = 0; a <= TAU + .01; a += .12) { const rr = base * (1 + .1 * Math.sin(a * 3 + c.ph + t * .2 * s.sp + k * .4) + .06 * Math.sin(a * 5 - t * .15 * s.sp)); const px = c.x * w + Math.cos(a) * rr, py = c.y * h + Math.sin(a) * rr; a ? x.lineTo(px, py) : x.moveTo(px, py); }
          x.stroke();
        }
      }
    },
  },
};
function newPetal(s, anywhere) { return { x: R(-s.w * .1, s.w), y: anywhere ? R(s.h) : R(-60, -10), vx: R(10, 40), vy: R(30, 70), sw: R(.5, 1.5), ph: R(TAU), rot: R(TAU), vr: R(-1.5, 1.5), flip: R(TAU), vf: R(1, 3), size: R(5, 10), col: rgba(pickc(s.c), R(.7, .95)) }; }
function newEmber(s, anywhere) { return { x: R(s.w), y: anywhere ? R(s.h) : s.h + R(0, 30), v: R(30, 110), r: R(1, 3), ph: R(TAU), life: R(.6, 1.2), col: pickc(s.c) }; }
function newBubble(s, anywhere) { return { x: R(s.w), y: anywhere ? R(s.h) : s.h + R(10, 80), v: R(20, 70), r: R(4, 22) * s.dpr, sw: R(.6, 2), ph: R(TAU), col: pickc(s.c) }; }
function drawFloor(s, t, horizon, col) {
  const { ctx: x, w, h } = s, hy = h * horizon, vx = w / 2;
  const g = x.createLinearGradient(0, hy, 0, h); g.addColorStop(0, rgba(col, 0)); g.addColorStop(1, rgba(col, .1 * s.i)); x.fillStyle = g; x.fillRect(0, hy, w, h - hy);
  x.strokeStyle = rgba(col, .45 * (.4 + s.i)); x.lineWidth = 1.2 * s.dpr; x.beginPath();
  for (let k = -16; k <= 16; k++) { x.moveTo(vx + k * w * .02, hy); x.lineTo(vx + k * w * .16, h); }
  const off = (t * .35 * s.sp) % 1;
  for (let k = 0; k < 14; k++) { const z = (k + off) / 14, y = hy + (h - hy) * z * z; x.moveTo(0, y); x.lineTo(w, y); }
  x.stroke();
  x.strokeStyle = rgba(col, .9); x.lineWidth = 2 * s.dpr; x.beginPath(); x.moveTo(0, hy); x.lineTo(w, hy); x.stroke();
}
function bolt(x1, y1, x2, y2, depth, dpr) {
  const segs = []; const go = (ax, ay, bx, by, wd, d) => {
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 18 * dpr || d > 7) { segs.push([ax, ay, bx, by, wd]); return; }
    const mx = (ax + bx) / 2 + R(-.25, .25) * len, my = (ay + by) / 2 + R(-.1, .1) * len;
    go(ax, ay, mx, my, wd, d + 1); go(mx, my, bx, by, wd, d + 1);
    if (d < 3 && Math.random() < .35) go(mx, my, mx + R(-.6, .6) * len, my + R(.2, .7) * len, wd * .5, d + 2);
  };
  go(x1, y1, x2, y2, 2 * dpr, depth); return segs;
}

/**
 * Creates the animated background inside `host` (position:relative container). Returns a controller.
 * opts: { assetUrl(hash) → url, maxFps, dpr, reduced (bool), lowPower (bool), quality ('auto'|'max'|'balanced'|'saver'), onQuality(level, stats) }
 *
 * Performance guard: with quality 'auto' the controller measures the real frame rate and the CPU time spent drawing,
 * steps down max → balanced → saver → static when the device cannot keep up, and steps back up after a sustained
 * period of headroom. lowPower (battery/thermal) caps the level at 'saver'. Levels never exceed the user's choice.
 */
export const QUALITY = {
  max: { fps: 60, dpr: 2, q: 1 },
  balanced: { fps: 45, dpr: 1.25, q: .75 },
  saver: { fps: 24, dpr: 1, q: .45 },
  static: { fps: 0, dpr: 1, q: .45 },
};
const LEVELS = ['max', 'balanced', 'saver', 'static'];
export function createFx(host, theme, opts = {}) {
  const layer = document.createElement('div'); layer.className = 'tdfx';
  const media = document.createElement('div'); media.className = 'tdfx-media';
  const canvas = document.createElement('canvas'); canvas.className = 'tdfx-canvas';
  const overlay = document.createElement('div'); overlay.className = 'tdfx-overlay';
  layer.append(media, canvas, overlay); host.prepend(layer);
  const ctx = canvas.getContext('2d');
  let t = normalizeTheme(theme), s = null, raf = 0, running = false, last = 0, time = R(100), effect = null, ripples = [];
  const reduced = () => opts.reduced ?? matchMedia('(prefers-reduced-motion: reduce)').matches;
  const userQ = opts.quality || 'auto';
  const ceiling = () => { let c = userQ === 'auto' ? 'max' : userQ; if (opts.lowPower && LEVELS.indexOf(c) < 2) c = 'saver'; return c; };
  let level = userQ === 'auto' ? (opts.lowPower ? 'saver' : 'balanced') : ceiling();
  const L = () => QUALITY[level];
  const fpsCap = () => Math.min(L().fps || 1, opts.maxFps || 60);
  // governor state
  let win = { frames: 0, cost: 0, t0: 0 }, goodFor = 0, lastStats = { fps: 0, cost: 0, level };
  function govern(now) {
    if (!win.t0) { win.t0 = now; win.warm = true; return; }
    const span = now - win.t0; if (span < 2000) return;
    if (win.warm) { win = { frames: 0, cost: 0, t0: now }; return; } // first 2 s after (re)start = warm-up, not judged
    const fps = win.frames * 1000 / span, cost = win.cost / Math.max(1, win.frames);
    lastStats = { fps: Math.round(fps), cost: +cost.toFixed(2), level };
    win = { frames: 0, cost: 0, t0: now };
    if (userQ !== 'auto') { opts.onQuality?.(level, lastStats); return; }
    const target = fpsCap(), i = LEVELS.indexOf(level);
    const slow = fps < target * .78 || cost > 1000 / target * .45;
    if (slow && i < LEVELS.length - 1) { setLevel(LEVELS[i + 1]); goodFor = 0; return; }
    const ok = fps >= target * .95 && cost < 1000 / target * .2;
    goodFor = ok ? goodFor + span : 0;
    if (goodFor > 12000 && i > LEVELS.indexOf(ceiling())) { setLevel(LEVELS[i - 1]); goodFor = 0; }
    opts.onQuality?.(level, lastStats);
  }
  function setLevel(lv) {
    if (lv === level) return;
    level = lv; setup(); opts.onQuality?.(level, lastStats);
    if (level === 'static') { cancelAnimationFrame(raf); raf = 0; draw(0); }
  }

  function setupMedia() {
    media.innerHTML = '';
    const h = t.fx.assetHash; if (!h || !opts.assetUrl) return;
    const url = opts.assetUrl(h), isVid = opts.isVideo?.(h);
    const el = document.createElement(isVid ? 'video' : 'img');
    el.src = url; if (isVid) Object.assign(el, { muted: true, loop: true, autoplay: true, playsInline: true }); else el.alt = '';
    media.append(el);
    const dim = document.createElement('i'); dim.style.background = `rgba(0,0,0,${t.fx.assetDim})`; media.append(dim);
  }
  function setup() {
    const r = host.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, opts.dpr || L().dpr);
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    canvas.width = w; canvas.height = h;
    effect = FX[t.fx.background] || null;
    s = { ctx, w, h, dpr, c: palette(t), i: t.fx.intensity, sp: t.fx.speed, pointer: null, q: L().q };
    effect?.init(s);
    overlay.dataset.ov = t.fx.overlay;
    canvas.style.display = effect || t.fx.interactive ? '' : 'none';
  }
  function frame(now) {
    raf = requestAnimationFrame(frame);
    const minDt = 1000 / fpsCap();
    if (now - last < minDt - 1) return;
    // a long gap means the page was paused/hidden — restart the measurement window instead of counting it as slowness
    if (last && now - last > 500) win = { frames: 0, cost: 0, t0: now, warm: true };
    const dt = Math.min(.05, (now - (last || now)) / 1000); last = now; time += dt;
    const c0 = performance.now(); draw(dt); win.cost += performance.now() - c0; win.frames++;
    govern(now);
  }
  function draw(dt) {
    if (!s) return;
    if (effect?.trails) { ctx.globalCompositeOperation = 'destination-out'; ctx.fillStyle = `rgba(0,0,0,${effect.fade || .1})`; ctx.fillRect(0, 0, s.w, s.h); ctx.globalCompositeOperation = 'source-over'; }
    else ctx.clearRect(0, 0, s.w, s.h);
    effect?.frame(s, dt, time);
    // touch ripples (all effects): ring + sparks in the theme colours
    for (const p of ripples) {
      p.t += dt; const k = p.t / .9; if (k >= 1) continue;
      ctx.strokeStyle = rgba(p.col, (1 - k) * .7); ctx.lineWidth = 2.5 * s.dpr * (1 - k); ctx.beginPath(); ctx.arc(p.x, p.y, k * 160 * s.dpr, 0, TAU); ctx.stroke();
      for (const q of p.sp) { const d = k * q.v * s.dpr; ctx.globalAlpha = 1 - k; ctx.drawImage(glow(q.col, 16, .5), p.x + Math.cos(q.a) * d - 4 * s.dpr, p.y + Math.sin(q.a) * d - 4 * s.dpr, 8 * s.dpr, 8 * s.dpr); }
      ctx.globalAlpha = 1;
    }
    ripples = ripples.filter(p => p.t < .9);
    if (s.pointer && performance.now() - s.pointer.at > 1500) s.pointer = null;
  }
  const api = {
    theme: () => t,
    start() { if (running) return; running = true; if (!s) setup(); win = { frames: 0, cost: 0, t0: 0 }; if (reduced() || level === 'static') { draw(0); return; } last = 0; raf = requestAnimationFrame(frame); media.querySelector('video')?.play().catch(() => { }); },
    /** {fps, cost(ms per frame), level} measured over the last 2 s. */
    stats: () => ({ ...lastStats, level }),
    level: () => level,
    setLowPower(v) { if (!!opts.lowPower === !!v) return; opts.lowPower = !!v; const c = ceiling(); if (LEVELS.indexOf(level) < LEVELS.indexOf(c)) setLevel(c); },
    stop() { running = false; cancelAnimationFrame(raf); raf = 0; media.querySelector('video')?.pause(); },
    setTheme(nt) { t = normalizeTheme(nt); setupMedia(); setup(); if (running && reduced()) draw(0); },
    resize() { setup(); if (reduced()) draw(0); },
    /** Background reaction at page coordinates (clientX/clientY). */
    touch(cx, cy) {
      if (!t.fx.interactive || !s) return;
      const r = canvas.getBoundingClientRect(), x = (cx - r.left) / r.width * s.w, y = (cy - r.top) / r.height * s.h, c = palette(t);
      s.pointer = { x, y, at: performance.now() };
      ripples.push({ x, y, t: 0, col: c[0], sp: Array.from({ length: 10 }, () => ({ a: R(TAU), v: R(60, 180), col: pickc(c) })) });
      if (reduced() || level === 'static') draw(0);
    },
    destroy() { api.stop(); ro?.disconnect(); layer.remove(); },
    canvas, layer,
  };
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { if (s && Math.abs(host.getBoundingClientRect().width * s.dpr - s.w) > 2) api.resize(); }) : null;
  ro?.observe(host);
  setupMedia(); setup();
  return api;
}

// ───────────────────────── touch effects on tiles ─────────────────────────
/** Plays the theme's press effect inside a tile element at client coordinates. */
export function press(el, cx, cy, theme) {
  const t = normalizeTheme(theme), kind = t.motion.press, r = el.getBoundingClientRect();
  const x = cx == null ? r.width / 2 : cx - r.left, y = cy == null ? r.height / 2 : cy - r.top, [a1, a2, a3] = accents(t);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || kind === 'scale') return;
  const fx = document.createElement('span'); fx.className = 'tdp tdp-' + kind;
  fx.style.left = x + 'px'; fx.style.top = y + 'px';
  const D = Math.max(r.width, r.height) * 2.4; fx.style.setProperty('--d', D + 'px');
  const add = (cls, css) => { const i = document.createElement('i'); if (cls) i.className = cls; Object.assign(i.style, css); fx.append(i); return i; };
  switch (kind) {
    case 'burst': for (let k = 0; k < 12; k++) add('', { '--a': (k / 12 * 360 + R(-8, 8)) + 'deg', '--l': R(.25, .5) * D / 2 + 'px', background: [a1, a2, a3][k % 3] }); break;
    case 'spark': for (let k = 0; k < 14; k++) { const a = R(TAU), d = R(.15, .45) * D / 2; add('', { '--x': Math.cos(a) * d + 'px', '--y': Math.sin(a) * d + 'px', background: [a1, a2, '#ffffff'][k % 3], animationDelay: R(0, 60) + 'ms' }); } break;
    case 'pixel': { const n = 5, sz = Math.max(r.width, r.height) / n; fx.style.left = fx.style.top = '0'; for (let i = 0; i < n * n; i++) add('', { left: (i % n) * sz + 'px', top: Math.floor(i / n) * sz + 'px', width: sz + 'px', height: sz + 'px', background: [a1, a2][i % 2], animationDelay: R(0, 220) + 'ms' }); break; }
    case 'web': fx.innerHTML = webSvg('#ffffff'); break;
    case 'glitch': el.classList.remove('tdp-glitching'); void el.offsetWidth; el.classList.add('tdp-glitching'); setTimeout(() => el.classList.remove('tdp-glitching'), 420); break;
    case 'shockwave': add('', {}); add('', { animationDelay: '90ms' }); break;
    default: add('', {}); // ripple
  }
  el.append(fx); setTimeout(() => fx.remove(), 900);
}
function webSvg(col) {
  let p = ''; const n = 10;
  for (let k = 0; k < n; k++) { const a = k / n * TAU; p += `M50 50L${50 + Math.cos(a) * 48} ${50 + Math.sin(a) * 48}`; }
  for (const rr of [12, 22, 33, 44]) { for (let k = 0; k <= n; k++) { const a = k / n * TAU, m = (k - .5) / n * TAU; p += k ? `Q${50 + Math.cos(m) * rr * .86} ${50 + Math.sin(m) * rr * .86} ${50 + Math.cos(a) * rr} ${50 + Math.sin(a) * rr}` : `M${50 + rr} 50`; } }
  return `<svg viewBox="0 0 100 100"><path d="${p}" fill="none" stroke="${col}" stroke-width=".7" stroke-linecap="round" vector-effect="non-scaling-stroke" stroke-opacity=".9"/></svg>`;
}

/** Staggered entrance for a tile (class removed afterwards so idle animations can take over). */
export function enter(el, i) {
  if (i != null) el.style.setProperty('--i', i);
  el.classList.remove('tdin'); void el.offsetWidth; el.classList.add('tdin');
  const done = e => { if (e.animationName === 'tdEnter') { el.classList.remove('tdin'); el.removeEventListener('animationend', done); } };
  el.addEventListener('animationend', done);
  setTimeout(() => el.classList.remove('tdin'), 2500); // safety (animation disabled / element hidden)
}

/** Small decorative helper: renders a static/animated mini preview of a theme into a host (Studio gallery cards). */
export function miniPreview(host, theme, opts = {}) {
  const fx = createFx(host, theme, { ...opts, dpr: 1, maxFps: opts.maxFps || 30 });
  return fx;
}
