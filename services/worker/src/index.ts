/**
 * PROJECT AI WORKSTATION — Cloudflare Worker entry (control plane).
 * The Worker is a router + policy gateway. It never executes arbitrary shells and
 * never writes AI responses on behalf of agents.
 */
import { ApiError, API_VERSION, PROTOCOL_VERSION, isApiError, newId, projectOf, TELEMETRY_CATALOG } from '@aiw/protocol';
import type { AuthCtx, Env } from './env';
import { testHooksEnabled } from './env';
import { core, errorResponse, handleApi, ok, project, type InternalRequest, type InternalResponse } from './api';
import { ROUTES } from './routes';
import { GIT_ROUTES, verifyWebhook, WEBHOOK_EVENTS } from './github';
import { TELEMETRY_ROUTES } from './telemetry';
import { handleMcp, MCP_PROTOCOL_VERSIONS, MCP_TOOLS } from './mcp';
import { escapeHtml, fromWireResult, HTML_CSP, parseCookies, SECURITY_HEADERS, sha256Hex } from './lib/http';
import { buildOpenApi } from './openapi';

export { CoreDO } from './core/CoreDO';
export { ProjectDO } from './project/ProjectDO';

ROUTES.push(...GIT_ROUTES, ...TELEMETRY_ROUTES);

const VERSION = '0.1.0';
const MAX_JSON = 1024 * 1024;

function allowedOrigins(env: Env): string[] { return (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean); }
function corsHeaders(env: Env, origin: string | null): Record<string, string> {
  if (!origin || !allowedOrigins(env).includes(origin)) return {};
  return { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, Idempotency-Key, X-CSRF-Token, X-Approval-Id, X-Registration-Token, X-Part-SHA256, MCP-Protocol-Version, Mcp-Session-Id', 'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS', 'Access-Control-Expose-Headers': 'Retry-After, Mcp-Session-Id, Idempotent-Replayed', Vary: 'Origin' };
}
function respond(env: Env, origin: string | null, r: InternalResponse, extra: Record<string, string> = {}): Response {
  return new Response(r.status === 204 ? null : JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...SECURITY_HEADERS, ...corsHeaders(env, origin), ...(r.headers ?? {}), ...extra } });
}
function isSecure(env: Env): boolean { return env.PUBLIC_ORIGIN.startsWith('https://'); }
function cookie(env: Env, name: string, value: string, opts: { httpOnly: boolean; maxAge: number }): string {
  return `${name}=${value}; Path=/; SameSite=Strict; Max-Age=${opts.maxAge}${opts.httpOnly ? '; HttpOnly' : ''}${isSecure(env) ? '; Secure' : ''}`;
}
async function ipHash(req: Request): Promise<string | null> {
  const ip = req.headers.get('CF-Connecting-IP');
  return ip ? (await sha256Hex('ip:' + ip)).slice(0, 24) : null;
}

async function readBody(req: Request, max: number, raw: boolean): Promise<{ json: unknown; raw: ArrayBuffer | null }> {
  if (req.method === 'GET' || req.method === 'HEAD') return { json: null, raw: null };
  const len = Number(req.headers.get('Content-Length') ?? 0);
  if (len > max) throw new ApiError('PAYLOAD_TOO_LARGE', `body exceeds ${max} bytes`);
  const buf = await req.arrayBuffer();
  if (buf.byteLength > max) throw new ApiError('PAYLOAD_TOO_LARGE', `body exceeds ${max} bytes`);
  if (raw) return { json: null, raw: buf };
  if (buf.byteLength === 0) return { json: null, raw: null };
  const ct = req.headers.get('Content-Type') ?? '';
  if (!ct.includes('application/json')) throw new ApiError('BAD_REQUEST', 'Content-Type must be application/json');
  try { return { json: JSON.parse(new TextDecoder().decode(buf)), raw: null }; } catch { throw new ApiError('INVALID_JSON', 'request body is not valid JSON'); }
}

async function buildInternal(env: Env, req: Request, url: URL, body: { json: unknown; raw: ArrayBuffer | null }, audience: 'api' | 'mcp'): Promise<InternalRequest> {
  const cookies = parseCookies(req.headers.get('Cookie'));
  const auth = req.headers.get('Authorization');
  const origin = req.headers.get('Origin');
  const headers: Record<string, string> = {};
  for (const k of ['idempotency-key', 'x-approval-id', 'x-part-sha256', 'x-registration-token', 'mcp-session-id']) { const v = req.headers.get(k); if (v) headers[k] = v.slice(0, 256); }
  return {
    method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body: body.json, raw: body.raw, headers,
    bearer: auth?.startsWith('Bearer ') ? auth.slice(7).trim() : null, cookie: cookies.aiw_session ?? null, csrf: req.headers.get('X-CSRF-Token'),
    origin_ok: !origin || allowedOrigins(env).includes(origin) || origin === env.PUBLIC_ORIGIN, audience, ip_hash: await ipHash(req),
  };
}

// ───────────── special (non-table) endpoints ─────────────
async function special(env: Env, req: Request, url: URL): Promise<Response | null> {
  const origin = req.headers.get('Origin');
  const rid = newId('request');
  const p = url.pathname;
  const J = (r: InternalResponse, extra: Record<string, string> = {}) => respond(env, origin, r, extra);
  const wrapSpecial = async (fn: () => Promise<Response>) => { try { return await fn(); } catch (e) { return J(errorResponse(rid, e)); } };

  if (p === '/healthz' && req.method === 'GET') return J(ok(rid, { status: 'ok', version: VERSION, environment: env.ENVIRONMENT }));
  if (p === '/openapi.json' || p === '/v1/openapi.json') return new Response(JSON.stringify(buildOpenApi(env, ROUTES)), { headers: { 'Content-Type': 'application/json', ...corsHeaders(env, origin) } });
  if (p === '/v1/capabilities' && req.method === 'GET') {
    const st = fromWireResult(await core(env).status());
    return J(ok(rid, { api_version: API_VERSION, protocol_version: PROTOCOL_VERSION, server_version: VERSION, environment: env.ENVIRONMENT, bootstrapped: st.bootstrapped, mcp: { url: `${env.PUBLIC_ORIGIN}/mcp`, protocol_versions: MCP_PROTOCOL_VERSIONS, tools: MCP_TOOLS.length }, connection_methods: ['WEB', 'CLI', 'MCP', 'API'], features: { r2: env.FEATURE_R2 === 'on', queues: env.FEATURE_QUEUES === 'on', github_app: !!env.GITHUB_APP_ID, backup_encryption: !!env.BACKUP_ENCRYPTION_KEY, semantic_memory_search: false, test_hooks: testHooksEnabled(env) }, telemetry_metrics: TELEMETRY_CATALOG.length, realtime: { url: '/v1/realtime', ticket_endpoint: '/v1/realtime/tickets' } }));
  }
  if (p === '/v1/bootstrap' && req.method === 'POST') return wrapSpecial(async () => {
    const b = (await readBody(req, 4096, false)).json as { bootstrap_token?: string; display_name?: string };
    const r = fromWireResult(await core(env).bootstrap(String(b?.bootstrap_token ?? ''), String(b?.display_name ?? 'Owner').slice(0, 80)));
    return J(ok(rid, { ...r, notice: 'owner_key는 지금 한 번만 표시됩니다. 오프라인으로 안전하게 보관하세요(분실 시 복구 절차: docs/SECURITY_POLICY.md).' }, {}, 201));
  });
  if (p === '/v1/auth/login' && req.method === 'POST') return wrapSpecial(async () => {
    const b = (await readBody(req, 4096, false)).json as { owner_key?: string; mode?: 'web' | 'token' };
    const mode = b?.mode === 'token' ? 'token' : 'web';
    if (mode === 'web' && origin && !allowedOrigins(env).includes(origin)) throw new ApiError('ORIGIN_REJECTED', 'origin not allowed');
    const r = fromWireResult(await core(env).ownerLogin(String(b?.owner_key ?? ''), mode, await ipHash(req)));
    if (mode === 'token') return J(ok(rid, { access_token: r.access_token, refresh_token: r.refresh_token, expires_at: r.expires_at, token_type: 'Bearer', owner: r.owner }));
    const headers = new Headers({ 'Content-Type': 'application/json', ...SECURITY_HEADERS, ...corsHeaders(env, origin) });
    headers.append('Set-Cookie', cookie(env, 'aiw_session', r.access_token, { httpOnly: true, maxAge: r.expires_in }));
    headers.append('Set-Cookie', cookie(env, 'aiw_csrf', r.csrf_token!, { httpOnly: false, maxAge: r.expires_in }));
    return new Response(JSON.stringify(ok(rid, { owner: r.owner, expires_at: r.expires_at, csrf_token: r.csrf_token }).body), { status: 200, headers });
  });
  if (p === '/v1/auth/logout' && req.method === 'POST') return wrapSpecial(async () => {
    const ireq = await buildInternal(env, req, url, { json: null, raw: null }, 'api');
    try {
      const ctx = await (await import('./api')).authorize(env, ireq, 'self.session', null, rid, {}, null);
      await core(env).logout(ctx);
    } catch { /* already invalid */ }
    const headers = new Headers({ 'Content-Type': 'application/json', ...SECURITY_HEADERS, ...corsHeaders(env, origin) });
    headers.append('Set-Cookie', cookie(env, 'aiw_session', '', { httpOnly: true, maxAge: 0 }));
    headers.append('Set-Cookie', cookie(env, 'aiw_csrf', '', { httpOnly: false, maxAge: 0 }));
    return new Response(JSON.stringify(ok(rid, { logged_out: true, clear_local_data: true }).body), { headers });
  });
  if (p === '/v1/invitations/redeem' && req.method === 'POST') return wrapSpecial(async () => {
    const b = (await readBody(req, 32_768, false)).json as { code?: string; registration?: unknown };
    const key = req.headers.get('Idempotency-Key') ?? '';
    const r = fromWireResult(await core(env).redeemInvitation(String(b?.code ?? ''), key, b?.registration ?? null, await ipHash(req)));
    return J(ok(rid, { ...r, notice: 'claim_token으로 GET /v1/registrations/{id} 상태를 확인하세요(헤더 X-Registration-Token). 승인 후 api_key가 1회 발급됩니다.' }, {}, r.replayed ? 200 : 201));
  });
  const regMatch = /^\/v1\/registrations\/([a-z0-9_]{10,64})$/.exec(p);
  if (regMatch && req.method === 'GET') return wrapSpecial(async () => {
    const claim = req.headers.get('X-Registration-Token');
    let ownerCtx: AuthCtx | null = null;
    if (!claim) ownerCtx = await (await import('./api')).authorize(env, await buildInternal(env, req, url, { json: null, raw: null }, 'api'), 'admin.registrations', null, rid, {}, null);
    return J(ok(rid, fromWireResult(await core(env).getRegistration(regMatch[1], claim, ownerCtx))));
  });
  if (p === '/v1/sessions/token' && req.method === 'POST') return wrapSpecial(async () => {
    const b = (await readBody(req, 4096, false)).json as { api_key?: string; connection_type?: string; client_name?: string };
    return J(ok(rid, fromWireResult(await core(env).tokenExchange(String(b?.api_key ?? ''), { connection_type: b?.connection_type, client_name: b?.client_name })), {}, 201));
  });
  if (p === '/v1/sessions/refresh' && req.method === 'POST') return wrapSpecial(async () => {
    const b = (await readBody(req, 4096, false)).json as { refresh_token?: string };
    return J(ok(rid, fromWireResult(await core(env).refresh(String(b?.refresh_token ?? '')))));
  });
  if (p === '/v1/workers/enroll' && req.method === 'POST') return wrapSpecial(async () => {
    const b = (await readBody(req, 16_384, false)).json as { pairing_code?: string } & Record<string, unknown>;
    const { pairing_code, ...rest } = b ?? {};
    return J(ok(rid, { ...fromWireResult(await core(env).enrollWorker(String(pairing_code ?? ''), rest, await ipHash(req))), notice: 'device_key는 한 번만 표시됩니다. OS 자격 증명 저장소(Windows Credential Manager)에 보관하세요.' }, {}, 201));
  });
  // ── device data plane
  if (p === '/v1/workers/poll' && req.method === 'POST') return wrapSpecial(async () => {
    const ireq = await buildInternal(env, req, url, await readBody(req, 8192, false), 'api');
    const ctx = await (await import('./api')).authorize(env, ireq, 'worker.run', null, rid, {}, null);
    if (ctx.principal.kind !== 'device') throw new ApiError('FORBIDDEN', 'device credential required');
    const info = (await core(env).workerInfo(ctx.principal.id)) as { allowed_projects: string[]; capabilities: string[]; isolation: Record<string, unknown>; platform: string; online: boolean } | null;
    if (!info) throw new ApiError('FORBIDDEN', 'worker not active');
    const want = (ireq.body as { want_job?: boolean } | null)?.want_job !== false;
    const out: unknown[] = [];
    let gotJob = false;
    for (const pid of info.allowed_projects) {
      const pctx = await (await import('./api')).authorize(env, ireq, 'worker.run', pid, rid, {}, null).catch(() => null);
      if (!pctx) { out.push({ project_id: pid, stopped: true }); continue; }
      const r = fromWireResult(await project(env, pid).devicePoll(pctx, info, want && !gotJob)) as { job: unknown };
      if (r.job) gotJob = true;
      out.push(r);
    }
    return J(ok(rid, { worker_id: ctx.principal.id, projects: out, server_time: new Date().toISOString(), poll_after_ms: gotJob ? 250 : 3000 }));
  });
  const jobEv = /^\/v1\/execution\/jobs\/([a-z0-9_]{20,64})\/events$/.exec(p);
  if (jobEv && req.method === 'POST') return wrapSpecial(async () => {
    const pid = projectOf(jobEv[1]);
    if (!pid) throw new ApiError('NOT_FOUND', 'not found');
    const ireq = await buildInternal(env, req, url, await readBody(req, 4 * 1024 * 1024, false), 'api');
    const ctx = await (await import('./api')).authorize(env, ireq, 'worker.run', pid, rid, {}, null);
    return J(ok(rid, fromWireResult(await project(env, pid).deviceJobEvent(ctx, jobEv[1], ireq.body))));
  });
  const termOut = /^\/v1\/terminals\/([a-z0-9_]{20,64})\/output$/.exec(p);
  if (termOut && req.method === 'POST') return wrapSpecial(async () => {
    const pid = projectOf(termOut[1]);
    if (!pid) throw new ApiError('NOT_FOUND', 'not found');
    const ireq = await buildInternal(env, req, url, await readBody(req, 2 * 1024 * 1024, false), 'api');
    const ctx = await (await import('./api')).authorize(env, ireq, 'worker.run', pid, rid, {}, null);
    return J(ok(rid, fromWireResult(await project(env, pid).deviceTerminalOutput(ctx, termOut[1], ireq.body))));
  });
  const dl = /^\/v1\/downloads\/(AIW_DL_([0-9a-z]{20})_[A-Za-z0-9_-]{20,64})$/.exec(p);
  if (dl && req.method === 'GET') return wrapSpecial(async () => {
    const f = fromWireResult(await project(env, `prj_${dl[2]}`).download(dl[1]));
    const safe = f.name.replace(/[^A-Za-z0-9._ -]/g, '_');
    return new Response(f.bytes as BodyInit, { headers: { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${safe}"`, 'X-Content-SHA256': f.sha256, ...SECURITY_HEADERS } });
  });
  // ── realtime
  if (p === '/v1/realtime/tickets' && req.method === 'POST') return wrapSpecial(async () => {
    const ireq = await buildInternal(env, req, url, await readBody(req, 4096, false), 'api');
    const stream = String((ireq.body as { stream?: string } | null)?.stream ?? 'core');
    const pid = stream === 'core' ? null : projectOf(stream);
    if (stream !== 'core' && !pid) throw new ApiError('VALIDATION_FAILED', 'stream must be "core" or a project id');
    const ctx = await (await import('./api')).authorize(env, ireq, pid ? 'project.read' : 'self.read', pid, rid, {}, null);
    return J(ok(rid, fromWireResult(await core(env).createTicket(ctx, stream)), {}, 201));
  });
  if (p === '/v1/realtime' && req.method === 'GET') return wrapSpecial(async () => {
    if (req.headers.get('Upgrade') !== 'websocket') throw new ApiError('BAD_REQUEST', 'expected websocket upgrade');
    if (origin && !allowedOrigins(env).includes(origin)) throw new ApiError('ORIGIN_REJECTED', 'origin not allowed');
    const ticket = url.searchParams.get('ticket') ?? '';
    const ctx = fromWireResult(await core(env).consumeTicket(ticket));
    const headers = new Headers(req.headers);
    headers.set('X-AIW-Ctx', JSON.stringify(ctx));
    const fwd = new Request(req.url, { headers });
    return ctx.stream === 'core' ? core(env).fetch(fwd) : project(env, ctx.stream).fetch(fwd);
  });
  // ── GitHub webhook (raw body HMAC, delivery dedup, event allowlist)
  if (p === '/v1/github/webhooks' && req.method === 'POST') return wrapSpecial(async () => {
    if (!env.GITHUB_WEBHOOK_SECRET) throw new ApiError('NOT_CONFIGURED', 'GITHUB_WEBHOOK_SECRET not configured');
    const raw = (await readBody(req, 5 * 1024 * 1024, true)).raw ?? new ArrayBuffer(0);
    const valid = await verifyWebhook(env.GITHUB_WEBHOOK_SECRET, raw, req.headers.get('X-Hub-Signature-256'));
    if (!valid) { await core(env).bumpCounter('github_signature_failures'); await core(env).recordAudit({ actor_kind: 'external', actor_id: 'github', action: 'github.webhook', decision: 'DENY', code: 'UNAUTHENTICATED' }); throw new ApiError('UNAUTHENTICATED', 'invalid webhook signature'); }
    const ev = req.headers.get('X-GitHub-Event') ?? '';
    const delivery = req.headers.get('X-GitHub-Delivery') ?? '';
    if (!WEBHOOK_EVENTS.has(ev)) throw new ApiError('VALIDATION_FAILED', `event type ${ev} not accepted`);
    if (!/^[0-9a-f-]{8,64}$/i.test(delivery)) throw new ApiError('VALIDATION_FAILED', 'missing delivery id');
    const payload = JSON.parse(new TextDecoder().decode(raw)) as { repository?: { full_name?: string }; workflow_run?: { id: number; head_sha: string; status: string; conclusion: string | null }; action?: string };
    const rec = fromWireResult(await core(env).recordGithubDelivery(delivery, ev, payload.repository?.full_name ?? null));
    if (rec.duplicate) return J(ok(rid, { duplicate: true, delivery_id: delivery }));
    if (rec.project_id) {
      const sysCtx = { request_id: rid, principal: { kind: 'owner', id: 'github', display_name: 'GitHub' }, session_id: null, connection: 'API', project_id: rec.project_id, role: 'owner', scopes: ['*'], policy_version: 0, action: 'github.event', risk: 'R1', approval_id: null, stop: { global: false, project: false, agent: false }, capabilities: [], now: Date.now() } as AuthCtx;
      const body = ev === 'workflow_run' && payload.workflow_run ? { kind: 'workflow_run', head_sha: payload.workflow_run.head_sha, run_id: payload.workflow_run.id, status: payload.workflow_run.status, conclusion: payload.workflow_run.conclusion } : { kind: 'other', event_type: ev, summary: { action: payload.action ?? null } };
      await project(env, rec.project_id).op('github.event', sysCtx, { params: {}, query: {}, headers: {}, body });
    }
    return J(ok(rid, { accepted: true, delivery_id: delivery, event: ev, project_id: rec.project_id }));
  });
  // ── OAuth 2.1 for MCP
  if (p === '/.well-known/oauth-protected-resource' || p === '/.well-known/oauth-protected-resource/mcp') {
    return new Response(JSON.stringify({ resource: `${env.PUBLIC_ORIGIN}/mcp`, authorization_servers: [env.PUBLIC_ORIGIN], bearer_methods_supported: ['header'], scopes_supported: ['project.read', 'chat.read', 'chat.write', 'meeting.*', 'task.*', 'workspace.*', 'memory.read', 'memory.propose', 'execution.request', 'build.request', 'test.request', 'git.branch', 'git.pr', 'approval.request'], resource_name: 'AI Workstation MCP' }), { headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } });
  }
  if (p === '/.well-known/oauth-authorization-server') {
    return new Response(JSON.stringify({ issuer: env.PUBLIC_ORIGIN, authorization_endpoint: `${env.PUBLIC_ORIGIN}/oauth/authorize`, token_endpoint: `${env.PUBLIC_ORIGIN}/oauth/token`, registration_endpoint: `${env.PUBLIC_ORIGIN}/oauth/register`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], scopes_supported: ['project.read', 'chat.*', 'meeting.*', 'task.*', 'workspace.*', 'memory.read', 'memory.propose', 'execution.request', 'build.request', 'test.request', 'git.branch', 'git.pr', 'approval.request'] }), { headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } });
  }
  if (p === '/oauth/register' && req.method === 'POST') return wrapSpecial(async () => {
    const r = fromWireResult(await core(env).oauthRegisterClient((await readBody(req, 16_384, false)).json, await ipHash(req)));
    return new Response(JSON.stringify(r), { status: 201, headers: { 'Content-Type': 'application/json', ...SECURITY_HEADERS } });
  });
  if (p === '/oauth/token' && req.method === 'POST') {
    try {
      const ct = req.headers.get('Content-Type') ?? '';
      const text = await req.text();
      const form: Record<string, string> = ct.includes('application/json') ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text));
      const r = fromWireResult(await core(env).oauthToken(form));
      return new Response(JSON.stringify(r), { headers: { 'Content-Type': 'application/json', ...SECURITY_HEADERS } });
    } catch (e) {
      const code = isApiError(e) ? (e as ApiError).code : 'INTERNAL';
      return new Response(JSON.stringify({ error: code === 'INVALID_AUDIENCE' ? 'invalid_target' : code === 'VALIDATION_FAILED' ? 'invalid_request' : 'invalid_grant', error_description: (e as Error).message }), { status: 400, headers: { 'Content-Type': 'application/json', ...SECURITY_HEADERS } });
    }
  }
  if (p === '/oauth/authorize') return oauthAuthorize(env, req, url);
  if (p === '/mcp') {
    const ireq = await buildInternal(env, req, url, { json: null, raw: null }, 'mcp');
    const res = await handleMcp(env, req, ireq);
    const h = new Headers(res.headers);
    for (const [k, v] of Object.entries(corsHeaders(env, origin))) h.set(k, v);
    return new Response(res.body, { status: res.status, headers: h });
  }
  // ── development-only test hooks (never active in staging/production)
  if (p.startsWith('/v1/test/')) {
    if (!testHooksEnabled(env)) return J(errorResponse(rid, new ApiError('NOT_FOUND', 'route not found')));
    return wrapSpecial(async () => {
      const ireq = await buildInternal(env, req, url, await readBody(req, 4096, false), 'api');
      const b = (ireq.body ?? {}) as { project_id?: string; n?: number; session_id?: string };
      await (await import('./api')).authorize(env, ireq, 'admin.security', null, rid, {}, null);
      if (p === '/v1/test/expire-session') return J(ok(rid, await core(env).testExpireSession(String(b.session_id ?? ''))));
      const pid = projectOf(String(b.project_id ?? ''));
      if (!pid) throw new ApiError('VALIDATION_FAILED', 'project_id required');
      if (p === '/v1/test/projection/replay') return J(ok(rid, await project(env, pid).testReplayProjection(Number(b.n ?? 20))));
      if (p === '/v1/test/projection/fail') return J(ok(rid, await project(env, pid).testInjectProjectionFailures(Number(b.n ?? 1))));
      if (p === '/v1/test/tick') return J(ok(rid, await project(env, pid).tick()));
      throw new ApiError('NOT_FOUND', 'unknown test hook');
    });
  }
  return null;
}

async function oauthAuthorize(env: Env, req: Request, url: URL): Promise<Response> {
  const html = (body: string, status = 200) => new Response(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AI 연결 승인 · AI Workstation</title><style>:root{color-scheme:light dark;--bg:#F5F7FB;--s:#fff;--t:#172033;--m:#536176;--b:#E1E6EF;--a:#5267ED;--d:#B42318}@media(prefers-color-scheme:dark){:root{--bg:#090D16;--s:#151C2A;--t:#F1F5F9;--m:#A9B7CC;--b:#2D394C;--a:#818CF8;--d:#F87171}}body{margin:0;background:var(--bg);color:var(--t);font:15px/1.55 system-ui,"Malgun Gothic",sans-serif;display:grid;place-items:center;min-height:100vh;padding:16px}main{background:var(--s);border:1px solid var(--b);border-radius:18px;padding:28px;max-width:520px;width:100%}h1{font-size:22px;margin:0 0 6px}p{color:var(--m)}fieldset{border:1px solid var(--b);border-radius:12px;margin:14px 0;padding:12px}label{display:block;margin:6px 0}input[type=text],select{width:100%;box-sizing:border-box;padding:10px;border-radius:10px;border:1px solid var(--b);background:var(--bg);color:var(--t)}button{padding:11px 18px;border-radius:10px;border:0;font-weight:600;cursor:pointer;margin-right:8px}.ok{background:var(--a);color:#fff}.no{background:transparent;color:var(--d);border:1px solid var(--d)}code{font-size:13px}</style></head><body><main>${body}</main></body></html>`, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': HTML_CSP, ...SECURITY_HEADERS } });
  const q = req.method === 'POST' ? Object.fromEntries(new URLSearchParams(await req.text())) : Object.fromEntries(url.searchParams);
  if (q.response_type !== 'code' || !q.client_id || !q.redirect_uri || !q.code_challenge || q.code_challenge_method !== 'S256') return html('<h1>잘못된 요청</h1><p>response_type=code, client_id, redirect_uri, code_challenge(S256)가 필요합니다.</p>', 400);
  const client = await core(env).oauthClient(q.client_id);
  if (!client || !client.redirect_uris.includes(q.redirect_uri)) return html('<h1>알 수 없는 클라이언트</h1><p>등록되지 않았거나 redirect_uri가 정확히 일치하지 않습니다(임의 redirect 금지).</p>', 400);
  const resource = q.resource || `${env.PUBLIC_ORIGIN}/mcp`;
  const back = (params: Record<string, string>) => { const u = new URL(q.redirect_uri); for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v); if (q.state) u.searchParams.set('state', q.state); u.searchParams.set('iss', env.PUBLIC_ORIGIN); return Response.redirect(u.toString(), 302); };
  if (resource !== `${env.PUBLIC_ORIGIN}/mcp`) return back({ error: 'invalid_target' });
  const cookies = parseCookies(req.headers.get('Cookie'));
  const ireq = await buildInternal(env, req, url, { json: null, raw: null }, 'api');
  let ctx: AuthCtx;
  try {
    ctx = await (await import('./api')).authorize(env, { ...ireq, method: 'GET' }, 'admin.registrations', null, newId('request'), {}, null);
  } catch {
    return html(`<h1>소유자 로그인이 필요합니다</h1><p>MCP 클라이언트 <b>${escapeHtml(client.client_name)}</b>를 연결하려면 같은 브라우저에서 먼저 AI Workstation에 로그인한 뒤 이 페이지를 새로고침하세요.</p><p><a href="/#/login">로그인 화면 열기</a></p>`, 401);
  }
  if (req.method === 'POST') {
    if (!q.csrf || q.csrf !== cookies.aiw_csrf) return html('<h1>CSRF 검증 실패</h1>', 403);
    if (q.decision !== 'approve') return back({ error: 'access_denied' });
    try {
      ctx = await (await import('./api')).authorize(env, { ...ireq, csrf: q.csrf }, 'admin.registrations', null, newId('request'), {}, null);
      const projects = Object.keys(q).filter((k) => k.startsWith('p_')).map((k) => k.slice(2));
      const scopes = (q.scope || 'project.read chat.read chat.write meeting.* task.* workspace.* memory.read memory.propose approval.request').split(/\s+/).filter(Boolean);
      const r = fromWireResult(await core(env).oauthAuthorize(ctx, { client_id: q.client_id, redirect_uri: q.redirect_uri, code_challenge: q.code_challenge, code_challenge_method: 'S256', resource, scopes, project_ids: projects, role: q.role || 'developer', display_name: q.display_name || client.client_name, claimed_provider: q.claimed_provider || undefined, claimed_model: q.claimed_model || undefined }));
      return back({ code: r.code });
    } catch (e) {
      return html(`<h1>승인 실패</h1><p>${escapeHtml((e as Error).message)}</p>`, 400);
    }
  }
  const projects = fromWireResult(await core(env).listProjects(ctx)) as { id: string; name: string }[];
  const hidden = ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'].filter((k) => q[k]).map((k) => `<input type="hidden" name="${k}" value="${escapeHtml(q[k])}">`).join('');
  return html(`<h1>AI 연결 승인</h1><p><b>${escapeHtml(client.client_name)}</b>이(가) MCP로 연결을 요청합니다. 승인은 해당 AI의 공식 모델 정체성을 보증하지 않습니다(SELF_REPORTED).</p>
<form method="post">${hidden}<input type="hidden" name="csrf" value="${escapeHtml(cookies.aiw_csrf ?? '')}">
<label>표시 이름<input type="text" name="display_name" value="${escapeHtml(client.client_name)}" maxlength="80"></label>
<label>자기 신고 제공업체(선택)<input type="text" name="claimed_provider" maxlength="60"></label>
<label>역할<select name="role">${['developer', 'reviewer', 'tester', 'planner', 'designer', 'operator', 'observer', 'director'].map((r) => `<option value="${r}">${r}</option>`).join('')}</select></label>
<fieldset><legend>접근 허용 프로젝트</legend>${projects.map((p) => `<label><input type="checkbox" name="p_${escapeHtml(p.id)}"> ${escapeHtml(p.name)}</label>`).join('')}</fieldset>
<p>요청 scope: <code>${escapeHtml(q.scope || '(기본) 읽기·메시지·회의·작업·작업공간·기억 제안')}</code></p>
<button class="ok" name="decision" value="approve">승인</button><button class="no" name="decision" value="deny">거절</button></form>`);
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin');
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...corsHeaders(env, origin), 'Access-Control-Max-Age': '600' } });
    try {
      const s = await special(env, req, url);
      if (s) return s;
      if (url.pathname.startsWith('/v1/')) {
        const m = ROUTES.find((r) => r.method === req.method && new RegExp('^' + r.path.replace(/:[a-z_]+/g, '[^/]+') + '$').test(url.pathname));
        const body = await readBody(req, m?.maxBody ?? MAX_JSON, !!m?.raw);
        return respond(env, origin, await handleApi(env, await buildInternal(env, req, url, body, 'api')));
      }
      if (env.ASSETS) return env.ASSETS.fetch(req);
      return new Response('not found', { status: 404 });
    } catch (e) {
      return respond(env, origin, errorResponse(newId('request'), e));
    } finally {
      void ctx;
    }
  },
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // Safety net: alarms drive sweeps; cron re-arms them and drains projections (bounded).
    const ids = await core(env).listProjectIds();
    ctx.waitUntil(Promise.allSettled(ids.slice(0, 100).map((id) => project(env, id).tick())).then(() => undefined));
  },
} satisfies ExportedHandler<Env>;
