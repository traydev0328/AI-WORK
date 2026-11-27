/** Telemetry metric contract (spec §14.6, 03_TELEMETRY_CATALOG.tsv — 150 metrics). */
import catalog from './telemetry-catalog.json';

export type Accuracy = 'OBSERVED' | 'DERIVED' | 'ESTIMATED' | 'UNKNOWN';
export interface MetricDefinition { metric_id: string; group: string; display_name: string; unit: string; kind: string; source: string; aggregation: string }
export interface MetricValue {
  metric_id: string;
  value: number | null; // null => "— / 미확인" (never rendered as 0)
  unit: string;
  accuracy: Accuracy;
  source: string;
  observed_at: string | null;
  period: string;
  stale: boolean;
  note?: string;
}
export const TELEMETRY_CATALOG: readonly MetricDefinition[] = catalog as MetricDefinition[];
export const TELEMETRY_GROUPS = [...new Set(TELEMETRY_CATALOG.map((m) => m.group))];

export function formatMetric(m: Pick<MetricValue, 'value' | 'unit' | 'accuracy'>): string {
  if (m.value === null || m.accuracy === 'UNKNOWN') return '— / 미확인';
  const v = m.value;
  switch (m.unit) {
    case 'bytes': return formatBytes(v);
    case 'bytes/s': return `${formatBytes(v)}/s`;
    case '%': return `${v.toFixed(1)}%`;
    case 'ms': return `${Math.round(v)} ms`;
    case 's': return `${v.toFixed(1)} s`;
    case 'min': return `${v.toFixed(0)} min`;
    case '°C': return `${v.toFixed(0)} °C`;
    default: return Number.isInteger(v) ? v.toLocaleString('ko-KR') : v.toFixed(2);
  }
}
export function formatBytes(n: number): string {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let x = n;
  while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; }
  return `${x.toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
}
/** Ratio helper: denominator 0 => null (rendered as N/A). */
export function ratio(num: number, den: number): number | null {
  return den === 0 ? null : (num / den) * 100;
}
export function percentile(samples: number[], p: number): number | null {
  if (!samples.length) return null;
  const s = [...samples].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}
