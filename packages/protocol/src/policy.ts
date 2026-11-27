/**
 * Common RBAC + ABAC policy engine (spec §4). Pure and deterministic so the
 * same decision is computed by the Worker, tests and (read-only) UI hints.
 * UI hints are never authoritative: the server always re-evaluates.
 */
import type { ErrorCode } from './errors';

export const ROLES = ['owner', 'director', 'planner', 'developer', 'reviewer', 'tester', 'designer', 'operator', 'observer', 'worker'] as const;
export type Role = (typeof ROLES)[number];
export const AGENT_ASSIGNABLE_ROLES: readonly Role[] = ROLES.filter((r) => r !== 'owner' && r !== 'worker');

export const ACTIONS = [
  'project.read', 'project.create', 'project.update', 'project.manage_members', 'project.delete',
  'chat.read', 'chat.write', 'chat.manage', 'chat.moderate',
  'meeting.read', 'meeting.create', 'meeting.join', 'meeting.decide', 'meeting.vote', 'meeting.close',
  'task.read', 'task.create', 'task.assign', 'task.claim', 'task.update', 'task.review', 'task.cancel', 'task.complete',
  'workspace.read', 'workspace.write', 'workspace.create',
  'doc.read', 'doc.write',
  'artifact.read', 'artifact.write',
  'git.read', 'git.branch', 'git.pr', 'git.merge', 'git.bind',
  'execution.request', 'execution.cancel', 'execution.untrusted',
  'terminal.open', 'terminal.input',
  'build.request', 'test.request',
  'memory.read', 'memory.propose', 'memory.verify', 'memory.delete',
  'backup.create', 'backup.restore',
  'telemetry.read', 'audit.read',
  'approval.request', 'approval.decide',
  'deploy.staging', 'deploy.production',
  'worker.run',
  'self.read', 'self.heartbeat', 'self.session',
  'admin.stop', 'admin.resume', 'admin.permissions', 'admin.invitations', 'admin.registrations', 'admin.security', 'admin.billing', 'admin.workers',
] as const;
export type Action = (typeof ACTIONS)[number];

export type Risk = 'R0' | 'R1' | 'R2' | 'R3' | 'R4' | 'R5' | 'DENY';

const R0 = new Set<string>(['self.read', 'project.read', 'chat.read', 'meeting.read', 'task.read', 'workspace.read', 'doc.read', 'artifact.read', 'git.read', 'memory.read', 'telemetry.read', 'audit.read']);
const R1 = new Set<string>(['self.heartbeat', 'self.session', 'chat.write', 'chat.manage', 'chat.moderate', 'meeting.create', 'meeting.join', 'meeting.decide', 'meeting.vote', 'meeting.close', 'task.create', 'task.assign', 'task.claim', 'task.update', 'task.review', 'task.cancel', 'task.complete', 'workspace.write', 'workspace.create', 'doc.write', 'artifact.write', 'git.branch', 'git.pr', 'memory.propose', 'memory.verify', 'approval.request', 'project.create', 'project.update', 'terminal.open', 'terminal.input', 'worker.run', 'backup.create']);
const R2 = new Set<string>(['execution.request', 'execution.cancel', 'build.request', 'test.request', 'deploy.staging']);
const R3 = new Set<string>(['git.merge']);
const R4 = new Set<string>(['backup.restore', 'execution.untrusted', 'memory.delete', 'deploy.production', 'project.delete']);
// R5: owner direct control only.
const R5 = new Set<string>(['project.manage_members', 'git.bind', 'approval.decide', 'admin.stop', 'admin.resume', 'admin.permissions', 'admin.invitations', 'admin.registrations', 'admin.security', 'admin.billing', 'admin.workers']);

/** Hard-denied action families: never allowed, even with approval or owner override. */
export const HARD_DENY_PATTERNS = ['credential.read_other', 'secret.exfiltrate', 'isolation.bypass', 'audit.modify', 'audit.delete', 'password.capture'] as const;

export function riskOf(action: string): Risk {
  if ((HARD_DENY_PATTERNS as readonly string[]).includes(action)) return 'DENY';
  if (R0.has(action)) return 'R0';
  if (R1.has(action)) return 'R1';
  if (R2.has(action)) return 'R2';
  if (R3.has(action)) return 'R3';
  if (R4.has(action)) return 'R4';
  if (R5.has(action)) return 'R5';
  return 'DENY';
}

const READS: Action[] = ['project.read', 'chat.read', 'meeting.read', 'task.read', 'workspace.read', 'doc.read', 'artifact.read', 'git.read', 'memory.read', 'telemetry.read'];

export const ROLE_ACTIONS: Readonly<Record<Role, readonly Action[]>> = {
  owner: ACTIONS,
  director: [...READS, 'project.update', 'chat.write', 'chat.manage', 'chat.moderate', 'meeting.create', 'meeting.join', 'meeting.decide', 'meeting.vote', 'meeting.close', 'task.create', 'task.assign', 'task.claim', 'task.update', 'task.review', 'task.cancel', 'task.complete', 'workspace.write', 'workspace.create', 'doc.write', 'artifact.write', 'git.branch', 'git.pr', 'git.merge', 'execution.request', 'execution.cancel', 'build.request', 'test.request', 'memory.propose', 'memory.verify', 'approval.request', 'terminal.open', 'backup.create', 'deploy.staging'],
  planner: [...READS, 'chat.write', 'meeting.create', 'meeting.join', 'meeting.decide', 'meeting.vote', 'meeting.close', 'task.create', 'task.assign', 'task.update', 'memory.propose', 'doc.write', 'approval.request'],
  developer: [...READS, 'chat.write', 'meeting.create', 'meeting.join', 'meeting.vote', 'meeting.decide', 'task.create', 'task.claim', 'task.update', 'task.complete', 'workspace.write', 'workspace.create', 'doc.write', 'artifact.write', 'git.branch', 'git.pr', 'git.merge', 'execution.request', 'execution.cancel', 'build.request', 'test.request', 'terminal.open', 'terminal.input', 'memory.propose', 'approval.request'],
  reviewer: [...READS, 'chat.write', 'meeting.join', 'meeting.vote', 'meeting.decide', 'task.review', 'task.update', 'test.request', 'memory.propose', 'memory.verify', 'approval.request'],
  tester: [...READS, 'chat.write', 'meeting.join', 'meeting.vote', 'task.claim', 'task.update', 'task.review', 'artifact.write', 'test.request', 'build.request', 'execution.request', 'execution.cancel', 'memory.propose', 'approval.request'],
  designer: [...READS, 'chat.write', 'meeting.join', 'meeting.vote', 'meeting.decide', 'task.claim', 'task.update', 'workspace.write', 'workspace.create', 'doc.write', 'artifact.write', 'git.branch', 'git.pr', 'memory.propose', 'approval.request'],
  operator: [...READS, 'chat.write', 'meeting.join', 'execution.request', 'execution.cancel', 'build.request', 'test.request', 'terminal.open', 'terminal.input', 'backup.create', 'approval.request', 'deploy.staging'],
  observer: READS,
  worker: ['worker.run'],
};

/** Scope patterns: exact action, "family.*" or "*" (agents never receive owner-only actions even with "*"). */
export function scopeMatches(pattern: string, action: string): boolean {
  if (pattern === '*') return true;
  if (pattern.endsWith('.*')) return action.startsWith(pattern.slice(0, -1));
  return pattern === action;
}
export function scopesAllow(scopes: readonly string[], action: string): boolean {
  return scopes.some((s) => scopeMatches(s, action));
}
/** Narrow requested scopes to a ceiling (invitation limit). Returns granted + dropped. */
export function capScopes(requested: readonly string[], ceiling: readonly string[]): { granted: string[]; dropped: string[] } {
  const granted: string[] = [];
  const dropped: string[] = [];
  for (const r of requested) {
    if (r === '*' ? ceiling.includes('*') : ceiling.some((c) => c === '*' || c === r || (c.endsWith('.*') && (r.startsWith(c.slice(0, -1)))))) {
      granted.push(r);
    } else dropped.push(r);
  }
  return { granted, dropped };
}
export function isValidScope(s: string): boolean {
  if (s === '*') return true;
  if (/^[a-z_]+\.\*$/.test(s)) return true;
  return (ACTIONS as readonly string[]).includes(s);
}

export interface PrincipalCtx {
  kind: 'owner' | 'agent' | 'device';
  id: string;
  status: string; // ACTIVE etc.
  scopes: readonly string[];
  policy_version: number;
}
export interface StopCtx { global: boolean; project: boolean; agent: boolean; task?: boolean }
export interface MembershipCtx { role: Role; status: string; overrides?: { action: string; effect: 'allow' | 'deny'; expires_at?: string | null }[] }

export interface PolicyInput {
  principal: PrincipalCtx;
  action: Action | string;
  stop: StopCtx;
  membership: MembershipCtx | null; // null for global (non-project) actions
  projectScoped: boolean;
  /** true if the caller presents a valid, matching, unused approval for this exact request */
  approvalValid?: boolean;
  now?: number;
}

export interface PolicyDecision {
  allow: boolean;
  code: ErrorCode | 'OK';
  risk: Risk;
  needsApproval: boolean;
  reason: string;
}

const MUTATING_ALLOWED_DURING_STOP = new Set<string>(['self.heartbeat', 'self.session', 'admin.resume', 'admin.stop', 'approval.decide', 'execution.cancel', 'task.cancel']);

export function evaluate(input: PolicyInput): PolicyDecision {
  const { principal, action, stop, membership } = input;
  const risk = riskOf(action);
  const deny = (code: ErrorCode, reason: string, needsApproval = false): PolicyDecision => ({ allow: false, code, risk, needsApproval, reason });

  // 1. authentication / principal state
  if (principal.status !== 'ACTIVE') return deny(principal.status === 'PENDING_APPROVAL' ? 'PENDING_APPROVAL' : 'FORBIDDEN', `principal is ${principal.status}`);
  // hard deny precedes everything (approval cannot bypass)
  if (risk === 'DENY') return deny('HARD_DENY', 'action is permanently denied');
  // 2. global / project / agent stop (reads remain allowed)
  if (risk !== 'R0' && !MUTATING_ALLOWED_DURING_STOP.has(action)) {
    if (stop.global) return deny('STOPPED', 'global emergency stop is active');
    if (input.projectScoped && stop.project) return deny('STOPPED', 'project is stopped');
    if (stop.agent) return deny('STOPPED', 'this principal is stopped');
    if (stop.task) return deny('STOPPED', 'task is stopped');
  }
  // self-service actions (own profile, heartbeat, own sessions) for any active principal
  if (action.startsWith('self.') && principal.kind !== 'device') return { allow: true, code: 'OK', risk, needsApproval: false, reason: 'self' };
  // owner: direct control (R5 actions are owner-only).
  if (principal.kind === 'owner') return { allow: true, code: 'OK', risk, needsApproval: false, reason: 'owner' };
  if (risk === 'R5') return deny('FORBIDDEN', 'owner-only action');
  // device principals can only run worker actions
  if (principal.kind === 'device') {
    return action === 'worker.run' ? { allow: true, code: 'OK', risk, needsApproval: false, reason: 'device' } : deny('FORBIDDEN', 'devices may only run assigned jobs');
  }
  // 3/4. project membership
  if (input.projectScoped) {
    if (!membership || membership.status !== 'ACTIVE') return deny('NOT_MEMBER', 'not a project member');
  }
  // 5. explicit deny overrides > allow
  const now = input.now ?? Date.now();
  const liveOverrides = (membership?.overrides ?? []).filter((o) => !o.expires_at || Date.parse(o.expires_at) > now);
  if (liveOverrides.some((o) => o.effect === 'deny' && scopeMatches(o.action, action))) return deny('FORBIDDEN', 'explicitly denied');
  const roleAllows = membership ? (ROLE_ACTIONS[membership.role] as readonly string[]).includes(action) : false;
  const overrideAllows = liveOverrides.some((o) => o.effect === 'allow' && scopeMatches(o.action, action));
  // global (non-project) agent actions: only via scopes
  const baseAllowed = input.projectScoped ? roleAllows || overrideAllows : true;
  if (!baseAllowed) return deny('FORBIDDEN', 'role does not permit this action');
  // 6. credential scope ceiling
  if (!scopesAllow(principal.scopes, action)) return deny('SCOPE_DENIED', 'credential scope does not include this action');
  // 7. risk / approval
  if (risk === 'R3' || risk === 'R4') {
    if (!input.approvalValid) return deny('APPROVAL_REQUIRED', `${risk} action requires owner approval`, true);
  }
  return { allow: true, code: 'OK', risk, needsApproval: false, reason: 'allowed' };
}
