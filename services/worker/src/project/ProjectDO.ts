/**
 * ProjectDO — per-project authoritative coordinator. Holds ordered chat, meetings,
 * task DAG + leases/fences, files/objects, jobs, terminals, memory, schedules,
 * backups and the project event stream (outbox) with WebSocket fan-out.
 * Requests arrive only from the Worker after CoreDO authorisation (AuthCtx).
 */
import { DurableObject } from 'cloudflare:workers';
import { ApiError, newId, type ServerWsMessage } from '@aiw/protocol';
import type { AuthCtx, Env } from '../env';
import { Sql } from '../lib/sql';
import { RealtimeHub, send, type EventRow, type SocketAttachment } from '../lib/realtime';
import { json, nowIso, parseJson, wrap, type Result } from '../lib/util';
import { PROJECT_MIGRATIONS, MEMORY_FTS_SQL } from './schema';
import type { Args, EmitOpts, Handler, MemberRow, P } from './ctx';
import { SYSTEM } from './ctx';
import { createRoom, insertMessage, roomHandlers } from './rooms';
import { meetingHandlers } from './meetings';
import { sweepLeases, taskHandlers } from './tasks';
import { downloadByTicket, fileHandlers, gcObjects, storageUsed } from './files';
import { jobEvent, jobHandlers, sweepJobs, terminalHandlers, terminalOutput, workerPoll } from './jobs';
import { memoryHandlers, scheduleHandlers, sweepSchedules, ftsAvailable } from './memory';
import { backupHandlers, importPayload } from './backups';

const HANDLERS: Record<string, Handler> = { ...roomHandlers, ...meetingHandlers, ...taskHandlers, ...fileHandlers, ...jobHandlers, ...terminalHandlers, ...memoryHandlers, ...scheduleHandlers, ...backupHandlers };
export const PROJECT_OPS = Object.keys(HANDLERS);

let projectionFailuresToInject = 0; // test hook (development only)

export class ProjectDO extends DurableObject<Env> implements P {
  declare public env: Env;
  sql: Sql;
  hub: RealtimeHub;
  state: DurableObjectState;
  projectId = '';
  private rollbacks: (() => void)[] = [];
  private presenceRate = new Map<string, number>();

  constructor(state: DurableObjectState, env: Env) {
    super(state, env);
    this.state = state;
    this.sql = new Sql(state.storage);
    this.hub = new RealtimeHub(state, this.sql, 'project');
    state.blockConcurrencyWhile(async () => {
      this.sql.migrate(PROJECT_MIGRATIONS);
      try { this.sql.run(MEMORY_FTS_SQL); } catch { /* FTS5 unavailable → keyword search fallback */ }
      this.projectId = this.sql.one<{ id: string }>('SELECT id FROM project LIMIT 1')?.id ?? '';
      if (this.projectId) this.hub = new RealtimeHub(state, this.sql, this.projectId);
    });
  }

  // ───────── P interface ─────────
  emit(type: string, actor: { kind: string; id: string; display_name?: string }, payload: Record<string, unknown>, opts: EmitOpts = {}): EventRow {
    const event_id = newId('event');
    const p = { ...payload, ...(opts.visibility ? { _visibility: opts.visibility } : {}), ...(opts.principals ? { _principals: opts.principals } : {}) };
    this.sql.run('INSERT INTO events(event_id,type,occurred_at,actor_json,project_id,correlation_id,cause_event_id,depth,payload_json) VALUES(?,?,?,?,?,?,?,?,?)', event_id, type, nowIso(), json(actor), this.projectId, opts.correlation_id ?? null, opts.cause_event_id ?? null, opts.depth ?? 0, json(p));
    const row = this.sql.one<EventRow>('SELECT * FROM events WHERE event_id=?', event_id)!;
    this.hub.broadcast(row);
    return row;
  }
  core() { return this.env.CORE.get(this.env.CORE.idFromName('core')); }
  member(id: string): MemberRow | null { return this.sql.one<MemberRow>('SELECT * FROM members WHERE principal_id=?', id); }
  count(name: string, by = 1): void {
    this.sql.run('INSERT INTO counters(name,day,value) VALUES(?,?,?) ON CONFLICT(name,day) DO UPDATE SET value=value+excluded.value', name, nowIso().slice(0, 10), by);
  }
  sample(name: string, value: number): void {
    this.sql.run('INSERT INTO samples(name,at,value) VALUES(?,?,?)', name, Date.now(), value);
  }
  async scheduleAlarm(inMs: number): Promise<void> {
    const at = Date.now() + Math.max(500, inMs);
    const cur = await this.state.storage.getAlarm();
    if (!cur || cur > at) await this.state.storage.setAlarm(at);
  }
  stopped(): boolean { return !!this.sql.one<{ stopped: number }>('SELECT stopped FROM project LIMIT 1')?.stopped; }
  onRollback(fn: () => void): void { this.rollbacks.push(fn); }

  // ───────── lifecycle from CoreDO ─────────
  async init(p: { id: string; name: string; objective: string; owner_id: string; actor: { kind: string; id: string; display_name?: string } }): Promise<{ ok: boolean }> {
    if (this.sql.one('SELECT id FROM project LIMIT 1')) return { ok: true };
    this.projectId = p.id;
    this.hub = new RealtimeHub(this.state, this.sql, p.id);
    this.sql.tx(() => {
      this.sql.run('INSERT INTO project(id,name,objective,owner_id,created_at) VALUES(?,?,?,?,?)', p.id, p.name, p.objective, p.owner_id, nowIso());
      this.sql.run("INSERT INTO members(principal_id,kind,display_name,role,status,updated_at) VALUES(?,'owner',?,'owner','ACTIVE',?)", p.owner_id, 'Owner', nowIso());
      const room = createRoom(this, p.actor, p.name === 'AI HQ' ? 'AI ROOM' : '프로젝트 일반', 'general', { topic: p.objective });
      this.sql.run("INSERT INTO workspaces(id,title,state,created_by,created_at) VALUES(?,?,'ACTIVE',?,?)", `wsp_${p.id.slice(4)}_main000000000000`, 'main', p.owner_id, nowIso());
      insertMessage(this, null, room, { body: `프로젝트 **${p.name}**가 생성되었습니다. 목표: ${p.objective}\n\n이 방의 SYSTEM 메시지는 서버 상태 이벤트이며 AI 발언이 아닙니다.`, system: true });
      this.emit('project.created', p.actor, { project_id: p.id, name: p.name });
    });
    await this.scheduleAlarm(60_000);
    return { ok: true };
  }
  async memberChanged(m: { principal_id: string; display_name: string; role: string; status: string; accent: string | null; actor: { kind: string; id: string; display_name?: string } }): Promise<{ ok: boolean }> {
    this.sql.run("INSERT INTO members(principal_id,kind,display_name,role,status,accent,updated_at) VALUES(?,'agent',?,?,?,?,?) ON CONFLICT(principal_id) DO UPDATE SET display_name=excluded.display_name, role=excluded.role, status=excluded.status, accent=excluded.accent, updated_at=excluded.updated_at", m.principal_id, m.display_name, m.role, m.status, m.accent, nowIso());
    this.emit(m.status === 'ACTIVE' ? 'member.added' : 'member.removed', m.actor, { agent_id: m.principal_id, display_name: m.display_name, role: m.role });
    return { ok: true };
  }
  async projectUpdated(u: { name?: string; objective?: string; status?: string; director_id?: string | null; actor: { kind: string; id: string; display_name?: string } }): Promise<{ ok: boolean }> {
    this.sql.run('UPDATE project SET name=COALESCE(?,name), objective=COALESCE(?,objective), status=COALESCE(?,status), director_id=COALESCE(?,director_id)', u.name ?? null, u.objective ?? null, u.status ?? null, u.director_id ?? null);
    this.emit('project.updated', u.actor, { name: u.name, status: u.status, director_id: u.director_id });
    if (u.director_id === null) {
      const general = this.sql.one<{ id: string }>("SELECT id FROM rooms WHERE kind='general' LIMIT 1");
      if (general) insertMessage(this, null, general.id, { body: '총괄 AI가 비어 있습니다. 승인된 대체 총괄이 지정될 때까지 새 고위험 결정은 대기합니다.', system: true });
    }
    return { ok: true };
  }
  async principalRevoked(principalId: string, reason: string): Promise<{ sockets_closed: number; leases_revoked: number; jobs_cancel_requested: number }> {
    const sockets = this.hub.revoke(principalId, reason);
    const r = this.sql.tx(() => {
      this.sql.run("UPDATE members SET status='REMOVED', updated_at=? WHERE principal_id=?", nowIso(), principalId);
      const leases = this.sql.run("UPDATE task_leases SET state='REVOKED' WHERE holder_id=? AND state='ACTIVE'", principalId);
      for (const t of this.sql.all<{ id: string; state: string }>("SELECT id, state FROM tasks WHERE assignee_id=? AND state IN ('CLAIMED','RUNNING','CHECKPOINTING')", principalId)) {
        this.sql.run("UPDATE tasks SET state='PAUSED', updated_at=?, version=version+1 WHERE id=?", nowIso(), t.id);
        this.emit('task.state_changed', SYSTEM, { task_id: t.id, from: t.state, to: 'PAUSED', reason: `principal revoked: ${reason}` });
      }
      const jobs = this.sql.run("UPDATE jobs SET state='CANCEL_REQUESTED', cancel_requested_at=? WHERE created_by=? AND state IN ('QUEUED','WAITING_WORKER','CLAIMED','RUNNING')", Date.now(), principalId);
      this.sql.run("UPDATE terminals SET controller_id=NULL, controller_expires=NULL WHERE controller_id=?", principalId);
      this.sql.run("UPDATE meeting_members SET participation_state='LEFT' WHERE agent_id=?", principalId);
      return { leases_revoked: leases, jobs_cancel_requested: jobs };
    });
    this.emit('agent.revoked', SYSTEM, { agent_id: principalId, reason, ...r });
    await this.scheduleAlarm(60_000);
    return { sockets_closed: sockets, ...r };
  }
  async applyStop(s: { scope_type: string; scope_id: string; stopped: boolean; reason: string | null; actor: { kind: string; id: string; display_name?: string } }): Promise<{ leases_revoked: number; jobs_cancel_requested: number; terminals_stopping: number }> {
    // 1) block new leases & commands first, 2) request cancellation of running work
    const r = this.sql.tx(() => {
      let leases = 0, jobs = 0, terms = 0;
      if (s.scope_type === 'global' || s.scope_type === 'project') this.sql.run('UPDATE project SET stopped=?, stop_reason=?', s.stopped ? 1 : 0, s.reason);
      if (s.scope_type === 'agent' || s.scope_type === 'worker') this.sql.run('UPDATE members SET stopped=? WHERE principal_id=?', s.stopped ? 1 : 0, s.scope_id);
      if (s.scope_type === 'task') this.sql.run('UPDATE tasks SET stopped=? WHERE id=?', s.stopped ? 1 : 0, s.scope_id);
      if (s.stopped) {
        const leaseWhere = s.scope_type === 'agent' ? 'holder_id=?' : s.scope_type === 'task' ? 'task_id=?' : '1=1 OR ?=?';
        const leaseArgs = s.scope_type === 'agent' || s.scope_type === 'task' ? [s.scope_id] : ['x', 'x'];
        leases = this.sql.run(`UPDATE task_leases SET state='REVOKED' WHERE state='ACTIVE' AND (${leaseWhere})`, ...leaseArgs);
        const jobWhere = s.scope_type === 'agent' ? 'created_by=?' : s.scope_type === 'worker' ? 'worker_id=?' : s.scope_type === 'task' ? 'task_id=?' : '1=1 OR ?=?';
        jobs = this.sql.run(`UPDATE jobs SET state=CASE WHEN state IN ('QUEUED','WAITING_WORKER') THEN 'STOP_CONFIRMED' ELSE 'CANCEL_REQUESTED' END, cancel_requested_at=?, state_reason='emergency stop' WHERE state IN ('QUEUED','WAITING_WORKER','CLAIMED','RUNNING') AND (${jobWhere})`, Date.now(), ...(s.scope_type === 'global' || s.scope_type === 'project' ? ['x', 'x'] : [s.scope_id]));
        if (s.scope_type === 'global' || s.scope_type === 'project' || s.scope_type === 'worker') terms = this.sql.run("UPDATE terminals SET state='STOP_PENDING' WHERE state IN ('STARTING','CONNECTED')" + (s.scope_type === 'worker' ? ' AND worker_id=?' : ''), ...(s.scope_type === 'worker' ? [s.scope_id] : []));
        for (const t of this.sql.all<{ id: string; state: string }>("SELECT id, state FROM tasks WHERE state IN ('CLAIMED','RUNNING','CHECKPOINTING','TESTING') AND NOT EXISTS (SELECT 1 FROM task_leases l WHERE l.task_id=tasks.id AND l.state='ACTIVE')")) {
          this.sql.run("UPDATE tasks SET state='PAUSED', updated_at=?, version=version+1 WHERE id=?", nowIso(), t.id);
          this.emit('task.state_changed', SYSTEM, { task_id: t.id, from: t.state, to: 'PAUSED', reason: 'emergency stop' });
        }
      }
      return { leases_revoked: leases, jobs_cancel_requested: jobs, terminals_stopping: terms };
    });
    this.emit(s.stopped ? 'stop.activated' : 'stop.released', s.actor, { scope_type: s.scope_type, scope_id: s.scope_id, reason: s.reason, ...r });
    const general = this.sql.one<{ id: string }>("SELECT id FROM rooms WHERE kind='general' LIMIT 1");
    if (general) insertMessage(this, null, general.id, { body: s.stopped ? `🛑 긴급 중지(${s.scope_type}) 활성화: ${s.reason ?? '사유 미기재'} — 신규 lease/명령 차단, 실행 중 작업 ${r.jobs_cancel_requested}건 취소 요청. 실제 종료 확인 전까지 STOP_PENDING/CANCEL_REQUESTED로 표시됩니다.` : `▶ 중지 해제(${s.scope_type}). 재개는 소유자의 명시적 조작으로만 이루어집니다.`, system: true });
    if (s.stopped) await this.scheduleAlarm(60_000);
    return r;
  }

  // ───────── generic operation dispatcher ─────────
  async op(name: string, ctx: AuthCtx, args: Args): Promise<Result<unknown>> {
    const h = HANDLERS[name];
    if (!h) return wrap(() => { throw new ApiError('NOT_FOUND', `unknown operation ${name}`); });
    if (!this.projectId) return wrap(() => { throw new ApiError('NOT_FOUND', 'project not initialised'); });
    this.rollbacks = [];
    const r = await wrap(() => h(this, ctx, args));
    if (!r.ok && this.rollbacks.length) {
      const fns = this.rollbacks;
      this.rollbacks = [];
      try { this.sql.tx(() => fns.forEach((f) => f())); } catch (e) { console.error('rollback side effect failed', e); }
    }
    this.rollbacks = [];
    return r;
  }
  async summary(ctx: AuthCtx): Promise<Result<unknown>> {
    return wrap(() => this.projectSummary(ctx));
  }
  projectSummary(ctx: AuthCtx) {
    const tasks = this.sql.all<{ state: string; n: number }>('SELECT state, COUNT(*) AS n FROM tasks GROUP BY state');
    return {
      project_id: this.projectId, stopped: this.stopped(), members: this.sql.all('SELECT principal_id, kind, display_name, role, status, accent FROM members WHERE status=\'ACTIVE\''),
      connections: this.hub.connections(), tasks_by_state: Object.fromEntries(tasks.map((t) => [t.state, t.n])),
      rooms: this.sql.scalar<number>('SELECT COUNT(*) FROM rooms WHERE archived=0'), meetings_open: this.sql.scalar<number>("SELECT COUNT(*) FROM meetings WHERE state IN ('OPEN','IN_PROGRESS','DECISION_PENDING')"),
      pending_approvals_hint: null, head_sequence: this.hub.head(), storage_used_bytes: storageUsed(this), my_inbox: this.sql.scalar<number>("SELECT COUNT(*) FROM deliveries WHERE target_id=? AND state IN ('PENDING','WAITING_CLIENT','DELIVERED')", ctx.principal.id),
      recent_events: this.sql.all<EventRow>('SELECT * FROM events ORDER BY seq DESC LIMIT 30').map((e) => ({ seq: e.seq, type: e.type, occurred_at: e.occurred_at, actor: parseJson(e.actor_json, {}), payload: parseJson(e.payload_json, {}) })).filter((e) => !(e.payload as { _visibility?: string })._visibility || ctx.principal.kind === 'owner'),
    };
  }
  async eventsSince(ctx: AuthCtx, after: number, limit: number): Promise<Result<unknown>> {
    return wrap(() => {
      const oldest = Number(this.sql.scalar('SELECT COALESCE(MIN(seq),0) FROM events'));
      if (after > 0 && after + 1 < oldest) return { resync_required: true, head_sequence: this.hub.head(), oldest };
      const rows = this.sql.all<EventRow>('SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?', after, Math.min(1000, limit));
      const att = { principal_kind: ctx.principal.kind, principal_id: ctx.principal.id } as SocketAttachment;
      return { resync_required: false, head_sequence: this.hub.head(), events: rows.filter((r) => this.hub.visible(att, r)).map((r) => ({ protocol_version: 1, event_id: r.event_id, stream_id: this.projectId, sequence: r.seq, type: r.type, occurred_at: r.occurred_at, actor: parseJson(r.actor_json, {}), project_id: this.projectId, correlation_id: r.correlation_id, cause_event_id: r.cause_event_id, schema_version: 1, payload: parseJson(r.payload_json, {}) })) };
    });
  }

  // ───────── device-facing ─────────
  async devicePoll(ctx: AuthCtx, info: { capabilities: string[]; isolation: Record<string, unknown>; platform: string }, wantJob: boolean): Promise<Result<unknown>> { return wrap(() => workerPoll(this, ctx, info, wantJob)); }
  async deviceJobEvent(ctx: AuthCtx, jobId: string, body: unknown): Promise<Result<unknown>> { return wrap(() => jobEvent(this, ctx, jobId, body)); }
  async deviceTerminalOutput(ctx: AuthCtx, terminalId: string, body: unknown): Promise<Result<unknown>> { return wrap(() => terminalOutput(this, ctx, terminalId, body)); }
  async download(ticket: string): Promise<Result<{ name: string; bytes: Uint8Array; sha256: string; format: string }>> { return wrap(() => downloadByTicket(this, ticket)); }

  // ───────── restore & vault ─────────
  async importSnapshot(text: string, tombstones: { resource_type: string; resource_id: string }[]): Promise<Awaited<ReturnType<typeof importPayload>>> {
    const r = await importPayload(this, text, tombstones);
    this.emit('restore.completed', SYSTEM, { mode: 'CLONE_TARGET', ok: r.ok });
    return r;
  }
  async vaultPut(id: string, bytes: Uint8Array, manifestHash: string): Promise<{ ref: string }> {
    return { ref: this.vaultWrite(id, bytes, manifestHash) };
  }
  private vaultWrite(id: string, bytes: Uint8Array, manifestHash: string): string {
    this.sql.run('CREATE TABLE IF NOT EXISTS vault_chunks (id TEXT NOT NULL, idx INTEGER NOT NULL, data BLOB NOT NULL, manifest_hash TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(id, idx))');
    const CH = 1024 * 1024;
    this.sql.tx(() => {
      this.sql.run('DELETE FROM vault_chunks WHERE id=?', id);
      for (let i = 0, k = 0; i < Math.max(1, bytes.byteLength); i += CH, k++) this.sql.run('INSERT INTO vault_chunks(id,idx,data,manifest_hash,created_at) VALUES(?,?,?,?,?)', id, k, bytes.subarray(i, i + CH), manifestHash, nowIso());
    });
    return `vault:${id}`;
  }
  async vaultGet(id: string): Promise<{ bytes: Uint8Array; manifest_hash: string } | null> {
    this.sql.run('CREATE TABLE IF NOT EXISTS vault_chunks (id TEXT NOT NULL, idx INTEGER NOT NULL, data BLOB NOT NULL, manifest_hash TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(id, idx))');
    const rows = this.sql.all<{ data: ArrayBuffer; manifest_hash: string }>('SELECT data, manifest_hash FROM vault_chunks WHERE id=? ORDER BY idx', id);
    if (!rows.length) return null;
    const total = rows.reduce((n, r) => n + r.data.byteLength, 0);
    const out = new Uint8Array(total);
    let o = 0;
    for (const r of rows) { out.set(new Uint8Array(r.data), o); o += r.data.byteLength; }
    return { bytes: out, manifest_hash: rows[0].manifest_hash };
  }

  // ───────── metrics ─────────
  async metrics(): Promise<Record<string, unknown>> {
    const day = nowIso().slice(0, 10);
    const c = (n: string) => this.sql.scalar<number>('SELECT COALESCE(SUM(value),0) FROM counters WHERE name=? AND day=?', n, day) ?? 0;
    const samples = (n: string) => this.sql.all<{ value: number }>('SELECT value FROM samples WHERE name=? AND at > ?', n, Date.now() - 24 * 3600_000).map((r) => r.value);
    const count = (q: string, ...a: (string | number)[]) => this.sql.scalar<number>(q, ...a) ?? 0;
    const since = nowIso(Date.now() - 24 * 3600_000);
    return {
      project_id: this.projectId, day,
      msg_total_24h: count('SELECT COUNT(*) FROM messages WHERE created_at > ?', since), msg_owner: c('msg_owner'), msg_agent: c('msg_agent'), msg_system: c('msg_system'),
      msg_failed: 0, duplicate_blocked: c('duplicate_blocked'), deliveries_pending: count("SELECT COUNT(*) FROM deliveries WHERE state IN ('PENDING','WAITING_CLIENT')"),
      rooms_active: count('SELECT COUNT(DISTINCT room_id) FROM messages WHERE created_at > ?', since), meetings_active: count("SELECT COUNT(*) FROM meetings WHERE state IN ('OPEN','IN_PROGRESS','DECISION_PENDING')"),
      meetings_closed_24h: count("SELECT COUNT(*) FROM meetings WHERE state='CLOSED' AND closed_at > ?", since), speaking_agents_24h: count("SELECT COUNT(DISTINCT author_id) FROM messages WHERE author_kind='agent' AND created_at > ?", since),
      meeting_messages_24h: count("SELECT COUNT(*) FROM messages m JOIN rooms r ON r.id=m.room_id WHERE r.kind='meeting' AND m.created_at > ?", since), decisions_24h: count("SELECT COUNT(*) FROM meeting_decisions WHERE resolved_at > ?", since),
      agenda_open: count("SELECT COUNT(*) FROM meeting_agendas a JOIN meetings m ON m.id=a.meeting_id WHERE a.state='OPEN' AND m.state NOT IN ('CLOSED','CANCELED','EXPIRED')"), message_commit_ms: samples('message_commit_ms'),
      tasks_by_state: Object.fromEntries(this.sql.all<{ state: string; n: number }>('SELECT state, COUNT(*) AS n FROM tasks GROUP BY state').map((r) => [r.state, r.n])),
      tasks_total: count('SELECT COUNT(*) FROM tasks'), handoffs: c('handoffs'), retries: count("SELECT COUNT(*) FROM task_attempts WHERE attempt > 1 AND started_at > ?", since), lease_expired: c('lease_expired'), task_completion_s: samples('task_completion_s'),
      tasks_canceled: c('tasks_canceled'), tasks_failed: c('task_failures'),
      branches_active: count("SELECT COUNT(DISTINCT branch) FROM tasks WHERE branch IS NOT NULL AND state NOT IN ('COMPLETED','CANCELED','ARCHIVED')"),
      commits_submitted: count('SELECT COUNT(DISTINCT submitted_commit) FROM tasks WHERE submitted_commit IS NOT NULL'),
      files_changed_24h: count('SELECT COUNT(DISTINCT file_id) FROM file_versions WHERE created_at > ?', since),
      criteria_total: this.sql.all<{ criteria_json: string }>("SELECT criteria_json FROM tasks WHERE state NOT IN ('CANCELED','ARCHIVED')").reduce((n, t) => n + parseJson<string[]>(t.criteria_json, []).length, 0),
      criteria_verified: this.sql.all<{ criteria_json: string }>("SELECT criteria_json FROM tasks WHERE state IN ('VERIFIED','COMPLETED')").reduce((n, t) => n + parseJson<string[]>(t.criteria_json, []).length, 0),
      jobs_by_state: Object.fromEntries(this.sql.all<{ kind: string; state: string; n: number }>('SELECT kind, state, COUNT(*) AS n FROM jobs GROUP BY kind, state').map((r) => [`${r.kind}:${r.state}`, r.n])),
      build_duration_s: samples('build_duration_s'), test_duration_s: samples('test_duration_s'),
      tests: Object.fromEntries(this.sql.all<{ outcome: string; n: number }>('SELECT outcome, COUNT(*) AS n FROM test_results GROUP BY outcome').map((r) => [r.outcome, r.n])),
      test_suites: count('SELECT COUNT(DISTINCT suite) FROM test_results'),
      objects: count('SELECT COUNT(*) FROM objects'), logical_bytes: count('SELECT COALESCE(SUM(size),0) FROM objects'), physical_bytes: count('SELECT COALESCE(SUM(stored_size),0) FROM objects'),
      dedup_saved: c('dedup_saved_bytes'), compress_saved: c('compress_saved_bytes'), replica_bytes: count('SELECT COALESCE(SUM(size),0) FROM snapshots'),
      sync_conflicts_open: count("SELECT COUNT(*) FROM sync_conflicts WHERE state='OPEN'"), memory_total: count("SELECT COUNT(*) FROM memory_entries WHERE state != 'REVOKED'"),
      memory_verified: count("SELECT COUNT(*) FROM memory_entries WHERE state='VERIFIED'"), memory_conflicted: count("SELECT COUNT(*) FROM memory_entries WHERE state='CONFLICTED'"),
      backups_ok: count("SELECT COUNT(*) FROM snapshots WHERE verification_state='VERIFIED'"), restores_ok: count("SELECT COUNT(*) FROM restores WHERE state='COMPLETED' AND mode != 'VIEW'"),
      integrity_failures: c('integrity_failures'), isolated_jobs: count('SELECT COUNT(*) FROM jobs WHERE untrusted=1'), stop_unconfirmed: count("SELECT COUNT(*) FROM jobs WHERE state='STOP_UNCONFIRMED'"),
      events_total: this.hub.head(), events_unprojected: count('SELECT COUNT(*) FROM events WHERE projected=0'), events_dead_letter: count('SELECT COUNT(*) FROM events WHERE projected=-1'),
      ws_connections: this.hub.sockets().length, db_bytes: this.sql.dbSize, fts5: ftsAvailable(this), stopped: this.stopped(),
      worker_processes: count("SELECT COUNT(*) FROM jobs WHERE state IN ('CLAIMED','RUNNING')"), pc_queue: count("SELECT COUNT(*) FROM jobs WHERE state IN ('QUEUED','WAITING_WORKER') AND kind != 'ci'"),
      ci_queue: count("SELECT COUNT(*) FROM jobs WHERE kind='ci' AND state IN ('QUEUED','WAITING_WORKER')"),
    };
  }

  // ───────── D1 projection (outbox drain, idempotent inbox) ─────────
  async project(limit = 200): Promise<{ attempted: number; inserted: number; duplicates: number; failed: boolean; dead_lettered: number }> {
    const rows = this.sql.all<EventRow & { projection_attempts: number; depth: number }>('SELECT * FROM events WHERE projected=0 ORDER BY seq LIMIT ?', limit);
    if (!rows.length) return { attempted: 0, inserted: 0, duplicates: 0, failed: false, dead_lettered: 0 };
    try {
      if (projectionFailuresToInject > 0) { projectionFailuresToInject--; throw new Error('injected projection failure (test hook)'); }
      const res = await this.projectRows(rows);
      // range update: DO SQLite allows ≤100 bound variables; rows are the contiguous unprojected head [min,max]
      this.sql.run('UPDATE events SET projected=1 WHERE projected=0 AND seq >= ? AND seq <= ?', rows[0].seq, rows[rows.length - 1].seq);
      return { attempted: rows.length, ...res, failed: false, dead_lettered: 0 };
    } catch (e) {
      this.sql.run('UPDATE events SET projection_attempts=projection_attempts+1 WHERE projected=0 AND seq >= ? AND seq <= ?', rows[0].seq, rows[rows.length - 1].seq);
      const dl = this.sql.run('UPDATE events SET projected=-1 WHERE projected=0 AND projection_attempts >= 8');
      console.warn('projection failed', (e as Error).message);
      return { attempted: rows.length, inserted: 0, duplicates: 0, failed: true, dead_lettered: dl };
    }
  }
  private async projectRows(rows: EventRow[]): Promise<{ inserted: number; duplicates: number }> {
    const stmts: D1PreparedStatement[] = [];
    for (const r of rows) {
      const actor = parseJson<{ kind: string; id: string }>(r.actor_json, { kind: 'system', id: 'system' });
      stmts.push(this.env.DB.prepare('INSERT OR IGNORE INTO event_inbox(consumer,event_id,processed_at) VALUES(?,?,?)').bind('projection-v1', r.event_id, nowIso()));
      stmts.push(this.env.DB.prepare('INSERT OR IGNORE INTO events_projection(event_id,project_id,stream_seq,type,occurred_at,day,actor_kind,actor_id) VALUES(?,?,?,?,?,?,?,?)').bind(r.event_id, this.projectId, r.seq, r.type, r.occurred_at, r.occurred_at.slice(0, 10), actor.kind, actor.id));
    }
    const res = await this.env.DB.batch(stmts);
    let inserted = 0, duplicates = 0;
    for (let i = 0; i < res.length; i += 2) { if ((res[i].meta?.changes ?? 0) > 0) inserted++; else duplicates++; }
    return { inserted, duplicates };
  }
  /** Test hook: re-deliver already projected events to prove inbox dedup (side effect exactly once). */
  async testReplayProjection(n: number): Promise<{ redelivered: number; inserted: number; duplicates: number }> {
    const rows = this.sql.all<EventRow>('SELECT * FROM events WHERE projected=1 ORDER BY seq DESC LIMIT ?', n);
    const r = await this.projectRows(rows);
    return { redelivered: rows.length, ...r };
  }
  async testInjectProjectionFailures(n: number): Promise<{ injected: number }> { projectionFailuresToInject = n; return { injected: n }; }

  // ───────── alarm ─────────
  override async alarm(): Promise<void> {
    if (!this.projectId) return;
    try {
      sweepLeases(this);
      sweepJobs(this);
      sweepSchedules(this);
      await this.project();
      gcObjects(this);
      this.sql.run('DELETE FROM events WHERE seq < (SELECT MAX(seq) FROM events) - 20000 AND projected != 0');
      this.sql.run('DELETE FROM samples WHERE at < ?', Date.now() - 7 * 24 * 3600_000);
      this.sql.run('DELETE FROM download_tickets WHERE expires_at < ?', Date.now() - 3600_000);
      this.sql.run("UPDATE uploads SET state='EXPIRED' WHERE state='OPEN' AND expires_at < ?", Date.now());
      this.sql.run("DELETE FROM upload_parts WHERE upload_id IN (SELECT id FROM uploads WHERE state='EXPIRED')");
    } catch (e) {
      console.error('alarm error', e);
    }
    const nextLease = this.sql.scalar<number>("SELECT MIN(expires_at) FROM task_leases WHERE state='ACTIVE'");
    const nextJob = this.sql.scalar<number>("SELECT MIN(lease_expires_at) FROM jobs WHERE state IN ('CLAIMED','RUNNING','CANCEL_REQUESTED')");
    const nextSched = this.sql.scalar<number>("SELECT MIN(next_due) FROM schedules WHERE status='ACTIVE'");
    const pending = this.sql.scalar<number>('SELECT COUNT(*) FROM events WHERE projected=0') > 0;
    const candidates = [nextLease, nextJob, nextSched].filter((x): x is number => typeof x === 'number' && x > 0);
    let at = candidates.length ? Math.min(...candidates) + 500 : Date.now() + 10 * 60_000;
    if (pending) at = Math.min(at, Date.now() + 15_000);
    await this.state.storage.setAlarm(Math.max(Date.now() + 1000, at));
  }
  async tick(): Promise<{ ok: boolean }> { await this.alarm(); return { ok: true }; }

  // ───────── WebSocket ─────────
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
    const ctx = parseJson<AuthCtx & { session_expires_at: number }>(request.headers.get('X-AIW-Ctx'), null as never);
    if (!ctx) return new Response('forbidden', { status: 403 });
    if (ctx.principal.kind === 'agent' && this.member(ctx.principal.id)?.status !== 'ACTIVE') return new Response('forbidden', { status: 403 });
    const pair = new WebSocketPair();
    this.hub.accept(pair[1], { principal_kind: ctx.principal.kind, principal_id: ctx.principal.id, display_name: ctx.principal.display_name, session_id: ctx.session_id, role: ctx.role, stream: this.projectId, subscribed: false, last_ack: 0, expires_at: ctx.session_expires_at, connected_at: Date.now(), backlog: 0 });
    // delivered-on-connect: pending deliveries for this AI become DELIVERED
    if (ctx.principal.kind === 'agent') this.sql.run("UPDATE deliveries SET state='DELIVERED', delivered_at=? WHERE target_id=? AND state='WAITING_CLIENT'", nowIso(), ctx.principal.id);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    this.hub.onMessage(ws, message, (att) => att.principal_kind === 'owner' || att.principal_kind === 'device' || this.member(att.principal_id)?.status === 'ACTIVE', (att, msg) => {
      const last = this.presenceRate.get(att.principal_id) ?? 0;
      if (Date.now() - last < 150) return; // coalesce presence (render FPS ≠ event rate)
      this.presenceRate.set(att.principal_id, Date.now());
      const out: ServerWsMessage = { type: 'presence', actor: { kind: att.principal_kind, id: att.principal_id, display_name: att.display_name }, state: String(msg.state ?? 'active').slice(0, 20), room_id: typeof msg.room_id === 'string' ? msg.room_id.slice(0, 64) : undefined, document_id: typeof msg.document_id === 'string' ? msg.document_id.slice(0, 64) : undefined, cursor: msg.cursor && typeof msg.cursor === 'object' ? msg.cursor : undefined, at: nowIso() };
      this.hub.broadcastRaw(out, att.principal_id);
    });
  }
  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try { ws.close(code, 'closed'); } catch { /* ignore */ }
  }
  override async webSocketError(ws: WebSocket): Promise<void> {
    try { send(ws, { type: 'error', code: 'INTERNAL', message: 'socket error' }); ws.close(1011, 'error'); } catch { /* ignore */ }
  }
}
