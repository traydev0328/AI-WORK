/**
 * GitHub App broker. Installation tokens are minted per call, scoped to the bound
 * repository, and never returned to AIs. Main merges happen only through the
 * broker after the quality gate. Requires GITHUB_APP_ID + GITHUB_APP_PRIVATE_KEY.
 * (Not verified against a real GitHub account in this environment.)
 */
import { ApiError, v, vId, commitPattern, projectOf } from '@aiw/protocol';
import type { AuthCtx, Env } from './env';
import { core, project } from './api';
import { fromWireResult } from './lib/http';
import type { Route } from './routes';

const API = 'https://api.github.com';
const UA = 'ai-workstation-broker';

function b64url(buf: ArrayBuffer | Uint8Array): string {
  return Buffer.from(buf instanceof Uint8Array ? buf : new Uint8Array(buf)).toString('base64url');
}
function derLen(n: number): Uint8Array {
  if (n < 0x80) return new Uint8Array([n]);
  const bytes: number[] = [];
  while (n > 0) { bytes.unshift(n & 0xff); n >>= 8; }
  return new Uint8Array([0x80 | bytes.length, ...bytes]);
}
function der(tag: number, body: Uint8Array): Uint8Array {
  const l = derLen(body.length);
  const out = new Uint8Array(1 + l.length + body.length);
  out[0] = tag; out.set(l, 1); out.set(body, 1 + l.length);
  return out;
}
/** Wrap a PKCS#1 RSAPrivateKey (GitHub's default PEM) into PKCS#8 for WebCrypto. */
export function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array {
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  const algId = new Uint8Array([0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]);
  const octet = der(0x04, pkcs1);
  const body = new Uint8Array(version.length + algId.length + octet.length);
  body.set(version, 0); body.set(algId, version.length); body.set(octet, version.length + algId.length);
  return der(0x30, body);
}
async function importKey(pem: string): Promise<CryptoKey> {
  const isPkcs1 = pem.includes('BEGIN RSA PRIVATE KEY');
  const b64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  let bytes = new Uint8Array(Buffer.from(b64, 'base64'));
  if (isPkcs1) bytes = new Uint8Array(pkcs1ToPkcs8(bytes));
  return crypto.subtle.importKey('pkcs8', bytes as BufferSource, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
}
export async function appJwt(env: Env): Promise<string> {
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY) throw new ApiError('NOT_CONFIGURED', 'GitHub App is not configured (GITHUB_APP_ID / GITHUB_APP_PRIVATE_KEY secrets). Git operations are unavailable — not simulated.');
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(new TextEncoder().encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const payload = b64url(new TextEncoder().encode(JSON.stringify({ iat: now - 60, exp: now + 540, iss: env.GITHUB_APP_ID })));
  const key = await importKey(env.GITHUB_APP_PRIVATE_KEY);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(sig)}`;
}
async function gh<T>(token: string, method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const r = await fetch(`${API}${path}`, { method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': UA, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 500) }; }
  return { status: r.status, data: data as T };
}
async function installationToken(env: Env, installationId: number, repo: string, permissions: Record<string, string>): Promise<string> {
  const jwt = await appJwt(env);
  const r = await gh<{ token: string; message?: string }>(jwt, 'POST', `/app/installations/${installationId}/access_tokens`, { repositories: [repo.split('/')[1]], permissions });
  if (r.status !== 201) throw new ApiError('FORBIDDEN', `GitHub installation token request failed (${r.status}): ${r.data?.message ?? ''}`);
  return r.data.token;
}
async function binding(env: Env, projectId: string) {
  const b = await core(env).githubBinding(projectId) as { repo_full_name: string; installation_id: number | null; approved_prefix: string; allowed_actions_json: string; status: string } | null;
  if (!b) throw new ApiError('NOT_CONFIGURED', 'no GitHub repository is bound to this project');
  if (!b.installation_id) throw new ApiError('NOT_CONFIGURED', 'binding has no GitHub App installation_id');
  return b;
}
function ghFail(op: string, r: { status: number; data: unknown }): never {
  const msg = (r.data as { message?: string } | null)?.message ?? '';
  throw new ApiError(r.status === 404 ? 'NOT_FOUND' : r.status === 409 || r.status === 422 ? 'CONFLICT' : r.status === 403 ? 'FORBIDDEN' : 'WORKER_UNAVAILABLE', `GitHub ${op} failed (${r.status}) ${msg}`.trim());
}

async function taskOf(env: Env, ctx: AuthCtx, taskId: string) {
  return fromWireResult(await project(env, ctx.project_id!).op('tasks.get', ctx, { params: { task_id: taskId }, query: {}, body: null, headers: {} })) as { id: string; state: string; assignee_id: string | null; branch: string | null; submitted_commit: string | null; reviews: { verdict: string; state: string; commit_sha: string; reviewer_id: string }[] };
}

const P = (a: { body: unknown }) => {
  const id = (a.body as { project_id?: string })?.project_id;
  if (!id) throw new ApiError('VALIDATION_FAILED', 'project_id is required');
  return projectOf(id);
};

export const GIT_ROUTES: Route[] = [
  {
    method: 'POST', path: '/v1/git/verify', action: 'git.read', tag: 'github', summary: 'Verify bound repository is private and reachable', project: P,
    core: async (_c, ctx, a) => {
      const b = await binding(a.env, ctx.project_id!);
      const token = await installationToken(a.env, b.installation_id!, b.repo_full_name, { metadata: 'read' });
      const r = await gh<{ id: number; private: boolean; default_branch: string; full_name: string }>(token, 'GET', `/repos/${b.repo_full_name}`);
      if (r.status !== 200) ghFail('repo lookup', r);
      if (!r.data.private) throw new ApiError('POLICY_BLOCKED', 'repository is public; only approved private repositories may be bound');
      await core(a.env).markGithubVerified(ctx.project_id!, r.data.id);
      return { ok: true, value: { repo_id: r.data.id, full_name: r.data.full_name, private: r.data.private, default_branch: r.data.default_branch, verified_at: new Date().toISOString() } };
    },
  },
  {
    method: 'POST', path: '/v1/git/branches', action: 'git.branch', tag: 'github', summary: 'Create ai/<agent>/<task> branch at a pinned base commit', project: P,
    core: async (_c, ctx, a) => {
      const body = v.object({ project_id: vId(), task_id: vId(), base_sha: v.string({ pattern: commitPattern }) }).parse(a.body);
      const b = await binding(a.env, ctx.project_id!);
      const t = await taskOf(a.env, ctx, body.task_id);
      const agent = t.assignee_id ?? ctx.principal.id;
      const ref = `${b.approved_prefix}${agent}/${t.id}`;
      const token = await installationToken(a.env, b.installation_id!, b.repo_full_name, { contents: 'write' });
      const r = await gh<{ ref: string; object: { sha: string } }>(token, 'POST', `/repos/${b.repo_full_name}/git/refs`, { ref: `refs/heads/${ref}`, sha: body.base_sha });
      if (r.status !== 201) ghFail('create ref', r);
      return { ok: true, value: { ref, base_sha: r.data.object.sha, repository: b.repo_full_name } };
    },
  },
  {
    method: 'POST', path: '/v1/git/pull-requests', action: 'git.pr', tag: 'github', summary: 'Open PR with requirement/summary/verification sections', project: P,
    core: async (_c, ctx, a) => {
      const body = v.object({ project_id: vId(), task_id: vId(), title: v.string({ min: 1, max: 200 }), summary: v.string({ max: 20_000 }), verification: v.optional(v.string({ max: 20_000 })), risks: v.optional(v.string({ max: 5000 })), base: v.optional(v.string({ max: 200 })) }).parse(a.body);
      const b = await binding(a.env, ctx.project_id!);
      const t = await taskOf(a.env, ctx, body.task_id);
      const head = t.branch ?? `${b.approved_prefix}${ctx.principal.id}/${t.id}`;
      const token = await installationToken(a.env, b.installation_id!, b.repo_full_name, { pull_requests: 'write', contents: 'read' });
      const repo = await gh<{ default_branch: string }>(token, 'GET', `/repos/${b.repo_full_name}`);
      const text = `## 요구사항\n작업 ${t.id}\n\n## 변경 요약\n${body.summary}\n\n## 검증 명령·결과\n${body.verification ?? '(미기재)'}\n\n## 리스크\n${body.risks ?? '(미기재)'}\n\n## 관련 작업\n${t.id}`;
      const r = await gh<{ number: number; html_url: string; head: { sha: string } }>(token, 'POST', `/repos/${b.repo_full_name}/pulls`, { title: body.title, head, base: body.base ?? repo.data.default_branch, body: text });
      if (r.status !== 201) ghFail('create pull request', r);
      return { ok: true, value: { number: r.data.number, url: r.data.html_url, head_sha: r.data.head.sha, head } };
    },
  },
  {
    method: 'POST', path: '/v1/git/merge', action: 'git.merge', tag: 'github', summary: 'Broker merge after quality gate (R3: approval for agents)', project: P,
    core: async (_c, ctx, a) => {
      const body = v.object({ project_id: vId(), task_id: vId(), pull_number: v.int({ min: 1 }) }).parse(a.body);
      const b = await binding(a.env, ctx.project_id!);
      const t = await taskOf(a.env, ctx, body.task_id);
      const token = await installationToken(a.env, b.installation_id!, b.repo_full_name, { contents: 'write', pull_requests: 'write', checks: 'read' });
      const pr = await gh<{ head: { sha: string }; mergeable: boolean | null; state: string }>(token, 'GET', `/repos/${b.repo_full_name}/pulls/${body.pull_number}`);
      if (pr.status !== 200) ghFail('get pull request', pr);
      const gate: { check: string; ok: boolean; detail?: string }[] = [];
      gate.push({ check: 'task VERIFIED/COMPLETED', ok: ['VERIFIED', 'COMPLETED'].includes(t.state), detail: t.state });
      gate.push({ check: 'PR head == submitted commit', ok: t.submitted_commit === pr.data.head.sha, detail: `${pr.data.head.sha} vs ${t.submitted_commit}` });
      gate.push({ check: 'independent approval on head', ok: t.reviews.some((r) => r.verdict === 'approve' && r.state === 'VALID' && r.commit_sha === pr.data.head.sha && r.reviewer_id !== t.assignee_id) });
      const checks = await gh<{ check_runs: { name: string; conclusion: string | null; status: string }[] }>(token, 'GET', `/repos/${b.repo_full_name}/commits/${pr.data.head.sha}/check-runs`);
      const runs = checks.status === 200 ? checks.data.check_runs : [];
      gate.push({ check: 'required checks succeeded', ok: runs.length > 0 && runs.every((c) => c.status === 'completed' && (c.conclusion === 'success' || c.conclusion === 'skipped')), detail: runs.map((c) => `${c.name}:${c.conclusion}`).join(', ') || 'no check runs' });
      if (gate.some((g) => !g.ok)) throw new ApiError('POLICY_BLOCKED', '병합 품질 게이트를 통과하지 못했습니다.', { gate });
      const m = await gh<{ merged: boolean; sha: string; message: string }>(token, 'PUT', `/repos/${b.repo_full_name}/pulls/${body.pull_number}/merge`, { sha: pr.data.head.sha, merge_method: 'squash' });
      if (m.status !== 200) ghFail('merge', m);
      return { ok: true, value: { merged: m.data.merged, merge_sha: m.data.sha, gate } };
    },
  },
  {
    method: 'POST', path: '/v1/git/ci/dispatch', action: 'build.request', tag: 'github', summary: 'Dispatch a finite GitHub Actions workflow for a CI job', project: P,
    core: async (_c, ctx, a) => {
      const body = v.object({ project_id: vId(), job_id: vId(), workflow: v.string({ max: 200, pattern: /^[A-Za-z0-9_.-]+\.ya?ml$/ }), ref: v.string({ max: 200 }) }).parse(a.body);
      const b = await binding(a.env, ctx.project_id!);
      const token = await installationToken(a.env, b.installation_id!, b.repo_full_name, { actions: 'write' });
      const r = await gh(token, 'POST', `/repos/${b.repo_full_name}/actions/workflows/${body.workflow}/dispatches`, { ref: body.ref, inputs: { aiw_job_id: body.job_id } });
      if (r.status !== 204) ghFail('workflow dispatch', r);
      await project(a.env, ctx.project_id!).op('github.event', ctx, { params: {}, query: {}, headers: {}, body: { kind: 'dispatched', job_id: body.job_id } });
      return { ok: true, value: { dispatched: true, job_id: body.job_id, note: 'run id is linked when the workflow_run webhook arrives' } };
    },
  },
];

/** Verify X-Hub-Signature-256 over the raw body (constant time). */
export async function verifyWebhook(secret: string, raw: ArrayBuffer, header: string | null): Promise<boolean> {
  if (!header?.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const sig = Buffer.from(header.slice(7), 'hex');
  if (sig.length !== 32) return false;
  return crypto.subtle.verify('HMAC', key, sig, raw);
}
export const WEBHOOK_EVENTS = new Set(['ping', 'push', 'pull_request', 'pull_request_review', 'workflow_run', 'workflow_job', 'check_run', 'check_suite', 'installation', 'installation_repositories']);
