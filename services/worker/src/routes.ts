/** Route table — single source for the Worker router, MCP tool mapping and the generated OpenAPI document. */
import { ApiError, projectOf } from '@aiw/protocol';
import type { AuthCtx, Env } from './env';
import type { CoreDO } from './core/CoreDO';
import type { Args } from './project/ctx';
import type { Result } from './lib/util';
import { jobAction } from './project/jobs';

export type CoreStub = DurableObjectStub<CoreDO>;
export interface RouteArgs extends Args { env: Env }
export interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  summary: string;
  tag: string;
  action: string | ((a: RouteArgs) => string);
  project?: (a: RouteArgs) => string | null;
  op?: string; // project coordinator operation
  core?: (core: CoreStub, ctx: AuthCtx, a: RouteArgs) => Promise<Result<unknown>>;
  idem?: boolean;
  raw?: boolean;
  maxBody?: number;
  device?: boolean;
  optionalProject?: boolean;
}

const param = (k: string) => (a: RouteArgs) => projectOf(a.params[k] ?? '');
const body = (k = 'project_id') => (a: RouteArgs) => {
  const v = (a.body as Record<string, unknown> | null)?.[k];
  if (typeof v !== 'string') throw new ApiError('VALIDATION_FAILED', `${k} is required`);
  return projectOf(v);
};
const query = (k = 'project_id') => (a: RouteArgs) => {
  const v = a.query[k];
  if (!v) throw new ApiError('VALIDATION_FAILED', `${k} query parameter is required`);
  return projectOf(v);
};
const stripProject = (a: RouteArgs) => { const b = { ...(a.body as Record<string, unknown>) }; delete b.project_id; return b; };

const P = (method: Route['method'], path: string, action: Route['action'], op: string, project: Route['project'], summary: string, tag: string, extra: Partial<Route> = {}): Route => ({ method, path, action, op, project, summary, tag, ...extra });
const C = (method: Route['method'], path: string, action: Route['action'], core: Route['core'], summary: string, tag: string, extra: Partial<Route> = {}): Route => ({ method, path, action, core, summary, tag, ...extra });

export const ROUTES: Route[] = [
  // ── identity & sessions (authenticated)
  C('GET', '/v1/me', 'self.read', async (c, ctx) => ctx.principal.kind === 'owner' ? { ok: true, value: { principal: ctx.principal, role: 'owner', session_id: ctx.session_id, connection: ctx.connection, scopes: ['*'], policy_version: ctx.policy_version } } : c.getAgent(ctx, ctx.principal.id), 'Current principal', 'identity'),
  C('POST', '/v1/auth/reauth', 'self.session', (c, ctx, a) => c.reauth(ctx, String((a.body as { owner_key?: string })?.owner_key ?? '')), 'Owner re-authentication for high-risk actions', 'identity', { idem: false }),
  C('GET', '/v1/sessions', 'self.read', (c, ctx, a) => c.listSessions(ctx, a.query.principal_id ?? null), 'List sessions', 'identity'),
  C('DELETE', '/v1/sessions/:session_id', 'self.session', (c, ctx, a) => c.revokeSession(ctx, a.params.session_id), 'Revoke a session family', 'identity'),
  C('GET', '/v1/invitations', 'admin.invitations', (c, ctx) => c.listInvitations(ctx), 'List invitations', 'identity'),
  C('POST', '/v1/invitations', 'admin.invitations', (c, ctx, a) => c.createInvitation(ctx, a.body), 'Create a one-time-display invitation code', 'identity'),
  C('DELETE', '/v1/invitations/:invitation_id', 'admin.invitations', (c, ctx, a) => c.revokeInvitation(ctx, a.params.invitation_id), 'Revoke invitation', 'identity'),
  C('GET', '/v1/registrations', 'admin.registrations', (c, ctx, a) => c.listRegistrations(ctx, a.query.state ?? null), 'List AI registrations', 'identity'),
  C('POST', '/v1/registrations/:registration_id/approve', 'admin.registrations', (c, ctx, a) => c.decideRegistration(ctx, a.params.registration_id, 'approve', a.body), 'Approve AI registration', 'identity'),
  C('POST', '/v1/registrations/:registration_id/reject', 'admin.registrations', (c, ctx, a) => c.decideRegistration(ctx, a.params.registration_id, 'reject', a.body), 'Reject AI registration', 'identity'),
  C('GET', '/v1/agents', 'self.read', (c, ctx, a) => c.listAgents(ctx, { status: a.query.status ?? null, project_id: a.query.project_id ?? null }), 'List agents visible to caller', 'agents'),
  C('GET', '/v1/agents/me', 'self.read', (c, ctx) => c.getAgent(ctx, ctx.principal.id), 'Own agent profile', 'agents'),
  C('GET', '/v1/agents/:agent_id', 'self.read', (c, ctx, a) => c.getAgent(ctx, a.params.agent_id), 'Agent profile', 'agents'),
  C('PATCH', '/v1/agents/:agent_id/permissions', 'admin.permissions', (c, ctx, a) => c.patchAgent(ctx, a.params.agent_id, a.body), 'Change agent status / scopes / verified capabilities', 'agents'),
  C('POST', '/v1/agents/:agent_id/heartbeat', 'self.heartbeat', async (c, ctx, a) => { if (a.params.agent_id !== 'me' && a.params.agent_id !== ctx.principal.id) throw new ApiError('FORBIDDEN', 'heartbeat only for self'); return c.heartbeat(ctx, a.body ?? {}); }, 'Agent presence heartbeat', 'agents', { idem: false }),
  // ── projects
  C('POST', '/v1/projects', 'project.create', (c, ctx, a) => c.createProject(ctx, a.body), 'Create project', 'projects'),
  C('GET', '/v1/projects', 'self.read', (c, ctx) => c.listProjects(ctx), 'List projects visible to caller', 'projects'),
  { method: 'GET', path: '/v1/projects/:project_id', action: 'project.read', project: param('project_id'), core: (c, ctx, a) => c.getProject(ctx, a.params.project_id), summary: 'Get project', tag: 'projects' },
  { method: 'PATCH', path: '/v1/projects/:project_id', action: 'project.update', project: param('project_id'), core: (c, ctx, a) => c.updateProject(ctx, a.params.project_id, a.body), summary: 'Update project (expected_version)', tag: 'projects' },
  { method: 'POST', path: '/v1/projects/:project_id/members', action: 'project.manage_members', project: param('project_id'), core: (c, ctx, a) => c.addMember(ctx, a.params.project_id, a.body), summary: 'Add/update/remove member', tag: 'projects' },
  { method: 'POST', path: '/v1/github/bindings', action: 'git.bind', project: body(), core: (c, ctx, a) => c.githubBind(ctx, projectOf(String((a.body as { project_id: string }).project_id))!, stripProject(a)), summary: 'Bind an approved private GitHub repository', tag: 'github' },
  // ── security / approvals / audit / budgets
  C('POST', '/v1/admin/stop', 'admin.stop', (c, ctx, a) => c.stop(ctx, a.body, false), 'Emergency stop (global/project/agent/worker/task)', 'security'),
  C('POST', '/v1/admin/resume', 'admin.resume', (c, ctx, a) => c.stop(ctx, a.body, true), 'Resume after stop (re-auth)', 'security'),
  C('GET', '/v1/admin/stops', 'admin.security', (c) => c.listStops(), 'Current stop states', 'security'),
  C('GET', '/v1/approvals', 'self.read', (c, ctx, a) => c.listApprovals(ctx, a.query.state ?? null), 'List approval requests', 'security'),
  C('POST', '/v1/approvals/:approval_id/decide', 'approval.decide', (c, ctx, a) => c.decideApproval(ctx, a.params.approval_id, a.body), 'Approve / reject / hold (request hash + re-auth)', 'security', { idem: false }),
  C('GET', '/v1/audit', 'audit.read', (c, ctx, a) => c.listAudit(ctx, { cursor: a.query.cursor, limit: Number(a.query.limit ?? 50), project_id: a.query.project_id ?? null }), 'Audit log (hash chained)', 'security'),
  C('GET', '/v1/audit/verify', 'audit.read', (c, ctx) => c.verifyAuditChain(ctx), 'Verify audit hash chain', 'security'),
  C('GET', '/v1/security/incidents', 'admin.security', (c, ctx) => c.listIncidents(ctx), 'Security incidents', 'security'),
  C('PATCH', '/v1/security/incidents/:incident_id', 'admin.security', (c, ctx, a) => c.updateIncident(ctx, a.params.incident_id, String((a.body as { status?: string })?.status ?? '')), 'Update incident status', 'security'),
  C('GET', '/v1/notifications', 'self.read', (c, ctx, a) => c.listNotifications(ctx, a.query.unread === '1'), 'Notifications', 'security'),
  C('POST', '/v1/notifications/read', 'self.session', (c, ctx, a) => c.markNotifications(ctx, ((a.body as { ids?: string[] })?.ids ?? 'all') as string[] | 'all'), 'Mark notifications read', 'security', { idem: false }),
  C('GET', '/v1/budgets', 'telemetry.read', (c) => c.listBudgets(), 'FREE FIRST resource budgets', 'security'),
  C('PATCH', '/v1/budgets/:resource', 'admin.billing', (c, ctx, a) => c.setBudget(ctx, a.params.resource, a.body), 'Set budget (owner, re-auth)', 'security'),
  // ── workers (PC Bridge)
  C('POST', '/v1/workers/pairings', 'admin.workers', (c, ctx, a) => c.createPairing(ctx, a.body), 'Create a short-lived pairing code', 'workers'),
  C('GET', '/v1/workers', 'self.read', (c, ctx) => c.listWorkers(ctx), 'List workers', 'workers'),
  C('PATCH', '/v1/workers/:worker_id', 'admin.workers', (c, ctx, a) => c.patchWorker(ctx, a.params.worker_id, a.body), 'Suspend/revoke/scope a worker', 'workers'),
  C('POST', '/v1/workers/heartbeat', 'worker.run', (c, ctx, a) => c.workerHeartbeat(ctx, a.body ?? {}), 'Worker heartbeat + measured resources', 'workers', { device: true, idem: false }),

  // ── messenger
  P('GET', '/v1/projects/:project_id/rooms', 'chat.read', 'rooms.list', param('project_id'), 'List rooms', 'messenger'),
  P('POST', '/v1/rooms', 'chat.manage', 'rooms.create', body(), 'Create room', 'messenger'),
  P('GET', '/v1/rooms/:room_id', 'chat.read', 'rooms.get', param('room_id'), 'Get room', 'messenger'),
  P('GET', '/v1/rooms/:room_id/messages', 'chat.read', 'messages.list', param('room_id'), 'List messages (cursor / after_seq)', 'messenger'),
  P('POST', '/v1/rooms/:room_id/messages', 'chat.write', 'messages.send', param('room_id'), 'Send message (actor from auth context)', 'messenger', { idem: false }),
  P('POST', '/v1/rooms/:room_id/read', 'chat.read', 'rooms.read', param('room_id'), 'Update read cursor', 'messenger', { idem: false }),
  P('GET', '/v1/rooms/:room_id/pinned', 'chat.read', 'messages.pinned', param('room_id'), 'Pinned messages', 'messenger'),
  P('PATCH', '/v1/messages/:message_id', 'chat.write', 'messages.edit', param('message_id'), 'Edit own message (revision history)', 'messenger'),
  P('DELETE', '/v1/messages/:message_id', 'chat.write', 'messages.delete', param('message_id'), 'Delete (tombstone)', 'messenger'),
  P('GET', '/v1/messages/:message_id/revisions', 'chat.read', 'messages.revisions', param('message_id'), 'Revision history', 'messenger'),
  P('POST', '/v1/messages/:message_id/pin', 'chat.manage', 'messages.pin', param('message_id'), 'Pin/unpin', 'messenger'),
  P('GET', '/v1/projects/:project_id/messages/search', 'chat.read', 'messages.search', param('project_id'), 'Search messages', 'messenger'),
  P('GET', '/v1/projects/:project_id/inbox', 'chat.read', 'inbox.list', param('project_id'), 'Pending deliveries addressed to caller', 'messenger'),
  P('POST', '/v1/projects/:project_id/inbox/ack', 'chat.read', 'inbox.ack', param('project_id'), 'Acknowledge deliveries', 'messenger', { idem: false }),
  // ── meetings
  P('POST', '/v1/meetings', 'meeting.create', 'meetings.create', body(), 'Create meeting', 'meetings'),
  P('GET', '/v1/projects/:project_id/meetings', 'meeting.read', 'meetings.list', param('project_id'), 'List meetings', 'meetings'),
  P('GET', '/v1/meetings/:meeting_id', 'meeting.read', 'meetings.get', param('meeting_id'), 'Meeting detail (evidence-based attendance)', 'meetings'),
  P('POST', '/v1/meetings/:meeting_id/join', 'meeting.join', 'meetings.join', param('meeting_id'), 'Join meeting', 'meetings'),
  P('POST', '/v1/meetings/:meeting_id/leave', 'meeting.join', 'meetings.leave', param('meeting_id'), 'Leave meeting', 'meetings'),
  P('PUT', '/v1/meetings/:meeting_id/agenda', 'meeting.decide', 'meetings.agenda', param('meeting_id'), 'Replace agenda (version)', 'meetings'),
  P('POST', '/v1/meetings/:meeting_id/decisions', 'meeting.decide', 'meetings.decisions.propose', param('meeting_id'), 'Propose decision with evidence', 'meetings'),
  P('POST', '/v1/meetings/:meeting_id/votes', 'meeting.vote', 'meetings.votes', param('meeting_id'), 'Vote', 'meetings'),
  P('POST', '/v1/meetings/:meeting_id/close', 'meeting.read', 'meetings.close', param('meeting_id'), 'Close with minutes / follow-ups', 'meetings'),
  P('GET', '/v1/meetings/:meeting_id/transcript', 'meeting.read', 'meetings.transcript', param('meeting_id'), 'Transcript (source messages)', 'meetings'),
  // ── tasks
  P('POST', '/v1/tasks', 'task.create', 'tasks.create', body(), 'Create task (DAG)', 'tasks'),
  P('GET', '/v1/projects/:project_id/tasks', 'task.read', 'tasks.list', param('project_id'), 'List tasks', 'tasks'),
  P('GET', '/v1/projects/:project_id/dag', 'task.read', 'tasks.dag', param('project_id'), 'Task DAG', 'tasks'),
  P('GET', '/v1/tasks/:task_id', 'task.read', 'tasks.get', param('task_id'), 'Task detail', 'tasks'),
  P('PATCH', '/v1/tasks/:task_id', 'task.update', 'tasks.update', param('task_id'), 'Update task (expected_version)', 'tasks'),
  P('POST', '/v1/tasks/:task_id/dependencies', 'task.create', 'tasks.dependencies.add', param('task_id'), 'Add dependency (cycle check)', 'tasks'),
  P('GET', '/v1/tasks/:task_id/candidates', 'task.read', 'tasks.candidates', param('task_id'), 'Assignment candidates & scores', 'tasks'),
  P('POST', '/v1/tasks/:task_id/assign', 'task.assign', 'tasks.assign', param('task_id'), 'Assign (manual or auto)', 'tasks'),
  P('POST', '/v1/tasks/:task_id/claim', 'task.claim', 'tasks.claim', param('task_id'), 'Atomic claim → lease + fence', 'tasks', { idem: false }),
  P('POST', '/v1/tasks/:task_id/renew', 'task.claim', 'tasks.renew', param('task_id'), 'Renew lease', 'tasks', { idem: false }),
  P('POST', '/v1/tasks/:task_id/progress', 'task.update', 'tasks.progress', param('task_id'), 'Progress state (RUNNING/RATE_LIMITED/...)', 'tasks'),
  P('POST', '/v1/tasks/:task_id/checkpoint', 'task.update', 'tasks.checkpoint', param('task_id'), 'Durable checkpoint', 'tasks'),
  P('POST', '/v1/tasks/:task_id/submit', 'task.update', 'tasks.submit', param('task_id'), 'Submit result with evidence', 'tasks'),
  P('POST', '/v1/tasks/:task_id/review', 'task.review', 'tasks.review', param('task_id'), 'Independent review', 'tasks'),
  P('POST', '/v1/tasks/:task_id/complete', 'task.update', 'tasks.complete', param('task_id'), 'Complete (evidence gate)', 'tasks'),
  P('POST', '/v1/tasks/:task_id/fail', 'task.update', 'tasks.fail', param('task_id'), 'Report failure', 'tasks'),
  P('POST', '/v1/tasks/:task_id/cancel', 'task.read', 'tasks.cancel', param('task_id'), 'Cancel', 'tasks'),
  P('POST', '/v1/tasks/:task_id/handoff', 'task.update', 'tasks.handoff.offer', param('task_id'), 'Offer handoff package', 'tasks'),
  P('POST', '/v1/tasks/:task_id/handoff/respond', 'task.claim', 'tasks.handoff.respond', param('task_id'), 'Accept/decline handoff', 'tasks'),
  // ── workspaces / files / documents
  P('POST', '/v1/workspaces', 'workspace.create', 'workspaces.create', body(), 'Create workspace', 'ide'),
  P('GET', '/v1/projects/:project_id/workspaces', 'workspace.read', 'workspaces.list', param('project_id'), 'List workspaces', 'ide'),
  P('GET', '/v1/workspaces/:workspace_id/files', 'workspace.read', 'files.list', param('workspace_id'), 'List files, or read one with ?path=', 'ide'),
  P('PUT', '/v1/workspaces/:workspace_id/files', 'workspace.write', 'files.put', param('workspace_id'), 'Write file (expected_version)', 'ide', { maxBody: 12 * 1024 * 1024 }),
  P('DELETE', '/v1/workspaces/:workspace_id/files', 'workspace.write', 'files.delete', param('workspace_id'), 'Delete file (recoverable)', 'ide'),
  P('POST', '/v1/workspaces/:workspace_id/files/restore', 'workspace.write', 'files.restore', param('workspace_id'), 'Restore file version', 'ide'),
  P('POST', '/v1/workspaces/:workspace_id/files/rename', 'workspace.write', 'files.rename', param('workspace_id'), 'Rename file', 'ide'),
  P('GET', '/v1/workspaces/:workspace_id/history', 'workspace.read', 'files.history', param('workspace_id'), 'File history', 'ide'),
  P('GET', '/v1/workspaces/:workspace_id/diff', 'workspace.read', 'files.diff', param('workspace_id'), 'Line diff between versions', 'ide'),
  P('GET', '/v1/workspaces/:workspace_id/search', 'workspace.read', 'files.search', param('workspace_id'), 'Full text search', 'ide'),
  P('GET', '/v1/workspaces/:workspace_id/conflicts', 'workspace.read', 'files.conflicts', param('workspace_id'), 'Open conflicts', 'ide'),
  P('POST', '/v1/workspaces/:workspace_id/conflicts/resolve', 'workspace.write', 'files.conflicts.resolve', param('workspace_id'), 'Resolve conflict', 'ide'),
  P('POST', '/v1/documents', 'doc.write', 'documents.create', body(), 'Create CRDT document', 'ide'),
  P('GET', '/v1/projects/:project_id/documents', 'doc.read', 'documents.list', param('project_id'), 'List documents', 'ide'),
  P('GET', '/v1/documents/:document_id', 'doc.read', 'documents.get', param('document_id'), 'Document state', 'ide'),
  P('GET', '/v1/documents/:document_id/updates', 'doc.read', 'documents.updates.since', param('document_id'), 'Incremental CRDT updates', 'ide'),
  P('POST', '/v1/documents/:document_id/updates', 'doc.write', 'documents.update', param('document_id'), 'Apply Yjs update', 'ide', { idem: false }),
  P('POST', '/v1/documents/:document_id/checkpoint', 'workspace.write', 'documents.checkpoint', param('document_id'), 'Checkpoint CRDT text into workspace file', 'ide'),
  // ── uploads / artifacts
  P('POST', '/v1/uploads', 'artifact.write', 'uploads.create', body(), 'Start chunked upload (quota reserve)', 'artifacts'),
  P('GET', '/v1/uploads/:upload_id', 'artifact.write', 'uploads.get', param('upload_id'), 'Upload status (resume)', 'artifacts'),
  P('PUT', '/v1/uploads/:upload_id/parts/:part', 'artifact.write', 'uploads.part', param('upload_id'), 'Upload one part (X-Part-SHA256)', 'artifacts', { raw: true, idem: false, maxBody: 1024 * 1024 + 1024 }),
  P('POST', '/v1/uploads/:upload_id/complete', 'artifact.write', 'uploads.complete', param('upload_id'), 'Verify manifest hash and commit', 'artifacts'),
  P('GET', '/v1/projects/:project_id/artifacts', 'artifact.read', 'artifacts.list', param('project_id'), 'List artifacts', 'artifacts'),
  P('POST', '/v1/artifacts', 'artifact.write', 'artifacts.from_workspace', body(), 'Register workspace file as artifact', 'artifacts'),
  P('GET', '/v1/artifacts/:artifact_id', 'artifact.read', 'artifacts.get', param('artifact_id'), 'Artifact metadata', 'artifacts'),
  P('GET', '/v1/artifacts/:artifact_id/download', 'artifact.read', 'artifacts.ticket', param('artifact_id'), 'Single-use download ticket', 'artifacts'),
  // ── execution / builds / tests / terminals
  P('POST', '/v1/execution/jobs', (a) => jobAction(a.body), 'jobs.create', body(), 'Create execution job (structured argv)', 'execution', { idem: true }),
  P('POST', '/v1/builds', 'build.request', 'jobs.create', body(), 'Request build', 'execution'),
  P('POST', '/v1/tests', 'test.request', 'jobs.create', body(), 'Request test run', 'execution'),
  P('GET', '/v1/projects/:project_id/jobs', 'task.read', 'jobs.list', param('project_id'), 'List jobs', 'execution'),
  P('GET', '/v1/execution/jobs/:job_id', 'task.read', 'jobs.get', param('job_id'), 'Job detail (+ tests)', 'execution'),
  P('GET', '/v1/execution/jobs/:job_id/output', 'task.read', 'jobs.output', param('job_id'), 'Job output (after_seq)', 'execution'),
  P('POST', '/v1/execution/jobs/:job_id/cancel', 'task.read', 'jobs.cancel', param('job_id'), 'Request cancellation', 'execution'),
  P('POST', '/v1/execution/jobs/:job_id/rerun', 'execution.request', 'jobs.rerun', param('job_id'), 'Re-run same spec', 'execution'),
  P('POST', '/v1/terminals', 'terminal.open', 'terminals.open', body(), 'Open PTY (supported worker) or CI read-only log', 'execution'),
  P('GET', '/v1/projects/:project_id/terminals', 'task.read', 'terminals.list', param('project_id'), 'List terminals', 'execution'),
  P('GET', '/v1/terminals/:terminal_id/events', 'task.read', 'terminals.events', param('terminal_id'), 'Terminal replay (no re-execution)', 'execution'),
  P('POST', '/v1/terminals/:terminal_id/input', 'terminal.input', 'terminals.input', param('terminal_id'), 'Send input (controller lease)', 'execution', { idem: false }),
  P('POST', '/v1/terminals/:terminal_id/control', 'terminal.open', 'terminals.control', param('terminal_id'), 'Take/release control', 'execution', { idem: false }),
  P('POST', '/v1/terminals/:terminal_id/close', 'terminal.open', 'terminals.close', param('terminal_id'), 'Close terminal', 'execution'),
  // ── memory
  P('GET', '/v1/memory/search', 'memory.read', 'memory.search', query(), 'Search memory (ACL before ranking)', 'memory'),
  P('POST', '/v1/memory', 'memory.propose', 'memory.propose', body(), 'Propose memory (PROPOSED)', 'memory'),
  P('GET', '/v1/memory/:memory_id', 'memory.read', 'memory.get', param('memory_id'), 'Memory detail', 'memory'),
  P('POST', '/v1/memory/:memory_id/verify', 'memory.verify', 'memory.verify', param('memory_id'), 'Verify with evidence', 'memory'),
  P('POST', '/v1/memory/:memory_id/links', 'memory.propose', 'memory.link', param('memory_id'), 'Add relation', 'memory'),
  P('DELETE', '/v1/memory/:memory_id', 'memory.delete', 'memory.delete', param('memory_id'), 'Delete (tombstone; R4)', 'memory'),
  P('GET', '/v1/projects/:project_id/memory/graph', 'memory.read', 'memory.graph', param('project_id'), 'Knowledge graph', 'memory'),
  // ── backups / time machine / schedules
  P('POST', '/v1/backups', 'backup.create', 'backups.create', body(), 'Create verified encrypted backup', 'storage'),
  P('GET', '/v1/projects/:project_id/backups', 'project.read', 'backups.list', param('project_id'), 'List snapshots', 'storage'),
  P('GET', '/v1/backups/:snapshot_id', 'project.read', 'backups.get', param('snapshot_id'), 'Snapshot manifest', 'storage'),
  P('POST', '/v1/backups/:snapshot_id/verify', 'backup.create', 'backups.verify', param('snapshot_id'), 'Re-verify both copies', 'storage'),
  P('POST', '/v1/restores', (a) => ((a.body as { mode?: string })?.mode === 'VIEW' ? 'project.read' : 'backup.restore'), 'restores.create', (a) => projectOf(String((a.body as { snapshot_id?: string })?.snapshot_id ?? '')), 'Time Machine VIEW/CLONE/RESTORE', 'storage'),
  P('GET', '/v1/projects/:project_id/restores', 'project.read', 'restores.list', param('project_id'), 'Restore history', 'storage'),
  P('POST', '/v1/schedules', 'task.create', 'schedules.create', body(), 'Create schedule (IANA tz)', 'schedule'),
  P('GET', '/v1/projects/:project_id/schedules', 'task.read', 'schedules.list', param('project_id'), 'List schedules', 'schedule'),
  P('PATCH', '/v1/schedules/:schedule_id', 'task.create', 'schedules.update', param('schedule_id'), 'Pause/resume/delete', 'schedule'),
  P('POST', '/v1/schedules/:schedule_id/run', 'task.create', 'schedules.run', param('schedule_id'), 'Run a due instant (idempotent)', 'schedule', { idem: false }),
];

/** Strip project_id from bodies before handing them to coordinator ops (it is routing data, not payload). */
export function opBody(route: Route, b: unknown): unknown {
  if (route.op && b && typeof b === 'object' && !Array.isArray(b) && 'project_id' in (b as object)) {
    const c = { ...(b as Record<string, unknown>) };
    delete c.project_id;
    if (route.path === '/v1/builds') return { kind: 'build', ...c };
    if (route.path === '/v1/tests') return { kind: 'test', ...c };
    return c;
  }
  return b;
}

export function matchRoute(method: string, path: string): { route: Route; params: Record<string, string> } | null {
  for (const r of ROUTES) {
    if (r.method !== method) continue;
    const rp = r.path.split('/');
    const pp = path.split('/');
    if (rp.length !== pp.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < rp.length; i++) {
      if (rp[i].startsWith(':')) {
        try { params[rp[i].slice(1)] = decodeURIComponent(pp[i]); } catch { ok = false; break; }
        if (!params[rp[i].slice(1)] || params[rp[i].slice(1)].length > 128) { ok = false; break; }
      } else if (rp[i] !== pp[i]) { ok = false; break; }
    }
    if (ok) return { route: r, params };
  }
  return null;
}
