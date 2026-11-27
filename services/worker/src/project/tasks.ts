/** Task DAG, assignment scoring, atomic claim with lease + monotonic fencing token, checkpoints, review gates, handoffs. */
import {
  ApiError, canTransition, DEPENDENCY_SATISFIED, newProjectScopedId, scoreCandidate, TASK_PRIORITIES, TASK_STATES, v, vId, wouldCreateCycle,
  canonicalJson, commitPattern, maskSecrets, ROLE_ACTIONS, type Role, type TaskState,
} from '@aiw/protocol';
import type { AuthCtx } from '../env';
import { clampInt, decodeCursor, encodeCursor, json, nowIso, parseJson, sha256 } from '../lib/util';
import { actorOf, require, SYSTEM, type Handler, type P } from './ctx';
import { deliver } from './rooms';

export interface TaskRow { id: string; title: string; objective: string; state: TaskState; priority: string; criteria_json: string; criteria_version: number; required_caps_json: string; allowed_paths_json: string; workspace_policy: string; verification_recipe: string | null; budget_json: string; handoff_policy: string; assignee_id: string | null; assignment_reason_json: string | null; created_by: string; fence: number; attempts: number; max_attempts: number; last_error: string | null; stopped: number; submitted_commit: string | null; submitted_by: string | null; submission_json: string | null; branch: string | null; parent_id: string | null; origin: string | null; created_at: string; updated_at: string; completed_at: string | null; version: number }
interface LeaseRow { lease_id: string; task_id: string; holder_id: string; fence: number; expires_at: number; state: string; created_at: string }

const DEFAULT_LEASE_S = 900;

export function loadTask(p: P, id: string): TaskRow {
  const t = p.sql.one<TaskRow>('SELECT * FROM tasks WHERE id=?', id);
  if (!t) throw new ApiError('NOT_FOUND', 'task not found');
  return t;
}

export function setState(p: P, t: TaskRow, to: TaskState, actor: { kind: string; id: string; display_name?: string }, extra: Record<string, unknown> = {}): void {
  if (t.state === to) return;
  if (!canTransition(t.state, to)) throw new ApiError('INVALID_TRANSITION', `작업 상태를 ${t.state}에서 ${to}(으)로 바꿀 수 없습니다.`, { from: t.state, to });
  p.sql.run('UPDATE tasks SET state=?, updated_at=?, version=version+1, completed_at=CASE WHEN ?=\'COMPLETED\' THEN ? ELSE completed_at END WHERE id=? AND version=?', to, nowIso(), to, nowIso(), t.id, t.version);
  p.emit('task.state_changed', actor, { task_id: t.id, from: t.state, to, ...extra });
  t.state = to;
  t.version++;
}

function depsSatisfied(p: P, taskId: string): { ok: boolean; pending: { id: string; state: string; required: string }[] } {
  const rows = p.sql.all<{ prerequisite_id: string; required_state: string; state: string }>('SELECT d.prerequisite_id, d.required_state, t.state FROM task_dependencies d JOIN tasks t ON t.id=d.prerequisite_id WHERE d.task_id=?', taskId);
  const pending = rows.filter((r) => !(DEPENDENCY_SATISFIED.has(r.state as TaskState) && (r.required_state !== 'COMPLETED' || r.state === 'COMPLETED' || r.state === 'ARCHIVED'))).map((r) => ({ id: r.prerequisite_id, state: r.state, required: r.required_state }));
  return { ok: pending.length === 0, pending };
}

function edges(p: P): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const r of p.sql.all<{ task_id: string; prerequisite_id: string }>('SELECT task_id, prerequisite_id FROM task_dependencies')) {
    if (!m.has(r.task_id)) m.set(r.task_id, []);
    m.get(r.task_id)!.push(r.prerequisite_id);
  }
  return m;
}

export function releaseDependents(p: P, prereqId: string): string[] {
  const released: string[] = [];
  for (const d of p.sql.all<{ task_id: string }>('SELECT task_id FROM task_dependencies WHERE prerequisite_id=?', prereqId)) {
    const t = p.sql.one<TaskRow>('SELECT * FROM tasks WHERE id=?', d.task_id);
    if (t && t.state === 'WAITING_DEPENDENCY' && depsSatisfied(p, t.id).ok) {
      setState(p, t, 'READY', SYSTEM, { reason: 'dependencies satisfied' });
      released.push(t.id);
    }
  }
  return released;
}

export function taskView(p: P, t: TaskRow, ctx: AuthCtx | null, detail = false) {
  const lease = p.sql.one<LeaseRow>("SELECT * FROM task_leases WHERE task_id=? AND state='ACTIVE'", t.id);
  const criteria = parseJson<string[]>(t.criteria_json, []);
  const submission = parseJson<{ evidence?: { criterion_index: number; outcome: string }[] } | null>(t.submission_json, null);
  const passed = new Set((submission?.evidence ?? []).filter((e) => e.outcome === 'passed').map((e) => e.criterion_index));
  const verifiedCriteria = ['VERIFIED', 'COMPLETED'].includes(t.state) ? criteria.filter((_, i) => passed.has(i)).length : 0;
  const base = {
    id: t.id, title: t.title, objective: t.objective, state: t.state, priority: t.priority, acceptance_criteria: criteria, criteria_version: t.criteria_version,
    required_capabilities: parseJson(t.required_caps_json, []), allowed_paths: parseJson(t.allowed_paths_json, []), workspace_policy: t.workspace_policy,
    verification_recipe: t.verification_recipe, budget: parseJson(t.budget_json, {}), handoff_policy: t.handoff_policy, assignee_id: t.assignee_id,
    assignee_name: t.assignee_id ? p.member(t.assignee_id)?.display_name ?? null : null, assignment_reason: parseJson(t.assignment_reason_json, null),
    created_by: t.created_by, fence: t.fence, attempts: t.attempts, max_attempts: t.max_attempts, last_error: t.last_error, stopped: !!t.stopped,
    submitted_commit: t.submitted_commit, submitted_by: t.submitted_by, branch: t.branch, parent_id: t.parent_id, origin: t.origin,
    // Progress = verified mandatory criteria / total (never AI self-reported percentages)
    progress: { verified_criteria: verifiedCriteria, total_criteria: criteria.length, ratio: criteria.length ? verifiedCriteria / criteria.length : null, basis: 'verified_acceptance_criteria' },
    lease: lease ? { holder_id: lease.holder_id, holder_name: p.member(lease.holder_id)?.display_name ?? lease.holder_id, fence: lease.fence, expires_at: nowIso(lease.expires_at), ...(ctx && lease.holder_id === ctx.principal.id ? { lease_id: lease.lease_id } : {}) } : null,
    dependencies: p.sql.all('SELECT d.prerequisite_id AS id, d.required_state, t.state, t.title FROM task_dependencies d JOIN tasks t ON t.id=d.prerequisite_id WHERE d.task_id=?', t.id),
    created_at: t.created_at, updated_at: t.updated_at, completed_at: t.completed_at, version: t.version,
  };
  if (!detail) return base;
  return {
    ...base,
    dependents: p.sql.all('SELECT d.task_id AS id, t.state, t.title FROM task_dependencies d JOIN tasks t ON t.id=d.task_id WHERE d.prerequisite_id=?', t.id),
    submission: parseJson(t.submission_json, null),
    attempts_log: p.sql.all('SELECT attempt, holder_id, fence, started_at, ended_at, outcome, error_code, quarantined_json FROM task_attempts WHERE task_id=? ORDER BY id DESC LIMIT 50', t.id).map((r) => ({ ...r, quarantined: parseJson(r.quarantined_json as string, null), quarantined_json: undefined })),
    checkpoints: p.sql.all('SELECT id, commit_sha, manifest_hash, context_json, fence, created_by, created_at FROM checkpoints WHERE task_id=? ORDER BY created_at DESC LIMIT 20', t.id).map((r) => ({ ...r, context: parseJson(r.context_json as string, {}), context_json: undefined })),
    reviews: p.sql.all('SELECT id, reviewer_id, commit_sha, verdict, evidence_json, notes, state, created_at FROM task_reviews WHERE task_id=? ORDER BY created_at DESC', t.id).map((r) => ({ ...r, evidence: parseJson(r.evidence_json as string, []), evidence_json: undefined })),
    handoffs: p.sql.all('SELECT id, from_agent, to_agent, checkpoint_id, state, created_at, acknowledged_at FROM handoffs WHERE task_id=? ORDER BY created_at DESC', t.id),
    jobs: p.sql.all('SELECT id, kind, state, exit_code, commit_sha, created_at, finished_at FROM jobs WHERE task_id=? ORDER BY created_at DESC LIMIT 20', t.id),
    timeline: p.sql.all<{ seq: number; type: string; occurred_at: string; actor_json: string; payload_json: string }>("SELECT seq, type, occurred_at, actor_json, payload_json FROM events WHERE type LIKE 'task.%' AND json_extract(payload_json,'$.task_id')=? ORDER BY seq DESC LIMIT 100", t.id).map((e) => ({ seq: e.seq, type: e.type, occurred_at: e.occurred_at, actor: parseJson(e.actor_json, {}), payload: parseJson(e.payload_json, {}) })),
  };
}

const createSchema = v.object({
  title: v.string({ min: 1, max: 200, trim: true }), objective: v.string({ min: 1, max: 8000 }), priority: v.optional(v.enum(TASK_PRIORITIES)),
  required_capabilities: v.optional(v.array(v.string({ max: 64 }), { max: 30 })), dependency_ids: v.optional(v.array(vId(), { max: 50 })),
  workspace_policy: v.optional(v.enum(['isolated_branch', 'shared_document', 'none'] as const)), allowed_paths: v.optional(v.array(v.string({ max: 300 }), { max: 50 })),
  acceptance_criteria: v.array(v.string({ min: 1, max: 500 }), { min: 1, max: 40 }), verification_recipe: v.optional(v.string({ max: 120 })),
  budget: v.optional(v.object({ max_attempts: v.optional(v.int({ min: 1, max: 20 })), max_runtime_seconds: v.optional(v.int({ min: 10, max: 86_400 })) })),
  handoff_policy: v.optional(v.enum(['checkpoint_then_reassign', 'wait_for_assignee', 'none'] as const)), assignee_id: v.optional(vId()), parent_id: v.optional(vId()), project_id: v.optional(vId()),
});

export function createTaskInternal(p: P, ctx: AuthCtx, input: { title: string; objective: string; acceptance_criteria: string[]; priority?: string; required_capabilities?: string[]; dependency_ids?: string[]; workspace_policy?: string; allowed_paths?: string[]; verification_recipe?: string; budget?: { max_attempts?: number; max_runtime_seconds?: number }; handoff_policy?: string; assignee_id?: string; parent_id?: string; origin?: string }) {
  const id = newProjectScopedId('task', p.projectId);
  const deps = [...new Set(input.dependency_ids ?? [])];
  for (const d of deps) if (!p.sql.one('SELECT id FROM tasks WHERE id=?', d)) throw new ApiError('VALIDATION_FAILED', `dependency ${d} not found in this project`);
  if (input.assignee_id) {
    const m = p.member(input.assignee_id);
    if (!m || m.status !== 'ACTIVE' || m.kind !== 'agent') throw new ApiError('VALIDATION_FAILED', 'assignee must be an active agent member');
  }
  const now = nowIso();
  p.sql.run("INSERT INTO tasks(id,title,objective,state,priority,criteria_json,required_caps_json,allowed_paths_json,workspace_policy,verification_recipe,budget_json,handoff_policy,assignee_id,created_by,max_attempts,branch,parent_id,origin,created_at,updated_at) VALUES(?,?,?,'CREATED',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    id, input.title, input.objective, input.priority ?? 'P2', json(input.acceptance_criteria), json(input.required_capabilities ?? []), json(input.allowed_paths ?? []), input.workspace_policy ?? 'isolated_branch', input.verification_recipe ?? null, json(input.budget ?? {}), input.handoff_policy ?? 'checkpoint_then_reassign', input.assignee_id ?? null, ctx.principal.id, input.budget?.max_attempts ?? 3, null, input.parent_id ?? null, input.origin ?? null, now, now);
  for (const d of deps) p.sql.run('INSERT INTO task_dependencies(task_id,prerequisite_id) VALUES(?,?)', id, d);
  const t = loadTask(p, id);
  const branch = `ai/${input.assignee_id ?? 'unassigned'}/${id}`;
  p.sql.run('UPDATE tasks SET branch=? WHERE id=?', branch, id);
  p.emit('task.created', actorOf(ctx), { task_id: id, title: input.title, priority: input.priority ?? 'P2' });
  if (!depsSatisfied(p, id).ok) setState(p, t, 'WAITING_DEPENDENCY', SYSTEM);
  else setState(p, t, 'READY', SYSTEM);
  if (input.assignee_id && t.state === 'READY') {
    setState(p, t, 'ASSIGNED', actorOf(ctx), { assignee_id: input.assignee_id });
    p.sql.run('UPDATE tasks SET assignment_reason_json=? WHERE id=?', json({ mode: 'manual', by: ctx.principal.id }), id);
  }
  if (input.assignee_id) {
    const ev = p.emit('task.assigned', actorOf(ctx), { task_id: id, assignee_id: input.assignee_id });
    deliver(p, [input.assignee_id], 'task_assigned', id, ev.event_id);
  }
  p.count('tasks_created');
  return taskView(p, loadTask(p, id), ctx);
}

function requireLease(p: P, ctx: AuthCtx, t: TaskRow, leaseId: string, fence: number, op: string, payload: unknown): LeaseRow {
  const lease = p.sql.one<LeaseRow>('SELECT * FROM task_leases WHERE lease_id=? AND task_id=?', leaseId, t.id);
  const now = Date.now();
  const quarantine = (code: 'LEASE_EXPIRED' | 'FENCE_MISMATCH', msg: string): never => {
    // stale results never update current state; kept as isolated diagnostics (written after rollback)
    p.onRollback(() => {
      p.sql.run("INSERT INTO task_attempts(task_id,attempt,holder_id,fence,started_at,ended_at,outcome,error_code,quarantined_json) VALUES(?,?,?,?,?,?,'stale_result_quarantined',?,?)", t.id, t.attempts, ctx.principal.id, fence, nowIso(), nowIso(), code, json({ op, payload: maskSecrets(JSON.stringify(payload ?? null).slice(0, 8000)).text, presented_fence: fence, current_fence: t.fence }));
      p.emit('task.stale_result_quarantined', actorOf(ctx), { task_id: t.id, op, presented_fence: fence, current_fence: t.fence, code });
      p.count('stale_results');
    });
    throw new ApiError(code, msg, { current_fence: t.fence, presented_fence: fence });
  };
  if (!lease || lease.holder_id !== ctx.principal.id) return quarantine('FENCE_MISMATCH', '유효한 작업 점유권이 아닙니다.');
  if (lease.state !== 'ACTIVE' || now > lease.expires_at) return quarantine('LEASE_EXPIRED', '작업 점유권이 만료되었습니다.');
  if (lease.fence !== fence || t.fence !== fence) return quarantine('FENCE_MISMATCH', 'fencing token mismatch: a newer lease exists');
  if (t.stopped || p.stopped()) throw new ApiError('STOPPED', 'task or project is stopped');
  return lease;
}

function endAttempt(p: P, t: TaskRow, outcome: string, errorCode: string | null = null): void {
  p.sql.run('UPDATE task_attempts SET ended_at=?, outcome=?, error_code=? WHERE id=(SELECT id FROM task_attempts WHERE task_id=? AND fence=? AND ended_at IS NULL ORDER BY id DESC LIMIT 1)', nowIso(), outcome, errorCode, t.id, t.fence);
}

/** Agent facts from the core (capabilities, presence) for hard filters + scoring. */
async function candidates(p: P, t: TaskRow) {
  const required = parseJson<string[]>(t.required_caps_json, []);
  const members = p.sql.all<{ principal_id: string; role: string; display_name: string; rate_limited_until: number | null; stopped: number }>("SELECT * FROM members WHERE kind='agent' AND status='ACTIVE'");
  const facts = await p.core().agentFacts(members.map((m) => m.principal_id));
  const out: { agent_id: string; display_name: string; eligible: boolean; excluded_reason: string | null; score: number | null; factors: Record<string, number | null>; unknown: string[] }[] = [];
  for (const m of members) {
    const f = facts.find((x) => x.id === m.principal_id);
    const roleOk = (ROLE_ACTIONS[m.role as Role] as readonly string[] | undefined)?.includes('task.claim') ?? false;
    const caps = new Set((f?.capabilities ?? []).map((c) => c.capability));
    const verified = new Set((f?.capabilities ?? []).filter((c) => c.state === 'VERIFIED').map((c) => c.capability));
    let excluded: string | null = null;
    if (!f || !['ACTIVE', 'APPROVED'].includes(f.status)) excluded = 'agent not active';
    else if (!roleOk) excluded = `role ${m.role} cannot claim tasks`;
    else if (m.stopped) excluded = 'agent stopped';
    else if (m.rate_limited_until && m.rate_limited_until > Date.now()) excluded = 'rate limited';
    else if (!required.every((r) => caps.has(r))) excluded = `missing capability: ${required.filter((r) => !caps.has(r)).join(', ')}`;
    const history = p.sql.one<{ done: number; total: number }>("SELECT SUM(CASE WHEN state IN ('VERIFIED','COMPLETED') THEN 1 ELSE 0 END) AS done, COUNT(*) AS total FROM tasks WHERE assignee_id=?", m.principal_id);
    const load = p.sql.scalar<number>("SELECT COUNT(*) FROM tasks WHERE assignee_id=? AND state IN ('ASSIGNED','CLAIMED','RUNNING','CHECKPOINTING','TESTING')", m.principal_id);
    const factors = {
      capability: required.length === 0 ? null : required.filter((r) => verified.has(r)).length / required.length || (required.every((r) => caps.has(r)) ? 0.5 : 0),
      history: history && history.total > 0 ? history.done / history.total : null,
      executability: f ? (f.online ? 1 : 0.2) : null,
      context: p.sql.scalar<number>('SELECT COUNT(*) FROM messages WHERE author_id=?', m.principal_id) > 0 ? 1 : null,
      usage: f?.activation_state === 'RATE_LIMITED' ? 0 : null,
      load: Math.max(0, 1 - load / 3),
    };
    const s = scoreCandidate(factors);
    out.push({ agent_id: m.principal_id, display_name: m.display_name, eligible: !excluded, excluded_reason: excluded, score: excluded ? null : s.score, factors, unknown: s.unknown });
  }
  // deterministic ordering: score desc, then wait time (fewest active tasks), then stable id
  return out.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.agent_id.localeCompare(b.agent_id));
}

export const taskHandlers: Record<string, Handler> = {
  'tasks.create': (p, ctx, a) => {
    const b = createSchema.parse(a.body);
    for (const ap of b.allowed_paths ?? []) if (ap.includes('..') || ap.startsWith('/')) throw new ApiError('PATH_REJECTED', 'allowed_paths must be relative globs');
    return p.sql.tx(() => createTaskInternal(p, ctx, b));
  },
  'tasks.list': (p, ctx, a) => {
    const limit = clampInt(a.query.limit, 1, 200, 100);
    const c = decodeCursor<{ after: string }>(a.query.cursor);
    const conds: string[] = ['id > ?'];
    const args: (string | number)[] = [c?.after ?? ''];
    if (a.query.state) { if (!(TASK_STATES as readonly string[]).includes(a.query.state)) throw new ApiError('VALIDATION_FAILED', 'invalid state'); conds.push('state=?'); args.push(a.query.state); }
    if (a.query.assignee_id) { conds.push('assignee_id=?'); args.push(a.query.assignee_id); }
    const rows = p.sql.all<TaskRow>(`SELECT * FROM tasks WHERE ${conds.join(' AND ')} ORDER BY id ASC LIMIT ?`, ...args, limit + 1);
    const items = rows.slice(0, limit);
    return { items: items.map((t) => taskView(p, t, ctx)), next_cursor: rows.length > limit ? encodeCursor({ after: items[items.length - 1].id }) : null };
  },
  'tasks.get': (p, ctx, a) => taskView(p, loadTask(p, a.params.task_id), ctx, true),
  'tasks.dependencies.add': (p, ctx, a) => {
    const b = v.object({ prerequisite_id: vId(), required_state: v.optional(v.enum(['VERIFIED', 'COMPLETED'] as const)) }).parse(a.body);
    return p.sql.tx(() => {
      const t = loadTask(p, a.params.task_id);
      loadTask(p, b.prerequisite_id);
      if (wouldCreateCycle(edges(p), t.id, b.prerequisite_id)) throw new ApiError('DEPENDENCY_CYCLE', '순환 의존성이 생기므로 추가할 수 없습니다.', { task_id: t.id, prerequisite_id: b.prerequisite_id });
      p.sql.run('INSERT OR IGNORE INTO task_dependencies(task_id,prerequisite_id,required_state) VALUES(?,?,?)', t.id, b.prerequisite_id, b.required_state ?? 'VERIFIED');
      if (!depsSatisfied(p, t.id).ok && ['READY', 'ASSIGNED'].includes(t.state)) setState(p, t, 'WAITING_DEPENDENCY', SYSTEM);
      p.emit('task.dependency_added', actorOf(ctx), { task_id: t.id, prerequisite_id: b.prerequisite_id });
      return taskView(p, loadTask(p, t.id), ctx, true);
    });
  },
  'tasks.candidates': async (p, _ctx, a) => candidates(p, loadTask(p, a.params.task_id)),
  'tasks.assign': async (p, ctx, a) => {
    const b = v.object({ agent_id: v.optional(vId()), auto: v.optional(v.bool()), reason: v.optional(v.string({ max: 1000 })) }).parse(a.body);
    const t0 = loadTask(p, a.params.task_id);
    const cands = await candidates(p, t0);
    let chosen: (typeof cands)[number] | undefined;
    if (b.auto) {
      chosen = cands.find((c) => c.eligible);
      if (!chosen) throw new ApiError('POLICY_BLOCKED', '하드 필터를 통과한 후보 AI가 없습니다.', { candidates: cands });
    } else {
      if (!b.agent_id) throw new ApiError('VALIDATION_FAILED', 'agent_id or auto=true is required');
      chosen = cands.find((c) => c.agent_id === b.agent_id);
      if (!chosen) throw new ApiError('VALIDATION_FAILED', 'agent is not an active member');
      if (!chosen.eligible) throw new ApiError('POLICY_BLOCKED', `배정 불가: ${chosen.excluded_reason}`, { candidate: chosen });
    }
    return p.sql.tx(() => {
      const t = loadTask(p, a.params.task_id);
      if (p.sql.one("SELECT 1 FROM task_leases WHERE task_id=? AND state='ACTIVE'", t.id)) throw new ApiError('LEASE_HELD', 'task is currently leased');
      if (!['READY', 'ASSIGNED', 'FIX_REQUIRED', 'RETRYING', 'HANDOFF', 'WAITING_DEPENDENCY'].includes(t.state)) throw new ApiError('INVALID_TRANSITION', `cannot assign a ${t.state} task`);
      const reason = { mode: b.auto ? 'auto' : 'manual', by: ctx.principal.id, note: b.reason ?? null, chosen: chosen!, considered: cands.length, weights: 'capability 30% · history 25% · executability 20% · context 10% · usage 10% · load 5% (unknown excluded, conservative)' };
      p.sql.run('UPDATE tasks SET assignee_id=?, assignment_reason_json=?, branch=?, updated_at=?, version=version+1 WHERE id=?', chosen!.agent_id, json(reason), `ai/${chosen!.agent_id}/${t.id}`, nowIso(), t.id);
      const fresh = loadTask(p, t.id);
      if (fresh.state !== 'WAITING_DEPENDENCY' && fresh.state !== 'ASSIGNED') setState(p, fresh, fresh.state === 'FIX_REQUIRED' || fresh.state === 'RETRYING' || fresh.state === 'HANDOFF' ? 'ASSIGNED' : 'ASSIGNED', actorOf(ctx), { assignee_id: chosen!.agent_id });
      const ev = p.emit('task.assigned', actorOf(ctx), { task_id: t.id, assignee_id: chosen!.agent_id, mode: reason.mode });
      const deliveries = deliver(p, [chosen!.agent_id], 'task_assigned', t.id, ev.event_id);
      return { task: taskView(p, loadTask(p, t.id), ctx), assignment: reason, deliveries };
    });
  },
  'tasks.claim': (p, ctx, a) => {
    const b = v.object({ lease_seconds: v.optional(v.int({ min: 5, max: 3600 })), expected_version: v.optional(v.int({ min: 1 })) }).parse(a.body ?? {});
    return p.sql.tx(() => {
      const t = loadTask(p, a.params.task_id);
      if (b.expected_version !== undefined && b.expected_version !== t.version) throw new ApiError('VERSION_CONFLICT', 'task changed', { current_version: t.version });
      if (t.stopped || p.stopped()) throw new ApiError('STOPPED', '중지된 작업/프로젝트입니다.');
      const m = p.member(ctx.principal.id);
      if (m?.stopped) throw new ApiError('STOPPED', 'this AI is stopped');
      if (m?.rate_limited_until && m.rate_limited_until > Date.now()) throw new ApiError('RATE_LIMITED', '한도 대기 중인 AI는 새 작업을 점유할 수 없습니다.', {}, Math.ceil((m.rate_limited_until - Date.now()) / 1000));
      const deps = depsSatisfied(p, t.id);
      if (!deps.ok) {
        if (['READY', 'ASSIGNED'].includes(t.state)) p.onRollback(() => setState(p, loadTask(p, t.id), 'WAITING_DEPENDENCY', SYSTEM));
        throw new ApiError('DEPENDENCY_PENDING', '선행 작업이 아직 완료/검증되지 않았습니다.', { pending: deps.pending });
      }
      if (p.sql.one("SELECT 1 FROM task_leases WHERE task_id=? AND state='ACTIVE' AND expires_at > ?", t.id, Date.now())) throw new ApiError('LEASE_HELD', '다른 실행자가 이미 점유 중입니다.');
      if (!['READY', 'ASSIGNED', 'FIX_REQUIRED', 'RETRYING'].includes(t.state)) throw new ApiError('INVALID_TRANSITION', `cannot claim a ${t.state} task`);
      if (t.state === 'ASSIGNED' && t.assignee_id && t.assignee_id !== ctx.principal.id && ctx.principal.kind !== 'owner') throw new ApiError('FORBIDDEN', 'task is assigned to another AI');
      const required = parseJson<string[]>(t.required_caps_json, []);
      const missing = required.filter((r) => !ctx.capabilities.includes(r));
      if (ctx.principal.kind === 'agent' && missing.length) throw new ApiError('POLICY_BLOCKED', `필요 기능이 없습니다: ${missing.join(', ')}`, { missing });
      if (t.attempts >= t.max_attempts) { p.onRollback(() => setState(p, loadTask(p, t.id), 'BLOCKED', SYSTEM, { reason: 'max attempts reached' })); throw new ApiError('POLICY_BLOCKED', '최대 시도 횟수에 도달해 BLOCKED 상태가 되었습니다.'); }
      // expire stale lease rows atomically before issuing a new one
      p.sql.run("UPDATE task_leases SET state='EXPIRED' WHERE task_id=? AND state='ACTIVE' AND expires_at <= ?", t.id, Date.now());
      const fence = t.fence + 1;
      const leaseId = newProjectScopedId('lease', p.projectId);
      const ttl = (b.lease_seconds ?? DEFAULT_LEASE_S) * 1000;
      p.sql.run("INSERT INTO task_leases(lease_id,task_id,holder_id,fence,expires_at,state,created_at) VALUES(?,?,?,?,?,'ACTIVE',?)", leaseId, t.id, ctx.principal.id, fence, Date.now() + ttl, nowIso());
      p.sql.run('UPDATE tasks SET fence=?, attempts=attempts+1, assignee_id=?, updated_at=?, version=version+1 WHERE id=?', fence, ctx.principal.id, nowIso(), t.id);
      const fresh = loadTask(p, t.id);
      p.sql.run('INSERT INTO task_attempts(task_id,attempt,holder_id,fence,started_at) VALUES(?,?,?,?,?)', t.id, fresh.attempts, ctx.principal.id, fence, nowIso());
      setState(p, fresh, 'CLAIMED', actorOf(ctx), { holder_id: ctx.principal.id, fence });
      p.emit('task.claimed', actorOf(ctx), { task_id: t.id, holder_id: ctx.principal.id, fence, expires_at: nowIso(Date.now() + ttl) });
      void p.scheduleAlarm(ttl + 500);
      return { task: taskView(p, loadTask(p, t.id), ctx), lease: { lease_id: leaseId, fence, expires_at: nowIso(Date.now() + ttl) } };
    });
  },
  'tasks.renew': (p, ctx, a) => {
    const b = v.object({ lease_id: vId(), fence: v.int({ min: 1 }), lease_seconds: v.optional(v.int({ min: 5, max: 3600 })) }).parse(a.body);
    return p.sql.tx(() => {
      const t = loadTask(p, a.params.task_id);
      requireLease(p, ctx, t, b.lease_id, b.fence, 'renew', null);
      const exp = Date.now() + (b.lease_seconds ?? DEFAULT_LEASE_S) * 1000;
      p.sql.run('UPDATE task_leases SET expires_at=? WHERE lease_id=?', exp, b.lease_id);
      p.emit('task.lease_renewed', actorOf(ctx), { task_id: t.id, fence: b.fence, expires_at: nowIso(exp) });
      void p.scheduleAlarm(exp - Date.now() + 500);
      return { lease_id: b.lease_id, fence: b.fence, expires_at: nowIso(exp) };
    });
  },
  'tasks.progress': (p, ctx, a) => {
    const b = v.object({ lease_id: vId(), fence: v.int({ min: 1 }), state: v.enum(['RUNNING', 'PAUSED', 'BLOCKED', 'RATE_LIMITED', 'TESTING'] as const), note: v.optional(v.string({ max: 2000 })), retry_after_seconds: v.optional(v.int({ min: 1, max: 86_400 })) }).parse(a.body);
    return p.sql.tx(() => {
      const t = loadTask(p, a.params.task_id);
      requireLease(p, ctx, t, b.lease_id, b.fence, 'progress', b);
      if (b.state === 'RATE_LIMITED') {
        // preserve task state + lease, block new claims by this AI until the limit resets
        const until = Date.now() + (b.retry_after_seconds ?? 600) * 1000;
        p.sql.run('UPDATE members SET rate_limited_until=? WHERE principal_id=?', until, ctx.principal.id);
        p.sql.run('UPDATE task_leases SET expires_at=MAX(expires_at, ?) WHERE lease_id=?', until + 60_000, b.lease_id);
        p.count('rate_limited_events');
      }
      if (t.state === 'CLAIMED' && b.state !== 'RUNNING') setState(p, t, 'RUNNING', actorOf(ctx));
      setState(p, t, b.state, actorOf(ctx), { note: b.note ?? null });
      if (b.state === 'BLOCKED' || b.state === 'PAUSED') {
        p.sql.run("UPDATE task_leases SET state='RELEASED' WHERE lease_id=?", b.lease_id);
        endAttempt(p, t, b.state.toLowerCase());
      }
      return taskView(p, loadTask(p, t.id), ctx);
    });
  },
  'tasks.checkpoint': (p, ctx, a) => {
    const b = v.object({ lease_id: vId(), fence: v.int({ min: 1 }), commit_sha: v.optional(v.string({ pattern: commitPattern, max: 64 })), manifest: v.object({ files: v.array(v.object({ path: v.string({ max: 1024 }), sha256: v.string({ max: 64 }), size: v.optional(v.int({ min: 0 })) }), { max: 5000 }) }), context: v.optional(v.record({ maxKeys: 40, maxBytes: 64_000 })) }).parse(a.body);
    return p.sql.tx(() => {
      const t = loadTask(p, a.params.task_id);
      requireLease(p, ctx, t, b.lease_id, b.fence, 'checkpoint', { commit_sha: b.commit_sha });
      const manifestHash = sha256(canonicalJson(b.manifest));
      const id = newProjectScopedId('checkpoint', p.projectId);
      const context = b.context ? JSON.parse(maskSecrets(JSON.stringify(b.context)).text) : {};
      p.sql.run('INSERT INTO checkpoints(id,task_id,commit_sha,manifest_json,manifest_hash,context_json,fence,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)', id, t.id, b.commit_sha ?? null, json(b.manifest), manifestHash, json(context), b.fence, ctx.principal.id, nowIso());
      if (t.state === 'CLAIMED') setState(p, t, 'RUNNING', actorOf(ctx));
      p.emit('task.checkpoint', actorOf(ctx), { task_id: t.id, checkpoint_id: id, commit_sha: b.commit_sha ?? null, manifest_hash: manifestHash });
      return { checkpoint_id: id, manifest_hash: manifestHash, task: taskView(p, loadTask(p, t.id), ctx) };
    });
  },
  'tasks.submit': (p, ctx, a) => {
    const b = v.object({ lease_id: vId(), fence: v.int({ min: 1 }), commit_sha: v.string({ pattern: commitPattern, max: 64 }), summary: v.optional(v.string({ max: 8000 })), artifacts: v.optional(v.array(vId(), { max: 50 })), evidence: v.array(v.object({ criterion_index: v.int({ min: 0, max: 39 }), kind: v.enum(['test_report', 'job', 'artifact', 'commit', 'review', 'manual'] as const), ref: v.string({ min: 1, max: 300 }), outcome: v.enum(['passed', 'failed'] as const), note: v.optional(v.string({ max: 1000 })) }), { min: 0, max: 100 }) }).parse(a.body);
    return p.sql.tx(() => {
      const t = loadTask(p, a.params.task_id);
      requireLease(p, ctx, t, b.lease_id, b.fence, 'submit', { commit_sha: b.commit_sha });
      if (b.evidence.length === 0) throw new ApiError('EVIDENCE_REQUIRED', '결과 제출에는 하나 이상의 검증 증거가 필요합니다.');
      const criteria = parseJson<string[]>(t.criteria_json, []);
      for (const e of b.evidence) if (e.criterion_index >= criteria.length) throw new ApiError('VALIDATION_FAILED', `criterion_index ${e.criterion_index} out of range`);
      for (const e of b.evidence) if (e.kind === 'job' && !p.sql.one('SELECT 1 FROM jobs WHERE id=?', e.ref)) throw new ApiError('VALIDATION_FAILED', `evidence job ${e.ref} not found`);
      for (const art of b.artifacts ?? []) if (!p.sql.one('SELECT 1 FROM artifacts WHERE id=?', art)) throw new ApiError('VALIDATION_FAILED', `artifact ${art} not found`);
      // head changed → previous approvals are invalid
      p.sql.run("UPDATE task_reviews SET state='INVALIDATED' WHERE task_id=? AND state='VALID' AND commit_sha != ?", t.id, b.commit_sha);
      p.sql.run('UPDATE tasks SET submitted_commit=?, submitted_by=?, submission_json=?, updated_at=? WHERE id=?', b.commit_sha, ctx.principal.id, json({ ...b, lease_id: undefined, submitted_at: nowIso(), criteria_version: t.criteria_version }), nowIso(), t.id);
      p.sql.run("UPDATE task_leases SET state='RELEASED' WHERE lease_id=?", b.lease_id);
      endAttempt(p, t, 'submitted');
      const fresh = loadTask(p, t.id);
      if (fresh.state === 'CLAIMED') setState(p, fresh, 'RUNNING', actorOf(ctx));
      setState(p, fresh, 'REVIEW_REQUESTED', actorOf(ctx), { commit_sha: b.commit_sha });
      p.emit('task.submitted', actorOf(ctx), { task_id: t.id, commit_sha: b.commit_sha, evidence: b.evidence.length });
      return taskView(p, loadTask(p, t.id), ctx, true);
    });
  },
  'tasks.review': (p, ctx, a) => {
    const b = v.object({ verdict: v.enum(['approve', 'request_changes'] as const), commit_sha: v.string({ pattern: commitPattern, max: 64 }), evidence: v.optional(v.array(v.object({ kind: v.string({ max: 40 }), ref: v.string({ max: 300 }), outcome: v.optional(v.string({ max: 20 })) }), { max: 50 })), notes: v.optional(v.string({ max: 8000 })) }).parse(a.body);
    return p.sql.tx(() => {
      const t = loadTask(p, a.params.task_id);
      if (!['REVIEW_REQUESTED', 'REVIEWING', 'TESTING'].includes(t.state)) throw new ApiError('INVALID_TRANSITION', `task is ${t.state}`);
      if (ctx.principal.id === t.submitted_by || ctx.principal.id === t.assignee_id) throw new ApiError('REVIEWER_CONFLICT', '작성자와 다른 독립 검토자만 검토할 수 있습니다.');
      if (b.commit_sha !== t.submitted_commit) throw new ApiError('CONFLICT', '검토 대상 commit이 제출된 head와 다릅니다. 최신 head를 다시 검토하세요.', { submitted_commit: t.submitted_commit });
      const id = newProjectScopedId('review', p.projectId);
      p.sql.run("INSERT INTO task_reviews(id,task_id,reviewer_id,commit_sha,verdict,evidence_json,notes,state,created_at) VALUES(?,?,?,?,?,?,?,'VALID',?)", id, t.id, ctx.principal.id, b.commit_sha, b.verdict, json(b.evidence ?? []), b.notes ?? null, nowIso());
      if (t.state === 'REVIEW_REQUESTED') setState(p, t, 'REVIEWING', actorOf(ctx));
      if (b.verdict === 'approve') {
        const sub = parseJson<{ evidence: { outcome: string }[] }>(t.submission_json, { evidence: [] });
        if (sub.evidence.some((e) => e.outcome === 'failed')) throw new ApiError('EVIDENCE_REQUIRED', '실패한 증거가 포함된 제출은 승인할 수 없습니다.');
        setState(p, t, 'VERIFIED', actorOf(ctx), { review_id: id });
      } else {
        setState(p, t, 'FIX_REQUIRED', actorOf(ctx), { review_id: id });
        if (t.attempts >= t.max_attempts) setState(p, t, 'BLOCKED', SYSTEM, { reason: 'max attempts reached after review' });
      }
      p.emit('task.reviewed', actorOf(ctx), { task_id: t.id, review_id: id, verdict: b.verdict, commit_sha: b.commit_sha });
      if (b.verdict === 'approve') releaseDependents(p, t.id);
      return taskView(p, loadTask(p, t.id), ctx, true);
    });
  },
  'tasks.complete': (p, ctx, a) => {
    require(ctx, 'task.complete');
    return p.sql.tx(() => {
      const t = loadTask(p, a.params.task_id);
      if (t.state !== 'VERIFIED') throw new ApiError('EVIDENCE_REQUIRED', 'COMPLETED는 독립 검토를 통과한 VERIFIED 작업만 가능합니다.', { state: t.state });
      const criteria = parseJson<string[]>(t.criteria_json, []);
      const sub = parseJson<{ evidence: { criterion_index: number; outcome: string }[]; criteria_version: number }>(t.submission_json, { evidence: [], criteria_version: 0 });
      if (sub.criteria_version !== t.criteria_version) throw new ApiError('EVIDENCE_REQUIRED', 'acceptance criteria changed after submission; resubmit');
      const missing = criteria.map((c, i) => ({ c, i })).filter(({ i }) => !sub.evidence.some((e) => e.criterion_index === i && e.outcome === 'passed'));
      if (missing.length) throw new ApiError('EVIDENCE_REQUIRED', '모든 필수 기준에 통과 증거가 필요합니다.', { missing: missing.map((m) => m.c) });
      const review = p.sql.one("SELECT id FROM task_reviews WHERE task_id=? AND verdict='approve' AND state='VALID' AND commit_sha=?", t.id, t.submitted_commit);
      if (!review) throw new ApiError('EVIDENCE_REQUIRED', 'valid independent approval for the submitted commit is required');
      setState(p, t, 'COMPLETED', actorOf(ctx));
      p.emit('task.completed', actorOf(ctx), { task_id: t.id, commit_sha: t.submitted_commit });
      const released = releaseDependents(p, t.id);
      p.count('tasks_completed');
      p.sample('task_completion_s', (Date.now() - Date.parse(t.created_at)) / 1000);
      return { task: taskView(p, loadTask(p, t.id), ctx, true), released_dependents: released };
    });
  },
  'tasks.fail': (p, ctx, a) => {
    const b = v.object({ lease_id: vId(), fence: v.int({ min: 1 }), error_code: v.string({ max: 80 }), message: v.optional(v.string({ max: 4000 })) }).parse(a.body);
    return p.sql.tx(() => {
      const t = loadTask(p, a.params.task_id);
      requireLease(p, ctx, t, b.lease_id, b.fence, 'fail', b);
      const msg = maskSecrets(b.message ?? '').text;
      p.sql.run("UPDATE task_leases SET state='RELEASED' WHERE lease_id=?", b.lease_id);
      endAttempt(p, t, 'failed', b.error_code);
      p.sql.run('UPDATE tasks SET last_error=? WHERE id=?', `${b.error_code}: ${msg}`.slice(0, 4000), t.id);
      const fresh = loadTask(p, t.id);
      if (fresh.state === 'CLAIMED') setState(p, fresh, 'RUNNING', actorOf(ctx));
      setState(p, fresh, 'FAILED', actorOf(ctx), { error_code: b.error_code });
      // identical consecutive failures or attempt budget → BLOCKED, else RETRYING → READY
      const lastTwo = p.sql.all<{ error_code: string }>("SELECT error_code FROM task_attempts WHERE task_id=? AND outcome='failed' ORDER BY id DESC LIMIT 2", t.id);
      const repeated = lastTwo.length === 2 && lastTwo[0].error_code === lastTwo[1].error_code && fresh.attempts >= fresh.max_attempts;
      if (fresh.attempts >= fresh.max_attempts || repeated) setState(p, fresh, 'BLOCKED', SYSTEM, { reason: 'max attempts reached', attempts: fresh.attempts });
      else { setState(p, fresh, 'RETRYING', SYSTEM); setState(p, fresh, 'READY', SYSTEM, { reason: 'retry' }); }
      p.count('task_failures');
      return taskView(p, loadTask(p, t.id), ctx, true);
    });
  },
  'tasks.cancel': (p, ctx, a) => {
    const b = v.object({ reason: v.string({ min: 1, max: 1000 }) }).parse(a.body);
    return p.sql.tx(() => {
      const t = loadTask(p, a.params.task_id);
      if (['COMPLETED', 'CANCELED', 'ARCHIVED'].includes(t.state)) throw new ApiError('INVALID_TRANSITION', `task is ${t.state}`);
      if (t.created_by !== ctx.principal.id && t.assignee_id !== ctx.principal.id) require(ctx, 'task.cancel');
      const revoked = p.sql.run("UPDATE task_leases SET state='REVOKED' WHERE task_id=? AND state='ACTIVE'", t.id);
      if (revoked) endAttempt(p, t, 'canceled');
      const jobs = p.sql.run("UPDATE jobs SET state='CANCEL_REQUESTED', cancel_requested_at=? WHERE task_id=? AND state IN ('QUEUED','WAITING_WORKER','CLAIMED','RUNNING')", Date.now(), t.id);
      if (['FAILED'].includes(t.state)) setState(p, t, 'RETRYING', SYSTEM);
      if (t.state === 'RETRYING') setState(p, t, 'READY', SYSTEM);
      if (t.state === 'VERIFIED') setState(p, t, 'FIX_REQUIRED', SYSTEM);
      setState(p, t, 'CANCELED', actorOf(ctx), { reason: b.reason });
      p.emit('task.canceled', actorOf(ctx), { task_id: t.id, reason: b.reason, leases_revoked: revoked, jobs_cancel_requested: jobs });
      p.count('tasks_canceled');
      return { task: taskView(p, loadTask(p, t.id), ctx), leases_revoked: revoked, jobs_cancel_requested: jobs, note: jobs ? '실행 중인 작업에는 취소가 요청되었으며, 작업자의 종료 확인 후 STOP_CONFIRMED가 표시됩니다.' : null };
    });
  },
  'tasks.handoff.offer': (p, ctx, a) => {
    const b = v.object({ to_agent: vId(), checkpoint_id: v.optional(vId()), next_actions: v.optional(v.array(v.string({ max: 500 }), { max: 30 })), notes: v.optional(v.string({ max: 8000 })) }).parse(a.body);
    return p.sql.tx(() => {
      const t = loadTask(p, a.params.task_id);
      if (t.assignee_id !== ctx.principal.id && ctx.principal.kind !== 'owner' && ctx.role !== 'director') throw new ApiError('FORBIDDEN', 'only the assignee, a director or the owner can hand off');
      const to = p.member(b.to_agent);
      if (!to || to.kind !== 'agent' || to.status !== 'ACTIVE') throw new ApiError('VALIDATION_FAILED', 'target must be an active agent member');
      if (b.to_agent === t.assignee_id) throw new ApiError('VALIDATION_FAILED', 'target is already the assignee');
      const cp = b.checkpoint_id ? p.sql.one<Record<string, unknown>>('SELECT * FROM checkpoints WHERE id=? AND task_id=?', b.checkpoint_id, t.id) : p.sql.one<Record<string, unknown>>('SELECT * FROM checkpoints WHERE task_id=? ORDER BY created_at DESC LIMIT 1', t.id);
      if (b.checkpoint_id && !cp) throw new ApiError('NOT_FOUND', 'checkpoint not found');
      const criteria = parseJson<string[]>(t.criteria_json, []);
      const sub = parseJson<{ evidence?: { criterion_index: number; outcome: string }[] }>(t.submission_json, {});
      const done = new Set((sub.evidence ?? []).filter((e) => e.outcome === 'passed').map((e) => e.criterion_index));
      const pkg = {
        objective: t.objective, state: t.state, base_commit: null, current_commit: (cp?.commit_sha as string) ?? t.submitted_commit, branch: t.branch,
        criteria_done: criteria.filter((_, i) => done.has(i)), criteria_remaining: criteria.filter((_, i) => !done.has(i)),
        checkpoint: cp ? { id: cp.id, manifest_hash: cp.manifest_hash, manifest: parseJson(cp.manifest_json as string, {}), context: parseJson(cp.context_json as string, {}) } : null,
        last_error_masked: t.last_error ? maskSecrets(t.last_error).text : null,
        recent_jobs: p.sql.all('SELECT id, kind, state, exit_code, commit_sha FROM jobs WHERE task_id=? ORDER BY created_at DESC LIMIT 10', t.id),
        verified_memory: p.sql.all("SELECT id, title, type FROM memory_entries WHERE state='VERIFIED' ORDER BY verified_at DESC LIMIT 10"),
        next_actions: b.next_actions ?? [], notes: b.notes ? maskSecrets(b.notes).text : null,
        minimum_permissions: ['task.claim', 'task.update', ...(t.workspace_policy !== 'none' ? ['workspace.write', 'git.branch'] : [])],
        excluded: 'secrets, credentials and personal data are never included',
      };
      const id = newProjectScopedId('handoff', p.projectId);
      p.sql.run("INSERT INTO handoffs(id,task_id,from_agent,to_agent,checkpoint_id,package_json,state,created_at) VALUES(?,?,?,?,?,?,'OFFERED',?)", id, t.id, t.assignee_id ?? ctx.principal.id, b.to_agent, (cp?.id as string) ?? null, json(pkg), nowIso());
      const revoked = p.sql.run("UPDATE task_leases SET state='RELEASED' WHERE task_id=? AND state='ACTIVE'", t.id);
      if (revoked) endAttempt(p, t, 'handed_off');
      if (t.state === 'CLAIMED' || t.state === 'RUNNING' || t.state === 'CHECKPOINTING' || t.state === 'ASSIGNED') setState(p, t, 'HANDOFF', actorOf(ctx), { handoff_id: id });
      else if (t.state === 'READY') { setState(p, t, 'ASSIGNED', actorOf(ctx)); setState(p, t, 'HANDOFF', actorOf(ctx), { handoff_id: id }); }
      else throw new ApiError('INVALID_TRANSITION', `cannot hand off a ${t.state} task`);
      const ev = p.emit('task.handoff_offered', actorOf(ctx), { task_id: t.id, handoff_id: id, to_agent: b.to_agent });
      deliver(p, [b.to_agent], 'handoff', id, ev.event_id);
      p.count('handoffs');
      return { handoff_id: id, package: pkg, task: taskView(p, loadTask(p, t.id), ctx) };
    });
  },
  'tasks.handoff.respond': (p, ctx, a) => {
    const b = v.object({ handoff_id: vId(), accept: v.bool() }).parse(a.body);
    return p.sql.tx(() => {
      const h = p.sql.one<{ id: string; task_id: string; to_agent: string; state: string; package_json: string }>('SELECT * FROM handoffs WHERE id=?', b.handoff_id);
      if (!h || h.task_id !== a.params.task_id) throw new ApiError('NOT_FOUND', 'handoff not found');
      if (h.to_agent !== ctx.principal.id) throw new ApiError('FORBIDDEN', 'handoff is addressed to another AI');
      if (h.state !== 'OFFERED') throw new ApiError('INVALID_TRANSITION', `handoff is ${h.state}`);
      const t = loadTask(p, h.task_id);
      p.sql.run('UPDATE handoffs SET state=?, acknowledged_at=? WHERE id=?', b.accept ? 'ACCEPTED' : 'DECLINED', nowIso(), h.id);
      if (b.accept) {
        p.sql.run('UPDATE tasks SET assignee_id=?, branch=?, assignment_reason_json=?, updated_at=? WHERE id=?', ctx.principal.id, `ai/${ctx.principal.id}/${t.id}`, json({ mode: 'handoff', handoff_id: h.id }), nowIso(), t.id);
        setState(p, loadTask(p, t.id), 'ASSIGNED', actorOf(ctx), { handoff_id: h.id });
      } else setState(p, t, 'READY', actorOf(ctx), { handoff_id: h.id, declined: true });
      p.emit('task.handoff_accepted', actorOf(ctx), { task_id: t.id, handoff_id: h.id, accepted: b.accept });
      return { handoff_id: h.id, accepted: b.accept, package: parseJson(h.package_json, {}), task: taskView(p, loadTask(p, t.id), ctx) };
    });
  },
  'tasks.update': (p, ctx, a) => {
    const b = v.object({ title: v.optional(v.string({ min: 1, max: 200 })), objective: v.optional(v.string({ min: 1, max: 8000 })), priority: v.optional(v.enum(TASK_PRIORITIES)), acceptance_criteria: v.optional(v.array(v.string({ min: 1, max: 500 }), { min: 1, max: 40 })), expected_version: v.int({ min: 1 }) }).parse(a.body);
    return p.sql.tx(() => {
      const t = loadTask(p, a.params.task_id);
      if (t.version !== b.expected_version) throw new ApiError('VERSION_CONFLICT', '작업이 다른 주체에 의해 변경되었습니다.', { current_version: t.version });
      if (['COMPLETED', 'ARCHIVED', 'CANCELED'].includes(t.state)) throw new ApiError('INVALID_TRANSITION', `task is ${t.state}`);
      const criteriaChanged = b.acceptance_criteria && JSON.stringify(b.acceptance_criteria) !== t.criteria_json;
      p.sql.run('UPDATE tasks SET title=COALESCE(?,title), objective=COALESCE(?,objective), priority=COALESCE(?,priority), criteria_json=COALESCE(?,criteria_json), criteria_version=criteria_version+?, updated_at=?, version=version+1 WHERE id=? AND version=?',
        b.title ?? null, b.objective ?? null, b.priority ?? null, b.acceptance_criteria ? json(b.acceptance_criteria) : null, criteriaChanged ? 1 : 0, nowIso(), t.id, b.expected_version);
      if (criteriaChanged && ['VERIFIED'].includes(t.state)) setState(p, loadTask(p, t.id), 'FIX_REQUIRED', SYSTEM, { reason: 'acceptance criteria changed; re-verification required' });
      p.emit('task.updated', actorOf(ctx), { task_id: t.id, criteria_changed: !!criteriaChanged });
      return taskView(p, loadTask(p, t.id), ctx, true);
    });
  },
  'tasks.dag': (p) => ({
    nodes: p.sql.all('SELECT id, title, state, priority, assignee_id FROM tasks WHERE state != \'ARCHIVED\''),
    edges: p.sql.all('SELECT task_id AS "to", prerequisite_id AS "from", required_state FROM task_dependencies'),
  }),
};

/** Alarm sweep: expire leases (never assumes the process stopped). */
export function sweepLeases(p: P): number {
  const expired = p.sql.all<LeaseRow>("SELECT * FROM task_leases WHERE state='ACTIVE' AND expires_at <= ?", Date.now());
  for (const l of expired) {
    p.sql.tx(() => {
      p.sql.run("UPDATE task_leases SET state='EXPIRED' WHERE lease_id=? AND state='ACTIVE'", l.lease_id);
      const t = p.sql.one<TaskRow>('SELECT * FROM tasks WHERE id=?', l.task_id);
      if (!t) return;
      p.sql.run("UPDATE task_attempts SET ended_at=?, outcome='lease_expired' WHERE task_id=? AND fence=? AND ended_at IS NULL", nowIso(), t.id, l.fence);
      p.emit('task.lease_expired', SYSTEM, { task_id: t.id, holder_id: l.holder_id, fence: l.fence });
      p.count('lease_expired');
      if (['CLAIMED', 'RUNNING', 'CHECKPOINTING', 'TESTING', 'RATE_LIMITED'].includes(t.state)) {
        // jobs with external side effects must be confirmed stopped before reassignment
        const running = p.sql.scalar<number>("SELECT COUNT(*) FROM jobs WHERE task_id=? AND state IN ('CLAIMED','RUNNING')", t.id);
        if (running > 0) { if (t.state !== 'RATE_LIMITED') { setState(p, t, t.state === 'CLAIMED' ? 'PAUSED' : 'PAUSED', SYSTEM, { reason: 'lease expired with running job; awaiting stop confirmation' }); } return; }
        if (t.state === 'CHECKPOINTING') setState(p, t, 'RUNNING', SYSTEM);
        if (t.state === 'TESTING') { setState(p, t, 'FAILED', SYSTEM); setState(p, t, 'READY', SYSTEM); return; }
        if (t.state === 'RATE_LIMITED') { setState(p, t, 'READY', SYSTEM, { reason: 'lease expired' }); return; }
        setState(p, t, 'READY', SYSTEM, { reason: 'lease expired' });
      }
    });
  }
  return expired.length;
}
