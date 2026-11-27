/**
 * @aiw/sdk — TypeScript client for PROJECT AI WORKSTATION.
 * - Works in browsers (cookie + CSRF mode) and Node ≥22 / Workers (bearer mode).
 * - No AI inference is bundled: this SDK only talks to YOUR deployed server.
 * - Mutations are never retried blindly: only retryable errors on idempotent
 *   requests (GET, or calls carrying an Idempotency-Key) are retried with
 *   bounded exponential backoff + jitter.
 */
import type { ErrorCode, EventEnvelope, ServerWsMessage } from '@aiw/protocol';

export class AiwError extends Error {
  constructor(readonly code: ErrorCode | 'NETWORK' | 'TIMEOUT', message: string, readonly status: number, readonly retryable: boolean, readonly details: Record<string, unknown> = {}, readonly requestId: string | null = null, readonly retryAfter: number | null = null) {
    super(message);
    this.name = 'AiwError';
  }
}

export interface Tokens { access_token: string; refresh_token?: string | null; expires_at?: string }
export interface ClientOptions {
  baseUrl: string;
  /** bearer mode */
  tokens?: Tokens | null;
  onTokens?: (t: Tokens | null) => void;
  /** browser cookie mode: send cookies and the CSRF header */
  cookieAuth?: boolean;
  csrfToken?: () => string | null;
  fetch?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
  userAgent?: string;
}
export interface RequestOptions { query?: Record<string, string | number | boolean | undefined | null>; body?: unknown; idempotencyKey?: string; approvalId?: string; raw?: BodyInit; headers?: Record<string, string>; signal?: AbortSignal; noRetry?: boolean }
export interface Page<T> { items: T[]; next_cursor: string | null; meta: Record<string, unknown> }

export function idempotencyKey(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return 'idem_' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class AiwClient {
  readonly baseUrl: string;
  private tokens: Tokens | null;
  private refreshing: Promise<void> | null = null;
  private readonly f: typeof fetch;

  constructor(private readonly opts: ClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/$/, '');
    this.tokens = opts.tokens ?? null;
    this.f = opts.fetch ?? ((...a) => fetch(...a));
  }
  setTokens(t: Tokens | null) { this.tokens = t; this.opts.onTokens?.(t); }
  get accessToken() { return this.tokens?.access_token ?? null; }

  async request<T = unknown>(method: string, path: string, o: RequestOptions = {}): Promise<{ data: T; meta: Record<string, unknown> }> {
    const idempotent = method === 'GET' || !!o.idempotencyKey;
    const max = o.noRetry ? 0 : this.opts.maxRetries ?? 3;
    let attempt = 0;
    for (;;) {
      try {
        return await this.once<T>(method, path, o);
      } catch (e) {
        const err = e as AiwError;
        if (err.code === 'TOKEN_EXPIRED' && this.tokens?.refresh_token && attempt === 0) {
          await this.refresh();
          attempt++;
          continue;
        }
        if (!(err instanceof AiwError) || !err.retryable || !idempotent || attempt >= max) throw err;
        const base = err.retryAfter ? err.retryAfter * 1000 : 300 * 2 ** attempt;
        await sleep(Math.min(15_000, base) * (0.5 + Math.random() * 0.5));
        attempt++;
      }
    }
  }

  private async once<T>(method: string, path: string, o: RequestOptions): Promise<{ data: T; meta: Record<string, unknown> }> {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(o.query ?? {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { Accept: 'application/json', ...(o.headers ?? {}) };
    if (o.body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.tokens?.access_token) headers.Authorization = `Bearer ${this.tokens.access_token}`;
    if (this.opts.cookieAuth && method !== 'GET') { const c = this.opts.csrfToken?.(); if (c) headers['X-CSRF-Token'] = c; }
    if (o.idempotencyKey) headers['Idempotency-Key'] = o.idempotencyKey;
    if (o.approvalId) headers['X-Approval-Id'] = o.approvalId;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs ?? 30_000);
    o.signal?.addEventListener('abort', () => ctrl.abort());
    let res: Response;
    try {
      res = await this.f(url.toString(), { method, headers, body: o.raw ?? (o.body !== undefined ? JSON.stringify(o.body) : undefined), credentials: this.opts.cookieAuth ? 'include' : 'omit', signal: ctrl.signal });
    } catch (e) {
      const aborted = (e as Error).name === 'AbortError';
      throw new AiwError(aborted ? 'TIMEOUT' : 'NETWORK', aborted ? 'request timed out' : 'network error', 0, true);
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    let json: { data?: T; meta?: Record<string, unknown>; error?: { code: ErrorCode; message: string; retryable: boolean; details: Record<string, unknown> }; request_id?: string } | null = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-json */ }
    if (!res.ok || json?.error) {
      const e = json?.error;
      const ra = res.headers.get('Retry-After');
      throw new AiwError(e?.code ?? 'INTERNAL', e?.message ?? `HTTP ${res.status}`, res.status, e?.retryable ?? (res.status === 429 || res.status === 503), e?.details ?? {}, json?.request_id ?? null, ra ? Number(ra) : null);
    }
    return { data: (json?.data ?? null) as T, meta: json?.meta ?? {} };
  }

  async get<T>(path: string, query?: RequestOptions['query']) { return (await this.request<T>('GET', path, { query })).data; }
  async post<T>(path: string, body?: unknown, o: Omit<RequestOptions, 'body'> = {}) { return (await this.request<T>('POST', path, { ...o, body: body ?? {} })).data; }
  async put<T>(path: string, body?: unknown, o: Omit<RequestOptions, 'body'> = {}) { return (await this.request<T>('PUT', path, { ...o, body })).data; }
  async patch<T>(path: string, body?: unknown, o: Omit<RequestOptions, 'body'> = {}) { return (await this.request<T>('PATCH', path, { ...o, body })).data; }
  async del<T>(path: string, body?: unknown, o: Omit<RequestOptions, 'body'> = {}) { return (await this.request<T>('DELETE', path, { ...o, body })).data; }
  async page<T>(path: string, query: RequestOptions['query'] = {}): Promise<Page<T>> {
    const r = await this.request<T[]>('GET', path, { query });
    return { items: r.data ?? [], next_cursor: (r.meta.next_cursor as string | null) ?? null, meta: r.meta };
  }
  async *paginate<T>(path: string, query: RequestOptions['query'] = {}): AsyncGenerator<T> {
    let cursor: string | null = null;
    do {
      const p: Page<T> = await this.page<T>(path, { ...query, cursor: cursor ?? undefined });
      for (const it of p.items) yield it;
      cursor = p.next_cursor;
    } while (cursor);
  }

  // ───────── sessions ─────────
  async refresh(): Promise<void> {
    if (!this.tokens?.refresh_token) throw new AiwError('UNAUTHENTICATED', 'no refresh token', 401, false);
    if (!this.refreshing) {
      this.refreshing = (async () => {
        const r = await this.once<Tokens>('POST', '/v1/sessions/refresh', { body: { refresh_token: this.tokens!.refresh_token } });
        this.setTokens(r.data);
      })().finally(() => { this.refreshing = null; });
    }
    return this.refreshing;
  }
  async ownerLogin(ownerKey: string, mode: 'web' | 'token' = 'token') {
    const r = await this.post<{ access_token?: string; refresh_token?: string; expires_at: string; owner: { id: string; display_name: string }; csrf_token?: string }>('/v1/auth/login', { owner_key: ownerKey, mode }, { noRetry: true });
    if (mode === 'token' && r.access_token) this.setTokens({ access_token: r.access_token, refresh_token: r.refresh_token, expires_at: r.expires_at });
    return r;
  }
  async logout() { try { await this.post('/v1/auth/logout', {}, { noRetry: true }); } finally { this.setTokens(null); } }
  async redeemInvitation(code: string, registration: Record<string, unknown>, key = idempotencyKey()) {
    return this.post<{ registration_id: string; agent_id: string; state: string; claim_token: string; identity_status: string; granted_scope_ceiling: string[]; dropped_scopes: string[]; replayed: boolean }>('/v1/invitations/redeem', { code, registration }, { idempotencyKey: key });
  }
  async registrationStatus(id: string, claimToken: string) {
    return (await this.request<{ state: string; api_key?: string; credential_delivered: boolean; agent_id: string }>('GET', `/v1/registrations/${id}`, { headers: { 'X-Registration-Token': claimToken } })).data;
  }
  async exchangeApiKey(apiKey: string, connection: 'API' | 'CLI' | 'WEB' | 'MCP' = 'API', clientName = 'aiw-sdk-ts') {
    const t = await this.post<Tokens & { agent_id: string }>('/v1/sessions/token', { api_key: apiKey, connection_type: connection, client_name: clientName }, { noRetry: true });
    this.setTokens(t);
    return t;
  }

  // ───────── typed helpers (thin, mirror OpenAPI paths) ─────────
  me() { return this.get<Record<string, unknown>>('/v1/me'); }
  capabilities() { return this.get<Record<string, unknown>>('/v1/capabilities'); }
  projects() { return this.get<Project[]>('/v1/projects'); }
  project(id: string) { return this.get<Project>(`/v1/projects/${id}`); }
  createProject(b: { name: string; objective: string; director_id?: string }) { return this.post<Project>('/v1/projects', b, { idempotencyKey: idempotencyKey() }); }
  summary(projectId: string) { return this.get<Record<string, unknown>>(`/v1/projects/${projectId}/summary`); }
  agents(q: { project_id?: string; status?: string } = {}) { return this.get<Agent[]>('/v1/agents', q); }
  heartbeat(state: Record<string, unknown> = {}) { return this.post('/v1/agents/me/heartbeat', { client_time: new Date().toISOString(), ...state }); }
  rooms(projectId: string) { return this.get<Room[]>(`/v1/projects/${projectId}/rooms`); }
  messages(roomId: string, q: { cursor?: string; after_seq?: number; before_seq?: number; limit?: number } = {}) { return this.page<Message>(`/v1/rooms/${roomId}/messages`, q); }
  send(roomId: string, body: string, extra: { reply_to?: string; refs?: unknown[] } = {}, key = idempotencyKey()) { return this.post<{ message: Message; replayed: boolean }>(`/v1/rooms/${roomId}/messages`, { body, ...extra }, { idempotencyKey: key }); }
  tasks(projectId: string, q: { state?: string; assignee_id?: string; cursor?: string } = {}) { return this.page<Task>(`/v1/projects/${projectId}/tasks`, q); }
  task(id: string) { return this.get<Task>(`/v1/tasks/${id}`); }
  createTask(projectId: string, b: Record<string, unknown>) { return this.post<Task>('/v1/tasks', { project_id: projectId, ...b }, { idempotencyKey: idempotencyKey() }); }
  claim(taskId: string, leaseSeconds?: number) { return this.post<{ task: Task; lease: { lease_id: string; fence: number; expires_at: string } }>(`/v1/tasks/${taskId}/claim`, leaseSeconds ? { lease_seconds: leaseSeconds } : {}, { noRetry: true }); }
  taskAction(taskId: string, action: 'renew' | 'progress' | 'checkpoint' | 'submit' | 'review' | 'complete' | 'fail' | 'cancel' | 'assign' | 'handoff' | 'handoff/respond' | 'dependencies', body: Record<string, unknown> = {}) { return this.post<Record<string, unknown>>(`/v1/tasks/${taskId}/${action}`, body, { noRetry: true }); }
  meetings(projectId: string) { return this.get<Record<string, unknown>[]>(`/v1/projects/${projectId}/meetings`); }
  meeting(id: string) { return this.get<Record<string, unknown>>(`/v1/meetings/${id}`); }
  approvals(state?: string) { return this.get<Approval[]>('/v1/approvals', state ? { state } : {}); }
  decideApproval(id: string, b: { request_hash: string; decision: 'approve' | 'reject' | 'hold'; reason?: string; owner_key?: string }) { return this.post(`/v1/approvals/${id}/decide`, b, { noRetry: true }); }
  telemetry(projectId?: string, group?: string) { return this.get<{ summary: Record<string, number>; metrics: Metric[]; generated_at: string }>('/v1/telemetry', { project_id: projectId, group }); }
  memorySearch(projectId: string, q: string, extra: Record<string, string> = {}) { return this.get<{ mode: string; items: Record<string, unknown>[] }>('/v1/memory/search', { project_id: projectId, q, ...extra }); }
  stop(scope: { scope_type: string; scope_id?: string; reason?: string }) { return this.post('/v1/admin/stop', scope, { noRetry: true }); }

  /** Upload a file in verified chunks (resumable: re-run with the same uploadId). */
  async upload(projectId: string, name: string, bytes: Uint8Array, opts: { chunkSize?: number; dataClass?: string; onProgress?: (done: number, total: number) => void; uploadId?: string } = {}) {
    const sha = await sha256Hex(bytes);
    const up = opts.uploadId ? { upload_id: opts.uploadId, chunk_size: opts.chunkSize ?? 1024 * 1024, parts_total: Math.ceil(bytes.byteLength / (opts.chunkSize ?? 1024 * 1024)) } : await this.post<{ upload_id: string; chunk_size: number; parts_total: number }>('/v1/uploads', { project_id: projectId, name, size: bytes.byteLength, sha256: sha, chunk_size: opts.chunkSize, data_class: opts.dataClass }, { idempotencyKey: idempotencyKey() });
    const status = await this.get<{ missing_parts: number[] }>(`/v1/uploads/${up.upload_id}`);
    for (const i of status.missing_parts) {
      const part = bytes.subarray(i * up.chunk_size, (i + 1) * up.chunk_size);
      await this.request('PUT', `/v1/uploads/${up.upload_id}/parts/${i}`, { raw: part as unknown as BodyInit, headers: { 'Content-Type': 'application/octet-stream', 'X-Part-SHA256': await sha256Hex(part) }, idempotencyKey: `${up.upload_id}-${i}` });
      opts.onProgress?.(i + 1, up.parts_total);
    }
    return this.post<Record<string, unknown>>(`/v1/uploads/${up.upload_id}/complete`, {}, { idempotencyKey: `${up.upload_id}-complete` });
  }
  /** Download an artifact through a single-use ticket and verify SHA-256. */
  async download(artifactId: string): Promise<{ bytes: Uint8Array; sha256: string; name: string }> {
    const meta = await this.get<{ sha256: string; name: string }>(`/v1/artifacts/${artifactId}`);
    const t = await this.get<{ url: string }>(`/v1/artifacts/${artifactId}/download`);
    const res = await this.f(this.baseUrl + t.url);
    if (!res.ok) throw new AiwError('NOT_FOUND', 'download failed', res.status, false);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const sha = await sha256Hex(bytes);
    if (sha !== meta.sha256) throw new AiwError('INTEGRITY_FAILED', 'downloaded artifact hash mismatch', 422, false, { expected: meta.sha256, observed: sha });
    return { bytes, sha256: sha, name: meta.name };
  }

  realtime(stream: string, handlers: RealtimeHandlers, opts: { lastSequence?: number; WebSocketImpl?: typeof WebSocket } = {}) {
    return new RealtimeConnection(this, stream, handlers, opts);
  }
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const b = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const d = await crypto.subtle.digest('SHA-256', b as BufferSource);
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export interface RealtimeHandlers {
  onEvent?: (e: EventEnvelope) => void;
  onPresence?: (p: Extract<ServerWsMessage, { type: 'presence' }>) => void;
  onState?: (s: 'connecting' | 'open' | 'reconnecting' | 'closed' | 'revoked', info?: string) => void;
  onResync?: (reason: string, head: number) => void | Promise<void>;
}

/** Resumable realtime connection: ticket → WSS → subscribe(last_sequence) → dedup by event_id → backoff reconnect. */
export class RealtimeConnection {
  private ws: WebSocket | null = null;
  private seen = new Set<string>();
  private seenOrder: string[] = [];
  private lastSeq: number;
  private attempt = 0;
  private closed = false;
  private hb: ReturnType<typeof setInterval> | null = null;
  constructor(private readonly client: AiwClient, readonly stream: string, private readonly h: RealtimeHandlers, private readonly o: { lastSequence?: number; WebSocketImpl?: typeof WebSocket }) {
    this.lastSeq = o.lastSequence ?? 0;
    void this.connect();
  }
  get lastSequence() { return this.lastSeq; }
  private async connect(): Promise<void> {
    if (this.closed) return;
    this.h.onState?.(this.attempt ? 'reconnecting' : 'connecting');
    try {
      const t = await this.client.post<{ ticket: string }>('/v1/realtime/tickets', { stream: this.stream }, { noRetry: true });
      const url = this.client.baseUrl.replace(/^http/, 'ws') + `/v1/realtime?ticket=${encodeURIComponent(t.ticket)}`;
      const WS = this.o.WebSocketImpl ?? WebSocket;
      const ws = new WS(url);
      this.ws = ws;
      ws.onopen = () => {
        this.attempt = 0;
        ws.send(JSON.stringify({ type: 'subscribe', stream: this.stream, last_sequence: this.lastSeq }));
        this.hb = setInterval(() => { try { ws.send(JSON.stringify({ type: 'heartbeat', ts: Date.now() })); } catch { /* closed */ } }, 25_000);
        this.h.onState?.('open');
      };
      ws.onmessage = (m) => this.onMessage(String(m.data));
      ws.onclose = (ev) => {
        if (this.hb) clearInterval(this.hb);
        if (ev.code === 4403 || ev.code === 4401) { this.h.onState?.('revoked', ev.reason); this.closed = true; return; }
        this.scheduleReconnect();
      };
      ws.onerror = () => { /* close follows */ };
    } catch (e) {
      const err = e as AiwError;
      if (err.status === 401 || err.status === 403) { this.h.onState?.('revoked', err.message); this.closed = true; return; }
      this.scheduleReconnect();
    }
  }
  private scheduleReconnect() {
    if (this.closed) return;
    this.attempt++;
    const delay = Math.min(30_000, 500 * 2 ** Math.min(this.attempt, 6)) * (0.5 + Math.random() * 0.5);
    this.h.onState?.('reconnecting', `retry in ${Math.round(delay)}ms`);
    setTimeout(() => void this.connect(), delay);
  }
  private onMessage(raw: string) {
    let m: ServerWsMessage;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.type === 'event') {
      const e = m.event;
      if (this.seen.has(e.event_id)) return; // dedup across replay/live
      this.seen.add(e.event_id);
      this.seenOrder.push(e.event_id);
      if (this.seenOrder.length > 5000) this.seen.delete(this.seenOrder.shift()!);
      this.lastSeq = Math.max(this.lastSeq, e.sequence);
      this.h.onEvent?.(e);
      if (e.sequence % 50 === 0) this.ws?.send(JSON.stringify({ type: 'ack', stream: this.stream, sequence: this.lastSeq }));
    } else if (m.type === 'resync_required') {
      void Promise.resolve(this.h.onResync?.(m.reason, m.head_sequence)).then(() => {
        this.lastSeq = m.head_sequence;
        this.ws?.send(JSON.stringify({ type: 'subscribe', stream: this.stream, last_sequence: this.lastSeq }));
      });
    } else if (m.type === 'presence') this.h.onPresence?.(m);
    else if (m.type === 'permission_revoked') { this.h.onState?.('revoked', m.reason); this.closed = true; }
  }
  sendPresence(p: { state: 'active' | 'idle' | 'typing'; room_id?: string; document_id?: string; cursor?: { line: number; column: number } | null }) {
    try { this.ws?.send(JSON.stringify({ type: 'presence', ...p })); } catch { /* ignore */ }
  }
  close() { this.closed = true; if (this.hb) clearInterval(this.hb); try { this.ws?.close(1000, 'client close'); } catch { /* ignore */ } this.h.onState?.('closed'); }
}

// ───────── light shared types (server is the source of truth; see OpenAPI) ─────────
export interface Project { id: string; name: string; objective: string; status: string; director_id: string | null; members: { principal_id: string; role: string; display_name: string | null; accent: string | null; online: boolean }[]; my_role: string | null; stopped: boolean; version: number; created_at: string; settings: Record<string, unknown> }
export interface Agent { id: string; display_name: string; claimed_provider: string | null; claimed_model: string | null; identity_status: string; status: string; presence: string; activation_state: string; last_seen_at: string | null; accent: string | null; connection_method: string; capabilities: { capability: string; state: string }[]; heartbeat_latency_ms: number | null; version: number; scopes?: string[]; memberships?: { project_id: string; role: string }[]; role_proposal?: string | null; limitations?: string[]; client_name?: string | null; created_at?: string }
export interface Room { id: string; title: string; kind: string; last_seq: number; unread: number; last_read_seq: number; last_message: Message | null; topic: string | null; meeting_id: string | null; task_id: string | null }
export interface Message { id: string; room_id: string; seq: number; author: { kind: string; id: string; display_name: string }; body: string | null; format: string; reply_to: string | null; mentions: string[]; refs: { type: string; id: string; label?: string }[]; attachments: { artifact_id: string; name?: string }[]; state: string; revision: number; pinned: boolean; created_at: string; edited_at: string | null; connection: string | null; delivery?: string }
export interface Task { id: string; title: string; objective: string; state: string; priority: string; acceptance_criteria: string[]; assignee_id: string | null; assignee_name: string | null; lease: { holder_id: string; holder_name: string; fence: number; expires_at: string; lease_id?: string } | null; dependencies: { id: string; state: string; title: string }[]; progress: { verified_criteria: number; total_criteria: number; ratio: number | null }; attempts: number; max_attempts: number; fence: number; version: number; created_at: string; updated_at: string; submitted_commit: string | null; branch: string | null; [k: string]: unknown }
export interface Approval { id: string; actor_id: string; actor_name: string | null; project_id: string | null; action: string; risk: string; request_hash: string; summary: Record<string, unknown>; state: string; expires_at: string; created_at: string; decided_at: string | null }
export interface Metric { metric_id: string; value: number | null; unit: string; accuracy: string; source: string; observed_at: string | null; period: string; stale: boolean; note?: string }
