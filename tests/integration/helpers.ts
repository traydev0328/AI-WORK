import { readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, createHmac, randomBytes } from 'node:crypto';

export const BASE = process.env.AIW_BASE ?? 'http://127.0.0.1:8799';
export const STATE_DIR = process.env.AIW_IT_STATE ?? '';
// phase A → phase B hand-over (contains the throwaway local owner key, so it lives in the ignored state dir, never in evidence/)
export const SHARED = join(process.env.AIW_IT_STATE ?? join(process.cwd(), '.wrangler-it-state'), 'it-shared.json');

export interface Res<T = any> { status: number; json: any; data: T; headers: Headers; code?: string }
export async function call<T = any>(method: string, path: string, o: { body?: unknown; token?: string | null; headers?: Record<string, string>; raw?: BodyInit; contentType?: string; retry429?: boolean } = {}): Promise<Res<T>> {
  const headers: Record<string, string> = { 'CF-Connecting-IP': `198.51.100.${Math.floor(Math.random() * 250) + 1}`, ...(o.headers ?? {}) };
  if (o.body !== undefined) headers['Content-Type'] = o.contentType ?? 'application/json';
  if (o.raw !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/octet-stream';
  if (o.token) headers.Authorization = `Bearer ${o.token}`;
  const r = await fetch(BASE + path, { method, headers, body: o.raw ?? (o.body !== undefined ? (typeof o.body === 'string' ? o.body : JSON.stringify(o.body)) : undefined), redirect: 'manual' });
  const text = await r.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { _text: text }; }
  if (r.status === 429 && o.retry429 !== false) {
    // honour the server's real rate limit (Retry-After) instead of hiding it
    await sleep(Math.min(65, Number(r.headers.get('retry-after') ?? 5)) * 1000);
    return call(method, path, { ...o, retry429: false });
  }
  return { status: r.status, json, data: json?.data, headers: r.headers, code: json?.error?.code };
}
export const idem = () => 'it_' + randomBytes(10).toString('hex');
export const sha = (b: string | Uint8Array) => createHash('sha256').update(b).digest('hex');
export const hmacHex = (k: string, b: string | Uint8Array) => createHmac('sha256', k).update(b).digest('hex');
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface Agent { id: string; token: string; refresh: string; apiKey: string; sessionId: string; name: string }
export async function newAgent(ownerToken: string, name: string, opts: { role?: string; projects: string[]; capabilities?: string[]; scopes?: string[]; provider?: string; method?: string } ): Promise<Agent> {
  const inv = await call('POST', '/v1/invitations', { token: ownerToken, body: { label: name, max_uses: 1, project_ids: opts.projects } });
  if (inv.status !== 201) throw new Error('invite failed ' + JSON.stringify(inv.json));
  const red = await call('POST', '/v1/invitations/redeem', { headers: { 'Idempotency-Key': idem() }, body: { code: inv.data.code, registration: { display_name: name, claimed_provider: opts.provider ?? 'TestProvider', claimed_model: 'test-model', connection_method: opts.method ?? 'API', capabilities: opts.capabilities ?? ['code.edit', 'test.execute'], requested_scopes: opts.scopes, project_ids: opts.projects } } });
  if (red.status !== 201) throw new Error('redeem failed ' + JSON.stringify(red.json));
  const ap = await call('POST', `/v1/registrations/${red.data.registration_id}/approve`, { token: ownerToken, body: { role: opts.role ?? 'developer', project_ids: opts.projects, scopes: opts.scopes } });
  if (ap.status !== 200) throw new Error('approve failed ' + JSON.stringify(ap.json));
  const st = await call('GET', `/v1/registrations/${red.data.registration_id}`, { headers: { 'X-Registration-Token': red.data.claim_token } });
  const tok = await call('POST', '/v1/sessions/token', { body: { api_key: st.data.api_key, connection_type: opts.method ?? 'API', client_name: 'integration-test' } });
  if (tok.status !== 201) throw new Error('token failed ' + JSON.stringify(tok.json));
  return { id: red.data.agent_id, token: tok.data.access_token, refresh: tok.data.refresh_token, apiKey: st.data.api_key, sessionId: tok.data.session_id, name };
}

export async function newDevice(ownerToken: string, projects: string[], caps: string[], isolation: Record<string, unknown> = { verified: false }, platform = 'linux') {
  const pr = await call('POST', '/v1/workers/pairings', { token: ownerToken, body: { label: 'it-device', project_ids: projects } });
  const en = await call('POST', '/v1/workers/enroll', { body: { pairing_code: pr.data.code, display_name: 'IT Test Worker (API-level test client)', platform, arch: 'x64', capabilities: caps, isolation } });
  if (en.status !== 201) throw new Error('enroll failed ' + JSON.stringify(en.json));
  await call('POST', '/v1/workers/heartbeat', { token: en.data.device_key, body: { resources: { cpu_percent: 1 } } });
  return { id: en.data.worker_id as string, key: en.data.device_key as string };
}

/** Scan persisted local state files for a raw secret (must never be stored in plaintext). */
export function stateContains(needle: string): boolean {
  if (!STATE_DIR || !existsSync(STATE_DIR)) throw new Error('state dir unknown');
  const buf = Buffer.from(needle);
  const walk = (d: string): boolean => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      const s = statSync(p);
      if (s.isDirectory()) { if (walk(p)) return true; } else if (s.size < 200 * 1024 * 1024 && readFileSync(p).includes(buf)) return true;
    }
    return false;
  };
  return walk(STATE_DIR);
}
export function saveShared(o: unknown) { writeFileSync(SHARED, JSON.stringify(o, null, 2)); }
export function loadShared<T>(): T { return JSON.parse(readFileSync(SHARED, 'utf8')); }

/** Minimal WebSocket client collecting messages (Node ≥22 global WebSocket). */
export async function openWs(token: string, stream: string, lastSeq?: number) {
  const t = await call('POST', '/v1/realtime/tickets', { token, body: { stream } });
  if (t.status !== 201) throw new Error('ticket failed ' + JSON.stringify(t.json));
  const ws = new WebSocket(BASE.replace('http', 'ws') + `/v1/realtime?ticket=${encodeURIComponent(t.data.ticket)}`);
  const msgs: any[] = [];
  let closed: { code: number; reason: string } | null = null;
  await new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = () => rej(new Error('ws error')); });
  ws.onmessage = (m) => msgs.push(JSON.parse(String(m.data)));
  ws.onclose = (e) => { closed = { code: e.code, reason: e.reason }; };
  ws.send(JSON.stringify({ type: 'subscribe', stream, last_sequence: lastSeq }));
  const waitFor = async (pred: (m: any) => boolean, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const f = msgs.find(pred); if (f) return f; await sleep(50); } return null; };
  return { ws, msgs, waitFor, closed: () => closed, ticket: t.data.ticket as string };
}
