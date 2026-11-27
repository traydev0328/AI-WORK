/** Request pipeline shared by HTTP and MCP: authenticate → authorise (CoreDO PDP) → idempotency → dispatch → envelope. */
import { ApiError, canonicalJson, isApiError, newId, projectOf } from '@aiw/protocol';
import type { AuthCtx, Env } from './env';
import { matchRoute, opBody, type Route, type RouteArgs } from './routes';
import { fromWireResult, sha256Hex } from './lib/http';

export interface InternalRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  raw: ArrayBuffer | null;
  headers: Record<string, string>;
  bearer: string | null;
  cookie: string | null;
  csrf: string | null;
  origin_ok: boolean;
  audience: 'api' | 'mcp';
  ip_hash: string | null;
}
export interface InternalResponse { status: number; body: unknown; headers?: Record<string, string> }

export function core(env: Env) { return env.CORE.get(env.CORE.idFromName('core')); }
export function project(env: Env, id: string) { return env.PROJECT.get(env.PROJECT.idFromName(id)); }

export function ok(requestId: string, data: unknown, meta: Record<string, unknown> = {}, status = 200): InternalResponse {
  return { status, body: { request_id: requestId, data, meta: { server_time: new Date().toISOString(), ...meta } } };
}
export function errorResponse(requestId: string, e: unknown): InternalResponse {
  const err = isApiError(e) ? (e as ApiError) : new ApiError('INTERNAL', 'internal error');
  if (!isApiError(e)) console.error('unhandled', (e as Error)?.stack ?? e);
  const headers: Record<string, string> = {};
  if (err.retryAfter) headers['Retry-After'] = String(err.retryAfter);
  else if (err.status === 429 || err.status === 503) headers['Retry-After'] = '5';
  return { status: err.status, body: err.toBody(requestId), headers };
}

/** Authorise via the core PDP. Returns an AuthCtx bound to the action, project and (if supplied) approval. */
export async function authorize(env: Env, req: InternalRequest, action: string, projectId: string | null, requestId: string, approvalSummary: Record<string, unknown>, taskId: string | null): Promise<AuthCtx> {
  const requestHash = await sha256Hex(canonicalJson({ method: req.method, path: req.path, body: req.body ?? null }));
  const r = await core(env).authorize({
    request_id: requestId, bearer: req.bearer, cookie: req.cookie, csrf: req.csrf, origin_ok: req.origin_ok, method: req.method, audience: req.audience,
    action, project_id: projectId, task_id: taskId, request_hash: requestHash, approval_id: req.headers['x-approval-id'] ?? null, approval_summary: approvalSummary, ip_hash: req.ip_hash,
  });
  return fromWireResult(r);
}

function summarise(route: Route, req: InternalRequest, action: string): Record<string, unknown> {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const cmd = b.command as { executable?: string; args?: string[]; network?: string; network_allowlist?: string[] } | undefined;
  return {
    route: `${route.method} ${route.path}`, path: req.path, action,
    args: cmd ? { executable: cmd.executable, args: (cmd.args ?? []).slice(0, 30) } : Object.fromEntries(Object.entries(b).filter(([k]) => !/key|token|secret|password/i.test(k)).slice(0, 20).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 300) : v])),
    target_commit: b.commit_sha ?? null, external_destinations: cmd?.network === 'allowlist' ? cmd.network_allowlist ?? [] : [],
    estimated_cost: 'FREE FIRST: 0 (reservation checked separately)', expected_impact: route.summary,
  };
}

export async function handleApi(env: Env, req: InternalRequest): Promise<InternalResponse> {
  const requestId = newId('request');
  try {
    const m = matchRoute(req.method, req.path);
    if (!m) throw new ApiError('NOT_FOUND', 'route not found');
    const { route, params } = m;
    const args: RouteArgs = { params, query: req.query, body: req.body, headers: req.headers, raw: req.raw, env };
    const projectId = route.project ? route.project(args) : null;
    if (route.project && !projectId && !route.optionalProject) throw new ApiError('NOT_FOUND', 'not found');
    const action = typeof route.action === 'function' ? route.action(args) : route.action;
    const taskId = params.task_id ?? ((req.body as { task_id?: string } | null)?.task_id ?? null);
    const ctx = await authorize(env, req, action, projectId, requestId, summarise(route, req, action), typeof taskId === 'string' ? taskId : null);
    if (route.device && ctx.principal.kind !== 'device') throw new ApiError('FORBIDDEN', 'device credential required');
    // idempotency for mutating requests (actor + route + key + body hash)
    const mutating = req.method !== 'GET';
    const idemKey = req.headers['idempotency-key'];
    const useIdem = mutating && idemKey && route.idem !== false;
    const bodyHash = useIdem ? await sha256Hex(req.raw ? new Uint8Array(req.raw) : canonicalJson(req.body ?? null)) : '';
    if (useIdem) {
      const st = fromWireResult(await core(env).idemBegin(ctx.principal.id, `${route.method} ${req.path}`, idemKey, bodyHash));
      if (st.state === 'replay') return { status: st.status, body: JSON.parse(st.body), headers: { 'Idempotent-Replayed': 'true' } };
    }
    let res: InternalResponse;
    try {
      let value: unknown;
      if (route.op) value = fromWireResult(await project(env, projectId!).op(route.op, ctx, { params, query: req.query, body: opBody(route, req.body), headers: req.headers, raw: req.raw }));
      else value = fromWireResult(await route.core!(core(env), ctx, args));
      const list = value && typeof value === 'object' && 'items' in (value as object) && 'next_cursor' in (value as object);
      const status = route.method === 'POST' && /\/(projects|rooms|meetings|tasks|workspaces|documents|uploads|invitations|backups|schedules|memory|terminals|artifacts|builds|tests|jobs|pairings)$/.test(route.path) ? 201 : 200;
      res = list ? ok(requestId, (value as { items: unknown[] }).items, { next_cursor: (value as { next_cursor: string | null }).next_cursor, ...Object.fromEntries(Object.entries(value as object).filter(([k]) => k !== 'items' && k !== 'next_cursor')) }, status) : ok(requestId, value, {}, status);
    } catch (e) {
      res = errorResponse(requestId, e);
    }
    if (useIdem) await core(env).idemFinish(ctx.principal.id, `${route.method} ${req.path}`, idemKey, res.status, JSON.stringify(res.body));
    return res;
  } catch (e) {
    return errorResponse(requestId, e);
  }
}

export { projectOf };
