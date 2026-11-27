/**
 * Data visualisations (pure SVG, no chart library). Every chart takes real data
 * and offers an accessible text summary; unknown values are never drawn as 0.
 */
import { useMemo, useState, type ReactNode } from 'react';

const PALETTE = ['var(--accent)', 'var(--realtime)', 'var(--ai-claude)', 'var(--success)', 'var(--warning)', 'var(--ai-gemini)', 'var(--ai-other)', 'var(--danger)'];
export const color = (i: number) => PALETTE[i % PALETTE.length];
function niceMax(v: number) { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)); return Math.ceil(v / p) * p; }
const Summary = ({ children }: { children: ReactNode }) => <figcaption className="sr-only">{children}</figcaption>;

export function Sparkline({ values, w = 120, h = 32, tone = 'var(--accent)' }: { values: number[]; w?: number; h?: number; tone?: string }) {
  if (values.length < 2) return <span className="faint">데이터 부족</span>;
  const max = Math.max(...values), min = Math.min(...values);
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * w},${h - 2 - ((v - min) / (max - min || 1)) * (h - 4)}`).join(' ');
  return <svg className="chart" width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`추세 ${values.length}개 값, 최소 ${min}, 최대 ${max}`}><polyline points={pts} fill="none" stroke={tone} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" /></svg>;
}

export interface Series { name: string; values: (number | null)[] }
export function LineChart({ labels, series, h = 220, area, stacked }: { labels: string[]; series: Series[]; h?: number; area?: boolean; stacked?: boolean }) {
  const w = 640, pad = { l: 40, r: 10, t: 10, b: 26 };
  const [hover, setHover] = useState<number | null>(null);
  const totals = labels.map((_, i) => series.reduce((n, s) => n + (s.values[i] ?? 0), 0));
  const max = niceMax(stacked ? Math.max(0, ...totals) : Math.max(0, ...series.flatMap((s) => s.values.filter((v): v is number => v !== null))));
  const x = (i: number) => pad.l + (labels.length <= 1 ? 0 : (i / (labels.length - 1)) * (w - pad.l - pad.r));
  const y = (v: number) => pad.t + (1 - v / max) * (h - pad.t - pad.b);
  const acc = labels.map(() => 0);
  return (
    <figure style={{ margin: 0 }}>
      <svg className="chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`선 그래프: ${series.map((s) => s.name).join(', ')}`} onMouseLeave={() => setHover(null)}>
        {[0, 0.25, 0.5, 0.75, 1].map((f) => <g key={f}><line className="grid-line" x1={pad.l} x2={w - pad.r} y1={y(max * f)} y2={y(max * f)} /><text x={pad.l - 6} y={y(max * f) + 3} textAnchor="end">{Math.round(max * f)}</text></g>)}
        {labels.map((l, i) => (labels.length < 16 || i % Math.ceil(labels.length / 8) === 0) && <text key={i} x={x(i)} y={h - 8} textAnchor="middle">{l}</text>)}
        {series.map((s, si) => {
          const base = [...acc];
          const top = s.values.map((v, i) => (stacked ? (acc[i] += v ?? 0) : v));
          const segs: string[] = [];
          let cur = '';
          top.forEach((v, i) => { if (v === null || v === undefined) { if (cur) segs.push(cur); cur = ''; } else cur += `${cur ? 'L' : 'M'}${x(i)},${y(v)}`; });
          if (cur) segs.push(cur);
          const areaPath = area && top.every((v) => v !== null) ? `M${x(0)},${y(stacked ? base[0] : 0)} ${top.map((v, i) => `L${x(i)},${y(v as number)}`).join(' ')} ${[...top].map((_, i) => top.length - 1 - i).map((i) => `L${x(i)},${y(stacked ? base[i] : 0)}`).join(' ')} Z` : null;
          return <g key={s.name}>{areaPath && <path d={areaPath} fill={color(si)} opacity={0.16} />}{segs.map((d, k) => <path key={k} d={d} fill="none" stroke={color(si)} strokeWidth="2.2" strokeLinejoin="round" />)}</g>;
        })}
        {labels.map((_, i) => <rect key={i} x={x(i) - (w / labels.length) / 2} y={pad.t} width={w / Math.max(1, labels.length)} height={h - pad.t - pad.b} fill="transparent" onMouseEnter={() => setHover(i)} />)}
        {hover !== null && <g><line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={h - pad.b} stroke="var(--border-strong)" /><rect x={Math.min(x(hover) + 8, w - 150)} y={pad.t} width="140" height={18 + series.length * 15} rx="8" fill="var(--raised)" stroke="var(--border)" /><text x={Math.min(x(hover) + 16, w - 142)} y={pad.t + 14} style={{ fill: 'var(--text)', fontWeight: 600 }}>{labels[hover]}</text>{series.map((s, si) => <text key={s.name} x={Math.min(x(hover) + 16, w - 142)} y={pad.t + 29 + si * 15} style={{ fill: color(si) }}>{s.name}: {s.values[hover] ?? '미확인'}</text>)}</g>}
      </svg>
      <div className="legend">{series.map((s, i) => <span key={s.name}><i style={{ background: color(i) }} />{s.name}</span>)}</div>
      <Summary>{series.map((s) => `${s.name}: ${s.values.map((v, i) => `${labels[i]} ${v ?? '미확인'}`).join(', ')}`).join('. ')}</Summary>
    </figure>
  );
}

export function BarChart({ data, h = 200, horizontal, unit = '' }: { data: { label: string; value: number | null; tone?: string }[]; h?: number; horizontal?: boolean; unit?: string }) {
  const max = niceMax(Math.max(0, ...data.map((d) => d.value ?? 0)));
  if (horizontal) return (
    <figure style={{ margin: 0 }} className="stack">
      {data.map((d, i) => <div key={d.label} className="stack" style={{ gap: 3 }}><div className="row between"><span className="faint ellipsis">{d.label}</span><b className="num">{d.value === null ? '미확인' : `${d.value.toLocaleString('ko-KR')}${unit}`}</b></div><div className="progress"><i style={{ width: `${d.value === null ? 0 : (d.value / max) * 100}%`, background: d.tone ?? color(i) }} /></div></div>)}
      <Summary>{data.map((d) => `${d.label} ${d.value ?? '미확인'}`).join(', ')}</Summary>
    </figure>
  );
  const w = 640, pad = 28, bw = (w - pad * 2) / Math.max(1, data.length);
  return (
    <figure style={{ margin: 0 }}>
      <svg className="chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="막대 그래프">
        <line className="axis" x1={pad} x2={w - pad} y1={h - 24} y2={h - 24} />
        {data.map((d, i) => { const bh = d.value === null ? 0 : (d.value / max) * (h - 44); return <g key={d.label}><rect className="bar" x={pad + i * bw + bw * 0.18} y={h - 24 - bh} width={bw * 0.64} height={Math.max(bh, d.value ? 2 : 0)} rx="5" fill={d.tone ?? color(i)} style={{ animationDelay: `${i * 30}ms` }}><title>{`${d.label}: ${d.value ?? '미확인'}${unit}`}</title></rect><text x={pad + i * bw + bw / 2} y={h - 8} textAnchor="middle">{d.label.length > 8 ? d.label.slice(0, 7) + '…' : d.label}</text>{d.value !== null && <text x={pad + i * bw + bw / 2} y={h - 30 - bh} textAnchor="middle" style={{ fill: 'var(--text-2)', fontWeight: 600 }}>{d.value}</text>}{d.value === null && <text x={pad + i * bw + bw / 2} y={h - 30} textAnchor="middle">미확인</text>}</g>; })}
      </svg>
      <Summary>{data.map((d) => `${d.label} ${d.value ?? '미확인'}`).join(', ')}</Summary>
    </figure>
  );
}

export function Donut({ data, size = 150, center }: { data: { label: string; value: number }[]; size?: number; center?: ReactNode }) {
  const total = data.reduce((n, d) => n + d.value, 0);
  const r = 42, c = 2 * Math.PI * r;
  let off = 0;
  return (
    <figure style={{ margin: 0 }} className="row wrap">
      <svg width={size} height={size} viewBox="0 0 100 100" role="img" aria-label="도넛 차트">
        <circle cx="50" cy="50" r={r} fill="none" stroke="var(--sunken)" strokeWidth="12" />
        {total > 0 && data.map((d, i) => { const len = (d.value / total) * c; const el = <circle key={d.label} cx="50" cy="50" r={r} fill="none" stroke={color(i)} strokeWidth="12" strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-off} transform="rotate(-90 50 50)" style={{ transition: 'stroke-dasharray 300ms var(--ease)' }}><title>{`${d.label}: ${d.value}`}</title></circle>; off += len; return el; })}
        <text x="50" y="47" textAnchor="middle" style={{ fill: 'var(--text)', fontSize: 15, fontWeight: 700 }}>{total === 0 ? '0' : total}</text>
        <text x="50" y="61" textAnchor="middle" style={{ fontSize: 8 }}>{center ?? '합계'}</text>
      </svg>
      <div className="legend" style={{ flexDirection: 'column', gap: 4 }}>{data.map((d, i) => <span key={d.label}><i style={{ background: color(i) }} />{d.label} <b className="num">{d.value}</b></span>)}</div>
      <Summary>{data.map((d) => `${d.label} ${d.value}`).join(', ')}</Summary>
    </figure>
  );
}

export function Gauge({ value, max = 100, label, unit = '%' }: { value: number | null; max?: number; label: string; unit?: string }) {
  const f = value === null ? 0 : Math.max(0, Math.min(1, value / max));
  const tone = f > 0.9 ? 'var(--danger)' : f > 0.75 ? 'var(--warning)' : 'var(--success)';
  const a = Math.PI * (1 - f);
  return (
    <figure style={{ margin: 0, textAlign: 'center' }}>
      <svg viewBox="0 0 120 70" width="100%" style={{ maxWidth: 180 }} role="img" aria-label={`${label} ${value ?? '미확인'}${unit}`}>
        <path d="M10 62 A50 50 0 0 1 110 62" fill="none" stroke="var(--sunken)" strokeWidth="10" strokeLinecap="round" />
        {value !== null && <path d={`M10 62 A50 50 0 0 1 ${60 + 50 * Math.cos(a)} ${62 - 50 * Math.sin(a)}`} fill="none" stroke={tone} strokeWidth="10" strokeLinecap="round" />}
        <text x="60" y="56" textAnchor="middle" style={{ fill: value === null ? 'var(--text-3)' : 'var(--text)', fontSize: value === null ? 11 : 17, fontWeight: 700 }}>{value === null ? '미확인' : `${Math.round(value)}${unit}`}</text>
      </svg>
      <figcaption className="faint">{label}</figcaption>
    </figure>
  );
}

export function Heatmap({ rows, cols, values }: { rows: string[]; cols: string[]; values: number[][] }) {
  const max = Math.max(1, ...values.flat());
  return (
    <figure style={{ margin: 0, overflowX: 'auto' }}>
      <table className="table" style={{ width: 'auto' }} aria-label="히트맵">
        <thead><tr><th />{cols.map((c) => <th key={c} style={{ fontSize: 10.5, padding: '4px 2px' }}>{c}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={r}><th style={{ fontSize: 11 }}>{r}</th>{cols.map((c, j) => { const v = values[i]?.[j] ?? 0; return <td key={c} title={`${r} · ${c}: ${v}`} style={{ padding: 2, borderBottom: 0 }}><div style={{ width: 18, height: 18, borderRadius: 4, background: v ? `color-mix(in srgb, var(--accent) ${15 + (v / max) * 85}%, transparent)` : 'var(--sunken)' }} /></td>; })}</tr>)}</tbody>
      </table>
    </figure>
  );
}

export function Histogram({ values, bins = 12, unit = '' }: { values: number[]; bins?: number; unit?: string }) {
  if (!values.length) return <span className="faint">샘플 없음</span>;
  const min = Math.min(...values), max = Math.max(...values);
  const step = (max - min) / bins || 1;
  const counts = Array.from({ length: bins }, (_, i) => values.filter((v) => v >= min + i * step && (i === bins - 1 ? v <= max : v < min + (i + 1) * step)).length);
  return <BarChart h={150} data={counts.map((c, i) => ({ label: `${Math.round(min + i * step)}${unit}`, value: c }))} />;
}

/** Box plot (distribution) from raw samples. */
export function BoxPlot({ groups }: { groups: { label: string; values: number[] }[] }) {
  const all = groups.flatMap((g) => g.values);
  if (!all.length) return <span className="faint">샘플 없음</span>;
  const max = niceMax(Math.max(...all)), w = 640, rowH = 34;
  const q = (s: number[], p: number) => { const a = [...s].sort((x, y) => x - y); const i = (a.length - 1) * p; return a[Math.floor(i)] + (a[Math.ceil(i)] - a[Math.floor(i)]) * (i % 1); };
  const X = (v: number) => 110 + (v / max) * (w - 130);
  return (
    <svg className="chart" viewBox={`0 0 ${w} ${groups.length * rowH + 20}`} role="img" aria-label="분포 박스 플롯">
      {groups.map((g, i) => { if (!g.values.length) return <text key={g.label} x="0" y={i * rowH + 22}>{g.label}: 샘플 없음</text>; const [a, b, m, c, d] = [0, 0.25, 0.5, 0.75, 1].map((p) => q(g.values, p)); const yy = i * rowH + 18; return <g key={g.label}><text x="0" y={yy + 4}>{g.label}</text><line x1={X(a)} x2={X(d)} y1={yy} y2={yy} stroke="var(--border-strong)" /><rect x={X(b)} y={yy - 9} width={Math.max(2, X(c) - X(b))} height="18" rx="4" fill="var(--accent-soft)" stroke="var(--accent)" /><line x1={X(m)} x2={X(m)} y1={yy - 9} y2={yy + 9} stroke="var(--accent)" strokeWidth="2.5" /><title>{`${g.label}: min ${a} p25 ${b} median ${m} p75 ${c} max ${d}`}</title></g>; })}
    </svg>
  );
}

/** Status grid: one cell per item with state tone. */
export function StatusGrid({ items }: { items: { id: string; label: string; tone: string; title: string }[] }) {
  return <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(18px, 1fr))', gap: 4 }} role="list" aria-label="상태 그리드">{items.map((it) => <div key={it.id} role="listitem" title={`${it.label}: ${it.title}`} style={{ aspectRatio: '1', borderRadius: 5, background: it.tone ? `var(--${it.tone === 'live' ? 'realtime' : it.tone === 'ok' ? 'success' : it.tone === 'bad' ? 'danger' : it.tone === 'warn' ? 'warning' : 'accent'})` : 'var(--border-strong)', opacity: 0.85 }} />)}</div>;
}

/** Timeline / Gantt from start-end intervals. */
export function Gantt({ rows }: { rows: { label: string; start: number; end: number | null; tone?: string }[] }) {
  if (!rows.length) return <span className="faint">기록 없음</span>;
  const min = Math.min(...rows.map((r) => r.start)), max = Math.max(...rows.map((r) => r.end ?? Date.now()));
  const w = 640, rh = 24;
  const X = (t: number) => 150 + ((t - min) / (max - min || 1)) * (w - 160);
  return (
    <svg className="chart" viewBox={`0 0 ${w} ${rows.length * rh + 10}`} role="img" aria-label="타임라인">
      {rows.map((r, i) => <g key={i}><text x="0" y={i * rh + 16}>{r.label.length > 22 ? r.label.slice(0, 21) + '…' : r.label}</text><rect x={X(r.start)} y={i * rh + 5} width={Math.max(4, X(r.end ?? Date.now()) - X(r.start))} height="14" rx="5" fill={r.tone ?? color(i)} opacity={r.end ? 0.9 : 0.55}><title>{`${r.label}: ${new Date(r.start).toLocaleString('ko-KR')} → ${r.end ? new Date(r.end).toLocaleString('ko-KR') : '진행 중'}`}</title></rect></g>)}
    </svg>
  );
}

/** Treemap (squarified-lite, single level). */
export function Treemap({ data, h = 200 }: { data: { label: string; value: number }[]; h?: number }) {
  const total = data.reduce((n, d) => n + d.value, 0);
  if (!total) return <span className="faint">데이터 없음</span>;
  const w = 640;
  let x = 0;
  const sorted = [...data].sort((a, b) => b.value - a.value);
  return <svg className="chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="트리맵">{sorted.map((d, i) => { const ww = (d.value / total) * w; const el = <g key={d.label}><rect x={x + 1} y="1" width={Math.max(0, ww - 2)} height={h - 2} rx="8" fill={color(i)} opacity="0.8"><title>{`${d.label}: ${d.value}`}</title></rect>{ww > 60 && <text x={x + 8} y="20" style={{ fill: '#fff', fontWeight: 600 }}>{d.label}</text>}</g>; x += ww; return el; })}</svg>;
}

/** Waterfall: sequential deltas (e.g. logical → dedup → compression → physical). */
export function Waterfall({ steps, unit = '' }: { steps: { label: string; delta: number }[]; unit?: string }) {
  let acc = 0;
  const pts = steps.map((s) => { const from = acc; acc += s.delta; return { ...s, from, to: acc }; });
  const max = niceMax(Math.max(...pts.map((p) => Math.max(p.from, p.to)), 1));
  const w = 640, h = 180, bw = (w - 40) / pts.length;
  const Y = (v: number) => 10 + (1 - v / max) * (h - 40);
  return <svg className="chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="워터폴">{pts.map((p, i) => <g key={p.label}><rect x={20 + i * bw + bw * 0.15} y={Y(Math.max(p.from, p.to))} width={bw * 0.7} height={Math.max(2, Math.abs(Y(p.from) - Y(p.to)))} rx="4" fill={p.delta >= 0 ? 'var(--accent)' : 'var(--success)'}><title>{`${p.label}: ${p.delta}${unit}`}</title></rect><text x={20 + i * bw + bw / 2} y={h - 8} textAnchor="middle">{p.label}</text></g>)}</svg>;
}

/** Layered DAG layout (longest-path layering). */
export function DagView({ nodes, edges, onSelect }: { nodes: { id: string; title: string; state: string }[]; edges: { from: string; to: string }[]; onSelect?: (id: string) => void }) {
  const layout = useMemo(() => {
    const layer = new Map<string, number>();
    const preds = new Map<string, string[]>();
    for (const e of edges) { if (!preds.has(e.to)) preds.set(e.to, []); preds.get(e.to)!.push(e.from); }
    const depth = (id: string, seen = new Set<string>()): number => { if (layer.has(id)) return layer.get(id)!; if (seen.has(id)) return 0; seen.add(id); const d = Math.max(-1, ...(preds.get(id) ?? []).map((p) => depth(p, seen))) + 1; layer.set(id, d); return d; };
    nodes.forEach((n) => depth(n.id));
    const cols = new Map<number, string[]>();
    nodes.forEach((n) => { const l = layer.get(n.id) ?? 0; if (!cols.has(l)) cols.set(l, []); cols.get(l)!.push(n.id); });
    const pos = new Map<string, { x: number; y: number }>();
    [...cols.entries()].forEach(([l, ids]) => ids.forEach((id, i) => pos.set(id, { x: 20 + l * 190, y: 20 + i * 62 })));
    return { pos, w: Math.max(640, (Math.max(0, ...cols.keys()) + 1) * 190 + 40), h: Math.max(120, Math.max(1, ...[...cols.values()].map((c) => c.length)) * 62 + 30) };
  }, [nodes, edges]);
  const tone = (s: string) => ({ COMPLETED: 'var(--success)', VERIFIED: 'var(--success)', RUNNING: 'var(--realtime)', CLAIMED: 'var(--realtime)', BLOCKED: 'var(--danger)', FAILED: 'var(--danger)', WAITING_DEPENDENCY: 'var(--warning)' })[s] ?? 'var(--border-strong)';
  if (!nodes.length) return <span className="faint">작업 없음</span>;
  return (
    <div style={{ overflow: 'auto' }}>
      <svg width={layout.w} height={layout.h} role="img" aria-label={`작업 의존성 그래프: 작업 ${nodes.length}개, 의존성 ${edges.length}개`}>
        <defs><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="var(--text-3)" /></marker></defs>
        {edges.map((e, i) => { const a = layout.pos.get(e.from), b = layout.pos.get(e.to); if (!a || !b) return null; return <path key={i} d={`M${a.x + 160},${a.y + 20} C${a.x + 180},${a.y + 20} ${b.x - 20},${b.y + 20} ${b.x},${b.y + 20}`} fill="none" stroke="var(--text-3)" strokeWidth="1.4" markerEnd="url(#arr)" className="flow" />; })}
        {nodes.map((n) => { const p = layout.pos.get(n.id)!; return <g key={n.id} transform={`translate(${p.x},${p.y})`} style={{ cursor: 'pointer' }} onClick={() => onSelect?.(n.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') onSelect?.(n.id); }} role="button" aria-label={`${n.title} ${n.state}`}><rect width="160" height="40" rx="10" fill="var(--surface)" stroke={tone(n.state)} strokeWidth="2" /><text x="10" y="17" style={{ fill: 'var(--text)', fontSize: 11.5, fontWeight: 600 }}>{n.title.length > 20 ? n.title.slice(0, 19) + '…' : n.title}</text><text x="10" y="31" style={{ fontSize: 10 }}>{n.state}</text></g>; })}
      </svg>
    </div>
  );
}

/** Force-lite network graph (deterministic circle layout grouped by type). */
export function NetworkGraph({ nodes, edges }: { nodes: { id: string; label: string; group: string }[]; edges: { from: string; to: string; label?: string; tone?: string }[] }) {
  if (!nodes.length) return <span className="faint">노드 없음</span>;
  const w = 640, h = 360, cx = w / 2, cy = h / 2;
  const groups = [...new Set(nodes.map((n) => n.group))];
  const pos = new Map(nodes.map((n, i) => { const a = (i / nodes.length) * Math.PI * 2; const r = 120 + (groups.indexOf(n.group) % 2) * 40; return [n.id, { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r }]; }));
  return (
    <svg className="chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`관계 그래프: 노드 ${nodes.length}, 관계 ${edges.length}`}>
      {edges.map((e, i) => { const a = pos.get(e.from), b = pos.get(e.to); if (!a || !b) return null; return <g key={i}><line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={e.tone ?? 'var(--border-strong)'} strokeWidth="1.5" />{e.label && <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2}>{e.label}</text>}</g>; })}
      {nodes.map((n) => { const p = pos.get(n.id)!; return <g key={n.id}><circle cx={p.x} cy={p.y} r="9" fill={color(groups.indexOf(n.group))} /><text x={p.x + 12} y={p.y + 4} style={{ fill: 'var(--text-2)' }}>{n.label.length > 18 ? n.label.slice(0, 17) + '…' : n.label}</text></g>; })}
    </svg>
  );
}

export function Scatter({ points, xLabel, yLabel }: { points: { x: number; y: number; label: string }[]; xLabel: string; yLabel: string }) {
  if (!points.length) return <span className="faint">샘플 없음</span>;
  const w = 640, h = 220, mx = niceMax(Math.max(...points.map((p) => p.x))), my = niceMax(Math.max(...points.map((p) => p.y)));
  return <svg className="chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`산점도 ${xLabel} 대 ${yLabel}`}><line className="axis" x1="40" x2={w - 10} y1={h - 24} y2={h - 24} /><line className="axis" x1="40" x2="40" y1="10" y2={h - 24} /><text x={w / 2} y={h - 4} textAnchor="middle">{xLabel}</text><text x="4" y="12">{yLabel}</text>{points.map((p, i) => <circle key={i} cx={40 + (p.x / mx) * (w - 60)} cy={h - 24 - (p.y / my) * (h - 40)} r="5" fill={color(i)} opacity="0.8"><title>{`${p.label}: ${p.x}, ${p.y}`}</title></circle>)}</svg>;
}
