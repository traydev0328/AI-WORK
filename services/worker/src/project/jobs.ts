/** Execution broker: structured command specs, routing to approved workers, leases/fences, output, cancellation, tests, terminals. */
import { ApiError, maskSecrets, newProjectScopedId, normalizeWorkspacePath, v, vId, commitPattern } from '@aiw/protocol';
import type { AuthCtx } from '../env';
import { clampInt, json, nowIso, parseJson, sha256 } from '../lib/util';
import { actorOf, can, SYSTEM, type Handler, type P } from './ctx';
import { createTaskInternal, loadTask, setState } from './tasks';

const SHELLS = new Set(['sh', 'bash', 'zsh', 'cmd', 'cmd.exe', 'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe']);
const JOB_LEASE_MS = 120_000;
const MAX_OUTPUT_DEFAULT = 2 * 1024 * 1024;

export const commandSpecSchema = v.object({
  executable: v.string({ min: 1, max: 260, pattern: /^[A-Za-z0-9_.\-+]+$/ }),
  args: v.array(v.string({ max: 4000 }), { max: 200 }),
  cwd: v.optional(v.string({ max: 1024 })),
  env_refs: v.optional(v.array(v.string({ max: 80, pattern: /^[A-Z][A-Z0-9_]{0,79}$/ }), { max: 40 })),
  timeout_seconds: v.optional(v.int({ min: 1, max: 6 * 3600 })),
  max_output_bytes: v.optional(v.int({ min: 1024, max: 16 * 1024 * 1024 })),
  network: v.optional(v.enum(['none', 'package_registries', 'allowlist'] as const)),
  network_allowlist: v.optional(v.array(v.string({ max: 200 }), { max: 20 })),
  cpu_percent: v.optional(v.int({ min: 1, max: 100 })),
  memory_mb: v.optional(v.int({ min: 64, max: 65_536 })),
  storage_mb: v.optional(v.int({ min: 16, max: 512_000 })),
  expected_artifacts: v.optional(v.array(v.string({ max: 300 }), { max: 50 })),
});

export const jobSchema = v.object({
  kind: v.enum(['execution', 'build', 'test', 'ci'] as const),
  recipe: v.optional(v.string({ max: 120 })),
  command: commandSpecSchema,
  commit_sha: v.optional(v.string({ pattern: commitPattern, max: 64 })),
  task_id: v.optional(vId()),
  workspace_id: v.optional(vId()),
  requires: v.optional(v.object({ platform: v.optional(v.enum(['windows', 'linux', 'macos'] as const)), capabilities: v.optional(v.array(v.string({ max: 64 }), { max: 20 })), gpu: v.optional(v.bool()), worker_id: v.optional(vId()) })),
  untrusted: v.optional(v.bool()),
  test_suite: v.optional(v.string({ max: 120 })),
});

/** The Worker uses this to choose the policy action before authorisation (shell strings & untrusted code are R4). */
export function jobAction(body: unknown): string {
  const b = body as { untrusted?: boolean; command?: { executable?: string; args?: string[] } } | null;
  const exe = (b?.command?.executable ?? '').toLowerCase();
  const shellString = SHELLS.has(exe) && (b?.command?.args ?? []).some((x) => ['-c', '/c', '-command', '-encodedcommand'].includes(x.toLowerCase()));
  if (b?.untrusted || shellString) return 'execution.untrusted';
  const kind = (body as { kind?: string })?.kind;
  return kind === 'build' || kind === 'ci' ? 'build.request' : kind === 'test' ? 'test.request' : 'execution.request';
}

interface JobRow { id: string; task_id: string | null; kind: string; recipe: string | null; command_json: string; commit_sha: string | null; policy_version: number; state: string; state_reason: string | null; worker_id: string | null; fence: number; lease_expires_at: number | null; requires_json: string; untrusted: number; limits_json: string; exit_code: number | null; started_at: string | null; finished_at: string | null; termination_reason: string | null; output_hash: string | null; output_bytes: number; output_truncated: number; masked_count: number; created_by: string; created_at: string; cancel_requested_at: number | null; reservation_ids_json: string; external_run_id: string | null; routing_json: string | null; expected_artifacts_json: string; duration_ms: number | null }

export function jobView(j: JobRow, withCommand = true) {
  return {
    id: j.id, task_id: j.task_id, kind: j.kind, recipe: j.recipe, ...(withCommand ? { command: parseJson(j.command_json, {}) } : {}), commit_sha: j.commit_sha, state: j.state, state_reason: j.state_reason,
    worker_id: j.worker_id, fence: j.fence, requires: parseJson(j.requires_json, {}), untrusted: !!j.untrusted, limits: parseJson(j.limits_json, {}), exit_code: j.exit_code,
    started_at: j.started_at, finished_at: j.finished_at, duration_ms: j.duration_ms, termination_reason: j.termination_reason, output_hash: j.output_hash, output_bytes: j.output_bytes,
    output_truncated: !!j.output_truncated, masked_secrets: j.masked_count, created_by: j.created_by, created_at: j.created_at, cancel_requested: !!j.cancel_requested_at,
    external_run_id: j.external_run_id, routing: parseJson(j.routing_json, null), expected_artifacts: parseJson(j.expected_artifacts_json, []),
    test_summary: null as unknown,
  };
}
function load(p: P, id: string): JobRow {
  const j = p.sql.one<JobRow>('SELECT * FROM jobs WHERE id=?', id);
  if (!j) throw new ApiError('NOT_FOUND', 'job not found');
  return j;
}
function setJobState(p: P, j: JobRow, state: string, actor: { kind: string; id: string; display_name?: string }, reason: string | null = null): void {
  p.sql.run('UPDATE jobs SET state=?, state_reason=COALESCE(?,state_reason) WHERE id=?', state, reason, j.id);
  p.emit('job.state_changed', actor, { job_id: j.id, task_id: j.task_id, kind: j.kind, from: j.state, to: state, reason });
  j.state = state;
}
async function settle(p: P, j: JobRow): Promise<void> {
  const ids = parseJson<string[]>(j.reservation_ids_json, []);
  for (const r of ids) await p.core().settleReservation(r, r.includes('runtime') ? (j.duration_ms ?? 0) / 1000 : null);
}

function testSummary(p: P, jobId: string) {
  const rows = p.sql.all<{ outcome: string; n: number }>('SELECT outcome, COUNT(*) AS n FROM test_results WHERE job_id=? GROUP BY outcome', jobId);
  if (!rows.length) return null;
  const by = Object.fromEntries(rows.map((r) => [r.outcome, r.n]));
  return { passed: by.passed ?? 0, failed: by.failed ?? 0, skipped: by.skipped ?? 0, flaky: by.flaky ?? 0, total: rows.reduce((n, r) => n + r.n, 0) };
}

export const jobHandlers: Record<string, Handler> = {
  'jobs.create': async (p, ctx, a) => {
    const b = jobSchema.parse(a.body);
    if (p.stopped()) throw new ApiError('STOPPED', 'project is stopped');
    if (b.command.cwd) b.command.cwd = normalizeWorkspacePath(b.command.cwd);
    for (const h of b.command.network_allowlist ?? []) {
      // SSRF defence: destinations must be public DNS names; IP literals, localhost, metadata and private suffixes are refused
      const host = h.toLowerCase().trim();
      if (!/^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/.test(host) || /^(localhost|metadata\.google\.internal)$/.test(host) || /\.(local|internal|localhost|lan|home|corp)$/.test(host)) {
        p.count('ssrf_blocked');
        throw new ApiError('POLICY_BLOCKED', `network destination not allowed: ${h} (public DNS hostnames only; no IPs/internal names)`);
      }
    }
    if (b.task_id) loadTask(p, b.task_id);
    const exe = b.command.executable.toLowerCase();
    const shellString = SHELLS.has(exe) && b.command.args.some((x) => ['-c', '/c', '-command', '-encodedcommand'].includes(x.toLowerCase()));
    const untrusted = !!b.untrusted || shellString;
    if (untrusted && ctx.action !== 'execution.untrusted') throw new ApiError('APPROVAL_REQUIRED', 'untrusted/shell execution requires the execution.untrusted approval flow');
    const id = newProjectScopedId('job', p.projectId);
    // FREE FIRST reservations (atomic in core). CI on GitHub-hosted runners is UNKNOWN-cost by default → held.
    const reservations: string[] = [];
    const reserve = async (resource: string, amount: number) => {
      const r = (await p.core().reserveBudget(resource, amount, id)) as import('../lib/util').Result<{ reservation_id: string | null }>;
      if (!r.ok) {
        for (const x of reservations) await p.core().settleReservation(x, 0);
        await p.core().recordAudit({ actor_kind: ctx.principal.kind, actor_id: ctx.principal.id, action: 'budget.reserve', project_id: p.projectId, resource: `${resource}:${id}`, decision: 'DENY', code: r.error.code, request_id: ctx.request_id });
        throw new ApiError(r.error.code, r.error.message, r.error.details);
      }
      if (r.value.reservation_id) reservations.push(r.value.reservation_id);
    };
    const timeout = b.command.timeout_seconds ?? 900;
    if (b.kind === 'ci') await reserve('github_actions_minutes', Math.ceil(timeout / 60));
    else { await reserve('execution_jobs', 1); await reserve('pc_runtime_seconds', timeout); }
    // routing: only approved workers with verified capability / isolation
    const workers = (await p.core().eligibleWorkers(p.projectId)) as { id: string; platform: string; capabilities: string[]; isolation: Record<string, unknown>; online: boolean }[];
    const req: { platform?: string; worker_id?: string; capabilities?: string[]; gpu?: boolean } = b.requires ?? {};
    const matching = workers.filter((w) => (!req.platform || w.platform === req.platform) && (!req.worker_id || w.id === req.worker_id) && (req.capabilities ?? []).every((c) => w.capabilities.includes(c)) && (!req.gpu || w.capabilities.includes('gpu')) && (!untrusted || (w.isolation as { verified?: boolean }).verified === true));
    let state = 'QUEUED';
    let reason: string | null = null;
    if (b.kind !== 'ci') {
      if (untrusted && !workers.some((w) => (w.isolation as { verified?: boolean }).verified === true)) { state = 'BLOCKED'; reason = 'ISOLATION_REQUIRED: no worker with a verified isolation boundary (VM/container) — untrusted code is never run unisolated'; }
      else if (!matching.length) { state = 'WAITING_WORKER'; reason = 'no approved worker matches platform/capabilities'; }
      else if (!matching.some((w) => w.online)) { state = 'WAITING_WORKER'; reason = 'matching worker is offline'; }
    } else { state = 'WAITING_WORKER'; reason = 'GitHub CI dispatch requires a configured GitHub App binding'; }
    const routing = { considered: workers.length, matching: matching.map((w) => ({ id: w.id, online: w.online, platform: w.platform })), rule: b.kind === 'build' ? 'finite CI preferred; PC when required' : 'approved PC worker', fallback: b.kind === 'build' ? 'ci' : null };
    const limits = { timeout_seconds: timeout, max_output_bytes: b.command.max_output_bytes ?? MAX_OUTPUT_DEFAULT, network: b.command.network ?? 'none', cpu_percent: b.command.cpu_percent ?? 60, memory_mb: b.command.memory_mb ?? 4096, storage_mb: b.command.storage_mb ?? 10_240 };
    p.sql.run('INSERT INTO jobs(id,task_id,kind,recipe,command_json,commit_sha,policy_version,state,state_reason,requires_json,untrusted,limits_json,created_by,created_at,reservation_ids_json,routing_json,expected_artifacts_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, b.task_id ?? null, b.kind, b.recipe ?? b.test_suite ?? null, json({ ...b.command, workspace_id: b.workspace_id ?? null, test_suite: b.test_suite ?? null }), b.commit_sha ?? null, ctx.policy_version, state, reason, json(req), untrusted ? 1 : 0, json(limits), ctx.principal.id, nowIso(), json(reservations), json(routing), json(b.command.expected_artifacts ?? []));
    p.emit('job.created', actorOf(ctx), { job_id: id, task_id: b.task_id ?? null, kind: b.kind, state, reason, untrusted });
    if (state === 'BLOCKED') for (const r of reservations) await p.core().settleReservation(r, 0);
    if (b.task_id && b.kind === 'test') {
      const t = loadTask(p, b.task_id);
      if (['RUNNING', 'REVIEWING'].includes(t.state)) setState(p, t, 'TESTING', actorOf(ctx), { job_id: id });
    }
    p.count('jobs_' + b.kind);
    return jobView(load(p, id));
  },
  'jobs.list': (p, _ctx, a) => {
    const limit = clampInt(a.query.limit, 1, 200, 100);
    const rows = a.query.state ? p.sql.all<JobRow>('SELECT * FROM jobs WHERE state=? ORDER BY created_at DESC LIMIT ?', a.query.state, limit) : a.query.kind ? p.sql.all<JobRow>('SELECT * FROM jobs WHERE kind=? ORDER BY created_at DESC LIMIT ?', a.query.kind, limit) : p.sql.all<JobRow>('SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?', limit);
    return rows.map((j) => ({ ...jobView(j), test_summary: testSummary(p, j.id) }));
  },
  'jobs.get': (p, _ctx, a) => {
    const j = load(p, a.params.job_id);
    return { ...jobView(j), test_summary: testSummary(p, j.id), tests: p.sql.all('SELECT suite, case_id, outcome, duration_ms, message FROM test_results WHERE job_id=? ORDER BY suite, case_id LIMIT 2000', j.id), artifacts: p.sql.all('SELECT id, name, size, sha256 FROM artifacts WHERE job_id=?', j.id) };
  },
  'jobs.output': (p, _ctx, a) => {
    load(p, a.params.job_id);
    const after = clampInt(a.query.after_seq, 0, 1e12, 0);
    const limit = clampInt(a.query.limit, 1, 2000, 500);
    return p.sql.all('SELECT seq, channel, data, at FROM job_output WHERE job_id=? AND seq > ? ORDER BY seq LIMIT ?', a.params.job_id, after, limit);
  },
  'jobs.cancel': (p, ctx, a) => {
    const b = v.object({ reason: v.string({ min: 1, max: 500 }) }).parse(a.body);
    const j = load(p, a.params.job_id);
    if (j.created_by !== ctx.principal.id && !can(ctx, 'execution.cancel')) throw new ApiError('FORBIDDEN', 'cannot cancel this job');
    if (['SUCCEEDED', 'FAILED', 'STOP_CONFIRMED', 'TIMED_OUT', 'CANCEL_UNSUPPORTED'].includes(j.state)) throw new ApiError('INVALID_TRANSITION', `job is ${j.state}`);
    if (['QUEUED', 'WAITING_WORKER', 'BLOCKED', 'BLOCKED_TOOLCHAIN'].includes(j.state)) {
      setJobState(p, j, 'STOP_CONFIRMED', actorOf(ctx), `canceled before start: ${b.reason}`);
      p.sql.run('UPDATE jobs SET finished_at=?, termination_reason=? WHERE id=?', nowIso(), 'canceled_before_start', j.id);
      return jobView(load(p, j.id));
    }
    p.sql.run('UPDATE jobs SET cancel_requested_at=? WHERE id=?', Date.now(), j.id);
    setJobState(p, j, 'CANCEL_REQUESTED', actorOf(ctx), b.reason);
    p.emit('job.cancel_requested', actorOf(ctx), { job_id: j.id, worker_id: j.worker_id });
    void p.scheduleAlarm(60_000);
    return { ...jobView(load(p, j.id)), note: '작업자에게 취소가 요청되었습니다. 실제 프로세스 종료가 확인되면 STOP_CONFIRMED로 바뀝니다.' };
  },
  'jobs.rerun': async (p, ctx, a) => {
    const j = load(p, a.params.job_id);
    const cmd = parseJson<Record<string, unknown>>(j.command_json, {});
    const { workspace_id, test_suite, ...command } = cmd as { workspace_id?: string; test_suite?: string };
    return jobHandlers['jobs.create'](p, ctx, { ...a, body: { kind: j.kind, recipe: j.recipe ?? undefined, command, commit_sha: j.commit_sha ?? undefined, task_id: j.task_id ?? undefined, workspace_id: workspace_id ?? undefined, test_suite: test_suite ?? undefined, requires: parseJson(j.requires_json, {}), untrusted: !!j.untrusted } });
  },
};

// ───────────── device-facing (PC Bridge) ─────────────
export async function workerPoll(p: P, ctx: AuthCtx, info: { capabilities: string[]; isolation: Record<string, unknown>; platform: string }, wantJob: boolean) {
  const now = Date.now();
  const cancels = p.sql.all<{ id: string; fence: number }>("SELECT id, fence FROM jobs WHERE worker_id=? AND state='CANCEL_REQUESTED'", ctx.principal.id);
  const terminals = p.sql.all<{ id: string; state: string; workspace_id: string | null; shell: string | null; cols: number; rows: number; input_delivered_seq: number }>("SELECT * FROM terminals WHERE worker_id=? AND kind='PTY' AND state IN ('STARTING','CONNECTED','STOP_PENDING')", ctx.principal.id);
  const termInputs = terminals.map((t) => ({ terminal_id: t.id, state: t.state, shell: t.shell, cols: t.cols, rows: t.rows, workspace_id: t.workspace_id, inputs: p.sql.all<{ seq: number; data: string }>("SELECT seq, data FROM terminal_events WHERE terminal_id=? AND channel='stdin' AND seq > ? ORDER BY seq LIMIT 200", t.id, t.input_delivered_seq) }));
  for (const t of termInputs) if (t.inputs.length) p.sql.run('UPDATE terminals SET input_delivered_seq=? WHERE id=?', t.inputs[t.inputs.length - 1].seq, t.terminal_id);
  let job: unknown = null;
  if (wantJob && !p.stopped()) {
    const candidates = p.sql.all<JobRow>("SELECT * FROM jobs WHERE state IN ('QUEUED','WAITING_WORKER') AND kind != 'ci' ORDER BY created_at LIMIT 50");
    for (const j of candidates) {
      const req = parseJson<{ platform?: string; capabilities?: string[]; gpu?: boolean; worker_id?: string }>(j.requires_json, {});
      if (req.worker_id && req.worker_id !== ctx.principal.id) continue;
      if (req.platform && req.platform !== info.platform) continue;
      if (!(req.capabilities ?? []).every((c) => info.capabilities.includes(c))) continue;
      if (req.gpu && !info.capabilities.includes('gpu')) continue;
      if (j.untrusted && (info.isolation as { verified?: boolean }).verified !== true) continue; // PC-004
      if (j.task_id) { const t = p.sql.one<{ stopped: number }>('SELECT stopped FROM tasks WHERE id=?', j.task_id); if (t?.stopped) continue; }
      const fence = j.fence + 1;
      const n = p.sql.run("UPDATE jobs SET state='CLAIMED', worker_id=?, fence=?, lease_expires_at=?, state_reason=NULL WHERE id=? AND state IN ('QUEUED','WAITING_WORKER')", ctx.principal.id, fence, now + JOB_LEASE_MS, j.id);
      if (n < 1) continue;
      p.emit('job.claimed', actorOf(ctx), { job_id: j.id, worker_id: ctx.principal.id, fence });
      const fresh = load(p, j.id);
      job = { ...jobView(fresh), command: parseJson(fresh.command_json, {}), lease_expires_at: nowIso(now + JOB_LEASE_MS) };
      void p.scheduleAlarm(JOB_LEASE_MS + 1000);
      break;
    }
  }
  return { project_id: p.projectId, job, cancel: cancels, terminals: termInputs, project_stopped: p.stopped() };
}

const eventSchema = v.object({
  fence: v.int({ min: 1 }),
  output: v.optional(v.array(v.object({ seq: v.int({ min: 1 }), channel: v.enum(['stdout', 'stderr', 'system'] as const), data: v.string({ max: 256_000 }) }), { max: 200 })),
  state: v.optional(v.enum(['RUNNING', 'SUCCEEDED', 'FAILED', 'TIMED_OUT', 'STOP_CONFIRMED', 'STOP_UNCONFIRMED', 'CANCEL_UNSUPPORTED', 'BLOCKED_TOOLCHAIN'] as const)),
  exit_code: v.optional(v.nullable(v.int({ min: -2147483648, max: 4294967295 }))),
  termination_reason: v.optional(v.string({ max: 200 })),
  output_sha256: v.optional(v.string({ max: 64 })),
  duration_ms: v.optional(v.int({ min: 0 })),
  tests: v.optional(v.array(v.object({ suite: v.string({ max: 200 }), case_id: v.string({ max: 400 }), outcome: v.enum(['passed', 'failed', 'skipped', 'flaky'] as const), duration_ms: v.optional(v.int({ min: 0 })), message: v.optional(v.string({ max: 4000 })) }), { max: 5000 })),
  masked_count: v.optional(v.int({ min: 0 })),
  toolchain: v.optional(v.record({ maxKeys: 30 })),
});

export async function jobEvent(p: P, ctx: AuthCtx, jobId: string, body: unknown) {
  const b = eventSchema.parse(body);
  const j = load(p, jobId);
  if (j.worker_id !== ctx.principal.id) { await p.core().recordAudit({ actor_kind: 'device', actor_id: ctx.principal.id, action: 'worker.run', project_id: p.projectId, resource: jobId, decision: 'DENY', code: 'FORBIDDEN', request_id: ctx.request_id }); throw new ApiError('FORBIDDEN', 'job is leased to another worker'); }
  if (b.fence !== j.fence) throw new ApiError('FENCE_MISMATCH', 'stale job fence', { current_fence: j.fence });
  if (['SUCCEEDED', 'FAILED', 'TIMED_OUT', 'STOP_CONFIRMED', 'CANCEL_UNSUPPORTED'].includes(j.state)) throw new ApiError('INVALID_TRANSITION', `job already ${j.state}`);
  const limits = parseJson<{ max_output_bytes: number }>(j.limits_json, { max_output_bytes: MAX_OUTPUT_DEFAULT });
  let masked = b.masked_count ?? 0;
  const finished = b.state && b.state !== 'RUNNING';
  const result = p.sql.tx(() => {
    let bytes = j.output_bytes;
    let truncated = !!j.output_truncated;
    for (const o of b.output ?? []) {
      if (bytes >= limits.max_output_bytes) { truncated = true; break; }
      const m = maskSecrets(o.data);
      masked += m.masked;
      const data = m.text.slice(0, limits.max_output_bytes - bytes);
      bytes += data.length;
      p.sql.run('INSERT OR IGNORE INTO job_output(job_id,seq,channel,data,at) VALUES(?,?,?,?,?)', j.id, o.seq, o.channel, data, nowIso());
    }
    if (b.output?.length) p.emit('job.output', actorOf(ctx), { job_id: j.id, chunks: b.output.length, last_seq: b.output[b.output.length - 1].seq });
    p.sql.run('UPDATE jobs SET output_bytes=?, output_truncated=?, masked_count=?, lease_expires_at=? WHERE id=?', bytes, truncated ? 1 : 0, masked, Date.now() + JOB_LEASE_MS, j.id);
    if (masked > (j.masked_count ?? 0)) p.count('secrets_masked', masked - j.masked_count);
    for (const t of b.tests ?? []) p.sql.run('INSERT OR REPLACE INTO test_results(job_id,suite,case_id,outcome,duration_ms,message) VALUES(?,?,?,?,?,?)', j.id, t.suite, t.case_id, t.outcome, t.duration_ms ?? null, t.message ? maskSecrets(t.message).text : null);
    if (b.state === 'RUNNING' && ['CLAIMED'].includes(j.state)) { p.sql.run('UPDATE jobs SET started_at=? WHERE id=?', nowIso(), j.id); setJobState(p, j, 'RUNNING', actorOf(ctx)); }
    if (finished) {
      const all = p.sql.all<{ data: string }>('SELECT data FROM job_output WHERE job_id=? ORDER BY seq', j.id).map((r) => r.data).join('');
      const serverHash = sha256(all);
      p.sql.run('UPDATE jobs SET exit_code=?, finished_at=?, termination_reason=?, output_hash=?, duration_ms=? WHERE id=?', b.exit_code ?? null, nowIso(), b.termination_reason ?? null, serverHash, b.duration_ms ?? null, j.id);
      setJobState(p, j, b.state!, actorOf(ctx), b.termination_reason ?? null);
      if (b.state === 'BLOCKED_TOOLCHAIN') p.count('toolchain_blocked');
    }
    return null;
  });
  void result;
  if (finished) {
    const fresh = load(p, j.id);
    await settle(p, fresh);
    p.count(fresh.state === 'SUCCEEDED' ? 'jobs_succeeded' : 'jobs_failed');
    if (fresh.duration_ms) p.sample(`${fresh.kind}_duration_s`, fresh.duration_ms / 1000);
    // failed tests → visible failure + automatic fix task (IDE_GIT-012)
    const ts = testSummary(p, j.id);
    if (fresh.task_id && (fresh.kind === 'test' || fresh.kind === 'build') && (fresh.state === 'FAILED' || (ts && ts.failed > 0))) {
      p.sql.tx(() => {
        const t = loadTask(p, fresh.task_id!);
        if (t.state === 'TESTING') setState(p, t, 'FIX_REQUIRED', SYSTEM, { job_id: j.id });
        const failing = p.sql.all<{ suite: string; case_id: string }>("SELECT suite, case_id FROM test_results WHERE job_id=? AND outcome='failed' LIMIT 20", j.id);
        const fix = createTaskInternal(p, { ...ctx, principal: { kind: 'owner', id: 'system', display_name: 'SYSTEM' } }, {
          title: `수정: ${t.title} — ${fresh.kind} 실패`, objective: `작업 ${t.id}의 ${fresh.kind} job ${j.id}가 실패했습니다 (exit ${fresh.exit_code ?? 'n/a'}). 실패 원인을 재현·수정하고 동일 테스트를 재실행하세요.`,
          acceptance_criteria: ['동일 실패 테스트 재실행 통과', '다른 AI의 검토 승인', ...failing.map((f) => `${f.suite} › ${f.case_id} 통과`)].slice(0, 40), parent_id: t.id, origin: `job:${j.id}`, required_capabilities: parseJson<string[]>(t.required_caps_json, []),
        });
        p.emit('task.created', SYSTEM, { task_id: fix.id, auto_fix_for: t.id, job_id: j.id });
      });
    } else if (fresh.task_id && fresh.kind === 'test' && fresh.state === 'SUCCEEDED') {
      const t = loadTask(p, fresh.task_id);
      if (t.state === 'TESTING') p.sql.tx(() => setState(p, t, 'REVIEWING', SYSTEM, { job_id: j.id }));
    }
  }
  const cur = load(p, j.id);
  return { job_id: j.id, state: cur.state, cancel_requested: !!cur.cancel_requested_at, output_bytes: cur.output_bytes, truncated: !!cur.output_truncated, project_stopped: p.stopped() };
}

/** Alarm: expire job leases from silent workers; cancellations without confirmation become STOP_UNCONFIRMED. */
export function sweepJobs(p: P): number {
  const now = Date.now();
  let n = 0;
  for (const j of p.sql.all<JobRow>("SELECT * FROM jobs WHERE state IN ('CLAIMED','RUNNING','CANCEL_REQUESTED') AND lease_expires_at IS NOT NULL AND lease_expires_at < ?", now)) {
    p.sql.tx(() => {
      if (j.state === 'CANCEL_REQUESTED') setJobState(p, j, 'STOP_UNCONFIRMED', SYSTEM, 'worker did not confirm process termination');
      else setJobState(p, j, 'STOP_UNCONFIRMED', SYSTEM, 'worker heartbeat lost; process state unknown (not re-run automatically)');
      p.sql.run('UPDATE jobs SET finished_at=?, termination_reason=? WHERE id=?', nowIso(), 'lease_expired', j.id);
      p.count('stop_unconfirmed');
    });
    n++;
  }
  for (const j of p.sql.all<JobRow>("SELECT * FROM jobs WHERE state='CANCEL_REQUESTED' AND cancel_requested_at < ? AND worker_id IS NULL", now - 60_000)) {
    setJobState(p, j, 'STOP_CONFIRMED', SYSTEM, 'never started');
    n++;
  }
  return n;
}

// ───────────── terminals ─────────────
export const terminalHandlers: Record<string, Handler> = {
  'terminals.open': async (p, ctx, a) => {
    const b = v.object({ kind: v.enum(['PTY', 'CI'] as const), worker_id: v.optional(vId()), workspace_id: v.optional(vId()), job_id: v.optional(vId()), shell: v.optional(v.enum(['powershell', 'pwsh', 'cmd', 'bash', 'sh', 'zsh'] as const)), cols: v.optional(v.int({ min: 20, max: 500 })), rows: v.optional(v.int({ min: 5, max: 200 })) }).parse(a.body);
    const id = newProjectScopedId('terminal', p.projectId);
    if (b.kind === 'CI') {
      if (!b.job_id) throw new ApiError('VALIDATION_FAILED', 'job_id is required for CI log terminals');
      load(p, b.job_id);
      p.sql.run("INSERT INTO terminals(id,kind,job_id,state,created_by,created_at) VALUES(?,'CI',?,'READ_ONLY',?,?)", id, b.job_id, ctx.principal.id, nowIso());
    } else {
      if (!b.worker_id) throw new ApiError('VALIDATION_FAILED', 'worker_id is required for an interactive PTY');
      if (p.stopped()) throw new ApiError('STOPPED', 'project is stopped');
      const info = (await p.core().workerInfo(b.worker_id)) as { allowed_projects: string[]; capabilities: string[]; isolation: Record<string, unknown>; platform: string; online: boolean } | null;
      if (!info || !info.allowed_projects.includes(p.projectId)) throw new ApiError('NOT_FOUND', 'worker not available for this project');
      if (!info.capabilities.includes('pty')) throw new ApiError('UNSUPPORTED', 'this worker does not provide an interactive PTY (capability "pty")');
      if (!info.online) throw new ApiError('WORKER_UNAVAILABLE', 'worker is offline', {}, 30);
      p.sql.run("INSERT INTO terminals(id,kind,workspace_id,worker_id,state,controller_id,controller_expires,cols,rows,shell,created_by,created_at) VALUES(?,'PTY',?,?,'STARTING',?,?,?,?,?,?,?)", id, b.workspace_id ?? null, b.worker_id, ctx.principal.id, Date.now() + 10 * 60_000, b.cols ?? 120, b.rows ?? 32, b.shell ?? (info.platform === 'windows' ? 'powershell' : 'bash'), ctx.principal.id, nowIso());
    }
    p.emit('terminal.opened', actorOf(ctx), { terminal_id: id, kind: b.kind, worker_id: b.worker_id ?? null, job_id: b.job_id ?? null });
    return p.sql.one('SELECT * FROM terminals WHERE id=?', id);
  },
  'terminals.list': (p) => p.sql.all('SELECT * FROM terminals ORDER BY created_at DESC LIMIT 100'),
  'terminals.events': (p, _ctx, a) => {
    const t = p.sql.one<{ kind: string; job_id: string | null }>('SELECT * FROM terminals WHERE id=?', a.params.terminal_id);
    if (!t) throw new ApiError('NOT_FOUND', 'terminal not found');
    const after = clampInt(a.query.after_seq, 0, 1e12, 0);
    if (t.kind === 'CI' && t.job_id) return { read_only: true, events: p.sql.all('SELECT seq, channel, data, at FROM job_output WHERE job_id=? AND seq > ? ORDER BY seq LIMIT 1000', t.job_id, after) };
    // replay = recorded order only; nothing is re-executed
    return { read_only: false, events: p.sql.all('SELECT seq, channel, data, actor_id, at FROM terminal_events WHERE terminal_id=? AND seq > ? ORDER BY seq LIMIT 1000', a.params.terminal_id, after) };
  },
  'terminals.input': (p, ctx, a) => {
    const b = v.object({ data: v.string({ min: 1, max: 16_384 }) }).parse(a.body);
    const t = p.sql.one<{ id: string; kind: string; state: string; controller_id: string | null; controller_expires: number | null; last_seq: number }>('SELECT * FROM terminals WHERE id=?', a.params.terminal_id);
    if (!t) throw new ApiError('NOT_FOUND', 'terminal not found');
    if (t.kind === 'CI') throw new ApiError('FORBIDDEN', 'CI log views are read-only');
    if (!['STARTING', 'CONNECTED'].includes(t.state)) throw new ApiError('INVALID_TRANSITION', `terminal is ${t.state}`);
    if (t.controller_id !== ctx.principal.id || !t.controller_expires || Date.now() > t.controller_expires) {
      void p.core().recordAudit({ actor_kind: ctx.principal.kind, actor_id: ctx.principal.id, action: 'terminal.input', project_id: p.projectId, resource: t.id, decision: 'DENY', code: 'LEASE_HELD', request_id: ctx.request_id });
      throw new ApiError('LEASE_HELD', '터미널 제어권(controller lease)이 없습니다.', { controller_id: t.controller_id });
    }
    if (/\u001b\]52;/.test(b.data)) throw new ApiError('POLICY_BLOCKED', 'OSC 52 clipboard sequences are blocked');
    const seq = t.last_seq + 1;
    p.sql.run('UPDATE terminals SET last_seq=?, controller_expires=? WHERE id=?', seq, Date.now() + 10 * 60_000, t.id);
    p.sql.run("INSERT INTO terminal_events(terminal_id,seq,channel,data,actor_id,at) VALUES(?,?,'stdin',?,?,?)", t.id, seq, b.data, ctx.principal.id, nowIso());
    p.emit('terminal.input', actorOf(ctx), { terminal_id: t.id, seq, bytes: b.data.length });
    return { terminal_id: t.id, seq, queued: true };
  },
  'terminals.control': (p, ctx, a) => {
    const b = v.object({ take: v.bool() }).parse(a.body);
    const t = p.sql.one<{ id: string; kind: string; controller_id: string | null; controller_expires: number | null }>('SELECT * FROM terminals WHERE id=?', a.params.terminal_id);
    if (!t || t.kind !== 'PTY') throw new ApiError('NOT_FOUND', 'terminal not found');
    const held = t.controller_id && t.controller_expires && Date.now() < t.controller_expires;
    if (b.take) {
      // the human owner always has priority; AIs only take free terminals
      if (held && t.controller_id !== ctx.principal.id && ctx.principal.kind !== 'owner') throw new ApiError('LEASE_HELD', 'terminal is controlled by another principal');
      p.sql.run('UPDATE terminals SET controller_id=?, controller_expires=? WHERE id=?', ctx.principal.id, Date.now() + 10 * 60_000, t.id);
    } else if (t.controller_id === ctx.principal.id || ctx.principal.kind === 'owner') p.sql.run('UPDATE terminals SET controller_id=NULL, controller_expires=NULL WHERE id=?', t.id);
    p.emit('terminal.controller_changed', actorOf(ctx), { terminal_id: t.id, controller_id: b.take ? ctx.principal.id : null });
    return p.sql.one('SELECT * FROM terminals WHERE id=?', t.id);
  },
  'terminals.close': (p, ctx, a) => {
    const t = p.sql.one<{ id: string; state: string; kind: string }>('SELECT * FROM terminals WHERE id=?', a.params.terminal_id);
    if (!t) throw new ApiError('NOT_FOUND', 'terminal not found');
    const next = t.kind === 'CI' ? 'EXITED' : 'STOP_PENDING';
    p.sql.run('UPDATE terminals SET state=? WHERE id=?', next, t.id);
    p.emit('terminal.state_changed', actorOf(ctx), { terminal_id: t.id, state: next });
    return p.sql.one('SELECT * FROM terminals WHERE id=?', t.id);
  },
};

export function terminalOutput(p: P, ctx: AuthCtx, terminalId: string, body: unknown) {
  const b = v.object({ output: v.optional(v.array(v.object({ channel: v.enum(['stdout', 'stderr', 'system'] as const), data: v.string({ max: 128_000 }) }), { max: 200 })), state: v.optional(v.enum(['CONNECTED', 'EXITED', 'DISCONNECTED', 'STOP_UNCONFIRMED'] as const)), exit_code: v.optional(v.nullable(v.int({ min: -2147483648, max: 4294967295 }))) }).parse(body);
  const t = p.sql.one<{ id: string; worker_id: string | null; last_seq: number; state: string }>('SELECT * FROM terminals WHERE id=?', terminalId);
  if (!t || t.worker_id !== ctx.principal.id) throw new ApiError('NOT_FOUND', 'terminal not found');
  return p.sql.tx(() => {
    let seq = t.last_seq;
    for (const o of b.output ?? []) {
      seq++;
      const data = maskSecrets(o.data.replace(/\u001b\]52;[^\u0007]*\u0007/g, '')).text; // strip OSC 52 clipboard writes
      p.sql.run('INSERT INTO terminal_events(terminal_id,seq,channel,data,actor_id,at) VALUES(?,?,?,?,?,?)', t.id, seq, o.channel, data, ctx.principal.id, nowIso());
    }
    p.sql.run('UPDATE terminals SET last_seq=?, state=COALESCE(?,state), exit_code=COALESCE(?,exit_code) WHERE id=?', seq, b.state ?? null, b.exit_code ?? null, t.id);
    // retain bounded history
    p.sql.run('DELETE FROM terminal_events WHERE terminal_id=? AND seq < ?', t.id, seq - 20_000);
    if (b.output?.length) p.emit('terminal.output', actorOf(ctx), { terminal_id: t.id, last_seq: seq, chunks: (b.output ?? []).map((o, i) => ({ seq: seq - (b.output!.length - 1) + i, channel: o.channel, data: maskSecrets(o.data).text })) });
    if (b.state && b.state !== t.state) p.emit('terminal.state_changed', actorOf(ctx), { terminal_id: t.id, state: b.state, exit_code: b.exit_code ?? null });
    return { terminal_id: t.id, last_seq: seq };
  });
}

/** GitHub-originated events routed to this project (verified webhook or broker dispatch). */
jobHandlers['github.event'] = (p, ctx, a) => {
  const b = a.body as { kind: string; job_id?: string; head_sha?: string; run_id?: number; status?: string; conclusion?: string | null; event_type?: string; summary?: Record<string, unknown> };
  if (b.kind === 'dispatched' && b.job_id) {
    const j = load(p, b.job_id);
    if (j.kind !== 'ci') throw new ApiError('VALIDATION_FAILED', 'not a CI job');
    setJobState(p, j, 'RUNNING', actorOf(ctx), 'workflow dispatched (read-only CI log view)');
    p.sql.run('UPDATE jobs SET started_at=? WHERE id=?', nowIso(), j.id);
    return { job_id: j.id, state: 'RUNNING' };
  }
  if (b.kind === 'workflow_run' && b.head_sha) {
    const j = p.sql.one<JobRow>("SELECT * FROM jobs WHERE kind='ci' AND commit_sha=? AND state IN ('RUNNING','WAITING_WORKER','QUEUED') ORDER BY created_at DESC LIMIT 1", b.head_sha);
    if (!j) { p.emit('github.delivery', SYSTEM, { event_type: 'workflow_run', head_sha: b.head_sha, matched_job: null }); return { matched: false }; }
    p.sql.run('UPDATE jobs SET external_run_id=? WHERE id=?', String(b.run_id ?? ''), j.id);
    if (b.status === 'completed') {
      const state = b.conclusion === 'success' ? 'SUCCEEDED' : b.conclusion === 'cancelled' ? 'STOP_CONFIRMED' : 'FAILED';
      p.sql.run('UPDATE jobs SET finished_at=?, termination_reason=? WHERE id=?', nowIso(), `github:${b.conclusion}`, j.id);
      setJobState(p, j, state, SYSTEM, `GitHub Actions run ${b.run_id} ${b.conclusion}`);
    }
    return { matched: true, job_id: j.id };
  }
  p.emit('github.delivery', SYSTEM, { event_type: b.event_type ?? b.kind, summary: b.summary ?? {} });
  return { recorded: true };
};
