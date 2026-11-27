/** Hash router (works on static assets, PWA and the Tauri webview without server rewrites). */
import { useSyncExternalStore } from 'react';

function current() {
  const h = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = h.split('?');
  return { path: path || '/', query: Object.fromEntries(new URLSearchParams(qs ?? '')) as Record<string, string> };
}
let snap = current();
const ls = new Set<() => void>();
window.addEventListener('hashchange', () => { snap = current(); ls.forEach((l) => l()); });
export function useRoute() {
  return useSyncExternalStore((l) => { ls.add(l); return () => ls.delete(l); }, () => snap);
}
export function navigate(path: string, query?: Record<string, string | undefined>) {
  const q = query ? new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined) as [string, string][]).toString() : '';
  location.hash = `#${path}${q ? `?${q}` : ''}`;
}
export function match(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split('/'), b = path.split('/');
  if (a.length !== b.length) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) out[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return out;
}
