/**
 * Web data layer: SDK in cookie + CSRF mode, a tiny resource cache with
 * stale-while-revalidate, and realtime-driven invalidation. No mock data:
 * every value on screen comes from the server or is shown as empty/unknown.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AiwClient, AiwError, type RealtimeConnection } from '@aiw/sdk';
import type { EventEnvelope } from '@aiw/protocol';

export function csrfCookie(): string | null {
  const m = /(?:^|;\s*)aiw_csrf=([^;]+)/.exec(document.cookie);
  return m ? decodeURIComponent(m[1]) : null;
}
export const api = new AiwClient({ baseUrl: location.origin, cookieAuth: true, csrfToken: csrfCookie, timeoutMs: 30_000 });
export { AiwError };

// ───────── tiny store ─────────
type Listener = () => void;
export function createStore<T>(initial: T) {
  let state = initial;
  const ls = new Set<Listener>();
  return {
    get: () => state,
    set: (p: Partial<T> | ((s: T) => Partial<T>)) => { state = { ...state, ...(typeof p === 'function' ? p(state) : p) }; ls.forEach((l) => l()); },
    subscribe: (l: Listener) => { ls.add(l); return () => ls.delete(l); },
  };
}
export function useStore<T, S>(store: ReturnType<typeof createStore<T>>, sel: (s: T) => S): S {
  return useSyncExternalStore(store.subscribe, () => sel(store.get()), () => sel(store.get()));
}

export interface Session { status: 'unknown' | 'anonymous' | 'authed'; bootstrapped: boolean | null; me: { principal?: { id: string; display_name: string; kind: string } } | null; error: string | null }
export const session = createStore<Session>({ status: 'unknown', bootstrapped: null, me: null, error: null });
export interface UiState { projectId: string | null; online: boolean; realtime: 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed' | 'revoked'; lastEventAt: number | null; theme: 'system' | 'light' | 'dark'; density: 'compact' | 'normal' | 'comfortable'; motion: 'on' | 'off'; layout: string; navCollapsed: boolean; unreadNotifications: number }
const ls = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
export const ui = createStore<UiState>({
  projectId: ls('aiw.project', '') || null, online: navigator.onLine, realtime: 'idle', lastEventAt: null,
  theme: ls('aiw.theme', 'system') as UiState['theme'], density: ls('aiw.density', 'normal') as UiState['density'], motion: ls('aiw.motion', 'on') as UiState['motion'],
  layout: ls('aiw.layout', 'DEVELOPER'), navCollapsed: ls('aiw.nav', '0') === '1', unreadNotifications: 0,
});
export function persistUi(k: keyof UiState, v: string) {
  try { localStorage.setItem({ projectId: 'aiw.project', theme: 'aiw.theme', density: 'aiw.density', motion: 'aiw.motion', layout: 'aiw.layout', navCollapsed: 'aiw.nav' }[k as string] ?? `aiw.${String(k)}`, v); } catch { /* storage unavailable */ }
}
export function applyAppearance() {
  const s = ui.get();
  const root = document.documentElement;
  if (s.theme === 'system') delete root.dataset.theme; else root.dataset.theme = s.theme;
  root.dataset.density = s.density;
  if (s.motion === 'off') root.dataset.motion = 'off'; else delete root.dataset.motion;
}
window.addEventListener('online', () => ui.set({ online: true }));
window.addEventListener('offline', () => ui.set({ online: false }));

// ───────── resource cache ─────────
interface Entry { data: unknown; error: AiwError | null; at: number; loading: boolean; promise: Promise<void> | null; subs: Set<Listener>; fetcher: () => Promise<unknown> }
const cache = new Map<string, Entry>();
export function invalidate(prefix: string) {
  for (const [k, e] of cache) if (k.startsWith(prefix)) { e.at = 0; if (e.subs.size) void load(k); }
}
async function load(key: string) {
  const e = cache.get(key);
  if (!e || e.promise) return e?.promise;
  e.loading = true;
  e.subs.forEach((l) => l());
  e.promise = (async () => {
    try { e.data = await e.fetcher(); e.error = null; } catch (err) { e.error = err instanceof AiwError ? err : new AiwError('INTERNAL', String(err), 0, false); if (e.error.status === 401) session.set({ status: 'anonymous' }); }
    e.at = Date.now(); e.loading = false; e.promise = null;
    e.subs.forEach((l) => l());
  })();
  return e.promise;
}
export interface Resource<T> { data: T | undefined; error: AiwError | null; loading: boolean; stale: boolean; reload: () => void; at: number }
/** key=null disables the query. staleMs: revalidate on mount if older. */
export function useResource<T>(key: string | null, fetcher: () => Promise<T>, staleMs = 15_000): Resource<T> {
  const [, force] = useState(0);
  const fRef = useRef(fetcher);
  fRef.current = fetcher;
  useEffect(() => {
    if (!key) return;
    let e = cache.get(key);
    if (!e) { e = { data: undefined, error: null, at: 0, loading: false, promise: null, subs: new Set(), fetcher: () => fRef.current() }; cache.set(key, e); }
    e.fetcher = () => fRef.current();
    const l = () => force((n) => n + 1);
    e.subs.add(l);
    if (Date.now() - e.at > staleMs) void load(key);
    force((n) => n + 1);
    return () => { e!.subs.delete(l); };
  }, [key, staleMs]);
  const e = key ? cache.get(key) : undefined;
  return { data: e?.data as T | undefined, error: e?.error ?? null, loading: !!e?.loading || (!!key && !e?.at), stale: !!e && !!e.at && Date.now() - e.at > staleMs * 4, reload: useCallback(() => { if (key) { const x = cache.get(key); if (x) { x.at = 0; void load(key); } } }, [key]), at: e?.at ?? 0 };
}

/** mutation helper with pending/error state */
export function useAction<A extends unknown[], R>(fn: (...a: A) => Promise<R>, opts: { onSuccess?: (r: R) => void; invalidate?: string[] } = {}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<AiwError | null>(null);
  const run = useCallback(async (...a: A): Promise<R | undefined> => {
    setPending(true); setError(null);
    try { const r = await fn(...a); opts.onSuccess?.(r); opts.invalidate?.forEach(invalidate); return r; }
    catch (e) { const err = e instanceof AiwError ? e : new AiwError('INTERNAL', String(e), 0, false); setError(err); toast(err.message, 'bad', err.code); return undefined; }
    finally { setPending(false); }
  }, [fn]); // eslint-disable-line react-hooks/exhaustive-deps
  return { run, pending, error, reset: () => setError(null) };
}

// ───────── toasts ─────────
export interface Toast { id: number; text: string; kind: 'ok' | 'bad' | 'info'; code?: string }
export const toasts = createStore<{ items: Toast[] }>({ items: [] });
let toastId = 0;
export function toast(text: string, kind: Toast['kind'] = 'info', code?: string) {
  const id = ++toastId;
  toasts.set((s) => ({ items: [...s.items.slice(-4), { id, text, kind, code }] }));
  setTimeout(() => toasts.set((s) => ({ items: s.items.filter((t) => t.id !== id) })), kind === 'bad' ? 7000 : 4000);
}

// ───────── realtime: event bus + invalidation map ─────────
type EvL = (e: EventEnvelope) => void;
const evListeners = new Set<EvL>();
export function onEvent(l: EvL): () => void { evListeners.add(l); return () => { evListeners.delete(l); }; }
export const presence = createStore<{ byActor: Record<string, { state: string; room_id?: string; document_id?: string; cursor?: unknown; at: string; name: string }> }>({ byActor: {} });
const INVALIDATE: [RegExp, (e: EventEnvelope) => string[]][] = [
  [/^message\./, (e) => [`rooms:${e.project_id}`, `messages:${(e.payload as { room_id?: string }).room_id}`, `inbox:${e.project_id}`]],
  [/^room\./, (e) => [`rooms:${e.project_id}`]],
  [/^meeting\./, (e) => [`meetings:${e.project_id}`, `meeting:${(e.payload as { meeting_id?: string }).meeting_id}`]],
  [/^task\./, (e) => [`tasks:${e.project_id}`, `task:${(e.payload as { task_id?: string }).task_id}`, `dag:${e.project_id}`, `summary:${e.project_id}`]],
  [/^(file|workspace)\./, (e) => [`files:`, `workspaces:${e.project_id}`]],
  [/^job\./, (e) => [`jobs:${e.project_id}`, `job:${(e.payload as { job_id?: string }).job_id}`]],
  [/^terminal\./, (e) => [`term:${(e.payload as { terminal_id?: string }).terminal_id}`, `terminals:${e.project_id}`]],
  [/^(artifact|upload)\./, (e) => [`artifacts:${e.project_id}`]],
  [/^memory\./, (e) => [`memory:${e.project_id}`]],
  [/^(backup|restore)\./, (e) => [`backups:${e.project_id}`]],
  [/^(approval|stop|agent|member|security|worker|notification|project)\./, () => ['approvals', 'agents', 'projects', 'notifications', 'stops', 'workers', 'summary:', 'registrations', 'incidents']],
];
let projectConn: RealtimeConnection | null = null;
let coreConn: RealtimeConnection | null = null;
let connectedProject: string | null = null;
function dispatch(e: EventEnvelope) {
  ui.set({ lastEventAt: Date.now() });
  for (const [re, keys] of INVALIDATE) if (re.test(e.type)) keys(e).forEach(invalidate);
  evListeners.forEach((l) => l(e));
  if (e.type === 'notification' || e.type === 'approval.requested') ui.set((s) => ({ unreadNotifications: s.unreadNotifications + 1 }));
}
export function connectRealtime(projectId: string | null) {
  if (session.get().status !== 'authed') return;
  if (!coreConn) coreConn = api.realtime('core', { onEvent: dispatch });
  if (projectId === connectedProject) return;
  projectConn?.close();
  connectedProject = projectId;
  if (!projectId) return;
  projectConn = api.realtime(projectId, {
    onEvent: dispatch,
    onPresence: (p) => presence.set((s) => ({ byActor: { ...s.byActor, [p.actor.id]: { state: p.state, room_id: p.room_id, document_id: p.document_id, cursor: p.cursor, at: p.at, name: p.actor.display_name ?? p.actor.id } } })),
    onState: (st) => ui.set({ realtime: st }),
    onResync: async () => { invalidate(''); },
  });
}
export function sendPresence(p: { state: 'active' | 'idle' | 'typing'; room_id?: string; document_id?: string; cursor?: { line: number; column: number } | null }) { projectConn?.sendPresence(p); }
export function disconnectRealtime() { projectConn?.close(); coreConn?.close(); projectConn = coreConn = null; connectedProject = null; ui.set({ realtime: 'closed' }); }

export async function refreshSession() {
  try {
    const caps = await api.capabilities() as { bootstrapped: boolean };
    session.set({ bootstrapped: caps.bootstrapped });
    const me = await api.me();
    session.set({ status: 'authed', me: me as Session['me'], error: null });
  } catch (e) {
    session.set({ status: 'anonymous', me: null, error: e instanceof AiwError && e.status !== 401 ? e.message : null });
  }
}
export async function logout() {
  try { await api.logout(); } finally {
    disconnectRealtime();
    cache.clear();
    try { navigator.serviceWorker?.controller?.postMessage('logout-clear'); for (const k of Object.keys(localStorage)) if (k.startsWith('aiw.draft.')) localStorage.removeItem(k); } catch { /* ignore */ }
    session.set({ status: 'anonymous', me: null });
    location.hash = '#/login';
  }
}

/** current project helpers */
export function useProjectId(): string | null { return useStore(ui, (s) => s.projectId); }
export function setProject(id: string) { ui.set({ projectId: id }); persistUi('projectId', id); connectRealtime(id); }
export function useNow(ms = 1000) { const [n, set] = useState(Date.now()); useEffect(() => { const t = setInterval(() => set(Date.now()), ms); return () => clearInterval(t); }, [ms]); return n; }
export function useMemoOnce<T>(f: () => T) { return useMemo(f, []); } // eslint-disable-line react-hooks/exhaustive-deps
