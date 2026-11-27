/**
 * Shared WebSocket hub for coordinators using the Hibernation API.
 * Protocol (spec §5.1): subscribe(stream,last_sequence) → replay | resync_required,
 * ack, heartbeat, permission_revoked. Clients deduplicate by event_id.
 */
import { PROTOCOL_VERSION, REALTIME_LIMITS, type EventEnvelope, type ServerWsMessage } from '@aiw/protocol';
import type { Sql } from './sql';
import { nowIso, parseJson } from './util';

export interface SocketAttachment {
  principal_kind: 'owner' | 'agent' | 'device';
  principal_id: string;
  display_name: string;
  session_id: string | null;
  role: string | null;
  stream: string;
  subscribed: boolean;
  last_ack: number;
  expires_at: number; // session expiry: socket is closed after this
  connected_at: number;
  backlog: number;
}

export interface EventRow { seq: number; event_id: string; type: string; occurred_at: string; actor_json: string; project_id: string | null; correlation_id: string | null; cause_event_id?: string | null; payload_json: string }

export function rowToEnvelope(stream: string, r: EventRow): EventEnvelope {
  return {
    protocol_version: PROTOCOL_VERSION,
    event_id: r.event_id,
    stream_id: stream,
    sequence: r.seq,
    type: r.type,
    occurred_at: r.occurred_at,
    actor: parseJson(r.actor_json, { kind: 'system', id: 'system' }),
    project_id: r.project_id,
    correlation_id: r.correlation_id,
    cause_event_id: r.cause_event_id ?? null,
    schema_version: 1,
    payload: parseJson(r.payload_json, {}),
  };
}

export function send(ws: WebSocket, msg: ServerWsMessage): boolean {
  try {
    ws.send(JSON.stringify(msg));
    return true;
  } catch {
    return false;
  }
}

export class RealtimeHub {
  constructor(private readonly state: DurableObjectState, private readonly sql: Sql, private readonly stream: string) {}

  accept(ws: WebSocket, att: SocketAttachment): void {
    this.state.acceptWebSocket(ws, [att.principal_id]);
    ws.serializeAttachment(att);
    send(ws, { type: 'welcome', protocol_version: PROTOCOL_VERSION, principal: { kind: att.principal_kind, id: att.principal_id, display_name: att.display_name }, server_time: nowIso(), heartbeat_ms: REALTIME_LIMITS.heartbeatMs });
  }

  sockets(): WebSocket[] {
    return this.state.getWebSockets();
  }

  head(): number {
    return Number(this.sql.scalar('SELECT COALESCE(MAX(seq),0) FROM events') ?? 0);
  }

  /** Handle a client message. `canRead` re-validates the principal on every subscribe. */
  onMessage(ws: WebSocket, raw: string | ArrayBuffer, canRead: (att: SocketAttachment) => boolean, onPresence?: (att: SocketAttachment, msg: Record<string, unknown>) => void): void {
    const att = ws.deserializeAttachment() as SocketAttachment;
    if (Date.now() > att.expires_at) {
      send(ws, { type: 'permission_revoked', reason: 'session expired' });
      ws.close(4401, 'session expired');
      return;
    }
    let msg: Record<string, unknown>;
    try {
      if (typeof raw !== 'string' || raw.length > 16_384) throw new Error('bad');
      msg = JSON.parse(raw);
    } catch {
      send(ws, { type: 'error', code: 'BAD_REQUEST', message: 'invalid message' });
      return;
    }
    switch (msg.type) {
      case 'heartbeat':
        send(ws, { type: 'heartbeat', server_time: nowIso() });
        return;
      case 'subscribe': {
        if (!canRead(att)) {
          send(ws, { type: 'permission_revoked', reason: 'no read permission' });
          ws.close(4403, 'forbidden');
          return;
        }
        const last = typeof msg.last_sequence === 'number' && msg.last_sequence >= 0 ? Math.trunc(msg.last_sequence) : null;
        const head = this.head();
        const oldest = Number(this.sql.scalar('SELECT COALESCE(MIN(seq),0) FROM events') ?? 0);
        let replayed = 0;
        if (last !== null && last < head) {
          if (last + 1 < oldest || head - last > REALTIME_LIMITS.maxReplayPerSubscribe) {
            send(ws, { type: 'resync_required', stream: this.stream, reason: last + 1 < oldest ? 'cursor older than retention window' : 'gap too large', head_sequence: head });
          } else {
            const rows = this.sql.all<EventRow>('SELECT * FROM events WHERE seq > ? ORDER BY seq ASC LIMIT ?', last, REALTIME_LIMITS.maxReplayPerSubscribe);
            for (const r of rows) {
              if (this.visible(att, r)) send(ws, { type: 'event', event: rowToEnvelope(this.stream, r) });
              replayed++;
            }
          }
        }
        att.subscribed = true;
        att.last_ack = last ?? head;
        ws.serializeAttachment(att);
        send(ws, { type: 'subscribed', stream: this.stream, head_sequence: head, replayed });
        return;
      }
      case 'ack':
        if (typeof msg.sequence === 'number') {
          att.last_ack = Math.max(att.last_ack, msg.sequence);
          att.backlog = 0;
          ws.serializeAttachment(att);
        }
        return;
      case 'presence':
        onPresence?.(att, msg);
        return;
      default:
        send(ws, { type: 'error', code: 'BAD_REQUEST', message: 'unknown message type' });
    }
  }

  /** Visibility filter hook (e.g. owner-only events). */
  visible(att: SocketAttachment, r: EventRow): boolean {
    const p = parseJson<{ _visibility?: string; _principals?: string[] }>(r.payload_json, {});
    if (p._visibility === 'owner') return att.principal_kind === 'owner';
    if (p._principals) return att.principal_kind === 'owner' || p._principals.includes(att.principal_id);
    return true;
  }

  broadcast(r: EventRow): void {
    const env = rowToEnvelope(this.stream, r);
    for (const ws of this.sockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (!att || !att.subscribed) continue;
      if (Date.now() > att.expires_at) {
        send(ws, { type: 'permission_revoked', reason: 'session expired' });
        try { ws.close(4401, 'session expired'); } catch { /* already closed */ }
        continue;
      }
      if (!this.visible(att, r)) continue;
      att.backlog = (att.backlog ?? 0) + 1;
      if (att.backlog > REALTIME_LIMITS.maxBacklog) {
        // slow consumer: ask it to resync instead of buffering unboundedly
        send(ws, { type: 'resync_required', stream: this.stream, reason: 'consumer backlog exceeded', head_sequence: r.seq });
        att.subscribed = false;
        att.backlog = 0;
      } else send(ws, { type: 'event', event: env });
      ws.serializeAttachment(att);
    }
  }

  broadcastRaw(msg: ServerWsMessage, exceptPrincipal?: string): void {
    for (const ws of this.sockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (!att || !att.subscribed || att.principal_id === exceptPrincipal) continue;
      send(ws, msg);
    }
  }

  /** Close sockets of a principal (revocation / permission loss). */
  revoke(principalId: string, reason: string): number {
    let n = 0;
    for (const ws of this.state.getWebSockets(principalId)) {
      send(ws, { type: 'permission_revoked', reason });
      try { ws.close(4403, 'permission revoked'); } catch { /* ignore */ }
      n++;
    }
    return n;
  }

  connections(): { principal_id: string; principal_kind: string; display_name: string; connected_at: number; subscribed: boolean }[] {
    return this.sockets().map((ws) => ws.deserializeAttachment() as SocketAttachment).filter(Boolean).map((a) => ({ principal_id: a.principal_id, principal_kind: a.principal_kind, display_name: a.display_name, connected_at: a.connected_at, subscribed: a.subscribed }));
  }
}
