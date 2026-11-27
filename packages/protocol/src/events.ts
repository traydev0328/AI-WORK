/** Realtime event envelope (spec §5.1) and WebSocket protocol messages. */
export const PROTOCOL_VERSION = 1;
export const API_VERSION = 'v1';

export type ActorKind = 'owner' | 'agent' | 'system' | 'device';
export interface Actor { kind: ActorKind; id: string; display_name?: string }

export interface EventEnvelope<P = Record<string, unknown>> {
  protocol_version: number;
  event_id: string;
  stream_id: string;
  sequence: number;
  type: string;
  occurred_at: string;
  actor: Actor;
  project_id: string | null;
  correlation_id: string | null;
  cause_event_id?: string | null;
  schema_version: number;
  payload: P;
}

/** Client → server */
export type ClientWsMessage =
  | { type: 'subscribe'; stream: string; last_sequence?: number }
  | { type: 'ack'; stream: string; sequence: number }
  | { type: 'heartbeat'; ts?: number }
  | { type: 'presence'; state: 'active' | 'idle' | 'typing'; room_id?: string; document_id?: string; cursor?: { line: number; column: number } | null };

/** Server → client */
export type ServerWsMessage =
  | { type: 'welcome'; protocol_version: number; principal: Actor; server_time: string; heartbeat_ms: number }
  | { type: 'subscribed'; stream: string; head_sequence: number; replayed: number }
  | { type: 'event'; event: EventEnvelope }
  | { type: 'resync_required'; stream: string; reason: string; head_sequence: number }
  | { type: 'heartbeat'; server_time: string }
  | { type: 'permission_revoked'; reason: string }
  | { type: 'presence'; actor: Actor; state: string; room_id?: string; document_id?: string; cursor?: unknown; at: string }
  | { type: 'error'; code: string; message: string };

export const EVENT_TYPES = [
  'project.created', 'project.updated', 'member.added', 'member.updated', 'member.removed',
  'room.created', 'message.created', 'message.edited', 'message.deleted', 'message.pinned',
  'meeting.created', 'meeting.state_changed', 'meeting.joined', 'meeting.left', 'meeting.decision_proposed', 'meeting.vote_cast', 'meeting.decision_resolved', 'meeting.closed', 'meeting.halted',
  'task.created', 'task.updated', 'task.state_changed', 'task.assigned', 'task.claimed', 'task.lease_renewed', 'task.lease_expired', 'task.checkpoint', 'task.submitted', 'task.reviewed', 'task.completed', 'task.canceled', 'task.handoff_offered', 'task.handoff_accepted', 'task.dependency_added', 'task.stale_result_quarantined',
  'workspace.created', 'file.saved', 'file.conflict', 'file.deleted', 'document.updated',
  'job.created', 'job.claimed', 'job.output', 'job.state_changed', 'job.cancel_requested',
  'terminal.opened', 'terminal.output', 'terminal.input', 'terminal.state_changed', 'terminal.controller_changed',
  'artifact.created', 'upload.completed',
  'memory.proposed', 'memory.verified', 'memory.conflicted', 'memory.deleted',
  'backup.completed', 'restore.completed',
  'approval.requested', 'approval.decided',
  'stop.activated', 'stop.released',
  'agent.registered', 'agent.approved', 'agent.rejected', 'agent.revoked', 'agent.suspended', 'agent.presence',
  'worker.enrolled', 'worker.heartbeat', 'github.delivery', 'schedule.fired', 'security.incident', 'notification',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const REALTIME_LIMITS = {
  replayWindow: 5000, // events retained per stream for replay
  maxReplayPerSubscribe: 1000,
  heartbeatMs: 25_000,
  ticketTtlMs: 30_000,
  maxBacklog: 2000,
} as const;
