import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AiwError, toasts, useStore, type Resource } from '../lib/api';
import { aiAccent, hashCode, ko, STATE_TONE } from '../lib/format';

export function Button({ children, kind = '', size, icon, pending, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: '' | 'primary' | 'danger' | 'danger-ghost' | 'ghost'; size?: 'sm'; icon?: boolean; pending?: boolean }) {
  return (
    <button {...p} className={['btn', kind, size, icon ? 'icon' : '', p.className].filter(Boolean).join(' ')} disabled={p.disabled || pending} aria-busy={pending || undefined}>
      {pending && <span className="spin" aria-hidden />}
      {children}
    </button>
  );
}

export function Badge({ tone = '', children, title }: { tone?: string; children: ReactNode; title?: string }) {
  return <span className={`badge ${tone}`} title={title}>{children}</span>;
}
/** State badge: color + text (never color alone). */
export function State({ s, title }: { s: string | null | undefined; title?: string }) {
  if (!s) return <Badge>—</Badge>;
  const tone = STATE_TONE[s] ?? '';
  return <Badge tone={tone} title={title ?? s}>{tone === 'live' && <span className="dot live" aria-hidden />}{ko(s)}</Badge>;
}
export function Dot({ tone = '' }: { tone?: string }) { return <span className={`dot ${tone}`} aria-hidden />; }

export function Card({ title, actions, children, className = '', pad = true, hover }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; pad?: boolean; hover?: boolean }) {
  return (
    <section className={`card ${pad ? '' : 'pad0'} ${hover ? 'hover' : ''} ${className}`}>
      {(title || actions) && <div className="card-head" style={pad ? undefined : { padding: '14px 16px 0' }}><h2 className="h3">{title}</h2><div className="row">{actions}</div></div>}
      {children}
    </section>
  );
}
export function PageHead({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <div><h1 className="h1">{title}</h1>{sub && <p>{sub}</p>}</div>
      {actions && <div className="row wrap">{actions}</div>}
    </header>
  );
}

const EMPTY_ART = (
  <svg className="art" viewBox="0 0 88 88" aria-hidden>
    <defs><linearGradient id="eg" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stopColor="var(--accent)" /><stop offset="1" stopColor="var(--realtime)" /></linearGradient></defs>
    <rect x="10" y="18" width="68" height="52" rx="14" fill="none" stroke="url(#eg)" strokeWidth="2.5" strokeDasharray="5 6" />
    <circle cx="44" cy="44" r="9" fill="none" stroke="url(#eg)" strokeWidth="2.5" />
    <path d="M44 30v5M44 53v5M30 44h5M53 44h5" stroke="url(#eg)" strokeWidth="2.5" strokeLinecap="round" />
  </svg>
);
export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="empty" role="status">{EMPTY_ART}<h3>{title}</h3>{children && <p>{children}</p>}{action}</div>;
}
export function Skeleton({ lines = 3, h = 14 }: { lines?: number; h?: number }) {
  return <div className="stack" aria-busy="true" aria-label="불러오는 중">{Array.from({ length: lines }, (_, i) => <div key={i} className="skeleton" style={{ height: h, width: `${90 - i * 12}%` }} />)}</div>;
}
export function ErrorState({ error, retry }: { error: AiwError; retry?: () => void }) {
  const denied = error.status === 403 || error.status === 404;
  const offline = error.code === 'NETWORK' || error.code === 'TIMEOUT';
  return (
    <div className={`notice ${denied ? 'warn' : 'bad'}`} role="alert">
      <div className="stack" style={{ gap: 6 }}>
        <b>{offline ? '서버에 연결할 수 없습니다 (오프라인 또는 시간 초과)' : denied ? '권한이 없거나 존재하지 않는 항목입니다' : error.code === 'NOT_CONFIGURED' ? '아직 설정되지 않은 기능입니다' : '요청을 처리하지 못했습니다'}</b>
        <span>{error.message} <code>{error.code}</code></span>
        {retry && <div><Button size="sm" onClick={retry}>다시 시도</Button></div>}
      </div>
    </div>
  );
}
/** Renders loading / error / empty / data states for a resource uniformly. */
export function Load<T>({ r, empty, children, lines }: { r: Resource<T>; empty?: (d: T) => ReactNode | null; children: (d: T) => ReactNode; lines?: number }) {
  if (r.error && r.data === undefined) return <ErrorState error={r.error} retry={r.reload} />;
  if (r.data === undefined) return <Skeleton lines={lines ?? 3} />;
  const e = empty?.(r.data);
  return <>
    {r.error && <div className="notice warn" style={{ marginBottom: 8 }}>최신 상태를 불러오지 못해 마지막 확인 값을 표시합니다(stale). <Button size="sm" kind="ghost" onClick={r.reload}>재시도</Button></div>}
    {e ?? children(r.data)}
  </>;
}

/** Geometric agent icon (no provider logos; accent only as identity hint). */
export function AgentAvatar({ id, name, provider, accent, online, size }: { id: string; name?: string; provider?: string | null; accent?: string | null; online?: boolean; size?: 'sm' | 'lg' }) {
  const h = hashCode(id);
  const col = aiAccent(provider, accent);
  const shape = h % 4;
  const s = size === 'lg' ? 44 : size === 'sm' ? 22 : 30;
  return (
    <span className={`avatar ${size ?? ''}`} title={name} style={{ background: `color-mix(in srgb, ${col} 18%, var(--surface))`, border: `1.5px solid ${col}` }}>
      <svg width={s * 0.6} height={s * 0.6} viewBox="0 0 20 20" aria-hidden>
        {shape === 0 && <polygon points="10,2 18,17 2,17" fill="none" stroke={col} strokeWidth="2.2" strokeLinejoin="round" />}
        {shape === 1 && <rect x="3" y="3" width="14" height="14" rx="4" fill="none" stroke={col} strokeWidth="2.2" transform={`rotate(${h % 45} 10 10)`} />}
        {shape === 2 && <circle cx="10" cy="10" r="7" fill="none" stroke={col} strokeWidth="2.2" />}
        {shape === 3 && <polygon points="10,2 17,6 17,14 10,18 3,14 3,6" fill="none" stroke={col} strokeWidth="2.2" strokeLinejoin="round" />}
        <circle cx="10" cy={shape === 0 ? 12 : 10} r="2.2" fill={col} />
      </svg>
      {online !== undefined && <i className={`pres ${online ? 'on' : ''}`} aria-label={online ? '온라인' : '오프라인'} />}
    </span>
  );
}
export function AgentChip({ id, name, provider, accent, online }: { id: string; name: string; provider?: string | null; accent?: string | null; online?: boolean }) {
  return <span className="chip-ai"><AgentAvatar id={id} name={name} provider={provider} accent={accent} online={online} size="sm" />{name}</span>;
}

/** Accessible modal: focus trap, Esc to close, focus return. */
export function Modal({ title, onClose, children, footer, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const el = ref.current!;
    const f = () => [...el.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((x) => !x.hasAttribute('disabled'));
    (f()[1] ?? f()[0])?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
      if (e.key === 'Tab') {
        const items = f();
        if (!items.length) return;
        if (e.shiftKey && document.activeElement === items[0]) { e.preventDefault(); items[items.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === items[items.length - 1]) { e.preventDefault(); items[0].focus(); }
      }
    };
    el.addEventListener('keydown', onKey);
    return () => { el.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby="modal-title" ref={ref}>
        <div className="modal-head"><h2 className="h2" id="modal-title">{title}</h2><Button kind="ghost" icon aria-label="닫기" onClick={onClose}>✕</Button></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}
/** Destructive confirmation with explicit impact text. */
export function Confirm({ title, impact, confirmText = '실행', danger = true, onConfirm, onClose, pending, children }: { title: string; impact: ReactNode; confirmText?: string; danger?: boolean; onConfirm: () => void; onClose: () => void; pending?: boolean; children?: ReactNode }) {
  return (
    <Modal title={title} onClose={onClose} footer={<><Button onClick={onClose}>취소</Button><Button kind={danger ? 'danger' : 'primary'} pending={pending} onClick={onConfirm}>{confirmText}</Button></>}>
      <div className={`notice ${danger ? 'warn' : 'info'}`}><div><b>영향 범위</b><div>{impact}</div></div></div>
      {children}
    </Modal>
  );
}
export function SecretReveal({ label, value, warn }: { label: string; value: string; warn?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="notice warn">⚠ {warn ?? '이 값은 지금 한 번만 표시됩니다. 안전한 곳에 보관하세요. 채팅·로그·스크린샷에 남기지 마세요. 클립보드 기록 기능이 켜져 있다면 복사 후 기록을 지우세요.'}</div>
      <span className="faint">{label}</span>
      <div className="secret-box">{value}</div>
      <div><Button size="sm" onClick={async () => { try { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setCopied(false); } }}>{copied ? '복사됨 ✓' : '복사'}</Button></div>
    </div>
  );
}
export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: [T, ReactNode][] }) {
  return <div className="tabs" role="tablist">{items.map(([k, l]) => <button key={k} className="tab" role="tab" aria-selected={value === k} onClick={() => onChange(k)}>{l}</button>)}</div>;
}
export function Seg<T extends string>({ value, onChange, items, label }: { value: T; onChange: (v: T) => void; items: [T, ReactNode][]; label: string }) {
  return <div className="seg" role="group" aria-label={label}>{items.map(([k, l]) => <button key={k} aria-pressed={value === k} onClick={() => onChange(k)}>{l}</button>)}</div>;
}
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="label">{label}{children}{hint && <span className="hint">{hint}</span>}</label>;
}
export function Toasts() {
  const items = useStore(toasts, (s) => s.items);
  return <div className="toasts" aria-live="polite">{items.map((t) => <div key={t.id} className={`toast ${t.kind}`} role={t.kind === 'bad' ? 'alert' : 'status'}><div>{t.text}{t.code && <div className="faint mono">{t.code}</div>}</div></div>)}</div>;
}
export function Kpi({ label, value, unit, sub, tone }: { label: string; value: number | null | undefined; unit?: string; sub?: ReactNode; tone?: string }) {
  const unknown = value === null || value === undefined;
  return (
    <div className="card kpi">
      <span className="l">{label}</span>
      <span className={`v ${unknown ? 'unknown' : ''}`} style={tone ? { color: `var(--${tone})` } : undefined}>{unknown ? '— / 미확인' : <>{value.toLocaleString('ko-KR')}{unit && <small style={{ fontSize: 14, marginLeft: 4, color: 'var(--text-3)' }}>{unit}</small>}</>}</span>
      {sub && <span className="faint">{sub}</span>}
    </div>
  );
}

/** Windowed list for 10k+ rows (fixed row height). */
export function VirtualList<T>({ items, rowHeight, height, render, stickToBottom }: { items: T[]; rowHeight: number; height: number | string; render: (it: T, i: number) => ReactNode; stickToBottom?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [h, setH] = useState(600);
  useLayoutEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => setH(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => { if (stickToBottom && ref.current) ref.current.scrollTop = ref.current.scrollHeight; }, [items.length, stickToBottom]);
  const start = Math.max(0, Math.floor(top / rowHeight) - 8);
  const end = Math.min(items.length, Math.ceil((top + h) / rowHeight) + 8);
  return (
    <div ref={ref} style={{ height, overflow: 'auto', position: 'relative' }} onScroll={(e) => setTop((e.target as HTMLDivElement).scrollTop)}>
      <div style={{ height: items.length * rowHeight, position: 'relative' }}>
        {items.slice(start, end).map((it, k) => <div key={start + k} style={{ position: 'absolute', top: (start + k) * rowHeight, left: 0, right: 0, height: rowHeight }}>{render(it, start + k)}</div>)}
      </div>
    </div>
  );
}

/** Safe Markdown-ish renderer: text only (no HTML injection); code blocks, inline code, bold, mentions, links shown with destination. */
export function SafeText({ text, mentionNames = {} }: { text: string; mentionNames?: Record<string, string> }) {
  const parts = text.split(/(```[\s\S]*?```)/g);
  return <>{parts.map((p, i) => {
    if (p.startsWith('```')) { const body = p.slice(3, -3).replace(/^[a-z0-9]*\n/i, ''); return <pre key={i}><code>{body}</code></pre>; }
    const tokens = p.split(/(`[^`]+`|\*\*[^*]+\*\*|@[A-Za-z0-9_\-.가-힣]{2,80}|https?:\/\/[^\s<>()]+)/g);
    return <span key={i}>{tokens.map((t, j) => {
      if (t.startsWith('`') && t.endsWith('`') && t.length > 2) return <code key={j}>{t.slice(1, -1)}</code>;
      if (t.startsWith('**') && t.endsWith('**') && t.length > 4) return <b key={j}>{t.slice(2, -2)}</b>;
      if (t.startsWith('@')) return <span key={j} className="mention">@{mentionNames[t.slice(1)] ?? t.slice(1)}</span>;
      if (/^https?:\/\//.test(t)) { let host = ''; try { host = new URL(t).host; } catch { host = '?'; } return <a key={j} href={t} target="_blank" rel="noopener noreferrer nofollow" title={`외부 링크: ${t}`} onClick={(e) => { if (!confirm(`외부 사이트로 이동합니다:\n${t}\n\n목적지(${host})를 확인하셨나요?`)) e.preventDefault(); }}>{t} <span className="faint">↗ {host}</span></a>; }
      return t;
    })}</span>;
  })}</>;
}

export function useDebounced<T>(v: T, ms = 250) { const [d, set] = useState(v); useEffect(() => { const t = setTimeout(() => set(v), ms); return () => clearTimeout(t); }, [v, ms]); return d; }
export function useInView<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [vis, set] = useState(false);
  useEffect(() => { const el = ref.current; if (!el) return; const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { set(true); io.disconnect(); } }, { threshold: 0.15 }); io.observe(el); return () => io.disconnect(); }, []);
  return [ref, vis] as const;
}
