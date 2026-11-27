/** Messenger: rooms, ordered messages, threads, mentions, edits, tombstones, read cursors, inbox deliveries. */
import { ApiError, newProjectScopedId, v, vId } from '@aiw/protocol';
import type { AuthCtx } from '../env';
import { clampInt, decodeCursor, encodeCursor, json, nowIso, parseJson, sha256 } from '../lib/util';
import { actorOf, can, require, SYSTEM, type Handler, type P } from './ctx';

const MAX_BODY = 32_000;
const DUP_WINDOW_MS = 10 * 60_000;
const AGENT_CHAIN_LIMIT = 40; // consecutive agent-only replies before the chain is halted

export interface MessageRow { body_hash: string; id: string; room_id: string; seq: number; author_kind: string; author_id: string; author_name: string; body: string; format: string; reply_to: string | null; thread_root: string | null; mentions_json: string; refs_json: string; attachments_json: string; state: string; revision: number; pinned: number; created_at: string; edited_at: string | null; connection: string | null; chain_depth: number }

export function messageView(m: MessageRow) {
  return {
    id: m.id, room_id: m.room_id, seq: m.seq, author: { kind: m.author_kind, id: m.author_id, display_name: m.author_name }, connection: m.connection,
    body: m.state === 'DELETED' ? null : m.body, format: m.format, reply_to: m.reply_to, thread_root: m.thread_root,
    mentions: parseJson(m.mentions_json, []), refs: parseJson(m.refs_json, []), attachments: parseJson(m.attachments_json, []),
    state: m.state, revision: m.revision, pinned: !!m.pinned, created_at: m.created_at, edited_at: m.edited_at, delivery: 'CONFIRMED',
  };
}

export function roomView(p: P, r: Record<string, unknown>, principalId: string) {
  const cur = p.sql.one<{ last_read_seq: number }>('SELECT last_read_seq FROM read_cursors WHERE principal_id=? AND room_id=?', principalId, r.id as string);
  const last = p.sql.one<MessageRow>('SELECT * FROM messages WHERE room_id=? ORDER BY seq DESC LIMIT 1', r.id as string);
  return { id: r.id, title: r.title, kind: r.kind, task_id: r.task_id, meeting_id: r.meeting_id, topic: r.topic, last_seq: r.last_seq, unread: Math.max(0, Number(r.last_seq) - (cur?.last_read_seq ?? 0)), last_read_seq: cur?.last_read_seq ?? 0, last_message: last ? messageView(last) : null, created_at: r.created_at, archived: !!r.archived, version: r.version };
}

export function createRoom(p: P, actor: { id: string }, title: string, kind: 'general' | 'project' | 'task' | 'meeting', extra: { task_id?: string | null; meeting_id?: string | null; topic?: string | null } = {}): string {
  const id = newProjectScopedId('room', p.projectId);
  p.sql.run('INSERT INTO rooms(id,title,kind,task_id,meeting_id,topic,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)', id, title, kind, extra.task_id ?? null, extra.meeting_id ?? null, extra.topic ?? null, actor.id, nowIso());
  p.emit('room.created', SYSTEM, { room_id: id, title, kind });
  return id;
}

/** Records pending deliveries for targeted AIs; marks offline/unsupported clients honestly (TASK-010). */
export function deliver(p: P, targets: string[], kind: string, refId: string, eventId: string): { target: string; state: string }[] {
  const out: { target: string; state: string }[] = [];
  for (const t of [...new Set(targets)]) {
    const m = p.member(t);
    if (!m || m.kind !== 'agent' || m.status !== 'ACTIVE') continue;
    const conn = p.hub.connections().some((c) => c.principal_id === t);
    const state = conn ? 'DELIVERED' : 'WAITING_CLIENT';
    p.sql.run('INSERT INTO deliveries(target_id,kind,ref_id,event_id,state,activation_state,created_at,delivered_at) VALUES(?,?,?,?,?,?,?,?)', t, kind, refId, eventId, state, conn ? 'AVAILABLE' : 'WAITING_CLIENT', nowIso(), conn ? nowIso() : null);
    out.push({ target: t, state });
  }
  return out;
}

export function insertMessage(p: P, ctx: AuthCtx | null, roomId: string, input: { body: string; format?: string; reply_to?: string | null; refs?: unknown[]; attachments?: unknown[]; idempotency_key?: string | null; client_sent_at?: string | null; system?: boolean; correlation_id?: string | null }): { message: ReturnType<typeof messageView>; replayed: boolean; deliveries: { target: string; state: string }[] } {
  const started = Date.now();
  const room = p.sql.one<{ id: string; last_seq: number; archived: number; kind: string; meeting_id: string | null }>('SELECT id, last_seq, archived, kind, meeting_id FROM rooms WHERE id=?', roomId);
  if (!room) throw new ApiError('NOT_FOUND', 'room not found');
  if (room.archived) throw new ApiError('POLICY_BLOCKED', 'room is archived');
  const author = input.system || !ctx ? { kind: 'system', id: 'system', display_name: 'SYSTEM' } : actorOf(ctx);
  const authorKind = author.kind === 'owner' ? 'owner' : author.kind === 'agent' ? 'agent' : 'system';
  if (input.idempotency_key && ctx) {
    const prev = p.sql.one<MessageRow>('SELECT * FROM messages WHERE room_id=? AND author_id=? AND idempotency_key=?', roomId, author.id, input.idempotency_key);
    if (prev) {
      if (prev.body_hash !== sha256(input.body)) throw new ApiError('IDEMPOTENCY_CONFLICT', 'same Idempotency-Key used with a different message body');
      p.count('duplicate_blocked');
      return { message: messageView(prev), replayed: true, deliveries: [] };
    }
  }
  const bodyHash = sha256(input.body);
  if (authorKind === 'agent') {
    const dup = p.sql.one('SELECT id FROM messages WHERE room_id=? AND author_id=? AND body_hash=? AND created_at > ?', roomId, author.id, bodyHash, nowIso(Date.now() - DUP_WINDOW_MS));
    if (dup) { p.count('duplicate_blocked'); throw new ApiError('CONFLICT', '동일한 내용이 반복 전송되어 차단되었습니다 (반복 루프 방지).', { duplicate_of: (dup as { id: string }).id }); }
  }
  let replyTo: MessageRow | null = null;
  if (input.reply_to) {
    replyTo = p.sql.one<MessageRow>('SELECT * FROM messages WHERE id=? AND room_id=?', input.reply_to, roomId);
    if (!replyTo) throw new ApiError('VALIDATION_FAILED', 'reply_to must reference a message in the same room');
  }
  const chainDepth = authorKind === 'agent' && replyTo && replyTo.author_kind === 'agent' ? replyTo.chain_depth + 1 : 0;
  if (chainDepth > AGENT_CHAIN_LIMIT) { p.count('duplicate_blocked'); throw new ApiError('POLICY_BLOCKED', 'AI 간 답장 체인 한도에 도달했습니다. 사람이 개입하거나 새 스레드를 시작하세요.', { chain_depth: chainDepth }); }
  // mentions: @agt_xxx or @display_name (exact, case-insensitive)
  const members = p.sql.all<{ principal_id: string; display_name: string }>("SELECT principal_id, display_name FROM members WHERE status='ACTIVE'");
  const mentions = new Set<string>();
  for (const m of input.body.matchAll(/@([A-Za-z0-9_\-.가-힣]{2,80})/g)) {
    const token = m[1];
    const hit = members.find((x) => x.principal_id === token || x.display_name.toLowerCase() === token.toLowerCase());
    if (hit) mentions.add(hit.principal_id);
  }
  mentions.delete(author.id);
  const result = p.sql.tx(() => {
    const seq = room.last_seq + 1;
    if (p.sql.run('UPDATE rooms SET last_seq=? WHERE id=? AND last_seq=?', seq, roomId, room.last_seq) < 1) throw new ApiError('CONFLICT', 'concurrent append, retry', {}, 1);
    const id = newProjectScopedId('message', p.projectId);
    p.sql.run("INSERT INTO messages(id,room_id,seq,author_kind,author_id,author_name,body,format,reply_to,thread_root,mentions_json,refs_json,attachments_json,state,body_hash,idempotency_key,client_sent_at,connection,chain_depth,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'SENT',?,?,?,?,?,?)",
      id, roomId, seq, authorKind, author.id, author.display_name, input.body, input.format ?? 'markdown', replyTo?.id ?? null, replyTo ? (replyTo.thread_root ?? replyTo.id) : null, json([...mentions]), json(input.refs ?? []), json(input.attachments ?? []), bodyHash, input.idempotency_key ?? null, input.client_sent_at ?? null, ctx?.connection ?? null, chainDepth, nowIso());
    if (ctx && authorKind !== 'system') p.sql.run('INSERT INTO read_cursors(principal_id,room_id,last_read_seq,updated_at) VALUES(?,?,?,?) ON CONFLICT(principal_id,room_id) DO UPDATE SET last_read_seq=MAX(last_read_seq,excluded.last_read_seq), updated_at=excluded.updated_at', author.id, roomId, seq, nowIso());
    const row = p.sql.one<MessageRow>('SELECT * FROM messages WHERE id=?', id)!;
    const ev = p.emit('message.created', author, { room_id: roomId, message: messageView(row) }, { correlation_id: input.correlation_id ?? ctx?.request_id ?? null, depth: chainDepth });
    const deliveries = deliver(p, [...mentions], 'mention', id, ev.event_id);
    p.count(authorKind === 'owner' ? 'msg_owner' : authorKind === 'agent' ? 'msg_agent' : 'msg_system');
    return { message: messageView(row), replayed: false, deliveries };
  });
  p.sample('message_commit_ms', Date.now() - started);
  return result;
}

const sendSchema = v.object({ body: v.string({ min: 1, max: MAX_BODY }), format: v.optional(v.enum(['markdown', 'text'] as const)), reply_to: v.optional(vId()), refs: v.optional(v.array(v.object({ type: v.enum(['task', 'file', 'commit', 'artifact', 'message', 'meeting', 'memory', 'decision', 'job', 'url'] as const), id: v.string({ max: 300 }), label: v.optional(v.string({ max: 200 })) }), { max: 20 })), attachments: v.optional(v.array(v.object({ artifact_id: vId(), name: v.optional(v.string({ max: 200 })) }), { max: 10 })), client_sent_at: v.optional(v.string({ max: 40 })) });

export const roomHandlers: Record<string, Handler> = {
  'rooms.list': (p, ctx) => p.sql.all<Record<string, unknown>>('SELECT * FROM rooms WHERE archived=0 ORDER BY kind, created_at').map((r) => roomView(p, r, ctx.principal.id)),
  'rooms.create': (p, ctx, a) => {
    const b = v.object({ title: v.string({ min: 1, max: 120, trim: true }), topic: v.optional(v.string({ max: 500 })), task_id: v.optional(vId()) }).parse(a.body);
    if (b.task_id && !p.sql.one('SELECT id FROM tasks WHERE id=?', b.task_id)) throw new ApiError('NOT_FOUND', 'task not found');
    const id = createRoom(p, ctx.principal, b.title, b.task_id ? 'task' : 'project', { task_id: b.task_id, topic: b.topic });
    return roomView(p, p.sql.one('SELECT * FROM rooms WHERE id=?', id)!, ctx.principal.id);
  },
  'rooms.get': (p, ctx, a) => {
    const r = p.sql.one<Record<string, unknown>>('SELECT * FROM rooms WHERE id=?', a.params.room_id);
    if (!r) throw new ApiError('NOT_FOUND', 'room not found');
    return roomView(p, r, ctx.principal.id);
  },
  'messages.list': (p, _ctx, a) => {
    const room = p.sql.one<{ last_seq: number }>('SELECT last_seq FROM rooms WHERE id=?', a.params.room_id);
    if (!room) throw new ApiError('NOT_FOUND', 'room not found');
    const limit = clampInt(a.query.limit, 1, 200, 50);
    const c = decodeCursor<{ before?: number; after?: number }>(a.query.cursor);
    const after = a.query.after_seq ? clampInt(a.query.after_seq, 0, Number.MAX_SAFE_INTEGER, 0) : c?.after;
    const before = a.query.before_seq ? clampInt(a.query.before_seq, 1, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) : c?.before;
    let rows: MessageRow[];
    if (after !== undefined) rows = p.sql.all<MessageRow>('SELECT * FROM messages WHERE room_id=? AND seq > ? ORDER BY seq ASC LIMIT ?', a.params.room_id, after, limit + 1);
    else rows = p.sql.all<MessageRow>('SELECT * FROM messages WHERE room_id=? AND seq < ? ORDER BY seq DESC LIMIT ?', a.params.room_id, before ?? Number.MAX_SAFE_INTEGER, limit + 1).reverse();
    const more = rows.length > limit;
    const items = after !== undefined ? rows.slice(0, limit) : rows.slice(more ? 1 : 0);
    const next = more ? (after !== undefined ? encodeCursor({ after: items[items.length - 1].seq }) : encodeCursor({ before: items[0].seq })) : null;
    return { items: items.map(messageView), next_cursor: next, head_seq: room.last_seq };
  },
  'messages.send': (p, ctx, a) => {
    const b = sendSchema.parse(a.body);
    for (const att of b.attachments ?? []) if (!p.sql.one('SELECT id FROM artifacts WHERE id=?', att.artifact_id)) throw new ApiError('VALIDATION_FAILED', 'attachment artifact not found');
    const room = p.sql.one<{ kind: string; meeting_id: string | null }>('SELECT kind, meeting_id FROM rooms WHERE id=?', a.params.room_id);
    if (!room) throw new ApiError('NOT_FOUND', 'room not found');
    if (room.kind === 'meeting' && room.meeting_id) return meetingSpeak(p, ctx, room.meeting_id, a.params.room_id, b, a.headers['idempotency-key'] ?? null);
    return insertMessage(p, ctx, a.params.room_id, { ...b, idempotency_key: a.headers['idempotency-key'] ?? null });
  },
  'messages.edit': (p, ctx, a) => {
    const b = v.object({ body: v.string({ min: 1, max: MAX_BODY }), expected_revision: v.int({ min: 1 }) }).parse(a.body);
    const m = p.sql.one<MessageRow>('SELECT * FROM messages WHERE id=?', a.params.message_id);
    if (!m) throw new ApiError('NOT_FOUND', 'message not found');
    if (m.author_id !== ctx.principal.id) throw new ApiError('FORBIDDEN', 'only the author can edit');
    if (m.state === 'DELETED') throw new ApiError('INVALID_TRANSITION', 'message deleted');
    if (m.revision !== b.expected_revision) throw new ApiError('VERSION_CONFLICT', 'message changed', { current_revision: m.revision });
    p.sql.tx(() => {
      p.sql.run('INSERT INTO message_revisions(message_id,revision,body,changed_by,changed_at) VALUES(?,?,?,?,?)', m.id, m.revision, m.body, ctx.principal.id, nowIso());
      p.sql.run("UPDATE messages SET body=?, body_hash=?, state='EDITED', revision=revision+1, edited_at=? WHERE id=? AND revision=?", b.body, sha256(b.body), nowIso(), m.id, b.expected_revision);
    });
    const row = p.sql.one<MessageRow>('SELECT * FROM messages WHERE id=?', m.id)!;
    p.emit('message.edited', actorOf(ctx), { room_id: m.room_id, message: messageView(row) });
    return messageView(row);
  },
  'messages.delete': (p, ctx, a) => {
    const m = p.sql.one<MessageRow>('SELECT * FROM messages WHERE id=?', a.params.message_id);
    if (!m) throw new ApiError('NOT_FOUND', 'message not found');
    if (m.author_id !== ctx.principal.id && !can(ctx, 'chat.moderate')) throw new ApiError('FORBIDDEN', 'only the author or a moderator can delete');
    p.sql.tx(() => {
      p.sql.run('INSERT INTO message_revisions(message_id,revision,body,changed_by,changed_at) VALUES(?,?,?,?,?)', m.id, m.revision, '[tombstoned]', ctx.principal.id, nowIso());
      p.sql.run("UPDATE messages SET state='DELETED', body='', revision=revision+1, edited_at=? WHERE id=?", nowIso(), m.id);
    });
    const row = p.sql.one<MessageRow>('SELECT * FROM messages WHERE id=?', m.id)!;
    p.emit('message.deleted', actorOf(ctx), { room_id: m.room_id, message_id: m.id, seq: m.seq });
    return messageView(row);
  },
  'messages.revisions': (p, _ctx, a) => p.sql.all('SELECT revision, changed_by, changed_at, body FROM message_revisions WHERE message_id=? ORDER BY revision', a.params.message_id),
  'messages.pin': (p, ctx, a) => {
    require(ctx, 'chat.manage');
    const b = v.object({ pinned: v.bool() }).parse(a.body);
    const m = p.sql.one<MessageRow>('SELECT * FROM messages WHERE id=?', a.params.message_id);
    if (!m) throw new ApiError('NOT_FOUND', 'message not found');
    p.sql.run('UPDATE messages SET pinned=? WHERE id=?', b.pinned ? 1 : 0, m.id);
    p.emit('message.pinned', actorOf(ctx), { room_id: m.room_id, message_id: m.id, pinned: b.pinned });
    return { id: m.id, pinned: b.pinned };
  },
  'messages.search': (p, _ctx, a) => {
    const q = v.string({ min: 1, max: 200 }).parse(a.query.q, 'q');
    const like = `%${q.replace(/[%_\\]/g, (c) => '\\' + c)}%`;
    return p.sql.all<MessageRow>("SELECT * FROM messages WHERE state!='DELETED' AND body LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 100", like).map(messageView);
  },
  'messages.pinned': (p, _ctx, a) => p.sql.all<MessageRow>('SELECT * FROM messages WHERE room_id=? AND pinned=1 ORDER BY seq', a.params.room_id).map(messageView),
  'rooms.read': (p, ctx, a) => {
    const b = v.object({ last_read_seq: v.int({ min: 0 }) }).parse(a.body);
    const room = p.sql.one<{ last_seq: number }>('SELECT last_seq FROM rooms WHERE id=?', a.params.room_id);
    if (!room) throw new ApiError('NOT_FOUND', 'room not found');
    const seq = Math.min(b.last_read_seq, room.last_seq);
    p.sql.run('INSERT INTO read_cursors(principal_id,room_id,last_read_seq,updated_at) VALUES(?,?,?,?) ON CONFLICT(principal_id,room_id) DO UPDATE SET last_read_seq=MAX(last_read_seq,excluded.last_read_seq), updated_at=excluded.updated_at', ctx.principal.id, a.params.room_id, seq, nowIso());
    return { room_id: a.params.room_id, last_read_seq: seq };
  },
  'inbox.list': (p, ctx, a) => {
    const states = a.query.all === '1' ? ['PENDING', 'WAITING_CLIENT', 'UNSUPPORTED', 'DELIVERED', 'ACKED'] : ['PENDING', 'WAITING_CLIENT', 'DELIVERED'];
    return p.sql.all(`SELECT id, kind, ref_id, event_id, state, activation_state, created_at, delivered_at, acked_at FROM deliveries WHERE target_id=? AND state IN (${states.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 200`, ctx.principal.id, ...states);
  },
  'inbox.ack': (p, ctx, a) => {
    const b = v.object({ ids: v.array(v.int({ min: 1 }), { min: 1, max: 200 }) }).parse(a.body);
    let n = 0;
    for (const id of b.ids) n += p.sql.run("UPDATE deliveries SET state='ACKED', acked_at=? WHERE id=? AND target_id=?", nowIso(), id, ctx.principal.id);
    return { acked: n };
  },
};


import { meetingSpeak } from './meetings';
