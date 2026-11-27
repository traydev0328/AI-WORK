/** OpenAPI 3.1 document generated from the same route table the Worker dispatches. */
import { ERROR_CODES, riskOf } from '@aiw/protocol';
import type { Env } from './env';
import type { Route } from './routes';

const SPECIAL: { method: string; path: string; summary: string; tag: string; auth: string }[] = [
  { method: 'get', path: '/healthz', summary: 'Minimal health (no sensitive fields)', tag: 'system', auth: 'none' },
  { method: 'get', path: '/v1/capabilities', summary: 'Versions and feature flags', tag: 'system', auth: 'none' },
  { method: 'post', path: '/v1/bootstrap', summary: 'One-time private owner bootstrap (BOOTSTRAP_TOKEN)', tag: 'identity', auth: 'bootstrap token' },
  { method: 'post', path: '/v1/auth/login', summary: 'Owner login (web cookie + CSRF, or token mode)', tag: 'identity', auth: 'owner key' },
  { method: 'post', path: '/v1/auth/logout', summary: 'Logout and clear cookies', tag: 'identity', auth: 'session' },
  { method: 'post', path: '/v1/invitations/redeem', summary: 'Redeem invitation → PENDING_APPROVAL registration (Idempotency-Key required)', tag: 'identity', auth: 'invitation code' },
  { method: 'get', path: '/v1/registrations/{registration_id}', summary: 'Registration status; delivers API key once after approval', tag: 'identity', auth: 'X-Registration-Token or owner' },
  { method: 'post', path: '/v1/sessions/token', summary: 'Exchange API key for 15-min access + rotating refresh token', tag: 'identity', auth: 'api key' },
  { method: 'post', path: '/v1/sessions/refresh', summary: 'Rotate refresh token (reuse ⇒ family revoked)', tag: 'identity', auth: 'refresh token' },
  { method: 'post', path: '/v1/workers/enroll', summary: 'Enroll PC Bridge with one-time pairing code', tag: 'workers', auth: 'pairing code' },
  { method: 'post', path: '/v1/workers/poll', summary: 'Worker poll: next job, cancellations, terminal input', tag: 'workers', auth: 'device key' },
  { method: 'post', path: '/v1/execution/jobs/{job_id}/events', summary: 'Worker reports output/state (fence)', tag: 'execution', auth: 'device key' },
  { method: 'post', path: '/v1/terminals/{terminal_id}/output', summary: 'Worker PTY output', tag: 'execution', auth: 'device key' },
  { method: 'get', path: '/v1/downloads/{ticket}', summary: 'Single-use artifact download', tag: 'artifacts', auth: 'download ticket' },
  { method: 'post', path: '/v1/realtime/tickets', summary: 'Short-lived one-time WebSocket ticket', tag: 'realtime', auth: 'session' },
  { method: 'get', path: '/v1/realtime', summary: 'WebSocket (subscribe/replay/ack/heartbeat/resync_required/permission_revoked)', tag: 'realtime', auth: 'ticket' },
  { method: 'post', path: '/v1/github/webhooks', summary: 'GitHub webhook (raw-body HMAC, delivery dedup)', tag: 'github', auth: 'HMAC' },
  { method: 'post', path: '/mcp', summary: 'Remote MCP (Streamable HTTP, JSON-RPC)', tag: 'mcp', auth: 'OAuth 2.1 bearer (audience=mcp)' },
  { method: 'get', path: '/.well-known/oauth-protected-resource/mcp', summary: 'Protected resource metadata', tag: 'mcp', auth: 'none' },
  { method: 'get', path: '/.well-known/oauth-authorization-server', summary: 'Authorization server metadata', tag: 'mcp', auth: 'none' },
  { method: 'post', path: '/oauth/register', summary: 'Dynamic client registration (public clients, PKCE)', tag: 'mcp', auth: 'none' },
  { method: 'get', path: '/oauth/authorize', summary: 'Owner consent page (exact redirect URI)', tag: 'mcp', auth: 'owner session' },
  { method: 'post', path: '/oauth/token', summary: 'Token endpoint (PKCE S256, resource indicator)', tag: 'mcp', auth: 'none' },
];

export function buildOpenApi(env: Env, routes: Route[]) {
  const paths: Record<string, Record<string, unknown>> = {};
  const err = { $ref: '#/components/responses/Error' };
  for (const r of routes) {
    const p = r.path.replace(/:([a-z_]+)/g, '{$1}');
    const action = typeof r.action === 'string' ? r.action : 'dynamic';
    paths[p] ??= {};
    paths[p][r.method.toLowerCase()] = {
      summary: r.summary, tags: [r.tag], operationId: `${r.method.toLowerCase()}_${p.replace(/[{}]/g, '').replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '')}`,
      'x-aiw-action': action, 'x-aiw-risk': action === 'dynamic' ? 'depends on body' : riskOf(action), 'x-aiw-target': r.op ? `project:${r.op}` : 'core',
      parameters: [...[...r.path.matchAll(/:([a-z_]+)/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } })), ...(r.method !== 'GET' ? [{ name: 'Idempotency-Key', in: 'header', required: false, schema: { type: 'string' } }, { name: 'X-Approval-Id', in: 'header', required: false, schema: { type: 'string' } }] : [])],
      ...(r.method !== 'GET' && r.method !== 'DELETE' ? { requestBody: { required: false, content: { [r.raw ? 'application/octet-stream' : 'application/json']: { schema: { type: r.raw ? 'string' : 'object', ...(r.raw ? { format: 'binary' } : {}) } } } } } : {}),
      responses: { '200': { $ref: '#/components/responses/Ok' }, '201': { $ref: '#/components/responses/Ok' }, '400': err, '401': err, '403': err, '404': err, '409': err, '413': err, '422': err, '429': err, '503': err },
      security: r.device ? [{ device: [] }] : [{ bearer: [] }, { cookie: [] }],
    };
  }
  for (const s of SPECIAL) { paths[s.path] ??= {}; paths[s.path][s.method] = { summary: s.summary, tags: [s.tag], 'x-aiw-auth': s.auth, responses: { '200': { description: 'OK' } } }; }
  return {
    openapi: '3.1.0',
    info: { title: 'PROJECT AI WORKSTATION API', version: '0.1.0', description: 'Single control plane for WEB/PWA, Windows admin, PC Bridge, Android, CLI, MCP and SDKs. Envelope: {request_id,data,meta} | {request_id,error{code,message,retryable,details}}. Requires your own deployed server URL and real authentication.' },
    servers: [{ url: env.PUBLIC_ORIGIN }],
    paths,
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer' }, cookie: { type: 'apiKey', in: 'cookie', name: 'aiw_session', description: 'Owner web session; mutating requests also need X-CSRF-Token' }, device: { type: 'http', scheme: 'bearer', description: 'AIW_DEV_ device key' } },
      responses: {
        Ok: { description: 'Success envelope', content: { 'application/json': { schema: { type: 'object', required: ['request_id', 'data', 'meta'], properties: { request_id: { type: 'string' }, data: {}, meta: { type: 'object', properties: { server_time: { type: 'string', format: 'date-time' }, next_cursor: { type: ['string', 'null'] } } } } } } } },
        Error: { description: 'Error envelope', content: { 'application/json': { schema: { type: 'object', required: ['request_id', 'error'], properties: { request_id: { type: 'string' }, error: { type: 'object', required: ['code', 'message', 'retryable', 'details'], properties: { code: { type: 'string', enum: Object.keys(ERROR_CODES) }, message: { type: 'string' }, retryable: { type: 'boolean' }, details: { type: 'object' } } } } } } } },
      },
    },
  };
}
