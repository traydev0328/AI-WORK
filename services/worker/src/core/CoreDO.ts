/**
 * CoreDO — singleton authoritative coordinator for identity, sessions,
 * invitations, registrations, project registry + memberships, policy
 * decisions, approvals, emergency stops, audit (hash chained), devices,
 * OAuth (MCP), budgets and owner notifications.
 *
 * Every request in the system is authorised here (strongly consistent path).
 */
import { DurableObject } from 'cloudflare:workers';
import {
  ApiError, AGENT_ASSIGNABLE_ROLES, capScopes, evaluate, isValidScope, newId, riskOf, scopesAllow, v, vId, canonicalJson,
  CONNECTION_METHODS, isValidTimezone, type Role,
} from '@aiw/protocol';
import type { AuthCtx, Env } from '../env';
import { Sql } from '../lib/sql';
import { RealtimeHub, type EventRow, type SocketAttachment } from '../lib/realtime';
import { clampInt, decodeCursor, encodeCursor, hmac, json, nowIso, parseJson, randomCode, randomToken, safeEqual, sha256, wrap, type Result } from '../lib/util';
import { CORE_MIGRATIONS } from './schema';

const ACCESS_TTL_MS = 15 * 60_000;
const REFRESH_TTL_MS = 30 * 24 * 3600_000;
const OWNER_WEB_TTL_MS = 12 * 3600_000;
const REAUTH_WINDOW_MS = 10 * 60_000;
const APPROVAL_TTL_MS = 24 * 3600_000;
const PAIRING_TTL_MS = 10 * 60_000;
const DEFAULT_AGENT_SCOPE_CEILING = ['project.read', 'chat.*', 'meeting.*', 'task.*', 'workspace.*', 'doc.*', 'artifact.*', 'git.read', 'git.branch', 'git.pr', 'git.merge', 'execution.request', 'execution.cancel', 'build.request', 'test.request', 'terminal.*', 'memory.read', 'memory.propose', 'memory.verify', 'telemetry.read', 'approval.request', 'backup.create'];

export interface AuthorizeReq {
  request_id: string;
  bearer?: string | null;
  cookie?: string | null;
  csrf?: string | null;
  origin_ok: boolean;
  method: string;
  audience: 'api' | 'mcp';
  action: string;
  project_id: string | null;
  task_id?: string | null;
  request_hash: string | null;
  approval_id: string | null;
  approval_summary?: Record<string, unknown>;
  ip_hash?: string | null;
}

interface SessionRow { last_used_at?: number | null; id: string; principal_kind: 'owner' | 'agent'; principal_id: string; connection_type: string; audience: string; family_id: string; access_expires_at: number; refresh_expires_at: number | null; scopes_json: string; csrf_hash: string | null; reauth_at: number | null; revoked_at: string | null; client_name: string | null }
interface AgentRow { id: string; display_name: string; claimed_provider: string | null; claimed_model: string | null; client_name: string | null; client_version: string | null; connection_method: string; identity_status: string; status: string; role_proposal: string | null; capabilities_json: string; limitations_json: string; runtime_json: string; scopes_json: string; accent: string | null; presence: string; activation_state: string; last_seen_at: number | null; heartbeat_latency_ms: number | null; created_at: string; updated_at: string; approved_at: string | null; version: number }

const PROVIDER_ACCENTS: Record<string, string> = { openai: '#10A37F', chatgpt: '#10A37F', anthropic: '#D97757', claude: '#D97757', google: '#4285F4', gemini: '#4285F4' };

export class CoreDO extends DurableObject<Env> {
  private sql: Sql;
  private hub: RealtimeHub;
  private rate = new Map<string, { n: number; t: number }>();

  constructor(state: DurableObjectState, env: Env) {
    super(state, env);
    this.sql = new Sql(state.storage);
    this.hub = new RealtimeHub(state, this.sql, 'core');
    state.blockConcurrencyWhile(async () => {
      this.sql.migrate(CORE_MIGRATIONS);
    });
  }

  // ───────────────────────────── helpers ─────────────────────────────
  private pepper(): string {
    if (this.env.TOKEN_PEPPER && this.env.TOKEN_PEPPER.length >= 16) return this.env.TOKEN_PEPPER;
    if (this.env.ENVIRONMENT === 'development' || this.env.ENVIRONMENT === 'test') return 'dev-only-pepper-not-for-production';
    throw new ApiError('NOT_CONFIGURED', 'TOKEN_PEPPER secret is not configured');
  }
  private h(token: string): string { return hmac(this.pepper(), token); }
  private policyVersion(): number { return Number(this.sql.one<{ v: string }>("SELECT v FROM meta WHERE k='policy_version'")?.v ?? 1); }
  private bumpPolicy(): number {
    const n = this.policyVersion() + 1;
    this.sql.run("INSERT INTO meta(k,v) VALUES('policy_version',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", String(n));
    return n;
  }
  private count(name: string, by = 1): void {
    const day = nowIso().slice(0, 10);
    this.sql.run('INSERT INTO counters(name,day,value) VALUES(?,?,?) ON CONFLICT(name,day) DO UPDATE SET value=value+excluded.value', name, day, by);
  }
  private sample(name: string, value: number): void {
    this.sql.run('INSERT INTO samples(name,at,value) VALUES(?,?,?)', name, Date.now(), value);
  }
  private limit(key: string, max: number, windowMs: number): void {
    const now = Date.now();
    const cur = this.rate.get(key);
    if (!cur || now - cur.t > windowMs) { this.rate.set(key, { n: 1, t: now }); return; }
    cur.n++;
    if (cur.n > max) {
      this.count('rate_limited');
      throw new ApiError('RATE_LIMITED', '요청 한도를 초과했습니다. 잠시 후 다시 시도하세요.', {}, Math.ceil((windowMs - (now - cur.t)) / 1000));
    }
    if (this.rate.size > 5000) this.rate.clear();
  }
  private audit(a: { actor_kind: string; actor_id: string; action: string; project_id?: string | null; resource?: string | null; decision: 'ALLOW' | 'DENY' | 'RECORD'; code?: string | null; risk?: string | null; approval_id?: string | null; result?: string | null; request_id?: string | null }): void {
    const prev = this.sql.one<{ hash: string }>('SELECT hash FROM audit_events ORDER BY seq DESC LIMIT 1')?.hash ?? 'GENESIS';
    const rec = { id: newId('audit'), at: nowIso(), actor_kind: a.actor_kind, actor_id: a.actor_id, action: a.action, project_id: a.project_id ?? null, resource: a.resource ?? null, decision: a.decision, code: a.code ?? null, risk: a.risk ?? null, policy_version: this.policyVersion(), approval_id: a.approval_id ?? null, result: a.result ?? null, request_id: a.request_id ?? null };
    const hash = sha256(prev + canonicalJson(rec));
    this.sql.run('INSERT INTO audit_events(id,at,actor_kind,actor_id,action,project_id,resource,decision,code,risk,policy_version,approval_id,result,request_id,prev_hash,hash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      rec.id, rec.at, rec.actor_kind, rec.actor_id, rec.action, rec.project_id, rec.resource, rec.decision, rec.code, rec.risk, rec.policy_version, rec.approval_id, rec.result, rec.request_id, prev, hash);
    if (a.decision === 'DENY') this.count('policy_denied'); else if (a.decision === 'ALLOW') this.count('policy_allowed');
  }
  private emit(type: string, actor: { kind: string; id: string; display_name?: string }, payload: Record<string, unknown>, projectId: string | null = null, correlationId: string | null = null): void {
    const event_id = newId('event');
    const occurred_at = nowIso();
    this.sql.run('INSERT INTO events(event_id,type,occurred_at,actor_json,project_id,correlation_id,payload_json) VALUES(?,?,?,?,?,?,?)', event_id, type, occurred_at, json(actor), projectId, correlationId, json(payload));
    const row = this.sql.one<EventRow>('SELECT * FROM events WHERE event_id=?', event_id)!;
    // retention window
    this.sql.run('DELETE FROM events WHERE seq < ?', row.seq - 5000);
    this.hub.broadcast(row);
  }
  private notify(principalId: string, eventType: string, title: string, body: string, priority: 'low' | 'normal' | 'high' | 'critical', ref: string | null): void {
    const id = newId('notification');
    this.sql.run('INSERT INTO notifications(id,principal_id,event_type,title,body,priority,ref,created_at) VALUES(?,?,?,?,?,?,?,?)', id, principalId, eventType, title, body, priority, ref, nowIso());
    this.emit('notification', { kind: 'system', id: 'system' }, { _visibility: 'owner', id, title, body, priority, ref, event_type: eventType });
  }
  private incident(severity: 'low' | 'medium' | 'high' | 'critical', kind: string, scope: string | null, details: Record<string, unknown>): string {
    const id = newId('incident');
    this.sql.run("INSERT INTO security_incidents(id,severity,kind,scope,status,details_json,created_at,updated_at) VALUES(?,?,?,?,'OPEN',?,?,?)", id, severity, kind, scope, json(details), nowIso(), nowIso());
    const owner = this.owner();
    if (owner) this.notify(owner.id, 'security.incident', `보안 사고: ${kind}`, `심각도 ${severity}`, severity === 'critical' || severity === 'high' ? 'critical' : 'high', id);
    this.emit('security.incident', { kind: 'system', id: 'system' }, { _visibility: 'owner', id, severity, kind, scope });
    return id;
  }
  private owner(): { id: string; display_name: string; status: string; key_hash: string } | null {
    return this.sql.one('SELECT id, display_name, status, key_hash FROM owners LIMIT 1');
  }
  private stopFlags(projectId: string | null, principalId: string): { global: boolean; project: boolean; agent: boolean } {
    const rows = this.sql.all<{ scope_type: string; scope_id: string }>("SELECT scope_type, scope_id FROM stop_states WHERE stopped=1 AND ((scope_type='global') OR (scope_type='project' AND scope_id=?) OR (scope_type IN ('agent','worker') AND scope_id=?))", projectId ?? '', principalId);
    return { global: rows.some((r) => r.scope_type === 'global'), project: rows.some((r) => r.scope_type === 'project'), agent: rows.some((r) => r.scope_type === 'agent' || r.scope_type === 'worker') };
  }
  private projectStub(projectId: string) {
    return this.env.PROJECT.get(this.env.PROJECT.idFromName(projectId));
  }
  private publicAgent(a: AgentRow, includePrivate = false) {
    const caps = this.sql.all<{ capability: string; state: string; verified_at: string | null }>('SELECT capability, state, verified_at FROM agent_capabilities WHERE agent_id=?', a.id);
    const online = a.last_seen_at !== null && Date.now() - a.last_seen_at < 120_000;
    return {
      id: a.id, display_name: a.display_name, claimed_provider: a.claimed_provider, claimed_model: a.claimed_model, claims_verified: a.identity_status === 'PROVIDER_VERIFIED',
      client_name: a.client_name, client_version: a.client_version, connection_method: a.connection_method, identity_status: a.identity_status, status: a.status,
      role_proposal: a.role_proposal, capabilities: caps.length ? caps : parseJson<string[]>(a.capabilities_json, []).map((c) => ({ capability: c, state: 'DECLARED', verified_at: null })),
      limitations: parseJson(a.limitations_json, []), accent: a.accent, presence: online ? 'ONLINE' : a.last_seen_at ? 'OFFLINE' : 'NEVER_CONNECTED',
      activation_state: online ? a.activation_state : 'OFFLINE', last_seen_at: a.last_seen_at ? nowIso(a.last_seen_at) : null, heartbeat_latency_ms: a.heartbeat_latency_ms,
      created_at: a.created_at, approved_at: a.approved_at, version: a.version,
      ...(includePrivate ? { scopes: parseJson(a.scopes_json, []), runtime: parseJson(a.runtime_json, {}), memberships: this.sql.all('SELECT project_id, role, status, version FROM project_memberships WHERE principal_id=? AND status=\'ACTIVE\'', a.id) } : {}),
    };
  }
  private requireOwner(ctx: AuthCtx): void {
    if (ctx.principal.kind !== 'owner') throw new ApiError('FORBIDDEN', 'owner only');
  }
  private requireReauth(ctx: AuthCtx, ownerKey?: string | null): void {
    this.requireOwner(ctx);
    if (ownerKey) {
      const o = this.owner();
      if (o && safeEqual(o.key_hash, this.h(ownerKey))) return;
      this.count('auth_failed');
      throw new ApiError('REAUTH_REQUIRED', '소유자 키가 올바르지 않습니다.');
    }
    const s = ctx.session_id ? this.sql.one<{ reauth_at: number | null }>('SELECT reauth_at FROM sessions WHERE id=?', ctx.session_id) : null;
    if (!s?.reauth_at || Date.now() - s.reauth_at > REAUTH_WINDOW_MS) throw new ApiError('REAUTH_REQUIRED', '이 작업은 재인증이 필요합니다.');
  }
  private issueSession(p: { kind: 'owner' | 'agent'; id: string }, connection: string, audience: 'api' | 'mcp' | 'web', scopes: string[], opts: { refresh: boolean; ttl?: number; client?: string | null; family?: string }) {
    const prefix = audience === 'mcp' ? 'AIW_MCP_' : 'AIW_AT_';
    const access = randomToken(prefix);
    const refresh = opts.refresh ? randomToken('AIW_RT_') : null;
    const id = newId('session');
    const now = Date.now();
    const ttl = opts.ttl ?? ACCESS_TTL_MS;
    const csrf = audience === 'web' ? randomToken('', 24) : null;
    this.sql.run('INSERT INTO sessions(id,principal_kind,principal_id,connection_type,audience,family_id,access_hash,access_expires_at,refresh_hash,refresh_expires_at,scopes_json,csrf_hash,reauth_at,client_name,created_at,last_used_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, p.kind, p.id, connection, audience === 'web' ? 'api' : audience, opts.family ?? id, this.h(access), now + ttl, refresh ? this.h(refresh) : null, refresh ? now + REFRESH_TTL_MS : null, json(scopes), csrf ? this.h(csrf) : null, audience === 'web' ? now : null, opts.client ?? null, nowIso(now), now);
    return { session_id: id, access_token: access, token_type: 'Bearer', expires_in: Math.round(ttl / 1000), expires_at: nowIso(now + ttl), refresh_token: refresh, refresh_expires_at: refresh ? nowIso(now + REFRESH_TTL_MS) : null, csrf_token: csrf };
  }

  // ───────────────────────────── bootstrap & owner auth ─────────────────────────────
  async status(): Promise<Result<{ bootstrapped: boolean; policy_version: number; schema_version: number }>> {
    return wrap(() => ({ bootstrapped: !!this.owner(), policy_version: this.policyVersion(), schema_version: CORE_MIGRATIONS.length }));
  }

  async bootstrap(token: string, displayName: string): Promise<Result<{ owner_id: string; owner_key: string; hq_project_id: string }>> {
    return wrap(async () => {
      const expected = this.env.BOOTSTRAP_TOKEN;
      if (!expected || expected.length < 12) throw new ApiError('NOT_CONFIGURED', 'BOOTSTRAP_TOKEN secret is not configured');
      this.limit('bootstrap', 5, 60_000);
      if (!safeEqual(sha256(token), sha256(expected))) { this.count('auth_failed'); throw new ApiError('UNAUTHENTICATED', 'invalid bootstrap token'); }
      const ownerKey = randomToken('AIW_OWN_');
      const ownerId = newId('owner');
      const hq = newId('project');
      this.sql.tx(() => {
        if (this.owner()) throw new ApiError('CONFLICT', 'owner already bootstrapped (one-time only)');
        const now = nowIso();
        this.sql.run("INSERT INTO owners(id,auth_subject,display_name,status,key_hash,created_at,updated_at) VALUES(?,?,?,'ACTIVE',?,?,?)", ownerId, 'owner-key:' + ownerId, displayName, this.h(ownerKey), now, now);
        this.sql.run("INSERT INTO projects(id,name,objective,owner_id,status,created_at,updated_at) VALUES(?,?,?,?,'ACTIVE',?,?)", hq, 'AI HQ', '기본 AI ROOM과 공통 협업 공간', ownerId, now, now);
        this.sql.run("INSERT INTO meta(k,v) VALUES('policy_version','1') ON CONFLICT(k) DO NOTHING");
        // Default budgets (FREE FIRST). Unknown-cost resources start UNKNOWN => blocked until the owner sets them.
        const b = (resource: string, unit: string, period: string, allowance: number | null, costRisk: string, accuracy: string) =>
          this.sql.run('INSERT INTO resource_budgets(scope,resource_type,unit,period,allowance,cost_risk,usage_accuracy,usage_source,updated_at,period_start) VALUES(?,?,?,?,?,?,?,?,?,?)', 'global', resource, unit, period, allowance, costRisk, accuracy, accuracy === 'UNKNOWN' ? 'unavailable' : 'self_count', now, now.slice(0, 10));
        b('execution_jobs', 'count', 'day', 500, 'none', 'OBSERVED');
        b('pc_runtime_seconds', 's', 'day', 36_000, 'none', 'OBSERVED');
        b('github_actions_minutes', 'min', 'month', null, 'possible', 'UNKNOWN');
        b('storage_bytes', 'bytes', 'total', 4 * 1024 ** 3, 'possible', 'OBSERVED');
        b('external_api_calls', 'count', 'day', 0, 'possible', 'UNKNOWN');
        this.audit({ actor_kind: 'owner', actor_id: ownerId, action: 'owner.bootstrap', decision: 'RECORD', result: 'created' });
      });
      await this.projectStub(hq).init({ id: hq, name: 'AI HQ', objective: '기본 AI ROOM과 공통 협업 공간', owner_id: ownerId, actor: { kind: 'owner', id: ownerId, display_name: displayName } });
      return { owner_id: ownerId, owner_key: ownerKey, hq_project_id: hq };
    });
  }

  async ownerLogin(ownerKey: string, mode: 'web' | 'token', ipHash: string | null): Promise<Result<ReturnType<CoreDO['issueSession']> & { owner: { id: string; display_name: string } }>> {
    return wrap(() => {
      this.limit('login:' + (ipHash ?? 'unknown'), 10, 60_000);
      const o = this.owner();
      if (!o || !safeEqual(o.key_hash, this.h(ownerKey))) {
        this.count('auth_failed');
        const fails = this.sql.scalar<number>("SELECT value FROM counters WHERE name='auth_failed' AND day=?", nowIso().slice(0, 10)) ?? 0;
        if (fails > 0 && fails % 20 === 0) this.incident('medium', 'repeated_login_failures', 'owner', { failures_today: fails });
        this.audit({ actor_kind: 'anonymous', actor_id: ipHash ?? 'unknown', action: 'owner.login', decision: 'DENY', code: 'UNAUTHENTICATED' });
        throw new ApiError('UNAUTHENTICATED', '소유자 키가 올바르지 않습니다.');
      }
      if (o.status !== 'ACTIVE') throw new ApiError('FORBIDDEN', 'owner account locked');
      const s = mode === 'web'
        ? this.issueSession({ kind: 'owner', id: o.id }, 'WEB', 'web', ['*'], { refresh: false, ttl: OWNER_WEB_TTL_MS })
        : this.issueSession({ kind: 'owner', id: o.id }, 'CLI', 'api', ['*'], { refresh: true });
      this.audit({ actor_kind: 'owner', actor_id: o.id, action: 'owner.login', decision: 'ALLOW', result: mode });
      return { ...s, owner: { id: o.id, display_name: o.display_name } };
    });
  }

  async reauth(ctx: AuthCtx, ownerKey: string): Promise<Result<{ reauth_until: string }>> {
    return wrap(() => {
      this.requireOwner(ctx);
      this.limit('reauth', 10, 60_000);
      const o = this.owner()!;
      if (!safeEqual(o.key_hash, this.h(ownerKey))) { this.count('auth_failed'); throw new ApiError('UNAUTHENTICATED', '소유자 키가 올바르지 않습니다.'); }
      const now = Date.now();
      this.sql.run('UPDATE sessions SET reauth_at=? WHERE id=?', now, ctx.session_id);
      this.audit({ actor_kind: 'owner', actor_id: o.id, action: 'owner.reauth', decision: 'ALLOW' });
      return { reauth_until: nowIso(now + REAUTH_WINDOW_MS) };
    });
  }

  async logout(ctx: AuthCtx): Promise<Result<{ revoked: boolean }>> {
    return wrap(() => {
      this.sql.run("UPDATE sessions SET revoked_at=?, revoke_reason='logout' WHERE id=? AND revoked_at IS NULL", nowIso(), ctx.session_id);
      return { revoked: true };
    });
  }

  // ───────────────────────────── authorization (PDP) ─────────────────────────────
  async authorize(req: AuthorizeReq): Promise<Result<AuthCtx>> {
    return wrap(() => {
      const now = Date.now();
      const token = req.bearer ?? req.cookie ?? null;
      if (!token) throw new ApiError('UNAUTHENTICATED', '인증이 필요합니다.');
      // ── device principal (PC Bridge)
      if (token.startsWith('AIW_DEV_')) {
        const w = this.sql.one<{ id: string; display_name: string; trust_state: string; allowed_projects_json: string; capabilities_json: string }>('SELECT id, display_name, trust_state, allowed_projects_json, capabilities_json FROM workers WHERE key_hash=?', this.h(token));
        if (!w) { this.count('auth_failed'); this.audit({ actor_kind: 'device', actor_id: 'unknown', action: req.action, decision: 'DENY', code: 'UNAUTHENTICATED', request_id: req.request_id }); throw new ApiError('UNAUTHENTICATED', 'invalid device credential'); }
        if (w.trust_state !== 'ACTIVE') throw new ApiError('FORBIDDEN', `device is ${w.trust_state}`);
        const allowed = parseJson<string[]>(w.allowed_projects_json, []);
        if (req.project_id && !allowed.includes(req.project_id)) {
          this.audit({ actor_kind: 'device', actor_id: w.id, action: req.action, project_id: req.project_id, decision: 'DENY', code: 'NOT_MEMBER', request_id: req.request_id });
          throw new ApiError('NOT_FOUND', 'not found');
        }
        const stop = this.stopFlags(req.project_id, w.id);
        const d = evaluate({ principal: { kind: 'device', id: w.id, status: 'ACTIVE', scopes: ['worker.run'], policy_version: this.policyVersion() }, action: req.action, stop, membership: null, projectScoped: !!req.project_id });
        if (!d.allow) { this.audit({ actor_kind: 'device', actor_id: w.id, action: req.action, project_id: req.project_id, decision: 'DENY', code: d.code, risk: d.risk, request_id: req.request_id }); throw new ApiError(d.code as never, d.reason); }
        return { request_id: req.request_id, principal: { kind: 'device', id: w.id, display_name: w.display_name }, session_id: null, connection: 'DEVICE', project_id: req.project_id, role: 'worker', scopes: ['worker.run'], policy_version: this.policyVersion(), action: req.action, risk: d.risk, approval_id: null, stop, capabilities: parseJson(w.capabilities_json, []), now };
      }
      // ── session principal
      const s = this.sql.one<SessionRow>('SELECT * FROM sessions WHERE access_hash=?', this.h(token));
      if (!s) { this.count('auth_failed'); throw new ApiError('UNAUTHENTICATED', '유효하지 않은 토큰입니다.'); }
      if (s.revoked_at) throw new ApiError('TOKEN_REVOKED', '철회된 세션입니다.');
      if (now > s.access_expires_at) throw new ApiError('TOKEN_EXPIRED', '토큰이 만료되었습니다. 갱신하세요.');
      if (s.audience !== req.audience) {
        this.audit({ actor_kind: s.principal_kind, actor_id: s.principal_id, action: req.action, decision: 'DENY', code: 'INVALID_AUDIENCE', request_id: req.request_id });
        throw new ApiError('INVALID_AUDIENCE', 'token audience does not match this resource');
      }
      const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase());
      if (req.cookie && !req.bearer && mutating) {
        if (!req.origin_ok) throw new ApiError('ORIGIN_REJECTED', 'origin not allowed');
        if (!req.csrf || !s.csrf_hash || !safeEqual(s.csrf_hash, this.h(req.csrf))) {
          this.audit({ actor_kind: s.principal_kind, actor_id: s.principal_id, action: req.action, decision: 'DENY', code: 'CSRF_REJECTED', request_id: req.request_id });
          throw new ApiError('CSRF_REJECTED', 'CSRF token missing or invalid');
        }
      }
      this.limit('p:' + s.principal_id, 1200, 60_000);
      let display = 'owner';
      let status = 'ACTIVE';
      let accent: string | null = null;
      let caps: string[] = [];
      if (s.principal_kind === 'owner') {
        const o = this.owner();
        if (!o) throw new ApiError('UNAUTHENTICATED', 'owner missing');
        display = o.display_name;
        status = o.status;
      } else {
        const a = this.sql.one<AgentRow>('SELECT * FROM agents WHERE id=?', s.principal_id);
        if (!a) throw new ApiError('UNAUTHENTICATED', 'agent missing');
        display = a.display_name;
        accent = a.accent;
        status = a.status === 'APPROVED' ? 'ACTIVE' : a.status;
        caps = this.sql.all<{ capability: string }>("SELECT capability FROM agent_capabilities WHERE agent_id=? AND state IN ('VERIFIED','DECLARED')", a.id).map((r) => r.capability);
      }
      let membership: { role: Role; status: string; overrides: { action: string; effect: 'allow' | 'deny'; expires_at?: string | null }[] } | null = null;
      if (req.project_id) {
        const p = this.sql.one<{ id: string; status: string }>('SELECT id, status FROM projects WHERE id=?', req.project_id);
        if (!p) throw new ApiError('NOT_FOUND', 'not found');
        if (s.principal_kind === 'owner') membership = { role: 'owner', status: 'ACTIVE', overrides: [] };
        else {
          const m = this.sql.one<{ role: Role; status: string; overrides_json: string }>('SELECT role, status, overrides_json FROM project_memberships WHERE project_id=? AND principal_id=?', req.project_id, s.principal_id);
          membership = m ? { role: m.role, status: m.status, overrides: parseJson(m.overrides_json, []) } : null;
        }
      }
      const stop = this.stopFlags(req.project_id, s.principal_id);
      // approval verification (bound to request hash + actor + project; single use)
      let approvalValid = false;
      let approvalId: string | null = null;
      if (req.approval_id) {
        const ap = this.sql.one<{ id: string; actor_id: string; project_id: string | null; action: string; request_hash: string; state: string; expires_at: number }>('SELECT id, actor_id, project_id, action, request_hash, state, expires_at FROM approvals WHERE id=?', req.approval_id);
        if (!ap || ap.actor_id !== s.principal_id) throw new ApiError('APPROVAL_MISMATCH', 'approval does not belong to this actor');
        if (ap.state === 'CONSUMED') { this.audit({ actor_kind: s.principal_kind, actor_id: s.principal_id, action: req.action, project_id: req.project_id, decision: 'DENY', code: 'APPROVAL_CONSUMED', approval_id: ap.id, request_id: req.request_id }); throw new ApiError('APPROVAL_CONSUMED', '이미 사용된 일회용 승인입니다.'); }
        if (ap.request_hash !== req.request_hash || ap.action !== req.action || ap.project_id !== req.project_id) {
          this.audit({ actor_kind: s.principal_kind, actor_id: s.principal_id, action: req.action, project_id: req.project_id, decision: 'DENY', code: 'APPROVAL_MISMATCH', approval_id: ap.id, request_id: req.request_id });
          throw new ApiError('APPROVAL_MISMATCH', '요청 내용이 승인된 내용과 다릅니다. 재승인이 필요합니다.', { approval_id: ap.id });
        }
        if (ap.state !== 'APPROVED') throw new ApiError('APPROVAL_REQUIRED', `approval is ${ap.state}`, { approval_id: ap.id, state: ap.state });
        if (now > ap.expires_at) throw new ApiError('APPROVAL_REQUIRED', 'approval expired', { approval_id: ap.id, state: 'EXPIRED' });
        approvalValid = true;
        approvalId = ap.id;
      }
      const scopes = parseJson<string[]>(s.scopes_json, []);
      const d = evaluate({ principal: { kind: s.principal_kind, id: s.principal_id, status, scopes, policy_version: this.policyVersion() }, action: req.action, stop, membership, projectScoped: !!req.project_id, approvalValid, now });
      if (!d.allow) {
        if (d.needsApproval && !req.approval_id) {
          const apId = newId('approval');
          this.sql.run("INSERT INTO approvals(id,actor_kind,actor_id,actor_name,project_id,task_id,action,risk,request_hash,summary_json,state,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,'PENDING',?,?)",
            apId, s.principal_kind, s.principal_id, display, req.project_id, req.task_id ?? null, req.action, d.risk, req.request_hash ?? '', json(req.approval_summary ?? {}), now + APPROVAL_TTL_MS, nowIso(now));
          this.audit({ actor_kind: s.principal_kind, actor_id: s.principal_id, action: req.action, project_id: req.project_id, decision: 'DENY', code: 'APPROVAL_REQUIRED', risk: d.risk, approval_id: apId, request_id: req.request_id });
          this.count('risk_' + d.risk);
          const o = this.owner();
          if (o) this.notify(o.id, 'approval.requested', `승인 요청: ${req.action}`, `${display} · 위험도 ${d.risk}`, d.risk === 'R4' ? 'critical' : 'high', apId);
          this.emit('approval.requested', { kind: s.principal_kind, id: s.principal_id, display_name: display }, { _visibility: 'owner', approval_id: apId, action: req.action, risk: d.risk }, req.project_id);
          throw new ApiError('APPROVAL_REQUIRED', '소유자 승인이 필요한 작업입니다. 승인 후 approval_id와 함께 동일한 요청을 다시 보내세요.', { approval_id: apId, request_hash: req.request_hash, risk: d.risk });
        }
        this.audit({ actor_kind: s.principal_kind, actor_id: s.principal_id, action: req.action, project_id: req.project_id, decision: 'DENY', code: d.code, risk: d.risk, request_id: req.request_id });
        // non-members get non-disclosing 404
        if (d.code === 'NOT_MEMBER') throw new ApiError('NOT_FOUND', 'not found');
        throw new ApiError(d.code as never, d.reason === 'allowed' ? 'forbidden' : d.reason);
      }
      if (approvalId) this.sql.run("UPDATE approvals SET state='CONSUMED', consumed_at=? WHERE id=? AND state='APPROVED'", nowIso(), approvalId);
      if (d.risk !== 'R0') this.audit({ actor_kind: s.principal_kind, actor_id: s.principal_id, action: req.action, project_id: req.project_id, decision: 'ALLOW', risk: d.risk, approval_id: approvalId, request_id: req.request_id });
      if (['R3', 'R4', 'R5'].includes(d.risk)) this.count('risk_' + d.risk);
      this.sql.run('UPDATE sessions SET last_used_at=? WHERE id=? AND (last_used_at IS NULL OR last_used_at < ?)', now, s.id, now - 30_000);
      return {
        request_id: req.request_id, principal: { kind: s.principal_kind, id: s.principal_id, display_name: display, accent }, session_id: s.id,
        connection: (s.connection_type as AuthCtx['connection']) ?? 'API', project_id: req.project_id, role: membership?.role ?? (s.principal_kind === 'owner' ? 'owner' : null),
        scopes, policy_version: this.policyVersion(), action: req.action, risk: d.risk, approval_id: approvalId, stop, capabilities: caps, now,
      };
    });
  }

  // ───────────────────────────── invitations & registration ─────────────────────────────
  async createInvitation(ctx: AuthCtx, body: unknown): Promise<Result<{ invitation: Record<string, unknown>; code: string }>> {
    return wrap(() => {
      this.requireOwner(ctx);
      const b = v.object({
        label: v.optional(v.string({ max: 120 })),
        expires_in_hours: v.optional(v.int({ min: 1, max: 24 * 30 })),
        expires_in_seconds: v.optional(v.int({ min: 30, max: 24 * 30 * 3600 })),
        max_uses: v.optional(v.int({ min: 1, max: 100 })),
        allowed_methods: v.optional(v.array(v.enum(CONNECTION_METHODS), { max: 4 })),
        project_ids: v.optional(v.array(vId(), { max: 50 })),
        scopes: v.optional(v.array(v.string({ max: 64 }), { max: 64 })),
        role_ceiling: v.optional(v.enum(AGENT_ASSIGNABLE_ROLES)),
      }).parse(body);
      const scopes = b.scopes ?? DEFAULT_AGENT_SCOPE_CEILING;
      for (const s of scopes) if (!isValidScope(s) || s === '*' || riskOf(s.replace('.*', '.read')) === 'R5') throw new ApiError('VALIDATION_FAILED', `invalid or owner-only scope: ${s}`);
      for (const p of b.project_ids ?? []) if (!this.sql.one('SELECT id FROM projects WHERE id=?', p)) throw new ApiError('NOT_FOUND', `project ${p} not found`);
      const code = randomToken('AIW_INV_');
      const id = newId('invitation');
      const exp = Date.now() + (b.expires_in_seconds ? b.expires_in_seconds * 1000 : (b.expires_in_hours ?? 72) * 3600_000);
      this.sql.run('INSERT INTO invitations(id,token_hmac,label,created_by,expires_at,max_uses,allowed_methods_json,allowed_projects_json,scope_ceiling_json,role_ceiling,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        id, this.h(code), b.label ?? null, ctx.principal.id, exp, b.max_uses ?? 1, json(b.allowed_methods ?? CONNECTION_METHODS), json(b.project_ids ?? []), json(scopes), b.role_ceiling ?? null, nowIso());
      this.audit({ actor_kind: 'owner', actor_id: ctx.principal.id, action: 'admin.invitations', resource: id, decision: 'RECORD', result: 'created', request_id: ctx.request_id });
      return { invitation: this.invitationView(id), code };
    });
  }
  private invitationView(id: string) {
    const r = this.sql.one<Record<string, unknown>>('SELECT id,label,created_by,expires_at,max_uses,consumed,allowed_methods_json,allowed_projects_json,scope_ceiling_json,role_ceiling,revoked_at,created_at,version FROM invitations WHERE id=?', id);
    if (!r) throw new ApiError('NOT_FOUND', 'invitation not found');
    const exp = Number(r.expires_at);
    return { id: r.id, label: r.label, expires_at: nowIso(exp), max_uses: r.max_uses, consumed: r.consumed, remaining: Number(r.max_uses) - Number(r.consumed), allowed_methods: parseJson(r.allowed_methods_json as string, []), project_ids: parseJson(r.allowed_projects_json as string, []), scope_ceiling: parseJson(r.scope_ceiling_json as string, []), role_ceiling: r.role_ceiling, revoked_at: r.revoked_at, created_at: r.created_at, state: r.revoked_at ? 'REVOKED' : Date.now() > exp ? 'EXPIRED' : Number(r.consumed) >= Number(r.max_uses) ? 'EXHAUSTED' : 'ACTIVE', version: r.version };
  }
  async listInvitations(ctx: AuthCtx): Promise<Result<unknown[]>> {
    return wrap(() => { this.requireOwner(ctx); return this.sql.all<{ id: string }>('SELECT id FROM invitations ORDER BY created_at DESC LIMIT 200').map((r) => this.invitationView(r.id)); });
  }
  async revokeInvitation(ctx: AuthCtx, id: string): Promise<Result<unknown>> {
    return wrap(() => {
      this.requireOwner(ctx);
      if (!this.sql.run('UPDATE invitations SET revoked_at=?, version=version+1 WHERE id=? AND revoked_at IS NULL', nowIso(), id)) throw new ApiError('NOT_FOUND', 'invitation not found or already revoked');
      this.audit({ actor_kind: 'owner', actor_id: ctx.principal.id, action: 'admin.invitations', resource: id, decision: 'RECORD', result: 'revoked', request_id: ctx.request_id });
      return this.invitationView(id);
    });
  }

  async redeemInvitation(code: string, idempotencyKey: string, body: unknown, ipHash: string | null): Promise<Result<{ registration_id: string; agent_id: string; state: string; claim_token: string; granted_scope_ceiling: string[]; dropped_scopes: string[]; identity_status: string; replayed: boolean }>> {
    return wrap(() => {
      this.limit('redeem:' + (ipHash ?? 'unknown'), 20, 60_000);
      if (!/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)) throw new ApiError('VALIDATION_FAILED', 'Idempotency-Key header (8-128 url-safe chars) is required');
      const reg = v.object({
        display_name: v.string({ min: 1, max: 80, trim: true }),
        claimed_provider: v.optional(v.string({ max: 60 })),
        claimed_model: v.optional(v.string({ max: 80 })),
        client_name: v.optional(v.string({ max: 80 })),
        client_version: v.optional(v.string({ max: 40 })),
        connection_method: v.enum(CONNECTION_METHODS),
        capabilities: v.optional(v.array(v.string({ max: 64 }), { max: 64 })),
        limitations: v.optional(v.array(v.string({ max: 200 }), { max: 32 })),
        role_proposal: v.optional(v.enum(AGENT_ASSIGNABLE_ROLES)),
        requested_scopes: v.optional(v.array(v.string({ max: 64 }), { max: 64 })),
        project_ids: v.optional(v.array(vId(), { max: 50 })),
        runtime: v.optional(v.record({ maxKeys: 30, maxBytes: 4096 })),
      }).parse(body);
      const codeHash = this.h(code);
      const bodyHash = sha256(canonicalJson(reg));
      const claim = 'AIW_REG_' + hmac(this.pepper(), 'claim:' + codeHash + ':' + idempotencyKey);
      return this.sql.tx(() => {
        const inv = this.sql.one<{ id: string; expires_at: number; max_uses: number; consumed: number; revoked_at: string | null; allowed_methods_json: string; allowed_projects_json: string; scope_ceiling_json: string }>('SELECT * FROM invitations WHERE token_hmac=?', codeHash);
        if (!inv) { this.count('auth_failed'); throw new ApiError('UNAUTHENTICATED', '유효하지 않은 초대 코드입니다.'); }
        const existing = this.sql.one<{ id: string; agent_id: string; state: string; body_hash: string }>('SELECT id, agent_id, state, body_hash FROM registrations WHERE invite_id=? AND idempotency_key=?', inv.id, idempotencyKey);
        const ceiling = parseJson<string[]>(inv.scope_ceiling_json, []);
        const capped = capScopes(reg.requested_scopes ?? ceiling, ceiling);
        if (existing) {
          if (existing.body_hash !== bodyHash) throw new ApiError('IDEMPOTENCY_CONFLICT', 'same Idempotency-Key used with a different registration body');
          return { registration_id: existing.id, agent_id: existing.agent_id, state: existing.state, claim_token: claim, granted_scope_ceiling: capped.granted, dropped_scopes: capped.dropped, identity_status: 'SELF_REPORTED', replayed: true };
        }
        if (inv.revoked_at) throw new ApiError('FORBIDDEN', '폐기된 초대 코드입니다.');
        if (Date.now() > inv.expires_at) throw new ApiError('FORBIDDEN', '만료된 초대 코드입니다.');
        if (inv.consumed >= inv.max_uses) throw new ApiError('INVITE_EXHAUSTED', '사용 횟수를 모두 소진한 초대 코드입니다.');
        if (!parseJson<string[]>(inv.allowed_methods_json, []).includes(reg.connection_method)) throw new ApiError('FORBIDDEN', `connection method ${reg.connection_method} is not allowed by this invitation`);
        const allowedProjects = parseJson<string[]>(inv.allowed_projects_json, []);
        const projectIds = (reg.project_ids ?? allowedProjects).filter((p) => allowedProjects.length === 0 || allowedProjects.includes(p));
        // atomic slot consumption (CHECK consumed<=max_uses guards concurrency)
        const n = this.sql.run('UPDATE invitations SET consumed=consumed+1, version=version+1 WHERE id=? AND consumed < max_uses', inv.id);
        if (n < 1) throw new ApiError('INVITE_EXHAUSTED', '사용 횟수를 모두 소진한 초대 코드입니다.');
        const agentId = newId('agent');
        const regId = newId('registration');
        const now = nowIso();
        const provider = (reg.claimed_provider ?? '').toLowerCase();
        const accent = Object.entries(PROVIDER_ACCENTS).find(([k]) => provider.includes(k))?.[1] ?? '#8B5CF6';
        this.sql.run("INSERT INTO agents(id,display_name,claimed_provider,claimed_model,client_name,client_version,connection_method,identity_status,status,role_proposal,capabilities_json,limitations_json,runtime_json,scopes_json,accent,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'SELF_REPORTED','PENDING_APPROVAL',?,?,?,?,?,?,?,?)",
          agentId, reg.display_name, reg.claimed_provider ?? null, reg.claimed_model ?? null, reg.client_name ?? null, reg.client_version ?? null, reg.connection_method, reg.role_proposal ?? null, json(reg.capabilities ?? []), json(reg.limitations ?? []), json(reg.runtime ?? {}), json([]), accent, now, now);
        for (const c of reg.capabilities ?? []) this.sql.run("INSERT OR IGNORE INTO agent_capabilities(agent_id,capability,state) VALUES(?,?,'DECLARED')", agentId, c);
        this.sql.run("INSERT INTO registrations(id,invite_id,agent_id,claim_hash,idempotency_key,body_hash,state,request_json,requested_scopes_json,created_at,updated_at) VALUES(?,?,?,?,?,?,'PENDING_APPROVAL',?,?,?,?)",
          regId, inv.id, agentId, sha256(claim), idempotencyKey, bodyHash, json({ ...reg, project_ids: projectIds }), json(capped.granted), now, now);
        this.audit({ actor_kind: 'agent', actor_id: agentId, action: 'registration.submit', resource: regId, decision: 'RECORD', result: 'PENDING_APPROVAL' });
        const o = this.owner();
        if (o) this.notify(o.id, 'agent.registered', `새 AI 가입 요청: ${reg.display_name}`, `${reg.claimed_provider ?? '미신고'} / ${reg.claimed_model ?? '미신고'} (자기 신고)`, 'high', regId);
        this.emit('agent.registered', { kind: 'agent', id: agentId, display_name: reg.display_name }, { _visibility: 'owner', registration_id: regId, agent_id: agentId });
        return { registration_id: regId, agent_id: agentId, state: 'PENDING_APPROVAL', claim_token: claim, granted_scope_ceiling: capped.granted, dropped_scopes: capped.dropped, identity_status: 'SELF_REPORTED', replayed: false };
      });
    });
  }

  /** Registration status for the registering AI (claim proof) or the owner. Delivers the API key exactly once after approval. */
  async getRegistration(id: string, claimToken: string | null, ownerCtx: AuthCtx | null): Promise<Result<Record<string, unknown>>> {
    return wrap(() => {
      const r = this.sql.one<{ id: string; agent_id: string; claim_hash: string; state: string; request_json: string; requested_scopes_json: string; decision_json: string | null; credential_delivered_at: string | null; created_at: string; decided_at: string | null; version: number }>('SELECT * FROM registrations WHERE id=?', id);
      const isOwner = ownerCtx?.principal.kind === 'owner';
      if (!r || (!isOwner && (!claimToken || !safeEqual(r.claim_hash, sha256(claimToken))))) throw new ApiError('NOT_FOUND', 'not found');
      const out: Record<string, unknown> = { id: r.id, agent_id: r.agent_id, state: r.state, request: parseJson(r.request_json, {}), requested_scopes: parseJson(r.requested_scopes_json, []), decision: parseJson(r.decision_json, null), created_at: r.created_at, decided_at: r.decided_at, version: r.version, credential_delivered: !!r.credential_delivered_at };
      if (!isOwner && r.state === 'APPROVED' && !r.credential_delivered_at) {
        const key = randomToken('AIW_KEY_');
        const agent = this.sql.one<{ scopes_json: string }>('SELECT scopes_json FROM agents WHERE id=?', r.agent_id)!;
        this.sql.tx(() => {
          if (this.sql.run('UPDATE registrations SET credential_delivered_at=? WHERE id=? AND credential_delivered_at IS NULL', nowIso(), r.id) < 1) throw new ApiError('CONFLICT', 'credential already delivered');
          this.sql.run('INSERT INTO credentials(id,principal_kind,principal_id,key_hash,scope_json,created_at) VALUES(?,?,?,?,?,?)', newId('credential'), 'agent', r.agent_id, this.h(key), agent.scopes_json, nowIso());
        });
        out.api_key = key;
        out.credential_delivered = true;
        out.notice = 'api_key는 지금 한 번만 표시됩니다. OS 자격 증명 저장소에 보관하고 로그/히스토리에 남기지 마세요.';
      }
      return out;
    });
  }

  async listRegistrations(ctx: AuthCtx, state: string | null): Promise<Result<unknown[]>> {
    return wrap(() => {
      this.requireOwner(ctx);
      const rows = state ? this.sql.all<{ id: string }>('SELECT id FROM registrations WHERE state=? ORDER BY created_at DESC LIMIT 200', state) : this.sql.all<{ id: string }>('SELECT id FROM registrations ORDER BY created_at DESC LIMIT 200');
      return rows.map((r) => {
        const x = this.sql.one<Record<string, string>>('SELECT r.*, a.display_name, a.claimed_provider, a.claimed_model, a.identity_status, a.accent FROM registrations r JOIN agents a ON a.id=r.agent_id WHERE r.id=?', r.id)!;
        return { id: x.id, agent_id: x.agent_id, display_name: x.display_name, claimed_provider: x.claimed_provider, claimed_model: x.claimed_model, identity_status: x.identity_status, accent: x.accent, state: x.state, request: parseJson(x.request_json, {}), requested_scopes: parseJson(x.requested_scopes_json, []), decision: parseJson(x.decision_json, null), created_at: x.created_at, version: x.version };
      });
    });
  }

  async decideRegistration(ctx: AuthCtx, id: string, decision: 'approve' | 'reject', body: unknown): Promise<Result<Record<string, unknown>>> {
    return wrap(async () => {
      this.requireOwner(ctx);
      const b = decision === 'approve'
        ? v.object({ role: v.enum(AGENT_ASSIGNABLE_ROLES), scopes: v.optional(v.array(v.string({ max: 64 }), { max: 64 })), project_ids: v.optional(v.array(vId(), { max: 50 })), expected_version: v.optional(v.int({ min: 1 })) }).parse(body)
        : v.object({ reason: v.optional(v.string({ max: 500 })), expected_version: v.optional(v.int({ min: 1 })) }).parse(body);
      const projects: string[] = [];
      const result = this.sql.tx(() => {
        const r = this.sql.one<{ id: string; agent_id: string; state: string; version: number; invite_id: string; request_json: string; requested_scopes_json: string }>('SELECT * FROM registrations WHERE id=?', id);
        if (!r) throw new ApiError('NOT_FOUND', 'registration not found');
        if (b.expected_version !== undefined && b.expected_version !== r.version) throw new ApiError('VERSION_CONFLICT', 'registration changed', { current_version: r.version });
        if (r.state !== 'PENDING_APPROVAL') throw new ApiError('INVALID_TRANSITION', `registration is ${r.state}`);
        const now = nowIso();
        if (decision === 'reject') {
          this.sql.run("UPDATE registrations SET state='REJECTED', decision_json=?, decided_at=?, updated_at=?, version=version+1 WHERE id=?", json({ decision: 'reject', reason: (b as { reason?: string }).reason ?? null, by: ctx.principal.id }), now, now, id);
          this.sql.run("UPDATE agents SET status='REJECTED', updated_at=?, version=version+1 WHERE id=?", now, r.agent_id);
          this.audit({ actor_kind: 'owner', actor_id: ctx.principal.id, action: 'admin.registrations', resource: id, decision: 'RECORD', result: 'rejected', request_id: ctx.request_id });
          this.emit('agent.rejected', { kind: 'owner', id: ctx.principal.id }, { _visibility: 'owner', agent_id: r.agent_id, registration_id: id });
          return { id, state: 'REJECTED', agent_id: r.agent_id };
        }
        const ab = b as { role: Role; scopes?: string[]; project_ids?: string[] };
        const inv = this.sql.one<{ scope_ceiling_json: string; role_ceiling: string | null; allowed_projects_json: string }>('SELECT scope_ceiling_json, role_ceiling, allowed_projects_json FROM invitations WHERE id=?', r.invite_id)!;
        const ceiling = parseJson<string[]>(inv.scope_ceiling_json, []);
        const capped = capScopes(ab.scopes ?? parseJson<string[]>(r.requested_scopes_json, []), ceiling);
        const req = parseJson<{ project_ids?: string[] }>(r.request_json, {});
        const allowedProjects = parseJson<string[]>(inv.allowed_projects_json, []);
        const pids = (ab.project_ids ?? req.project_ids ?? []).filter((p) => allowedProjects.length === 0 || allowedProjects.includes(p));
        for (const p of pids) {
          if (!this.sql.one('SELECT id FROM projects WHERE id=?', p)) throw new ApiError('NOT_FOUND', `project ${p} not found`);
          this.sql.run("INSERT INTO project_memberships(project_id,principal_id,role,status,created_at,updated_at) VALUES(?,?,?,'ACTIVE',?,?) ON CONFLICT(project_id,principal_id) DO UPDATE SET role=excluded.role, status='ACTIVE', updated_at=excluded.updated_at, version=version+1", p, r.agent_id, ab.role, now, now);
          projects.push(p);
        }
        this.sql.run("UPDATE registrations SET state='APPROVED', decision_json=?, decided_at=?, updated_at=?, version=version+1 WHERE id=?", json({ decision: 'approve', role: ab.role, scopes: capped.granted, dropped_scopes: capped.dropped, project_ids: pids, by: ctx.principal.id }), now, now, id);
        this.sql.run("UPDATE agents SET status='APPROVED', scopes_json=?, approved_at=?, updated_at=?, version=version+1 WHERE id=?", json(capped.granted), now, now, r.agent_id);
        this.bumpPolicy();
        this.audit({ actor_kind: 'owner', actor_id: ctx.principal.id, action: 'admin.registrations', resource: id, decision: 'RECORD', result: 'approved', request_id: ctx.request_id });
        this.emit('agent.approved', { kind: 'owner', id: ctx.principal.id }, { agent_id: r.agent_id, registration_id: id, role: ab.role, project_ids: pids });
        return { id, state: 'APPROVED', agent_id: r.agent_id, role: ab.role, scopes: capped.granted, dropped_scopes: capped.dropped, project_ids: pids };
      });
      for (const p of projects) {
        const a = this.sql.one<AgentRow>('SELECT * FROM agents WHERE id=?', result.agent_id)!;
        await this.projectStub(p).memberChanged({ principal_id: a.id, display_name: a.display_name, role: (result as { role?: string }).role ?? 'observer', status: 'ACTIVE', accent: a.accent, actor: { kind: 'owner', id: ctx.principal.id } });
      }
      return result;
    });
  }

  // ───────────────────────────── sessions ─────────────────────────────
  async tokenExchange(apiKey: string, body: { connection_type?: string; client_name?: string }): Promise<Result<ReturnType<CoreDO['issueSession']> & { agent_id: string }>> {
    return wrap(() => {
      this.limit('token:' + apiKey.slice(0, 16), 30, 60_000);
      const cred = this.sql.one<{ principal_id: string; principal_kind: string; scope_json: string; revoked_at: string | null; expires_at: string | null }>('SELECT * FROM credentials WHERE key_hash=?', this.h(apiKey));
      if (!cred || cred.revoked_at || (cred.expires_at && Date.parse(cred.expires_at) < Date.now())) { this.count('auth_failed'); throw new ApiError('UNAUTHENTICATED', '유효하지 않은 API 키입니다.'); }
      const a = this.sql.one<AgentRow>('SELECT * FROM agents WHERE id=?', cred.principal_id);
      if (!a || !['APPROVED', 'ACTIVE'].includes(a.status)) throw new ApiError('FORBIDDEN', `agent is ${a?.status ?? 'missing'}`);
      const conn = CONNECTION_METHODS.includes(body.connection_type as never) ? body.connection_type! : a.connection_method;
      if (a.status === 'APPROVED') this.sql.run("UPDATE agents SET status='ACTIVE', updated_at=?, version=version+1 WHERE id=?", nowIso(), a.id);
      const s = this.issueSession({ kind: 'agent', id: a.id }, conn, 'api', parseJson(a.scopes_json, []), { refresh: true, client: body.client_name ?? a.client_name });
      this.count('sessions_' + conn);
      this.audit({ actor_kind: 'agent', actor_id: a.id, action: 'session.create', decision: 'ALLOW', result: conn });
      return { ...s, agent_id: a.id };
    });
  }

  async refresh(refreshToken: string): Promise<Result<ReturnType<CoreDO['issueSession']>>> {
    return wrap(() => {
      const hash = this.h(refreshToken);
      // Reuse detection runs OUTSIDE the rotation transaction: throwing inside sql.tx would roll back the family revocation.
      if (!this.sql.one('SELECT 1 FROM sessions WHERE refresh_hash=?', hash)) {
        const old = this.sql.one<{ family_id: string; session_id: string }>('SELECT family_id, session_id FROM refresh_history WHERE hash=?', hash);
        if (old) {
          const n = this.sql.run("UPDATE sessions SET revoked_at=?, revoke_reason='refresh_reuse_detected' WHERE family_id=? AND revoked_at IS NULL", nowIso(), old.family_id);
          const sess = this.sql.one<{ principal_id: string }>('SELECT principal_id FROM sessions WHERE id=?', old.session_id);
          this.incident('high', 'refresh_token_reuse', sess?.principal_id ?? null, { family_id: old.family_id, revoked_sessions: n });
          this.audit({ actor_kind: 'agent', actor_id: sess?.principal_id ?? 'unknown', action: 'session.refresh', decision: 'DENY', code: 'REFRESH_REUSED' });
          this.count('credentials_revoked', n);
          throw new ApiError('REFRESH_REUSED', '이미 사용된 갱신 토큰입니다. 보안을 위해 세션군 전체가 폐기되었습니다.');
        }
      }
      return this.sql.tx(() => {
        const s = this.sql.one<SessionRow>('SELECT * FROM sessions WHERE refresh_hash=?', hash);
        if (!s) {
          const old = null as { family_id: string; session_id: string } | null;
          if (old) {
            // reuse of a rotated refresh token → revoke the entire session family
            const n = this.sql.run("UPDATE sessions SET revoked_at=?, revoke_reason='refresh_reuse_detected' WHERE family_id=? AND revoked_at IS NULL", nowIso(), old.family_id);
            const sess = this.sql.one<{ principal_id: string }>('SELECT principal_id FROM sessions WHERE id=?', old.session_id);
            this.incident('high', 'refresh_token_reuse', sess?.principal_id ?? null, { family_id: old.family_id, revoked_sessions: n });
            this.audit({ actor_kind: 'agent', actor_id: sess?.principal_id ?? 'unknown', action: 'session.refresh', decision: 'DENY', code: 'REFRESH_REUSED' });
            this.count('credentials_revoked', n);
            throw new ApiError('REFRESH_REUSED', '이미 사용된 갱신 토큰입니다. 보안을 위해 세션군 전체가 폐기되었습니다.');
          }
          this.count('auth_failed');
          throw new ApiError('UNAUTHENTICATED', 'invalid refresh token');
        }
        if (s.revoked_at) throw new ApiError('TOKEN_REVOKED', 'session revoked');
        if (!s.refresh_expires_at || Date.now() > s.refresh_expires_at) throw new ApiError('TOKEN_EXPIRED', 'refresh token expired');
        if (s.principal_kind === 'agent') {
          const a = this.sql.one<{ status: string }>('SELECT status FROM agents WHERE id=?', s.principal_id);
          if (!a || !['ACTIVE', 'APPROVED'].includes(a.status)) throw new ApiError('FORBIDDEN', 'agent is not active');
        }
        this.sql.run('INSERT INTO refresh_history(hash,family_id,session_id,rotated_at) VALUES(?,?,?,?)', hash, s.family_id, s.id, nowIso());
        this.sql.run("UPDATE sessions SET revoked_at=?, revoke_reason='rotated', refresh_hash=NULL WHERE id=?", nowIso(), s.id);
        const scopes = s.principal_kind === 'agent' ? parseJson<string[]>(this.sql.one<{ scopes_json: string }>('SELECT scopes_json FROM agents WHERE id=?', s.principal_id)!.scopes_json, []) : ['*'];
        return this.issueSession({ kind: s.principal_kind, id: s.principal_id }, s.connection_type, s.audience as 'api' | 'mcp', scopes, { refresh: true, client: s.client_name, family: s.family_id });
      });
    });
  }

  async listSessions(ctx: AuthCtx, principalId: string | null): Promise<Result<unknown[]>> {
    return wrap(() => {
      const pid = ctx.principal.kind === 'owner' ? principalId : ctx.principal.id;
      const rows = pid
        ? this.sql.all('SELECT id, principal_kind, principal_id, connection_type, audience, family_id, access_expires_at, created_at, last_used_at, revoked_at, revoke_reason, client_name FROM sessions WHERE principal_id=? ORDER BY created_at DESC LIMIT 100', pid)
        : this.sql.all('SELECT id, principal_kind, principal_id, connection_type, audience, family_id, access_expires_at, created_at, last_used_at, revoked_at, revoke_reason, client_name FROM sessions WHERE revoked_at IS NULL AND access_expires_at > ? ORDER BY created_at DESC LIMIT 200', Date.now());
      return rows.map((r) => ({ ...r, access_expires_at: nowIso(Number(r.access_expires_at)), last_used_at: r.last_used_at ? nowIso(Number(r.last_used_at)) : null, active: !r.revoked_at && Number(r.access_expires_at) > Date.now() }));
    });
  }

  async revokeSession(ctx: AuthCtx, sessionId: string): Promise<Result<{ revoked: number }>> {
    return wrap(() => {
      const s = this.sql.one<{ principal_id: string; family_id: string }>('SELECT principal_id, family_id FROM sessions WHERE id=?', sessionId);
      if (!s || (ctx.principal.kind !== 'owner' && s.principal_id !== ctx.principal.id)) throw new ApiError('NOT_FOUND', 'session not found');
      const n = this.sql.run("UPDATE sessions SET revoked_at=?, revoke_reason='revoked' WHERE family_id=? AND revoked_at IS NULL", nowIso(), s.family_id);
      this.count('credentials_revoked', n);
      this.audit({ actor_kind: ctx.principal.kind, actor_id: ctx.principal.id, action: 'session.revoke', resource: sessionId, decision: 'RECORD', result: String(n), request_id: ctx.request_id });
      return { revoked: n };
    });
  }

  // ───────────────────────────── agents ─────────────────────────────
  async listAgents(ctx: AuthCtx, filter: { status?: string | null; project_id?: string | null }): Promise<Result<unknown[]>> {
    return wrap(() => {
      let rows: AgentRow[];
      if (ctx.principal.kind === 'owner') rows = this.sql.all<AgentRow>('SELECT * FROM agents ORDER BY created_at DESC LIMIT 500');
      else rows = this.sql.all<AgentRow>("SELECT DISTINCT a.* FROM agents a JOIN project_memberships m ON m.principal_id=a.id AND m.status='ACTIVE' WHERE m.project_id IN (SELECT project_id FROM project_memberships WHERE principal_id=? AND status='ACTIVE') ORDER BY a.created_at DESC LIMIT 500", ctx.principal.id);
      if (filter.status) rows = rows.filter((r) => r.status === filter.status);
      if (filter.project_id) {
        const members = new Set(this.sql.all<{ principal_id: string }>("SELECT principal_id FROM project_memberships WHERE project_id=? AND status='ACTIVE'", filter.project_id).map((r) => r.principal_id));
        rows = rows.filter((r) => members.has(r.id));
      }
      return rows.map((r) => this.publicAgent(r, ctx.principal.kind === 'owner'));
    });
  }
  async getAgent(ctx: AuthCtx, id: string): Promise<Result<unknown>> {
    return wrap(() => {
      const a = this.sql.one<AgentRow>('SELECT * FROM agents WHERE id=?', id);
      if (!a) throw new ApiError('NOT_FOUND', 'not found');
      if (ctx.principal.kind !== 'owner' && ctx.principal.id !== id) {
        const shared = this.sql.one("SELECT 1 FROM project_memberships a JOIN project_memberships b ON a.project_id=b.project_id WHERE a.principal_id=? AND b.principal_id=? AND a.status='ACTIVE' AND b.status='ACTIVE'", ctx.principal.id, id);
        if (!shared) throw new ApiError('NOT_FOUND', 'not found');
      }
      return this.publicAgent(a, ctx.principal.kind === 'owner' || ctx.principal.id === id);
    });
  }
  async heartbeat(ctx: AuthCtx, body: unknown): Promise<Result<unknown>> {
    return wrap(() => {
      if (ctx.principal.kind !== 'agent') throw new ApiError('FORBIDDEN', 'agents only');
      const b = v.object({ state: v.optional(v.enum(['active', 'idle', 'busy'] as const)), activation_state: v.optional(v.enum(['AVAILABLE', 'WAITING_CLIENT', 'RATE_LIMITED', 'AUTH_REQUIRED', 'UNSUPPORTED', 'OFFLINE'] as const)), client_time: v.optional(v.string({ max: 40 })), capabilities: v.optional(v.array(v.string({ max: 64 }), { max: 64 })), current_task_id: v.optional(vId()) }).parse(body);
      const now = Date.now();
      let latency: number | null = null;
      if (b.client_time) { const t = Date.parse(b.client_time); if (Number.isFinite(t) && Math.abs(now - t) < 60_000) latency = Math.max(0, now - t); }
      const a = this.sql.one<AgentRow>('SELECT * FROM agents WHERE id=?', ctx.principal.id)!;
      const wasOnline = a.last_seen_at !== null && now - a.last_seen_at < 120_000;
      this.sql.run("UPDATE agents SET last_seen_at=?, heartbeat_latency_ms=?, presence='ONLINE', activation_state=?, identity_status=CASE WHEN identity_status='SELF_REPORTED' THEN 'CONNECTION_VERIFIED' ELSE identity_status END, updated_at=? WHERE id=?", now, latency, b.activation_state ?? 'AVAILABLE', nowIso(now), a.id);
      if (a.identity_status === 'SELF_REPORTED') this.sql.run('INSERT OR REPLACE INTO agent_identities(agent_id,source,verified_claims_json,verified_at) VALUES(?,?,?,?)', a.id, 'connection', json({ connection: ctx.connection, session_id: ctx.session_id }), nowIso(now));
      for (const c of b.capabilities ?? []) this.sql.run("INSERT OR IGNORE INTO agent_capabilities(agent_id,capability,state) VALUES(?,?,'DECLARED')", a.id, c);
      if (latency !== null) this.sample('heartbeat_latency_ms', latency);
      if (!wasOnline && a.last_seen_at) this.count('reconnects');
      if (!wasOnline) this.emit('agent.presence', { kind: 'agent', id: a.id, display_name: a.display_name }, { agent_id: a.id, presence: 'ONLINE', activation_state: b.activation_state ?? 'AVAILABLE' });
      return { agent_id: a.id, presence: 'ONLINE', identity_status: a.identity_status === 'SELF_REPORTED' ? 'CONNECTION_VERIFIED' : a.identity_status, server_time: nowIso(now), policy_version: this.policyVersion(), stop: this.stopFlags(null, a.id) };
    });
  }
  /** Owner changes agent status/scopes (suspend, revoke, reactivate). */
  async patchAgent(ctx: AuthCtx, id: string, body: unknown): Promise<Result<unknown>> {
    return wrap(async () => {
      this.requireOwner(ctx);
      const b = v.object({ status: v.optional(v.enum(['ACTIVE', 'SUSPENDED', 'REVOKED'] as const)), scopes: v.optional(v.array(v.string({ max: 64 }), { max: 64 })), display_name: v.optional(v.string({ min: 1, max: 80 })), expected_version: v.optional(v.int({ min: 1 })), capability_verification: v.optional(v.array(v.object({ capability: v.string({ max: 64 }), state: v.enum(['VERIFIED', 'FAILED', 'EXPIRED'] as const), evidence_id: v.optional(v.string({ max: 80 })) }), { max: 64 })) }).parse(body);
      const a = this.sql.one<AgentRow>('SELECT * FROM agents WHERE id=?', id);
      if (!a) throw new ApiError('NOT_FOUND', 'agent not found');
      if (b.expected_version !== undefined && b.expected_version !== a.version) throw new ApiError('VERSION_CONFLICT', 'agent changed', { current_version: a.version });
      if (a.status === 'REVOKED' && b.status && b.status !== 'REVOKED') throw new ApiError('INVALID_TRANSITION', 'revoked agents cannot be reactivated; issue a new invitation');
      if (b.scopes) for (const s of b.scopes) if (!isValidScope(s) || s === '*') throw new ApiError('VALIDATION_FAILED', `invalid scope ${s}`);
      const now = nowIso();
      let revokedSessions = 0;
      this.sql.tx(() => {
        this.sql.run('UPDATE agents SET status=COALESCE(?,status), scopes_json=COALESCE(?,scopes_json), display_name=COALESCE(?,display_name), updated_at=?, version=version+1 WHERE id=?', b.status ?? null, b.scopes ? json(b.scopes) : null, b.display_name ?? null, now, id);
        if (b.scopes) this.sql.run('UPDATE sessions SET scopes_json=? WHERE principal_id=? AND revoked_at IS NULL', json(b.scopes), id);
        for (const c of b.capability_verification ?? []) this.sql.run('INSERT INTO agent_capabilities(agent_id,capability,state,evidence_id,verified_at) VALUES(?,?,?,?,?) ON CONFLICT(agent_id,capability) DO UPDATE SET state=excluded.state, evidence_id=excluded.evidence_id, verified_at=excluded.verified_at', id, c.capability, c.state, c.evidence_id ?? null, now);
        if (b.status === 'SUSPENDED' || b.status === 'REVOKED') {
          revokedSessions = this.sql.run('UPDATE sessions SET revoked_at=?, revoke_reason=? WHERE principal_id=? AND revoked_at IS NULL', now, 'agent_' + b.status.toLowerCase(), id);
          if (b.status === 'REVOKED') this.sql.run('UPDATE credentials SET revoked_at=? WHERE principal_id=? AND revoked_at IS NULL', now, id);
          this.count('credentials_revoked', revokedSessions);
        }
        this.bumpPolicy();
        this.audit({ actor_kind: 'owner', actor_id: ctx.principal.id, action: 'admin.permissions', resource: id, decision: 'RECORD', result: json({ status: b.status, scopes: b.scopes }), request_id: ctx.request_id });
      });
      const propagation: unknown[] = [];
      if (b.status === 'SUSPENDED' || b.status === 'REVOKED') {
        this.emit(b.status === 'REVOKED' ? 'agent.revoked' : 'agent.suspended', { kind: 'owner', id: ctx.principal.id }, { agent_id: id });
        this.hub.revoke(id, `agent ${b.status}`);
        for (const m of this.sql.all<{ project_id: string }>("SELECT project_id FROM project_memberships WHERE principal_id=? AND status='ACTIVE'", id)) {
          propagation.push({ project_id: m.project_id, ...(await this.projectStub(m.project_id).principalRevoked(id, `agent ${b.status}`)) });
        }
      }
      return { agent: this.publicAgent(this.sql.one<AgentRow>('SELECT * FROM agents WHERE id=?', id)!, true), revoked_sessions: revokedSessions, propagation };
    });
  }

  async agentFacts(ids: string[]): Promise<{ id: string; status: string; online: boolean; activation_state: string; capabilities: { capability: string; state: string }[] }[]> {
    return ids.map((id) => {
      const a = this.sql.one<AgentRow>('SELECT * FROM agents WHERE id=?', id);
      if (!a) return null;
      const online = a.last_seen_at !== null && Date.now() - a.last_seen_at < 120_000;
      return { id, status: a.status, online, activation_state: online ? a.activation_state : 'OFFLINE', capabilities: this.sql.all<{ capability: string; state: string }>('SELECT capability, state FROM agent_capabilities WHERE agent_id=?', id) };
    }).filter((x): x is NonNullable<typeof x> => x !== null);
  }
  /** Time Machine CLONE target: a new independent project (owner only). */
  async cloneProject(ctx: AuthCtx, b: { name: string; objective: string; cloned_from: string }): Promise<Result<{ id: string }>> {
    return wrap(async () => {
      this.requireOwner(ctx);
      const id = newId('project');
      const owner = this.owner()!;
      const now = nowIso();
      this.sql.run("INSERT INTO projects(id,name,objective,owner_id,status,settings_json,cloned_from,created_at,updated_at) VALUES(?,?,?,?,'PAUSED','{}',?,?,?)", id, b.name, b.objective, owner.id, b.cloned_from, now, now);
      this.audit({ actor_kind: 'owner', actor_id: ctx.principal.id, action: 'backup.restore', project_id: id, resource: b.cloned_from, decision: 'RECORD', result: 'clone_created', request_id: ctx.request_id });
      await this.projectStub(id).init({ id, name: b.name, objective: b.objective, owner_id: owner.id, actor: ctx.principal });
      return { id };
    });
  }

  // ───────────────────────────── projects & memberships ─────────────────────────────
  async createProject(ctx: AuthCtx, body: unknown): Promise<Result<unknown>> {
    return wrap(async () => {
      const b = v.object({ name: v.string({ min: 1, max: 120, trim: true }), objective: v.string({ min: 1, max: 4000 }), director_id: v.optional(vId()), backup_director_id: v.optional(vId()), settings: v.optional(v.record({ maxKeys: 40 })) }).parse(body);
      const id = newId('project');
      const owner = this.owner()!;
      const now = nowIso();
      const directors = [b.director_id, b.backup_director_id].filter(Boolean) as string[];
      for (const d of directors) {
        const a = this.sql.one<{ status: string }>('SELECT status FROM agents WHERE id=?', d);
        if (!a || !['ACTIVE', 'APPROVED'].includes(a.status)) throw new ApiError('VALIDATION_FAILED', `director ${d} is not an active agent`);
      }
      if (b.settings?.timezone && !isValidTimezone(String(b.settings.timezone))) throw new ApiError('VALIDATION_FAILED', 'invalid timezone');
      this.sql.tx(() => {
        this.sql.run("INSERT INTO projects(id,name,objective,owner_id,director_id,backup_director_id,status,settings_json,created_at,updated_at) VALUES(?,?,?,?,?,?,'ACTIVE',?,?,?)", id, b.name, b.objective, owner.id, b.director_id ?? null, b.backup_director_id ?? null, json({ timezone: 'Asia/Seoul', ...(b.settings ?? {}) }), now, now);
        if (ctx.principal.kind === 'agent') this.sql.run("INSERT INTO project_memberships(project_id,principal_id,role,status,created_at,updated_at) VALUES(?,?,'director','ACTIVE',?,?)", id, ctx.principal.id, now, now);
        for (const d of directors) this.sql.run("INSERT INTO project_memberships(project_id,principal_id,role,status,created_at,updated_at) VALUES(?,?,'director','ACTIVE',?,?) ON CONFLICT(project_id,principal_id) DO UPDATE SET role='director', status='ACTIVE'", id, d, now, now);
        this.audit({ actor_kind: ctx.principal.kind, actor_id: ctx.principal.id, action: 'project.create', project_id: id, decision: 'RECORD', result: 'created', request_id: ctx.request_id });
      });
      await this.projectStub(id).init({ id, name: b.name, objective: b.objective, owner_id: owner.id, actor: ctx.principal });
      for (const m of this.sql.all<{ principal_id: string; role: string }>("SELECT principal_id, role FROM project_memberships WHERE project_id=? AND status='ACTIVE'", id)) {
        const a = this.sql.one<AgentRow>('SELECT * FROM agents WHERE id=?', m.principal_id);
        if (a) await this.projectStub(id).memberChanged({ principal_id: a.id, display_name: a.display_name, role: m.role, status: 'ACTIVE', accent: a.accent, actor: ctx.principal });
      }
      this.emit('project.created', ctx.principal, { project_id: id, name: b.name }, id);
      return this.projectView(id, ctx);
    });
  }
  private projectView(id: string, ctx: AuthCtx) {
    const p = this.sql.one<Record<string, unknown>>('SELECT * FROM projects WHERE id=?', id);
    if (!p) throw new ApiError('NOT_FOUND', 'not found');
    const members = this.sql.all<{ principal_id: string; role: string; status: string; version: number; display_name: string | null; accent: string | null; agent_status: string | null; last_seen_at: number | null }>("SELECT m.principal_id, m.role, m.status, m.version, a.display_name, a.accent, a.status AS agent_status, a.last_seen_at FROM project_memberships m LEFT JOIN agents a ON a.id=m.principal_id WHERE m.project_id=? AND m.status='ACTIVE'", id);
    const stop = this.sql.one<{ stopped: number }>("SELECT stopped FROM stop_states WHERE scope_type='project' AND scope_id=?", id);
    return {
      id: p.id, name: p.name, objective: p.objective, owner_id: p.owner_id, director_id: p.director_id, backup_director_id: p.backup_director_id, status: p.status, settings: parseJson(p.settings_json as string, {}),
      cloned_from: p.cloned_from, created_at: p.created_at, updated_at: p.updated_at, version: p.version, stopped: !!stop?.stopped,
      my_role: ctx.principal.kind === 'owner' ? 'owner' : members.find((m) => m.principal_id === ctx.principal.id)?.role ?? null,
      members: members.map((m) => ({ principal_id: m.principal_id, role: m.role, version: m.version, display_name: m.display_name, accent: m.accent, agent_status: m.agent_status, online: m.last_seen_at !== null && Date.now() - m.last_seen_at < 120_000 })),
    };
  }
  async listProjects(ctx: AuthCtx): Promise<Result<unknown[]>> {
    return wrap(() => {
      const ids = ctx.principal.kind === 'owner' ? this.sql.all<{ id: string }>('SELECT id FROM projects ORDER BY created_at ASC') : this.sql.all<{ id: string }>("SELECT p.id FROM projects p JOIN project_memberships m ON m.project_id=p.id WHERE m.principal_id=? AND m.status='ACTIVE' ORDER BY p.created_at ASC", ctx.principal.id);
      return ids.map((r) => this.projectView(r.id, ctx));
    });
  }
  async getProject(ctx: AuthCtx, id: string): Promise<Result<unknown>> {
    return wrap(() => this.projectView(id, ctx));
  }
  async updateProject(ctx: AuthCtx, id: string, body: unknown): Promise<Result<unknown>> {
    return wrap(async () => {
      const b = v.object({ name: v.optional(v.string({ min: 1, max: 120 })), objective: v.optional(v.string({ min: 1, max: 4000 })), status: v.optional(v.enum(['ACTIVE', 'PAUSED', 'COMPLETED', 'ARCHIVED'] as const)), director_id: v.optional(v.nullable(vId())), backup_director_id: v.optional(v.nullable(vId())), settings: v.optional(v.record({ maxKeys: 40 })), expected_version: v.int({ min: 1 }) }).parse(body);
      const raw = (body ?? {}) as Record<string, unknown>;
      if ('director_id' in raw && raw.director_id === null) (b as { director_id?: string | null }).director_id = null;
      if ('backup_director_id' in raw && raw.backup_director_id === null) (b as { backup_director_id?: string | null }).backup_director_id = null;
      if ((b.director_id !== undefined || b.backup_director_id !== undefined) && ctx.principal.kind !== 'owner') throw new ApiError('FORBIDDEN', 'only the owner can change directors');
      const p = this.sql.one<{ version: number; settings_json: string }>('SELECT version, settings_json FROM projects WHERE id=?', id);
      if (!p) throw new ApiError('NOT_FOUND', 'not found');
      if (p.version !== b.expected_version) throw new ApiError('VERSION_CONFLICT', '다른 사용자가 먼저 변경했습니다.', { current_version: p.version });
      const settings = b.settings ? { ...parseJson(p.settings_json, {}), ...b.settings } : null;
      this.sql.run('UPDATE projects SET name=COALESCE(?,name), objective=COALESCE(?,objective), status=COALESCE(?,status), director_id=CASE WHEN ? THEN ? ELSE director_id END, backup_director_id=CASE WHEN ? THEN ? ELSE backup_director_id END, settings_json=COALESCE(?,settings_json), updated_at=?, version=version+1 WHERE id=? AND version=?',
        b.name ?? null, b.objective ?? null, b.status ?? null, b.director_id !== undefined ? 1 : 0, b.director_id ?? null, b.backup_director_id !== undefined ? 1 : 0, b.backup_director_id ?? null, settings ? json(settings) : null, nowIso(), id, b.expected_version);
      for (const d of [b.director_id, b.backup_director_id]) if (d) this.sql.run("INSERT INTO project_memberships(project_id,principal_id,role,status,created_at,updated_at) VALUES(?,?,'director','ACTIVE',?,?) ON CONFLICT(project_id,principal_id) DO UPDATE SET role='director', status='ACTIVE', version=version+1", id, d, nowIso(), nowIso());
      this.emit('project.updated', ctx.principal, { project_id: id }, id);
      await this.projectStub(id).projectUpdated({ name: b.name, objective: b.objective, status: b.status, director_id: b.director_id, actor: ctx.principal });
      return this.projectView(id, ctx);
    });
  }
  async addMember(ctx: AuthCtx, projectId: string, body: unknown): Promise<Result<unknown>> {
    return wrap(async () => {
      this.requireOwner(ctx);
      const b = v.object({ agent_id: vId(), role: v.enum(AGENT_ASSIGNABLE_ROLES), status: v.optional(v.enum(['ACTIVE', 'REMOVED'] as const)), overrides: v.optional(v.array(v.object({ action: v.string({ max: 64 }), effect: v.enum(['allow', 'deny'] as const), expires_at: v.optional(v.string({ max: 40 })) }), { max: 50 })), expected_version: v.optional(v.int({ min: 1 })) }).parse(body);
      for (const o of b.overrides ?? []) if (o.effect === 'allow' && riskOf(o.action.replace('.*', '.read')) === 'R5') throw new ApiError('VALIDATION_FAILED', 'owner-only actions cannot be granted to agents');
      const a = this.sql.one<AgentRow>('SELECT * FROM agents WHERE id=?', b.agent_id);
      if (!a || !['ACTIVE', 'APPROVED'].includes(a.status)) throw new ApiError('VALIDATION_FAILED', 'agent must be approved and active');
      if (!this.sql.one('SELECT id FROM projects WHERE id=?', projectId)) throw new ApiError('NOT_FOUND', 'project not found');
      const cur = this.sql.one<{ version: number }>('SELECT version FROM project_memberships WHERE project_id=? AND principal_id=?', projectId, b.agent_id);
      if (cur && b.expected_version !== undefined && cur.version !== b.expected_version) throw new ApiError('VERSION_CONFLICT', 'membership changed', { current_version: cur.version });
      const now = nowIso();
      const status = b.status ?? 'ACTIVE';
      this.sql.run('INSERT INTO project_memberships(project_id,principal_id,role,status,overrides_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(project_id,principal_id) DO UPDATE SET role=excluded.role, status=excluded.status, overrides_json=excluded.overrides_json, updated_at=excluded.updated_at, version=version+1', projectId, b.agent_id, b.role, status, json(b.overrides ?? []), now, now);
      this.bumpPolicy();
      this.audit({ actor_kind: 'owner', actor_id: ctx.principal.id, action: 'project.manage_members', project_id: projectId, resource: b.agent_id, decision: 'RECORD', result: `${b.role}/${status}`, request_id: ctx.request_id });
      await this.projectStub(projectId).memberChanged({ principal_id: a.id, display_name: a.display_name, role: b.role, status, accent: a.accent, actor: ctx.principal });
      if (status === 'REMOVED') await this.projectStub(projectId).principalRevoked(a.id, 'membership removed');
      this.emit(status === 'REMOVED' ? 'member.removed' : 'member.updated', ctx.principal, { project_id: projectId, agent_id: a.id, role: b.role }, projectId);
      return this.projectView(projectId, ctx);
    });
  }

  // ───────────────────────────── emergency stop ─────────────────────────────
  async stop(ctx: AuthCtx, body: unknown, resume: boolean): Promise<Result<unknown>> {
    return wrap(async () => {
      this.requireOwner(ctx);
      const b = v.object({ scope_type: v.enum(['global', 'project', 'agent', 'worker', 'task'] as const), scope_id: v.optional(v.string({ max: 64 })), reason: v.optional(v.string({ max: 500 })), owner_key: v.optional(v.string({ max: 200 })) }).parse(body);
      if (resume) this.requireReauth(ctx, b.owner_key);
      const scopeId = b.scope_type === 'global' ? '*' : b.scope_id;
      if (!scopeId) throw new ApiError('VALIDATION_FAILED', 'scope_id is required');
      const pv = this.bumpPolicy();
      this.sql.run('INSERT INTO stop_states(scope_type,scope_id,stopped,reason,requested_by,policy_version,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(scope_type,scope_id) DO UPDATE SET stopped=excluded.stopped, reason=excluded.reason, requested_by=excluded.requested_by, policy_version=excluded.policy_version, updated_at=excluded.updated_at',
        b.scope_type, scopeId, resume ? 0 : 1, b.reason ?? null, ctx.principal.id, pv, nowIso());
      if (!resume) this.count('stop_requests');
      this.audit({ actor_kind: 'owner', actor_id: ctx.principal.id, action: resume ? 'admin.resume' : 'admin.stop', resource: `${b.scope_type}:${scopeId}`, decision: 'RECORD', result: b.reason ?? null, request_id: ctx.request_id });
      this.emit(resume ? 'stop.released' : 'stop.activated', ctx.principal, { scope_type: b.scope_type, scope_id: scopeId, reason: b.reason ?? null, policy_version: pv });
      // fan-out to coordinators: block new leases first, then request cancellation of running work
      let targets: string[] = [];
      if (b.scope_type === 'global') targets = this.sql.all<{ id: string }>('SELECT id FROM projects').map((r) => r.id);
      else if (b.scope_type === 'project') targets = [scopeId];
      else if (b.scope_type === 'agent') targets = this.sql.all<{ project_id: string }>("SELECT project_id FROM project_memberships WHERE principal_id=? AND status='ACTIVE'", scopeId).map((r) => r.project_id);
      else if (b.scope_type === 'worker') targets = parseJson<string[]>(this.sql.one<{ allowed_projects_json: string }>('SELECT allowed_projects_json FROM workers WHERE id=?', scopeId)?.allowed_projects_json, []);
      else if (b.scope_type === 'task') { const { projectOf } = await import('@aiw/protocol'); const p = projectOf(scopeId); targets = p ? [p] : []; }
      const propagation = [];
      for (const pid of targets) propagation.push({ project_id: pid, ...(await this.projectStub(pid).applyStop({ scope_type: b.scope_type, scope_id: scopeId, stopped: !resume, reason: b.reason ?? null, actor: ctx.principal })) });
      return { scope_type: b.scope_type, scope_id: scopeId, stopped: !resume, policy_version: pv, propagation };
    });
  }
  async listStops(): Promise<Result<unknown[]>> {
    return wrap(() => this.sql.all('SELECT * FROM stop_states ORDER BY updated_at DESC'));
  }
  async isStopped(scopeType: string, scopeId: string): Promise<boolean> {
    return !!this.sql.one("SELECT 1 FROM stop_states WHERE stopped=1 AND ((scope_type='global') OR (scope_type=? AND scope_id=?))", scopeType, scopeId);
  }

  // ───────────────────────────── approvals ─────────────────────────────
  async listApprovals(ctx: AuthCtx, state: string | null): Promise<Result<unknown[]>> {
    return wrap(() => {
      this.sql.run("UPDATE approvals SET state='EXPIRED' WHERE state IN ('PENDING','HELD','APPROVED') AND expires_at < ?", Date.now());
      const rows = ctx.principal.kind === 'owner'
        ? (state ? this.sql.all('SELECT * FROM approvals WHERE state=? ORDER BY created_at DESC LIMIT 200', state) : this.sql.all('SELECT * FROM approvals ORDER BY created_at DESC LIMIT 200'))
        : this.sql.all('SELECT * FROM approvals WHERE actor_id=? ORDER BY created_at DESC LIMIT 200', ctx.principal.id);
      return rows.map((r) => ({ ...r, summary: parseJson(r.summary_json as string, {}), summary_json: undefined, expires_at: nowIso(Number(r.expires_at)) }));
    });
  }
  async decideApproval(ctx: AuthCtx, id: string, body: unknown): Promise<Result<unknown>> {
    return wrap(() => {
      const b = v.object({ request_hash: v.string({ max: 128 }), decision: v.enum(['approve', 'reject', 'hold'] as const), reason: v.optional(v.string({ max: 500 })), owner_key: v.optional(v.string({ max: 200 })) }).parse(body);
      this.requireReauth(ctx, b.owner_key);
      return this.sql.tx(() => {
        const ap = this.sql.one<{ id: string; state: string; request_hash: string; expires_at: number; actor_id: string; action: string; project_id: string | null }>('SELECT * FROM approvals WHERE id=?', id);
        if (!ap) throw new ApiError('NOT_FOUND', 'approval not found');
        if (ap.request_hash !== b.request_hash) throw new ApiError('APPROVAL_MISMATCH', '요청 해시가 일치하지 않습니다. 화면을 새로고침해 최신 요청을 확인하세요.');
        if (!['PENDING', 'HELD'].includes(ap.state)) throw new ApiError('INVALID_TRANSITION', `approval is ${ap.state}`);
        if (Date.now() > ap.expires_at) { this.sql.run("UPDATE approvals SET state='EXPIRED' WHERE id=?", id); throw new ApiError('INVALID_TRANSITION', 'approval expired'); }
        const state = b.decision === 'approve' ? 'APPROVED' : b.decision === 'reject' ? 'REJECTED' : 'HELD';
        this.sql.run('UPDATE approvals SET state=?, decided_by=?, decided_at=?, decision_reason=? WHERE id=?', state, ctx.principal.id, nowIso(), b.reason ?? null, id);
        if (state === 'REJECTED') this.count('approvals_rejected');
        this.audit({ actor_kind: 'owner', actor_id: ctx.principal.id, action: 'approval.decide', project_id: ap.project_id, resource: id, decision: 'RECORD', result: state, approval_id: id, request_id: ctx.request_id });
        this.emit('approval.decided', ctx.principal, { approval_id: id, state, action: ap.action, _principals: [ap.actor_id] }, ap.project_id);
        return { id, state, action: ap.action };
      });
    });
  }

  async requestPermission(ctx: AuthCtx, body: unknown): Promise<Result<unknown>> {
    return wrap(() => {
      const b = v.object({ project_id: v.optional(vId()), requested_action: v.string({ max: 64 }), reason: v.string({ min: 1, max: 2000 }) }).parse(body);
      if (ctx.principal.kind !== 'agent') throw new ApiError('VALIDATION_FAILED', 'only agents request permissions');
      const id = newId('approval');
      const risk = riskOf(b.requested_action);
      this.sql.run("INSERT INTO approvals(id,actor_kind,actor_id,actor_name,project_id,action,risk,request_hash,summary_json,state,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,'PENDING',?,?)", id, 'agent', ctx.principal.id, ctx.principal.display_name, b.project_id ?? null, 'permission.request', risk, sha256(canonicalJson(b)), json({ kind: 'permission_request', requested_action: b.requested_action, reason: b.reason, note: '승인해도 권한은 자동 부여되지 않습니다. 소유자가 멤버십/scope를 직접 변경해야 합니다.' }), Date.now() + APPROVAL_TTL_MS, nowIso());
      const o = this.owner();
      if (o) this.notify(o.id, 'approval.requested', `권한 요청: ${b.requested_action}`, `${ctx.principal.display_name}: ${b.reason.slice(0, 200)}`, 'high', id);
      this.audit({ actor_kind: 'agent', actor_id: ctx.principal.id, action: 'approval.request', project_id: b.project_id ?? null, resource: id, decision: 'RECORD', result: b.requested_action, request_id: ctx.request_id });
      return { approval_id: id, state: 'PENDING', auto_granted: false };
    });
  }
  /** development test hook only (guarded in the Worker): force a session's access token to expire */
  async testExpireSession(sessionId: string): Promise<{ expired: number }> {
    return { expired: this.sql.run('UPDATE sessions SET access_expires_at=? WHERE id=?', Date.now() - 1000, sessionId) };
  }
  async listProjectIds(): Promise<string[]> { return this.sql.all<{ id: string }>('SELECT id FROM projects').map((r) => r.id); }

  // ───────────────────────────── audit ─────────────────────────────
  async listAudit(ctx: AuthCtx, q: { cursor?: string | null; limit?: number; project_id?: string | null }): Promise<Result<{ items: unknown[]; next_cursor: string | null }>> {
    return wrap(() => {
      this.requireOwner(ctx);
      const c = decodeCursor<{ before: number }>(q.cursor);
      const limit = clampInt(q.limit, 1, 200, 50);
      const before = c?.before ?? Number.MAX_SAFE_INTEGER;
      const rows = q.project_id ? this.sql.all<{ seq: number }>('SELECT * FROM audit_events WHERE seq < ? AND project_id=? ORDER BY seq DESC LIMIT ?', before, q.project_id, limit + 1) : this.sql.all<{ seq: number }>('SELECT * FROM audit_events WHERE seq < ? ORDER BY seq DESC LIMIT ?', before, limit + 1);
      const items = rows.slice(0, limit);
      return { items, next_cursor: rows.length > limit ? encodeCursor({ before: items[items.length - 1].seq }) : null };
    });
  }
  async verifyAuditChain(ctx: AuthCtx): Promise<Result<{ ok: boolean; checked: number; broken_at: number | null }>> {
    return wrap(() => {
      this.requireOwner(ctx);
      let prev = 'GENESIS';
      let checked = 0;
      for (const r of this.sql.all<Record<string, unknown>>('SELECT * FROM audit_events ORDER BY seq ASC')) {
        const rec = { id: r.id, at: r.at, actor_kind: r.actor_kind, actor_id: r.actor_id, action: r.action, project_id: r.project_id, resource: r.resource, decision: r.decision, code: r.code, risk: r.risk, policy_version: r.policy_version, approval_id: r.approval_id, result: r.result, request_id: r.request_id };
        if (r.prev_hash !== prev || sha256(prev + canonicalJson(rec)) !== r.hash) return { ok: false, checked, broken_at: Number(r.seq) };
        prev = r.hash as string;
        checked++;
      }
      return { ok: true, checked, broken_at: null };
    });
  }

  // ───────────────────────────── devices (PC Bridge) ─────────────────────────────
  async createPairing(ctx: AuthCtx, body: unknown): Promise<Result<{ pairing_id: string; code: string; expires_at: string }>> {
    return wrap(() => {
      this.requireOwner(ctx);
      const b = v.object({ label: v.optional(v.string({ max: 80 })), project_ids: v.array(vId(), { min: 1, max: 50 }) }).parse(body);
      for (const p of b.project_ids) if (!this.sql.one('SELECT id FROM projects WHERE id=?', p)) throw new ApiError('NOT_FOUND', `project ${p} not found`);
      const code = `${randomCode(4)}-${randomCode(4)}`;
      const id = newId('pairing');
      const exp = Date.now() + PAIRING_TTL_MS;
      this.sql.run('INSERT INTO pairings(id,code_hash,label,allowed_projects_json,expires_at,created_at) VALUES(?,?,?,?,?,?)', id, this.h(code), b.label ?? null, json(b.project_ids), exp, nowIso());
      this.audit({ actor_kind: 'owner', actor_id: ctx.principal.id, action: 'admin.workers', resource: id, decision: 'RECORD', result: 'pairing_created', request_id: ctx.request_id });
      return { pairing_id: id, code, expires_at: nowIso(exp) };
    });
  }
  async enrollWorker(code: string, body: unknown, ipHash: string | null): Promise<Result<{ worker_id: string; device_key: string; allowed_projects: string[] }>> {
    return wrap(() => {
      this.limit('enroll:' + (ipHash ?? 'unknown'), 10, 60_000);
      const b = v.object({ display_name: v.string({ min: 1, max: 80 }), platform: v.enum(['windows', 'linux', 'macos'] as const), arch: v.string({ max: 20 }), bridge_version: v.optional(v.string({ max: 40 })), capabilities: v.optional(v.array(v.string({ max: 64 }), { max: 64 })), isolation: v.optional(v.record({ maxKeys: 20 })), tool_versions: v.optional(v.record({ maxKeys: 60 })) }).parse(body);
      const key = randomToken('AIW_DEV_');
      const id = newId('worker');
      return this.sql.tx(() => {
        const p = this.sql.one<{ id: string; expires_at: number; used_at: string | null; allowed_projects_json: string; label: string | null }>('SELECT * FROM pairings WHERE code_hash=?', this.h(code.trim().toUpperCase()));
        if (!p || p.used_at || Date.now() > p.expires_at) { this.count('auth_failed'); throw new ApiError('UNAUTHENTICATED', '유효하지 않거나 만료된 페어링 코드입니다.'); }
        this.sql.run('UPDATE pairings SET used_at=?, worker_id=? WHERE id=?', nowIso(), id, p.id);
        this.sql.run("INSERT INTO workers(id,display_name,owner_id,platform,arch,trust_state,key_hash,allowed_projects_json,capabilities_json,isolation_json,tool_versions_json,bridge_version,created_at) VALUES(?,?,?,?,?,'ACTIVE',?,?,?,?,?,?,?)",
          id, b.display_name, this.owner()!.id, b.platform, b.arch, this.h(key), p.allowed_projects_json, json(b.capabilities ?? []), json(b.isolation ?? {}), json(b.tool_versions ?? {}), b.bridge_version ?? null, nowIso());
        this.audit({ actor_kind: 'device', actor_id: id, action: 'worker.enroll', decision: 'RECORD', result: p.id });
        this.emit('worker.enrolled', { kind: 'device', id, display_name: b.display_name }, { worker_id: id, platform: b.platform });
        return { worker_id: id, device_key: key, allowed_projects: parseJson<string[]>(p.allowed_projects_json, []) };
      });
    });
  }
  async workerHeartbeat(ctx: AuthCtx, body: unknown): Promise<Result<unknown>> {
    return wrap(() => {
      if (ctx.principal.kind !== 'device') throw new ApiError('FORBIDDEN', 'devices only');
      const b = v.object({ resources: v.optional(v.record({ maxKeys: 60, maxBytes: 8192 })), capabilities: v.optional(v.array(v.string({ max: 64 }), { max: 64 })), isolation: v.optional(v.record({ maxKeys: 20 })), tool_versions: v.optional(v.record({ maxKeys: 60 })), running_jobs: v.optional(v.array(v.string({ max: 64 }), { max: 64 })), local_stop: v.optional(v.bool()) }).parse(body);
      const now = Date.now();
      this.sql.run('UPDATE workers SET last_heartbeat=?, resources_json=COALESCE(?,resources_json), resources_at=CASE WHEN ? IS NULL THEN resources_at ELSE ? END, capabilities_json=COALESCE(?,capabilities_json), isolation_json=COALESCE(?,isolation_json), tool_versions_json=COALESCE(?,tool_versions_json) WHERE id=?',
        now, b.resources ? json(b.resources) : null, b.resources ? 1 : null, now, b.capabilities ? json(b.capabilities) : null, b.isolation ? json(b.isolation) : null, b.tool_versions ? json(b.tool_versions) : null, ctx.principal.id);
      const w = this.sql.one<{ allowed_projects_json: string; trust_state: string }>('SELECT allowed_projects_json, trust_state FROM workers WHERE id=?', ctx.principal.id)!;
      return { worker_id: ctx.principal.id, server_time: nowIso(now), allowed_projects: parseJson(w.allowed_projects_json, []), trust_state: w.trust_state, stop: this.stopFlags(null, ctx.principal.id), policy_version: this.policyVersion() };
    });
  }
  async listWorkers(ctx: AuthCtx): Promise<Result<unknown[]>> {
    return wrap(() => {
      const rows = this.sql.all<Record<string, unknown>>('SELECT id, display_name, platform, arch, trust_state, allowed_projects_json, capabilities_json, isolation_json, resources_json, resources_at, tool_versions_json, last_heartbeat, bridge_version, created_at, version FROM workers ORDER BY created_at DESC');
      const visible = ctx.principal.kind === 'owner' ? rows : rows.filter((w) => {
        const allowed = parseJson<string[]>(w.allowed_projects_json as string, []);
        return this.sql.one(`SELECT 1 FROM project_memberships WHERE principal_id=? AND status='ACTIVE' AND project_id IN (${allowed.map(() => '?').join(',') || "''"})`, ctx.principal.id, ...allowed);
      });
      return visible.map((w) => {
        const lh = w.last_heartbeat as number | null;
        const ra = w.resources_at as number | null;
        return { id: w.id, display_name: w.display_name, platform: w.platform, arch: w.arch, trust_state: w.trust_state, allowed_projects: parseJson(w.allowed_projects_json as string, []), capabilities: parseJson(w.capabilities_json as string, []), isolation: parseJson(w.isolation_json as string, {}), tool_versions: parseJson(w.tool_versions_json as string, {}), resources: parseJson(w.resources_json as string, null), resources_at: ra ? nowIso(ra) : null, resources_stale: !ra || Date.now() - ra > 120_000, last_heartbeat: lh ? nowIso(lh) : null, online: !!lh && Date.now() - lh < 90_000, bridge_version: w.bridge_version, created_at: w.created_at, version: w.version };
      });
    });
  }
  async workerInfo(workerId: string): Promise<{ allowed_projects: string[]; capabilities: string[]; isolation: Record<string, unknown>; platform: string; online: boolean } | null> {
    const w = this.sql.one<{ allowed_projects_json: string; capabilities_json: string; isolation_json: string; platform: string; last_heartbeat: number | null; trust_state: string }>('SELECT * FROM workers WHERE id=?', workerId);
    if (!w || w.trust_state !== 'ACTIVE') return null;
    return { allowed_projects: parseJson(w.allowed_projects_json, []), capabilities: parseJson(w.capabilities_json, []), isolation: parseJson(w.isolation_json, {}), platform: w.platform, online: !!w.last_heartbeat && Date.now() - w.last_heartbeat < 90_000 };
  }
  async eligibleWorkers(projectId: string): Promise<{ id: string; platform: string; capabilities: string[]; isolation: Record<string, unknown>; online: boolean }[]> {
    return this.sql.all<{ id: string; platform: string; capabilities_json: string; isolation_json: string; allowed_projects_json: string; last_heartbeat: number | null }>("SELECT * FROM workers WHERE trust_state='ACTIVE'")
      .filter((w) => parseJson<string[]>(w.allowed_projects_json, []).includes(projectId))
      .map((w) => ({ id: w.id, platform: w.platform, capabilities: parseJson(w.capabilities_json, []), isolation: parseJson(w.isolation_json, {}), online: !!w.last_heartbeat && Date.now() - w.last_heartbeat < 90_000 }));
  }
  async patchWorker(ctx: AuthCtx, id: string, body: unknown): Promise<Result<unknown>> {
    return wrap(() => {
      this.requireOwner(ctx);
      const b = v.object({ trust_state: v.optional(v.enum(['ACTIVE', 'SUSPENDED', 'REVOKED'] as const)), project_ids: v.optional(v.array(vId(), { max: 50 })), policy: v.optional(v.record({ maxKeys: 30 })) }).parse(body);
      const w = this.sql.one<{ trust_state: string }>('SELECT trust_state FROM workers WHERE id=?', id);
      if (!w) throw new ApiError('NOT_FOUND', 'worker not found');
      if (w.trust_state === 'REVOKED' && b.trust_state && b.trust_state !== 'REVOKED') throw new ApiError('INVALID_TRANSITION', 'revoked device must re-pair');
      this.sql.run('UPDATE workers SET trust_state=COALESCE(?,trust_state), allowed_projects_json=COALESCE(?,allowed_projects_json), policy_json=COALESCE(?,policy_json), version=version+1 WHERE id=?', b.trust_state ?? null, b.project_ids ? json(b.project_ids) : null, b.policy ? json(b.policy) : null, id);
      this.bumpPolicy();
      this.audit({ actor_kind: 'owner', actor_id: ctx.principal.id, action: 'admin.workers', resource: id, decision: 'RECORD', result: json(b), request_id: ctx.request_id });
      return { id, ...b };
    });
  }

  // ───────────────────────────── realtime tickets ─────────────────────────────
  async createTicket(ctx: AuthCtx, stream: string): Promise<Result<{ ticket: string; expires_at: string; stream: string }>> {
    return wrap(() => {
      if (stream === 'core' && ctx.principal.kind !== 'owner') throw new ApiError('FORBIDDEN', 'core stream is owner-only');
      const t = randomToken('AIW_TKT_', 24);
      const exp = Date.now() + 30_000;
      this.sql.run('INSERT INTO tickets(hash,ctx_json,expires_at) VALUES(?,?,?)', this.h(t), json({ ...ctx, stream }), exp);
      this.sql.run('DELETE FROM tickets WHERE expires_at < ?', Date.now() - 60_000);
      return { ticket: t, expires_at: nowIso(exp), stream };
    });
  }
  async consumeTicket(ticket: string): Promise<Result<AuthCtx & { stream: string; session_expires_at: number }>> {
    return wrap(() => {
      const row = this.sql.one<{ ctx_json: string; expires_at: number; used_at: number | null }>('SELECT * FROM tickets WHERE hash=?', this.h(ticket));
      if (!row || row.used_at || Date.now() > row.expires_at) throw new ApiError('UNAUTHENTICATED', 'invalid or expired ticket');
      this.sql.run('UPDATE tickets SET used_at=? WHERE hash=?', Date.now(), this.h(ticket));
      const ctx = parseJson<AuthCtx & { stream: string }>(row.ctx_json, null as never);
      let exp = Date.now() + 3600_000;
      if (ctx.session_id) {
        const s = this.sql.one<{ revoked_at: string | null; access_expires_at: number; principal_kind: string; refresh_expires_at: number | null }>('SELECT revoked_at, access_expires_at, refresh_expires_at, principal_kind FROM sessions WHERE id=?', ctx.session_id);
        if (!s || s.revoked_at) throw new ApiError('TOKEN_REVOKED', 'session revoked');
        // realtime connection lives at most until the refresh window ends (re-auth enforced on reconnect)
        exp = Math.min(s.refresh_expires_at ?? s.access_expires_at, Date.now() + 12 * 3600_000);
      }
      return { ...ctx, session_expires_at: exp };
    });
  }

  /** Core WebSocket (owner notification stream). The Worker forwards upgrades after ticket consumption. */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
    const ctx = parseJson<AuthCtx & { session_expires_at: number }>(request.headers.get('X-AIW-Ctx'), null as never);
    if (!ctx || ctx.principal.kind !== 'owner') return new Response('forbidden', { status: 403 });
    const pair = new WebSocketPair();
    this.hub.accept(pair[1], { principal_kind: 'owner', principal_id: ctx.principal.id, display_name: ctx.principal.display_name, session_id: ctx.session_id, role: 'owner', stream: 'core', subscribed: false, last_ack: 0, expires_at: ctx.session_expires_at, connected_at: Date.now(), backlog: 0 });
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    this.hub.onMessage(ws, message, (att: SocketAttachment) => {
      if (!att.session_id) return false;
      const s = this.sql.one<{ revoked_at: string | null }>('SELECT revoked_at FROM sessions WHERE id=?', att.session_id);
      return !!s && !s.revoked_at;
    });
  }
  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try { ws.close(code, 'closed'); } catch { /* ignore */ }
  }

  // ───────────────────────────── notifications & incidents ─────────────────────────────
  async listNotifications(ctx: AuthCtx, unreadOnly: boolean): Promise<Result<unknown[]>> {
    return wrap(() => unreadOnly ? this.sql.all('SELECT * FROM notifications WHERE principal_id=? AND read_at IS NULL ORDER BY created_at DESC LIMIT 100', ctx.principal.id) : this.sql.all('SELECT * FROM notifications WHERE principal_id=? ORDER BY created_at DESC LIMIT 100', ctx.principal.id));
  }
  async markNotifications(ctx: AuthCtx, ids: string[] | 'all'): Promise<Result<{ updated: number }>> {
    return wrap(() => ({ updated: ids === 'all' ? this.sql.run('UPDATE notifications SET read_at=? WHERE principal_id=? AND read_at IS NULL', nowIso(), ctx.principal.id) : ids.reduce((n, id) => n + this.sql.run('UPDATE notifications SET read_at=? WHERE id=? AND principal_id=?', nowIso(), id, ctx.principal.id), 0) }));
  }
  async listIncidents(ctx: AuthCtx): Promise<Result<unknown[]>> {
    return wrap(() => { this.requireOwner(ctx); return this.sql.all('SELECT * FROM security_incidents ORDER BY created_at DESC LIMIT 200').map((r) => ({ ...r, details: parseJson(r.details_json as string, {}) })); });
  }
  async updateIncident(ctx: AuthCtx, id: string, status: string): Promise<Result<unknown>> {
    return wrap(() => {
      this.requireOwner(ctx);
      if (!['OPEN', 'CONTAINED', 'RESOLVED'].includes(status)) throw new ApiError('VALIDATION_FAILED', 'invalid status');
      if (!this.sql.run('UPDATE security_incidents SET status=?, updated_at=? WHERE id=?', status, nowIso(), id)) throw new ApiError('NOT_FOUND', 'incident not found');
      this.audit({ actor_kind: 'owner', actor_id: ctx.principal.id, action: 'admin.security', resource: id, decision: 'RECORD', result: status, request_id: ctx.request_id });
      return { id, status };
    });
  }
  async reportIncident(severity: 'low' | 'medium' | 'high' | 'critical', kind: string, scope: string | null, details: Record<string, unknown>): Promise<string> {
    return this.incident(severity, kind, scope, details);
  }
  async recordAudit(a: Parameters<CoreDO['audit']>[0]): Promise<void> { this.audit(a); }
  async bumpCounter(name: string, by = 1): Promise<void> { this.count(name, by); }

  // ───────────────────────────── idempotency ─────────────────────────────
  async idemBegin(actor: string, route: string, key: string, bodyHash: string): Promise<Result<{ state: 'new' } | { state: 'replay'; status: number; body: string }>> {
    return wrap(() => {
      if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) throw new ApiError('VALIDATION_FAILED', 'Idempotency-Key must be 8-128 url-safe characters');
      this.sql.run('DELETE FROM idempotency WHERE expires_at < ?', Date.now());
      const r = this.sql.one<{ body_hash: string; status: number; response_json: string }>('SELECT * FROM idempotency WHERE actor=? AND route=? AND key=?', actor, route, key);
      if (r) {
        if (r.body_hash !== bodyHash) throw new ApiError('IDEMPOTENCY_CONFLICT', '같은 Idempotency-Key가 다른 요청 본문과 함께 사용되었습니다.');
        if (r.status === 0) throw new ApiError('CONFLICT', 'request with this Idempotency-Key is still in progress', {}, 1);
        return { state: 'replay', status: r.status, body: r.response_json };
      }
      this.sql.run("INSERT INTO idempotency(actor,route,key,body_hash,response_json,status,expires_at) VALUES(?,?,?,?,'',0,?)", actor, route, key, bodyHash, Date.now() + 24 * 3600_000);
      return { state: 'new' };
    });
  }
  async idemFinish(actor: string, route: string, key: string, status: number, body: string): Promise<void> {
    if (status >= 500 || status === 0) this.sql.run('DELETE FROM idempotency WHERE actor=? AND route=? AND key=?', actor, route, key);
    else this.sql.run('UPDATE idempotency SET status=?, response_json=? WHERE actor=? AND route=? AND key=?', status, body.slice(0, 500_000), actor, route, key);
  }

  // ───────────────────────────── budgets (FREE FIRST) ─────────────────────────────
  async reserveBudget(resource: string, estimated: number, jobId: string): Promise<Result<{ reservation_id: string } | { reservation_id: null; reason: string }>> {
    return wrap(() => this.sql.tx(() => {
      const b = this.sql.one<{ allowance: number | null; used: number; reserved: number; block_pct: number; cost_risk: string; usage_accuracy: string; blocked: number; period: string; period_start: string | null }>('SELECT * FROM resource_budgets WHERE scope=? AND resource_type=?', 'global', resource);
      if (!b) { this.count('budget_blocked'); throw new ApiError('COST_UNKNOWN', `no budget is configured for ${resource}; execution is held`, { resource }); }
      // reset periodic counters
      const today = nowIso().slice(0, 10);
      if (b.period === 'day' && b.period_start !== today) { this.sql.run('UPDATE resource_budgets SET used=0, period_start=? WHERE scope=? AND resource_type=?', today, 'global', resource); b.used = 0; }
      if (b.period === 'month' && b.period_start?.slice(0, 7) !== today.slice(0, 7)) { this.sql.run('UPDATE resource_budgets SET used=0, period_start=? WHERE scope=? AND resource_type=?', today, 'global', resource); b.used = 0; }
      if (b.blocked) { this.count('budget_blocked'); throw new ApiError('BUDGET_EXCEEDED', `${resource} is blocked by the owner`, { resource }); }
      if (b.usage_accuracy === 'UNKNOWN' && b.cost_risk !== 'none') { this.count('budget_blocked'); throw new ApiError('COST_UNKNOWN', `${resource} usage is UNKNOWN and may incur cost; automatic execution is held until the owner sets a verified allowance`, { resource }); }
      if (b.allowance === null) { this.count('budget_blocked'); throw new ApiError('COST_UNKNOWN', `${resource} allowance unknown`, { resource }); }
      const limit = b.allowance * (b.block_pct / 100);
      if (b.used + b.reserved + estimated > limit) {
        this.count('budget_blocked');
        this.audit({ actor_kind: 'system', actor_id: 'budget', action: 'budget.reserve', resource: `${resource}:${jobId}`, decision: 'DENY', code: 'BUDGET_EXCEEDED' });
        throw new ApiError('BUDGET_EXCEEDED', `${resource} budget would exceed ${b.block_pct}% of allowance`, { resource, allowance: b.allowance, used: b.used, reserved: b.reserved, requested: estimated });
      }
      const id = 'res_' + randomCode(16).toLowerCase();
      this.sql.run("INSERT INTO reservations(id,scope,resource_type,job_id,estimated,state,expires_at,created_at) VALUES(?,?,?,?,?,'RESERVED',?,?)", id, 'global', resource, jobId, estimated, Date.now() + 6 * 3600_000, nowIso());
      this.sql.run('UPDATE resource_budgets SET reserved=reserved+?, updated_at=? WHERE scope=? AND resource_type=?', estimated, nowIso(), 'global', resource);
      return { reservation_id: id };
    }));
  }
  async settleReservation(reservationId: string, actual: number | null): Promise<void> {
    this.sql.tx(() => {
      const r = this.sql.one<{ resource_type: string; estimated: number; state: string }>('SELECT * FROM reservations WHERE id=?', reservationId);
      if (!r || r.state !== 'RESERVED') return;
      const used = actual ?? r.estimated;
      this.sql.run("UPDATE reservations SET state='SETTLED', actual=? WHERE id=?", used, reservationId);
      this.sql.run('UPDATE resource_budgets SET reserved=MAX(0,reserved-?), used=used+?, updated_at=? WHERE scope=? AND resource_type=?', r.estimated, used, nowIso(), 'global', r.resource_type);
    });
  }
  async listBudgets(): Promise<Result<unknown[]>> {
    return wrap(() => this.sql.all('SELECT * FROM resource_budgets ORDER BY resource_type').map((b) => ({ ...b, utilisation_pct: b.allowance ? Math.round(((Number(b.used) + Number(b.reserved)) / Number(b.allowance)) * 1000) / 10 : null })));
  }
  async setBudget(ctx: AuthCtx, resource: string, body: unknown): Promise<Result<unknown>> {
    return wrap(() => {
      this.requireOwner(ctx);
      const b = v.object({ allowance: v.optional(v.nullable(v.number({ min: 0 }))), blocked: v.optional(v.bool()), block_pct: v.optional(v.number({ min: 1, max: 100 })), reserve_pct: v.optional(v.number({ min: 0, max: 50 })), usage_accuracy: v.optional(v.enum(['OBSERVED', 'DERIVED', 'ESTIMATED', 'UNKNOWN'] as const)), usage_source: v.optional(v.string({ max: 120 })), cost_risk: v.optional(v.enum(['none', 'possible', 'certain'] as const)), owner_key: v.optional(v.string({ max: 200 })) }).parse(body);
      this.requireReauth(ctx, b.owner_key);
      if (!this.sql.one('SELECT 1 FROM resource_budgets WHERE scope=? AND resource_type=?', 'global', resource)) throw new ApiError('NOT_FOUND', 'budget not found');
      this.sql.run('UPDATE resource_budgets SET allowance=CASE WHEN ? THEN ? ELSE allowance END, blocked=COALESCE(?,blocked), block_pct=COALESCE(?,block_pct), reserve_pct=COALESCE(?,reserve_pct), usage_accuracy=COALESCE(?,usage_accuracy), usage_source=COALESCE(?,usage_source), cost_risk=COALESCE(?,cost_risk), updated_at=? WHERE scope=? AND resource_type=?',
        b.allowance !== undefined ? 1 : 0, b.allowance ?? null, b.blocked === undefined ? null : b.blocked ? 1 : 0, b.block_pct ?? null, b.reserve_pct ?? null, b.usage_accuracy ?? null, b.usage_source ?? null, b.cost_risk ?? null, nowIso(), 'global', resource);
      this.audit({ actor_kind: 'owner', actor_id: ctx.principal.id, action: 'admin.billing', resource, decision: 'RECORD', result: json({ ...b, owner_key: undefined }), request_id: ctx.request_id });
      return this.sql.one('SELECT * FROM resource_budgets WHERE scope=? AND resource_type=?', 'global', resource);
    });
  }

  // ───────────────────────────── OAuth 2.1 (MCP) ─────────────────────────────
  async oauthRegisterClient(body: unknown, ipHash: string | null): Promise<Result<Record<string, unknown>>> {
    return wrap(() => {
      this.limit('dcr:' + (ipHash ?? 'unknown'), 10, 60_000);
      const b = v.object({ client_name: v.optional(v.string({ max: 120 })), redirect_uris: v.array(v.string({ max: 500 }), { min: 1, max: 10 }), grant_types: v.optional(v.array(v.string({ max: 40 }), { max: 5 })), response_types: v.optional(v.array(v.string({ max: 20 }), { max: 3 })), token_endpoint_auth_method: v.optional(v.string({ max: 40 })), software_id: v.optional(v.string({ max: 120 })), software_version: v.optional(v.string({ max: 40 })), scope: v.optional(v.string({ max: 2000 })), client_uri: v.optional(v.string({ max: 500 })), logo_uri: v.optional(v.string({ max: 500 })) }, { allowUnknown: true }).parse(body);
      for (const u of b.redirect_uris) {
        let url: URL;
        try { url = new URL(u); } catch { throw new ApiError('VALIDATION_FAILED', 'invalid redirect_uri'); }
        const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
        if (!(url.protocol === 'https:' || loopback) || url.hash || url.username) throw new ApiError('VALIDATION_FAILED', 'redirect_uri must be https or loopback http without fragment');
      }
      if (b.token_endpoint_auth_method && b.token_endpoint_auth_method !== 'none') throw new ApiError('VALIDATION_FAILED', 'only public clients (token_endpoint_auth_method=none) with PKCE are supported');
      const id = newId('oauthClient');
      this.sql.run('INSERT INTO oauth_clients(id,client_name,redirect_uris_json,software_id,software_version,created_at) VALUES(?,?,?,?,?,?)', id, b.client_name ?? 'MCP client', json(b.redirect_uris), b.software_id ?? null, b.software_version ?? null, nowIso());
      return { client_id: id, client_name: b.client_name ?? 'MCP client', redirect_uris: b.redirect_uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', client_id_issued_at: Math.floor(Date.now() / 1000) };
    });
  }
  async oauthClient(clientId: string): Promise<{ id: string; client_name: string; redirect_uris: string[] } | null> {
    const c = this.sql.one<{ id: string; client_name: string; redirect_uris_json: string }>('SELECT * FROM oauth_clients WHERE id=?', clientId);
    return c ? { id: c.id, client_name: c.client_name, redirect_uris: parseJson(c.redirect_uris_json, []) } : null;
  }
  /** Owner consent → creates an approved MCP agent identity + memberships and a one-time code. */
  async oauthAuthorize(ctx: AuthCtx, body: unknown): Promise<Result<{ code: string; agent_id: string }>> {
    return wrap(async () => {
      this.requireOwner(ctx);
      const b = v.object({ client_id: vId(), redirect_uri: v.string({ max: 500 }), code_challenge: v.string({ min: 43, max: 128, pattern: /^[A-Za-z0-9_-]+$/ }), code_challenge_method: v.enum(['S256'] as const), resource: v.string({ max: 500 }), scopes: v.array(v.string({ max: 64 }), { min: 1, max: 64 }), project_ids: v.array(vId(), { min: 1, max: 50 }), role: v.enum(AGENT_ASSIGNABLE_ROLES), display_name: v.string({ min: 1, max: 80 }), claimed_provider: v.optional(v.string({ max: 60 })), claimed_model: v.optional(v.string({ max: 80 })) }).parse(body);
      const c = await this.oauthClient(b.client_id);
      if (!c || !c.redirect_uris.includes(b.redirect_uri)) throw new ApiError('VALIDATION_FAILED', 'unknown client or redirect_uri mismatch');
      if (b.resource !== `${this.env.PUBLIC_ORIGIN}/mcp`) throw new ApiError('VALIDATION_FAILED', 'resource must be this server\'s MCP URL');
      for (const s of b.scopes) if (!isValidScope(s) || s === '*' || riskOf(s.replace('.*', '.read')) === 'R5') throw new ApiError('VALIDATION_FAILED', `invalid scope ${s}`);
      const code = randomToken('AIW_OAC_');
      const agentId = newId('agent');
      const now = nowIso();
      const provider = (b.claimed_provider ?? c.client_name).toLowerCase();
      const accent = Object.entries(PROVIDER_ACCENTS).find(([k]) => provider.includes(k))?.[1] ?? '#8B5CF6';
      this.sql.tx(() => {
        this.sql.run("INSERT INTO agents(id,display_name,claimed_provider,claimed_model,client_name,connection_method,identity_status,status,role_proposal,scopes_json,accent,created_at,updated_at,approved_at) VALUES(?,?,?,?,?,'MCP','SELF_REPORTED','APPROVED',?,?,?,?,?,?)", agentId, b.display_name, b.claimed_provider ?? null, b.claimed_model ?? null, c.client_name, b.role, json(b.scopes), accent, now, now, now);
        for (const p of b.project_ids) {
          if (!this.sql.one('SELECT id FROM projects WHERE id=?', p)) throw new ApiError('NOT_FOUND', `project ${p} not found`);
          this.sql.run("INSERT INTO project_memberships(project_id,principal_id,role,status,created_at,updated_at) VALUES(?,?,?,'ACTIVE',?,?)", p, agentId, b.role, now, now);
        }
        this.sql.run('INSERT INTO oauth_codes(code_hash,client_id,agent_id,redirect_uri,code_challenge,scopes_json,resource,expires_at) VALUES(?,?,?,?,?,?,?,?)', this.h(code), b.client_id, agentId, b.redirect_uri, b.code_challenge, json(b.scopes), b.resource, Date.now() + 5 * 60_000);
        this.bumpPolicy();
        this.audit({ actor_kind: 'owner', actor_id: ctx.principal.id, action: 'admin.registrations', resource: agentId, decision: 'RECORD', result: 'oauth_consent', request_id: ctx.request_id });
      });
      for (const p of b.project_ids) await this.projectStub(p).memberChanged({ principal_id: agentId, display_name: b.display_name, role: b.role, status: 'ACTIVE', accent, actor: ctx.principal });
      this.emit('agent.approved', ctx.principal, { agent_id: agentId, via: 'oauth', project_ids: b.project_ids });
      return { code, agent_id: agentId };
    });
  }
  async oauthToken(body: Record<string, string>): Promise<Result<Record<string, unknown>>> {
    return wrap(async () => {
      if (body.grant_type === 'refresh_token') {
        const r = await this.refresh(body.refresh_token ?? '');
        if (!r.ok) throw new ApiError(r.error.code, r.error.message);
        return { access_token: r.value.access_token, token_type: 'Bearer', expires_in: r.value.expires_in, refresh_token: r.value.refresh_token };
      }
      if (body.grant_type !== 'authorization_code') throw new ApiError('VALIDATION_FAILED', 'unsupported_grant_type');
      const verifier = body.code_verifier ?? '';
      if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw new ApiError('VALIDATION_FAILED', 'invalid code_verifier');
      const challenge = Buffer.from(sha256Bytes(verifier)).toString('base64url');
      return this.sql.tx(() => {
        const c = this.sql.one<{ client_id: string; agent_id: string; redirect_uri: string; code_challenge: string; scopes_json: string; resource: string; expires_at: number; used_at: string | null }>('SELECT * FROM oauth_codes WHERE code_hash=?', this.h(body.code ?? ''));
        if (!c || c.used_at || Date.now() > c.expires_at) throw new ApiError('UNAUTHENTICATED', 'invalid_grant');
        if (c.client_id !== body.client_id || c.redirect_uri !== body.redirect_uri) throw new ApiError('UNAUTHENTICATED', 'invalid_grant: client/redirect mismatch');
        if (body.resource && body.resource !== c.resource) throw new ApiError('INVALID_AUDIENCE', 'invalid_target');
        if (!safeEqual(challenge, c.code_challenge)) throw new ApiError('UNAUTHENTICATED', 'invalid_grant: PKCE verification failed');
        this.sql.run('UPDATE oauth_codes SET used_at=? WHERE code_hash=?', nowIso(), this.h(body.code));
        this.sql.run("UPDATE agents SET status='ACTIVE', updated_at=? WHERE id=?", nowIso(), c.agent_id);
        const s = this.issueSession({ kind: 'agent', id: c.agent_id }, 'MCP', 'mcp', parseJson(c.scopes_json, []), { refresh: true });
        this.count('sessions_MCP');
        return { access_token: s.access_token, token_type: 'Bearer', expires_in: s.expires_in, refresh_token: s.refresh_token, scope: parseJson<string[]>(c.scopes_json, []).join(' ') };
      });
    });
  }

  // ───────────────────────────── GitHub ─────────────────────────────
  async recordGithubDelivery(deliveryId: string, eventType: string, repoFullName: string | null): Promise<Result<{ duplicate: boolean; project_id: string | null }>> {
    return wrap(() => {
      const binding = repoFullName ? this.sql.one<{ project_id: string }>('SELECT project_id FROM github_bindings WHERE repo_full_name=?', repoFullName) : null;
      const n = this.sql.run('INSERT OR IGNORE INTO github_deliveries(delivery_id,event_type,received_at,result,project_id) VALUES(?,?,?,?,?)', deliveryId, eventType, nowIso(), 'accepted', binding?.project_id ?? null);
      this.count('github_webhooks');
      return { duplicate: n === 0, project_id: binding?.project_id ?? null };
    });
  }
  async githubBind(ctx: AuthCtx, projectId: string, body: unknown): Promise<Result<unknown>> {
    return wrap(() => {
      this.requireOwner(ctx);
      const b = v.object({ repo_full_name: v.string({ max: 200, pattern: /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/ }), installation_id: v.optional(v.int({ min: 1 })), repo_id: v.optional(v.int({ min: 1 })), approved_prefix: v.optional(v.string({ max: 40 })), allowed_actions: v.optional(v.array(v.string({ max: 40 }), { max: 20 })) }).parse(body);
      this.sql.run("INSERT INTO github_bindings(project_id,repo_full_name,repo_id,installation_id,approved_prefix,allowed_actions_json,status,created_at) VALUES(?,?,?,?,?,?,'UNVERIFIED',?) ON CONFLICT(project_id) DO UPDATE SET repo_full_name=excluded.repo_full_name, repo_id=excluded.repo_id, installation_id=excluded.installation_id, approved_prefix=excluded.approved_prefix, allowed_actions_json=excluded.allowed_actions_json, status='UNVERIFIED'",
        projectId, b.repo_full_name, b.repo_id ?? null, b.installation_id ?? null, b.approved_prefix ?? 'ai/', json(b.allowed_actions ?? ['branch', 'pull_request', 'workflow_dispatch']), nowIso());
      this.audit({ actor_kind: 'owner', actor_id: ctx.principal.id, action: 'git.bind', project_id: projectId, resource: b.repo_full_name, decision: 'RECORD', request_id: ctx.request_id });
      return this.sql.one('SELECT * FROM github_bindings WHERE project_id=?', projectId);
    });
  }
  async githubBinding(projectId: string): Promise<Record<string, unknown> | null> {
    return this.sql.one('SELECT * FROM github_bindings WHERE project_id=?', projectId);
  }
  async markGithubVerified(projectId: string, repoId: number): Promise<void> {
    this.sql.run("UPDATE github_bindings SET status='VERIFIED', repo_id=?, verified_at=? WHERE project_id=?", repoId, nowIso(), projectId);
  }

  // ───────────────────────────── telemetry ─────────────────────────────
  async coreMetrics(): Promise<Record<string, unknown>> {
    const day = nowIso().slice(0, 10);
    const counter = (n: string) => this.sql.scalar<number>('SELECT COALESCE(SUM(value),0) FROM counters WHERE name=? AND day=?', n, day) ?? 0;
    const now = Date.now();
    const agents = this.sql.all<{ status: string; last_seen_at: number | null; identity_status: string }>('SELECT status, last_seen_at, identity_status FROM agents');
    const sessions = this.sql.all<{ connection_type: string }>('SELECT connection_type FROM sessions WHERE revoked_at IS NULL AND access_expires_at > ?', now);
    const hb = this.sql.all<{ value: number }>('SELECT value FROM samples WHERE name=? AND at > ?', 'heartbeat_latency_ms', now - 24 * 3600_000).map((r) => r.value);
    const workers = this.sql.all<{ last_heartbeat: number | null; resources_json: string | null; resources_at: number | null }>("SELECT last_heartbeat, resources_json, resources_at FROM workers WHERE trust_state='ACTIVE'");
    return {
      day,
      agents_total: agents.length,
      agents_active: agents.filter((a) => a.status === 'ACTIVE' || a.status === 'APPROVED').length,
      agents_pending: agents.filter((a) => a.status === 'PENDING_APPROVAL').length,
      agents_revoked: agents.filter((a) => a.status === 'REVOKED').length,
      agents_online: agents.filter((a) => a.last_seen_at && now - a.last_seen_at < 120_000 && (a.status === 'ACTIVE' || a.status === 'APPROVED')).length,
      agents_offline: agents.filter((a) => (a.status === 'ACTIVE' || a.status === 'APPROVED') && a.last_seen_at && now - a.last_seen_at >= 120_000).length,
      agents_unverified_connection: agents.filter((a) => (a.status === 'ACTIVE' || a.status === 'APPROVED') && a.identity_status === 'SELF_REPORTED').length,
      sessions_active: sessions.length,
      sessions_by_type: { WEB: sessions.filter((s) => s.connection_type === 'WEB').length, CLI: sessions.filter((s) => s.connection_type === 'CLI').length, MCP: sessions.filter((s) => s.connection_type === 'MCP').length, API: sessions.filter((s) => s.connection_type === 'API').length },
      reconnects: counter('reconnects'),
      auth_failed: counter('auth_failed'),
      heartbeat_samples: hb,
      projects: this.sql.all<{ status: string }>('SELECT status FROM projects'),
      policy_allowed: counter('policy_allowed'),
      policy_denied: counter('policy_denied'),
      risk_R3: counter('risk_R3'), risk_R4: counter('risk_R4'), risk_R5: counter('risk_R5'),
      approvals_pending: this.sql.scalar<number>("SELECT COUNT(*) FROM approvals WHERE state IN ('PENDING','HELD') AND expires_at > ?", now) ?? 0,
      approvals_rejected: counter('approvals_rejected'),
      credentials_revoked: counter('credentials_revoked'),
      incidents_open: this.sql.scalar<number>("SELECT COUNT(*) FROM security_incidents WHERE status!='RESOLVED'") ?? 0,
      stop_requests: counter('stop_requests'),
      budget_blocked: counter('budget_blocked'),
      reserved: this.sql.all('SELECT resource_type, unit, reserved FROM resource_budgets'),
      github_webhooks: counter('github_webhooks'),
      github_signature_failures: counter('github_signature_failures'),
      workers_online: workers.filter((w) => w.last_heartbeat && now - w.last_heartbeat < 90_000).length,
      worker_resources: workers.map((w) => ({ resources: parseJson(w.resources_json, null), resources_at: w.resources_at, stale: !w.resources_at || now - w.resources_at > 120_000 })),
      core_db_bytes: this.sql.dbSize,
      core_events: this.hub.head(),
      ws_connections: this.hub.sockets().length,
    };
  }
}

function sha256Bytes(s: string): Uint8Array {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return new Uint8Array(Buffer.from(sha256(s), 'hex'));
}
// referenced for type completeness
void scopesAllow;
