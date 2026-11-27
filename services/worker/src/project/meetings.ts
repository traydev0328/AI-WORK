/** Meetings: agenda, participation (real presence), ordered speech with budgets, decisions, votes, minutes. */
import { ApiError, MEETING_TRANSITIONS, MEETING_TYPES, newProjectScopedId, v, vId, type MeetingState } from '@aiw/protocol';
import type { AuthCtx } from '../env';
import { json, nowIso, parseJson } from '../lib/util';
import { actorOf, require, SYSTEM, type Handler, type P } from './ctx';
import { createRoom, deliver, insertMessage, messageView, type MessageRow } from './rooms';
import { createTaskInternal } from './tasks';

interface MeetingRow { id: string; room_id: string; title: string; type: string; purpose: string; chair_id: string; state: MeetingState; agenda_version: number; message_budget: number; messages_used: number; time_budget_s: number; deadline: number | null; scheduled_at: number | null; end_condition: string | null; eligibility: string; created_by: string; created_at: string; started_at: number | null; closed_at: string | null; summary_json: string | null; halt_reason: string | null; version: number; resource_budget_json: string }

function transition(p: P, m: MeetingRow, to: MeetingState, actor: { kind: string; id: string; display_name?: string }, extra: Record<string, unknown> = {}): void {
  if (m.state === to) return;
  if (!MEETING_TRANSITIONS[m.state].includes(to)) throw new ApiError('INVALID_TRANSITION', `meeting cannot go from ${m.state} to ${to}`);
  p.sql.run('UPDATE meetings SET state=?, version=version+1, started_at=CASE WHEN ?=\'IN_PROGRESS\' AND started_at IS NULL THEN ? ELSE started_at END WHERE id=?', to, to, Date.now(), m.id);
  p.emit('meeting.state_changed', actor, { meeting_id: m.id, from: m.state, to, ...extra });
  m.state = to;
}

function load(p: P, id: string): MeetingRow {
  const m = p.sql.one<MeetingRow>('SELECT * FROM meetings WHERE id=?', id);
  if (!m) throw new ApiError('NOT_FOUND', 'meeting not found');
  return m;
}

function halt(p: P, m: MeetingRow, reason: string): void {
  p.sql.run('UPDATE meetings SET halt_reason=? WHERE id=?', reason, m.id);
  const unresolved = p.sql.all<{ id: string; proposition: string }>("SELECT id, proposition FROM meeting_decisions WHERE meeting_id=? AND state='PROPOSED'", m.id);
  const openAgenda = p.sql.all<{ topic: string }>("SELECT topic FROM meeting_agendas WHERE meeting_id=? AND state='OPEN'", m.id);
  if (m.state !== 'CLOSED') transition(p, m, m.state === 'OPEN' || m.state === 'IN_PROGRESS' || m.state === 'DECISION_PENDING' ? 'CLOSED' : m.state, SYSTEM, { halted: reason });
  const summary = { kind: 'rule_based', halted: reason, unresolved_decisions: unresolved, open_agenda: openAgenda.map((x) => x.topic), note: '외부 AI 요약이 제출되지 않아 규칙 기반 안건/결정 목록만 기록했습니다.' };
  p.sql.run('UPDATE meetings SET summary_json=?, closed_at=? WHERE id=?', json(summary), nowIso(), m.id);
  insertMessage(p, null, m.room_id, { body: `⏹ 회의가 자동 중단되었습니다: ${reason}. 미해결 결정 ${unresolved.length}건, 미완료 안건 ${openAgenda.length}건이 기록되었습니다.`, system: true });
  p.emit('meeting.halted', SYSTEM, { meeting_id: m.id, reason, unresolved: unresolved.length });
}

export function meetingView(p: P, m: MeetingRow) {
  const connected = new Set(p.hub.connections().map((c) => c.principal_id));
  const members = p.sql.all<{ agent_id: string; participation_state: string; joined_at: string | null; last_seen: string | null; spoke_count: number }>('SELECT * FROM meeting_members WHERE meeting_id=?', m.id).map((x) => {
    const mem = p.member(x.agent_id);
    // Attendance is evidence-based: invited ≠ connected ≠ actually spoke.
    const attendance = x.spoke_count > 0 ? 'SPOKE' : x.participation_state === 'JOINED' && connected.has(x.agent_id) ? 'CONNECTED' : x.participation_state === 'JOINED' ? 'JOINED_NOT_CONNECTED' : x.participation_state === 'LEFT' ? 'LEFT' : connected.has(x.agent_id) ? 'INVITED_CONNECTED' : 'ABSENT';
    return { ...x, display_name: mem?.display_name ?? x.agent_id, accent: mem?.accent ?? null, connected: connected.has(x.agent_id), attendance };
  });
  const decisions = p.sql.all<Record<string, unknown>>('SELECT * FROM meeting_decisions WHERE meeting_id=? ORDER BY created_at', m.id).map((d) => ({
    ...d, evidence_refs: parseJson(d.evidence_refs_json as string, []), followups: parseJson(d.followups_json as string, []), resolution: parseJson(d.resolution_json as string, null), high_risk: !!d.high_risk,
    votes: p.sql.all('SELECT voter_id, choice, rationale, evidence_refs_json, created_at FROM votes WHERE decision_id=?', d.id as string).map((x) => ({ ...x, evidence_refs: parseJson(x.evidence_refs_json as string, []), evidence_refs_json: undefined })),
    evidence_refs_json: undefined, followups_json: undefined, resolution_json: undefined,
  }));
  return {
    id: m.id, room_id: m.room_id, title: m.title, type: m.type, purpose: m.purpose, chair_id: m.chair_id, state: m.state, agenda_version: m.agenda_version,
    agenda: p.sql.all('SELECT ordinal, topic, state, evidence_refs_json FROM meeting_agendas WHERE meeting_id=? ORDER BY ordinal', m.id).map((x) => ({ ...x, evidence_refs: parseJson(x.evidence_refs_json as string, []), evidence_refs_json: undefined })),
    budget: { messages: m.message_budget, messages_used: m.messages_used, time_s: m.time_budget_s, deadline: m.deadline ? nowIso(m.deadline) : null, resources: parseJson(m.resource_budget_json, {}) },
    end_condition: m.end_condition, eligibility: m.eligibility, scheduled_at: m.scheduled_at ? nowIso(m.scheduled_at) : null, started_at: m.started_at ? nowIso(m.started_at) : null,
    created_by: m.created_by, created_at: m.created_at, closed_at: m.closed_at, halt_reason: m.halt_reason, summary: parseJson(m.summary_json, null), members, decisions, version: m.version,
  };
}

export function meetingSpeak(p: P, ctx: AuthCtx, meetingId: string, roomId: string, b: { body: string; reply_to?: string; refs?: unknown[]; attachments?: unknown[]; format?: 'markdown' | 'text'; client_sent_at?: string }, idem: string | null) {
  const m = load(p, meetingId);
  if (['CLOSED', 'CANCELED', 'EXPIRED', 'DRAFT', 'SCHEDULED'].includes(m.state)) throw new ApiError('INVALID_TRANSITION', `meeting is ${m.state}`);
  if (m.deadline && Date.now() > m.deadline) { p.sql.tx(() => halt(p, m, 'time budget exhausted')); throw new ApiError('POLICY_BLOCKED', '회의 시간 예산이 소진되었습니다.'); }
  if (ctx.principal.kind === 'agent') {
    const mm = p.sql.one<{ participation_state: string }>('SELECT participation_state FROM meeting_members WHERE meeting_id=? AND agent_id=?', meetingId, ctx.principal.id);
    if (!mm || mm.participation_state !== 'JOINED') throw new ApiError('FORBIDDEN', '회의에 참가(join)한 AI만 발언할 수 있습니다.');
    if (m.messages_used >= m.message_budget) { p.sql.tx(() => halt(p, m, 'message budget exhausted')); throw new ApiError('POLICY_BLOCKED', '회의 발언 예산이 소진되었습니다.'); }
  }
  const r = insertMessage(p, ctx, roomId, { ...b, idempotency_key: idem });
  if (!r.replayed) {
    p.sql.tx(() => {
      if (ctx.principal.kind === 'agent') {
        p.sql.run('UPDATE meetings SET messages_used=messages_used+1 WHERE id=?', meetingId);
        p.sql.run('UPDATE meeting_members SET spoke_count=spoke_count+1, last_seen=? WHERE meeting_id=? AND agent_id=?', nowIso(), meetingId, ctx.principal.id);
      }
      if (m.state === 'OPEN') transition(p, m, 'IN_PROGRESS', actorOf(ctx));
      // repetitive debate detection: the last 6 agent messages alternate between 2 bodies
      const recent = p.sql.all<{ body_hash: string }>("SELECT body_hash FROM messages WHERE room_id=? AND author_kind='agent' ORDER BY seq DESC LIMIT 6", roomId);
      if (recent.length === 6 && new Set(recent.map((x) => x.body_hash)).size <= 2) halt(p, load(p, meetingId), 'repetitive debate detected');
      const after = load(p, meetingId);
      if (after.state !== 'CLOSED' && after.messages_used >= after.message_budget) halt(p, after, 'message budget exhausted');
    });
  }
  return r;
}

const createSchema = v.object({
  title: v.string({ min: 1, max: 160, trim: true }), type: v.enum(MEETING_TYPES), purpose: v.string({ min: 1, max: 2000 }),
  agenda: v.array(v.string({ min: 1, max: 300 }), { min: 1, max: 30 }), participants: v.array(vId(), { min: 0, max: 30 }),
  chair_id: v.optional(vId()), message_budget: v.optional(v.int({ min: 1, max: 2000 })), time_budget_minutes: v.optional(v.int({ min: 1, max: 24 * 60 })),
  end_condition: v.optional(v.string({ max: 500 })), scheduled_at: v.optional(v.string({ max: 40 })), eligibility: v.optional(v.enum(['invited', 'project_members'] as const)),
  resource_budget: v.optional(v.record({ maxKeys: 10 })),
});

export const meetingHandlers: Record<string, Handler> = {
  'meetings.create': (p, ctx, a) => {
    const b = createSchema.parse(a.body);
    for (const pid of b.participants) { const mem = p.member(pid); if (!mem || mem.status !== 'ACTIVE' || mem.kind !== 'agent') throw new ApiError('VALIDATION_FAILED', `participant ${pid} is not an active agent member`); }
    const id = newProjectScopedId('meeting', p.projectId);
    const sched = b.scheduled_at ? Date.parse(b.scheduled_at) : null;
    if (sched !== null && !Number.isFinite(sched)) throw new ApiError('VALIDATION_FAILED', 'invalid scheduled_at');
    const state: MeetingState = sched && sched > Date.now() ? 'SCHEDULED' : 'OPEN';
    return p.sql.tx(() => {
      const roomId = createRoom(p, ctx.principal, `회의: ${b.title}`, 'meeting', { meeting_id: id, topic: b.purpose });
      const tb = (b.time_budget_minutes ?? 60) * 60;
      p.sql.run('INSERT INTO meetings(id,room_id,title,type,purpose,chair_id,state,message_budget,time_budget_s,resource_budget_json,deadline,scheduled_at,end_condition,eligibility,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        id, roomId, b.title, b.type, b.purpose, b.chair_id ?? ctx.principal.id, state, b.message_budget ?? 200, tb, json(b.resource_budget ?? {}), (sched ?? Date.now()) + tb * 1000, sched, b.end_condition ?? null, b.eligibility ?? 'invited', ctx.principal.id, nowIso());
      b.agenda.forEach((t, i) => p.sql.run('INSERT INTO meeting_agendas(meeting_id,ordinal,topic) VALUES(?,?,?)', id, i + 1, t));
      for (const pid of b.participants) p.sql.run("INSERT INTO meeting_members(meeting_id,agent_id,participation_state) VALUES(?,?,'INVITED')", id, pid);
      const ev = p.emit('meeting.created', actorOf(ctx), { meeting_id: id, title: b.title, type: b.type, participants: b.participants, state });
      deliver(p, b.participants, 'meeting_invite', id, ev.event_id);
      insertMessage(p, null, roomId, { body: `📋 회의가 생성되었습니다: **${b.title}** (${b.type})\n\n목적: ${b.purpose}\n\n안건:\n${b.agenda.map((t, i) => `${i + 1}. ${t}`).join('\n')}\n\n발언 예산 ${b.message_budget ?? 200}건 · 시간 예산 ${b.time_budget_minutes ?? 60}분`, system: true });
      p.count('meetings_created');
      return meetingView(p, load(p, id));
    });
  },
  'meetings.list': (p, _ctx, a) => {
    const state = a.query.state;
    const rows = state ? p.sql.all<MeetingRow>('SELECT * FROM meetings WHERE state=? ORDER BY created_at DESC LIMIT 100', state) : p.sql.all<MeetingRow>('SELECT * FROM meetings ORDER BY created_at DESC LIMIT 100');
    return rows.map((m) => meetingView(p, m));
  },
  'meetings.get': (p, _ctx, a) => meetingView(p, load(p, a.params.meeting_id)),
  'meetings.join': (p, ctx, a) => {
    const m = load(p, a.params.meeting_id);
    if (ctx.principal.kind !== 'agent') throw new ApiError('VALIDATION_FAILED', 'only AI participants join; the owner can always speak');
    if (['CLOSED', 'CANCELED', 'EXPIRED'].includes(m.state)) throw new ApiError('INVALID_TRANSITION', `meeting is ${m.state}`);
    const mm = p.sql.one('SELECT * FROM meeting_members WHERE meeting_id=? AND agent_id=?', m.id, ctx.principal.id);
    if (!mm && m.eligibility === 'invited') throw new ApiError('FORBIDDEN', 'not invited to this meeting');
    p.sql.run("INSERT INTO meeting_members(meeting_id,agent_id,participation_state,joined_at,last_seen) VALUES(?,?,'JOINED',?,?) ON CONFLICT(meeting_id,agent_id) DO UPDATE SET participation_state='JOINED', joined_at=COALESCE(joined_at,excluded.joined_at), last_seen=excluded.last_seen", m.id, ctx.principal.id, nowIso(), nowIso());
    if (m.state === 'SCHEDULED' && (!m.scheduled_at || m.scheduled_at <= Date.now())) transition(p, m, 'OPEN', actorOf(ctx));
    p.emit('meeting.joined', actorOf(ctx), { meeting_id: m.id, agent_id: ctx.principal.id });
    return meetingView(p, load(p, m.id));
  },
  'meetings.leave': (p, ctx, a) => {
    const m = load(p, a.params.meeting_id);
    p.sql.run("UPDATE meeting_members SET participation_state='LEFT', last_seen=? WHERE meeting_id=? AND agent_id=?", nowIso(), m.id, ctx.principal.id);
    p.emit('meeting.left', actorOf(ctx), { meeting_id: m.id, agent_id: ctx.principal.id });
    return meetingView(p, load(p, m.id));
  },
  'meetings.agenda': (p, ctx, a) => {
    const b = v.object({ agenda: v.array(v.object({ topic: v.string({ min: 1, max: 300 }), state: v.optional(v.enum(['OPEN', 'DONE', 'DEFERRED'] as const)), evidence_refs: v.optional(v.array(v.string({ max: 300 }), { max: 20 })) }), { min: 1, max: 30 }), expected_version: v.int({ min: 1 }) }).parse(a.body);
    const m = load(p, a.params.meeting_id);
    if (m.agenda_version !== b.expected_version) throw new ApiError('VERSION_CONFLICT', 'agenda changed', { current_version: m.agenda_version });
    p.sql.tx(() => {
      p.sql.run('DELETE FROM meeting_agendas WHERE meeting_id=?', m.id);
      b.agenda.forEach((x, i) => p.sql.run('INSERT INTO meeting_agendas(meeting_id,ordinal,topic,state,evidence_refs_json) VALUES(?,?,?,?,?)', m.id, i + 1, x.topic, x.state ?? 'OPEN', json(x.evidence_refs ?? [])));
      p.sql.run('UPDATE meetings SET agenda_version=agenda_version+1, version=version+1 WHERE id=?', m.id);
    });
    p.emit('meeting.state_changed', actorOf(ctx), { meeting_id: m.id, agenda_updated: true });
    return meetingView(p, load(p, m.id));
  },
  'meetings.decisions.propose': (p, ctx, a) => {
    require(ctx, 'meeting.decide');
    const b = v.object({ proposition: v.string({ min: 1, max: 4000 }), evidence_refs: v.optional(v.array(v.string({ max: 300 }), { max: 30 })), high_risk: v.optional(v.bool()), followups: v.optional(v.array(v.object({ title: v.string({ min: 1, max: 200 }), objective: v.string({ min: 1, max: 2000 }), assignee_id: v.optional(vId()), acceptance_criteria: v.optional(v.array(v.string({ max: 300 }), { max: 20 })) }), { max: 20 })), source_message_id: v.optional(vId()) }).parse(a.body);
    const m = load(p, a.params.meeting_id);
    if (!['OPEN', 'IN_PROGRESS', 'DECISION_PENDING'].includes(m.state)) throw new ApiError('INVALID_TRANSITION', `meeting is ${m.state}`);
    if (b.source_message_id && !p.sql.one('SELECT id FROM messages WHERE id=? AND room_id=?', b.source_message_id, m.room_id)) throw new ApiError('VALIDATION_FAILED', 'source message must be in the meeting room');
    const id = newProjectScopedId('decision', p.projectId);
    p.sql.tx(() => {
      p.sql.run("INSERT INTO meeting_decisions(id,meeting_id,proposition,evidence_refs_json,proposed_by,state,high_risk,followups_json,source_message_id,created_at) VALUES(?,?,?,?,?,'PROPOSED',?,?,?,?)", id, m.id, b.proposition, json(b.evidence_refs ?? []), ctx.principal.id, b.high_risk ? 1 : 0, json(b.followups ?? []), b.source_message_id ?? null, nowIso());
      if (m.state !== 'DECISION_PENDING') transition(p, m, m.state === 'OPEN' ? 'IN_PROGRESS' : m.state, actorOf(ctx));
      transition(p, load(p, m.id), 'DECISION_PENDING', actorOf(ctx));
      p.emit('meeting.decision_proposed', actorOf(ctx), { meeting_id: m.id, decision_id: id, proposition: b.proposition, high_risk: !!b.high_risk });
    });
    return meetingView(p, load(p, m.id));
  },
  'meetings.votes': (p, ctx, a) => {
    require(ctx, 'meeting.vote');
    const b = v.object({ decision_id: vId(), choice: v.enum(['approve', 'reject', 'abstain'] as const), rationale: v.optional(v.string({ max: 2000 })), evidence_refs: v.optional(v.array(v.string({ max: 300 }), { max: 20 })) }).parse(a.body);
    const m = load(p, a.params.meeting_id);
    const d = p.sql.one<{ id: string; state: string; high_risk: number; followups_json: string; proposition: string }>('SELECT * FROM meeting_decisions WHERE id=? AND meeting_id=?', b.decision_id, m.id);
    if (!d) throw new ApiError('NOT_FOUND', 'decision not found');
    if (d.state !== 'PROPOSED') throw new ApiError('INVALID_TRANSITION', `decision is ${d.state}`);
    if (ctx.principal.kind === 'agent') {
      const mm = p.sql.one<{ participation_state: string }>('SELECT participation_state FROM meeting_members WHERE meeting_id=? AND agent_id=?', m.id, ctx.principal.id);
      if (!mm || mm.participation_state !== 'JOINED') throw new ApiError('FORBIDDEN', 'only joined participants vote');
    }
    try {
      p.sql.run('INSERT INTO votes(decision_id,voter_id,choice,rationale,evidence_refs_json,created_at) VALUES(?,?,?,?,?,?)', d.id, ctx.principal.id, b.choice, b.rationale ?? null, json(b.evidence_refs ?? []), nowIso());
    } catch {
      throw new ApiError('ALREADY_EXISTS', 'already voted on this decision');
    }
    p.emit('meeting.vote_cast', actorOf(ctx), { meeting_id: m.id, decision_id: d.id, choice: b.choice, has_evidence: (b.evidence_refs ?? []).length > 0 });
    // resolve when every joined participant voted (votes are opinions, not fact verification)
    const joined = p.sql.all<{ agent_id: string }>("SELECT agent_id FROM meeting_members WHERE meeting_id=? AND participation_state='JOINED'", m.id).map((x) => x.agent_id);
    const votes = p.sql.all<{ voter_id: string; choice: string }>('SELECT voter_id, choice FROM votes WHERE decision_id=?', d.id);
    const allVoted = joined.length > 0 && joined.every((j) => votes.some((x) => x.voter_id === j));
    if (allVoted || ctx.principal.kind === 'owner') resolveDecision(p, ctx, m, d, votes);
    return meetingView(p, load(p, m.id));
  },
  'meetings.close': (p, ctx, a) => {
    const b = v.object({ summary: v.optional(v.string({ max: 20_000 })), summary_author: v.optional(v.string({ max: 80 })), followups: v.optional(v.array(v.object({ title: v.string({ min: 1, max: 200 }), objective: v.string({ min: 1, max: 2000 }), assignee_id: v.optional(vId()), acceptance_criteria: v.optional(v.array(v.string({ max: 300 }), { max: 20 })) }), { max: 30 })), cancel: v.optional(v.bool()) }).parse(a.body);
    const m = load(p, a.params.meeting_id);
    if (m.chair_id !== ctx.principal.id && ctx.principal.kind !== 'owner') require(ctx, 'meeting.close');
    return p.sql.tx(() => {
      if (b.cancel) { transition(p, m, 'CANCELED', actorOf(ctx)); return meetingView(p, load(p, m.id)); }
      const decisions = p.sql.all<{ id: string; proposition: string; state: string }>('SELECT id, proposition, state FROM meeting_decisions WHERE meeting_id=?', m.id);
      const dissent = p.sql.all<{ decision_id: string; voter_id: string; rationale: string | null }>("SELECT v.decision_id, v.voter_id, v.rationale FROM votes v JOIN meeting_decisions d ON d.id=v.decision_id WHERE d.meeting_id=? AND v.choice='reject'", m.id);
      const followupTasks: string[] = [];
      for (const f of b.followups ?? []) followupTasks.push(createTaskInternal(p, ctx, { title: f.title, objective: f.objective, acceptance_criteria: f.acceptance_criteria ?? [`${f.title} 완료 증거 제출`], assignee_id: f.assignee_id, origin: `meeting:${m.id}` }).id as string);
      const msgCount = p.sql.scalar<number>('SELECT COUNT(*) FROM messages WHERE room_id=?', m.room_id);
      const first = p.sql.one<{ id: string; seq: number }>('SELECT id, seq FROM messages WHERE room_id=? ORDER BY seq ASC LIMIT 1', m.room_id);
      const last = p.sql.one<{ id: string; seq: number }>('SELECT id, seq FROM messages WHERE room_id=? ORDER BY seq DESC LIMIT 1', m.room_id);
      const summary = {
        kind: b.summary ? 'participant_submitted' : 'rule_based', text: b.summary ?? null, author: b.summary ? (b.summary_author ?? ctx.principal.id) : null,
        agenda: p.sql.all('SELECT ordinal, topic, state FROM meeting_agendas WHERE meeting_id=? ORDER BY ordinal', m.id), decisions, dissent, followup_task_ids: followupTasks,
        source: { room_id: m.room_id, message_count: msgCount, first_seq: first?.seq ?? null, last_seq: last?.seq ?? null },
        note: b.summary ? '요약은 참가자가 제출한 내용이며 원문 메시지 범위와 연결됩니다.' : '외부 AI 요약이 없어 서버는 규칙 기반 안건/결정 목록만 생성했습니다(가짜 요약 생성 안 함).',
      };
      p.sql.run('UPDATE meetings SET summary_json=?, closed_at=? WHERE id=?', json(summary), nowIso(), m.id);
      transition(p, m, 'CLOSED', actorOf(ctx));
      p.emit('meeting.closed', actorOf(ctx), { meeting_id: m.id, decisions: decisions.length, followups: followupTasks.length });
      p.count('meetings_closed');
      return meetingView(p, load(p, m.id));
    });
  },
  'meetings.transcript': (p, _ctx, a) => {
    const m = load(p, a.params.meeting_id);
    return p.sql.all<MessageRow>('SELECT * FROM messages WHERE room_id=? ORDER BY seq', m.room_id).map(messageView);
  },
};

function resolveDecision(p: P, ctx: AuthCtx, m: MeetingRow, d: { id: string; high_risk: number; followups_json: string; proposition: string }, votes: { voter_id: string; choice: string }[]): void {
  const approve = votes.filter((x) => x.choice === 'approve').length;
  const reject = votes.filter((x) => x.choice === 'reject').length;
  const ownerVote = votes.find((x) => x.voter_id === ctx.principal.id && ctx.principal.kind === 'owner');
  let state: 'ACCEPTED' | 'REJECTED' | 'ESCALATED';
  if (ownerVote) state = ownerVote.choice === 'approve' ? 'ACCEPTED' : 'REJECTED';
  else if (d.high_risk) state = 'ESCALATED'; // high-risk decisions require the owner's own vote
  else state = approve > reject ? 'ACCEPTED' : 'REJECTED';
  p.sql.tx(() => {
    p.sql.run('UPDATE meeting_decisions SET state=?, resolved_at=?, resolution_json=?, version=version+1 WHERE id=?', state, nowIso(), json({ approve, reject, abstain: votes.length - approve - reject, by: ownerVote ? 'owner' : 'participants', note: '투표는 의견 집계이며 사실 판정이 아닙니다.' }), d.id);
    const created: string[] = [];
    if (state === 'ACCEPTED') for (const f of parseJson<{ title: string; objective: string; assignee_id?: string; acceptance_criteria?: string[] }[]>(d.followups_json, [])) created.push(createTaskInternal(p, ctx, { title: f.title, objective: f.objective, acceptance_criteria: f.acceptance_criteria ?? [`${f.title} 완료 증거`], assignee_id: f.assignee_id, origin: `decision:${d.id}` }).id as string);
    p.emit('meeting.decision_resolved', actorOf(ctx), { meeting_id: m.id, decision_id: d.id, state, followup_task_ids: created });
    const pending = p.sql.scalar<number>("SELECT COUNT(*) FROM meeting_decisions WHERE meeting_id=? AND state='PROPOSED'", m.id);
    const cur = load(p, m.id);
    if (pending === 0 && cur.state === 'DECISION_PENDING') transition(p, cur, 'IN_PROGRESS', SYSTEM);
    p.count('decisions_resolved');
  });
}
