/** Task lifecycle (spec §8.2). Forbidden transitions return 409 INVALID_TRANSITION. */
export const TASK_STATES = [
  'CREATED', 'ANALYZING', 'PLANNING', 'WAITING_DEPENDENCY', 'READY', 'ASSIGNED', 'CLAIMED', 'RUNNING',
  'CHECKPOINTING', 'PAUSED', 'RATE_LIMITED', 'BLOCKED', 'REVIEW_REQUESTED', 'REVIEWING', 'TESTING',
  'FIX_REQUIRED', 'RETRYING', 'HANDOFF', 'VERIFIED', 'COMPLETED', 'FAILED', 'CANCELED', 'ARCHIVED',
] as const;
export type TaskState = (typeof TASK_STATES)[number];

export const TASK_TRANSITIONS: Readonly<Record<TaskState, readonly TaskState[]>> = {
  CREATED: ['ANALYZING', 'PLANNING', 'WAITING_DEPENDENCY', 'READY', 'CANCELED'],
  ANALYZING: ['PLANNING', 'READY', 'WAITING_DEPENDENCY', 'BLOCKED', 'CANCELED'],
  PLANNING: ['READY', 'WAITING_DEPENDENCY', 'BLOCKED', 'CANCELED'],
  WAITING_DEPENDENCY: ['READY', 'BLOCKED', 'CANCELED'],
  READY: ['ASSIGNED', 'CLAIMED', 'WAITING_DEPENDENCY', 'PAUSED', 'CANCELED'],
  ASSIGNED: ['CLAIMED', 'READY', 'WAITING_DEPENDENCY', 'PAUSED', 'CANCELED', 'HANDOFF'],
  CLAIMED: ['RUNNING', 'READY', 'ASSIGNED', 'PAUSED', 'CANCELED', 'FAILED', 'RATE_LIMITED', 'CHECKPOINTING', 'REVIEW_REQUESTED', 'HANDOFF'],
  RUNNING: ['CHECKPOINTING', 'REVIEW_REQUESTED', 'PAUSED', 'RATE_LIMITED', 'BLOCKED', 'FAILED', 'RETRYING', 'HANDOFF', 'CANCELED', 'TESTING', 'READY', 'ASSIGNED'],
  CHECKPOINTING: ['RUNNING', 'HANDOFF', 'PAUSED', 'FAILED', 'REVIEW_REQUESTED'],
  PAUSED: ['READY', 'ASSIGNED', 'RUNNING', 'CANCELED'],
  RATE_LIMITED: ['READY', 'ASSIGNED', 'RUNNING', 'CANCELED'],
  BLOCKED: ['READY', 'PLANNING', 'CANCELED', 'FAILED'],
  REVIEW_REQUESTED: ['REVIEWING', 'CANCELED', 'FIX_REQUIRED', 'VERIFIED'],
  REVIEWING: ['VERIFIED', 'FIX_REQUIRED', 'TESTING', 'CANCELED'],
  TESTING: ['VERIFIED', 'FIX_REQUIRED', 'REVIEWING', 'FAILED'],
  FIX_REQUIRED: ['READY', 'ASSIGNED', 'CLAIMED', 'RETRYING', 'BLOCKED', 'CANCELED'],
  RETRYING: ['READY', 'ASSIGNED', 'CLAIMED', 'BLOCKED', 'FAILED'],
  HANDOFF: ['ASSIGNED', 'READY', 'CANCELED'],
  VERIFIED: ['COMPLETED', 'FIX_REQUIRED'],
  COMPLETED: ['ARCHIVED'],
  FAILED: ['RETRYING', 'READY', 'ARCHIVED', 'BLOCKED'],
  CANCELED: ['ARCHIVED'],
  ARCHIVED: [],
};

export function canTransition(from: TaskState, to: TaskState): boolean {
  return TASK_TRANSITIONS[from]?.includes(to) ?? false;
}

export const TERMINAL_TASK_STATES: ReadonlySet<TaskState> = new Set(['COMPLETED', 'CANCELED', 'ARCHIVED', 'FAILED']);
export const ACTIVE_LEASE_STATES: ReadonlySet<TaskState> = new Set(['CLAIMED', 'RUNNING', 'CHECKPOINTING', 'TESTING']);
export const DEPENDENCY_SATISFIED: ReadonlySet<TaskState> = new Set(['VERIFIED', 'COMPLETED', 'ARCHIVED']);

export const TASK_PRIORITIES = ['P0', 'P1', 'P2', 'P3'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

/**
 * Detects whether adding edge task -> prerequisite creates a cycle.
 * `edges` maps task_id -> prerequisite ids.
 */
export function wouldCreateCycle(edges: Map<string, string[]>, taskId: string, prerequisiteId: string): boolean {
  if (taskId === prerequisiteId) return true;
  // A cycle exists if taskId is reachable from prerequisiteId following prerequisite edges.
  const stack = [prerequisiteId];
  const seen = new Set<string>();
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === taskId) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const next of edges.get(cur) ?? []) stack.push(next);
  }
  return false;
}

/** Candidate scoring (spec §8.2). Unknown factors are excluded and the remaining weights renormalised. */
export interface CandidateFactors {
  capability: number | null; // 0..1
  history: number | null;
  executability: number | null;
  context: number | null;
  usage: number | null; // 1 = lots of remaining quota
  load: number | null; // 1 = idle
}
export const SCORE_WEIGHTS: Readonly<Record<keyof CandidateFactors, number>> = {
  capability: 0.3, history: 0.25, executability: 0.2, context: 0.1, usage: 0.1, load: 0.05,
};
export function scoreCandidate(f: CandidateFactors): { score: number; known_weight: number; unknown: string[] } {
  let total = 0;
  let weight = 0;
  const unknown: string[] = [];
  for (const k of Object.keys(SCORE_WEIGHTS) as (keyof CandidateFactors)[]) {
    const v = f[k];
    if (v === null || Number.isNaN(v)) { unknown.push(k); continue; }
    total += SCORE_WEIGHTS[k] * Math.max(0, Math.min(1, v));
    weight += SCORE_WEIGHTS[k];
  }
  // Conservative: unknown weights count as 0.5 * weight penalty factor (not as 0, not as full).
  const normalised = weight === 0 ? 0 : total / weight;
  const conservative = normalised * (weight + (1 - weight) * 0.5);
  return { score: Math.round(conservative * 1000) / 1000, known_weight: Math.round(weight * 100) / 100, unknown };
}

export const MEETING_TYPES = [
  'kickoff', 'planning', 'architecture', 'development', 'design', 'debugging', 'security', 'review',
  'emergency', 'standup', 'handoff', 'release', 'retrospective',
] as const;
export type MeetingType = (typeof MEETING_TYPES)[number];

export const MEETING_STATES = ['DRAFT', 'SCHEDULED', 'OPEN', 'IN_PROGRESS', 'DECISION_PENDING', 'CLOSED', 'CANCELED', 'EXPIRED'] as const;
export type MeetingState = (typeof MEETING_STATES)[number];
export const MEETING_TRANSITIONS: Readonly<Record<MeetingState, readonly MeetingState[]>> = {
  DRAFT: ['SCHEDULED', 'OPEN', 'CANCELED'],
  SCHEDULED: ['OPEN', 'CANCELED', 'EXPIRED'],
  OPEN: ['IN_PROGRESS', 'CANCELED', 'EXPIRED', 'CLOSED'],
  IN_PROGRESS: ['DECISION_PENDING', 'CLOSED', 'CANCELED', 'EXPIRED'],
  DECISION_PENDING: ['IN_PROGRESS', 'CLOSED', 'CANCELED', 'EXPIRED'],
  CLOSED: [],
  CANCELED: [],
  EXPIRED: [],
};

export const AGENT_STATES = ['PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'ACTIVE', 'SUSPENDED', 'REVOKED'] as const;
export type AgentState = (typeof AGENT_STATES)[number];
export const IDENTITY_LEVELS = ['SELF_REPORTED', 'CONNECTION_VERIFIED', 'PROVIDER_VERIFIED'] as const;
export type IdentityLevel = (typeof IDENTITY_LEVELS)[number];
export const CONNECTION_METHODS = ['WEB', 'CLI', 'MCP', 'API'] as const;
export type ConnectionMethod = (typeof CONNECTION_METHODS)[number];

export const ACTIVATION_STATES = ['AVAILABLE', 'WAITING_CLIENT', 'RATE_LIMITED', 'AUTH_REQUIRED', 'UNSUPPORTED', 'OFFLINE'] as const;
export type ActivationState = (typeof ACTIVATION_STATES)[number];

export const JOB_STATES = ['QUEUED', 'WAITING_WORKER', 'CLAIMED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCEL_REQUESTED', 'STOP_CONFIRMED', 'STOP_UNCONFIRMED', 'CANCEL_UNSUPPORTED', 'TIMED_OUT', 'BLOCKED_TOOLCHAIN', 'BLOCKED'] as const;
export type JobState = (typeof JOB_STATES)[number];

export const TERMINAL_STATES = ['STARTING', 'CONNECTED', 'READ_ONLY', 'DISCONNECTED', 'EXITED', 'STOP_PENDING', 'STOP_UNCONFIRMED'] as const;
export type TerminalState = (typeof TERMINAL_STATES)[number];

export const MEMORY_STATES = ['PROPOSED', 'UNVERIFIED', 'VERIFIED', 'CONFLICTED', 'SUPERSEDED', 'ARCHIVED', 'REVOKED'] as const;
export type MemoryState = (typeof MEMORY_STATES)[number];
export const MEMORY_TYPES = ['objective', 'design', 'code_structure', 'error_fix', 'verification', 'preference', 'decision', 'task', 'test', 'role', 'release', 'recovery', 'security_policy'] as const;
export const MEMORY_RELATIONS = ['requires', 'fixes', 'implements', 'contradicts', 'supersedes', 'verified_by', 'derived_from'] as const;

export const DATA_CLASSES = ['SOURCE', 'DOCUMENT', 'MEMORY', 'MESSAGE', 'MEETING', 'DECISION', 'TASK', 'CHECKPOINT', 'BUILD', 'TEST', 'ARTIFACT', 'ASSET', 'DATASET', 'LOG', 'CACHE', 'BACKUP', 'SECRET', 'SECURITY'] as const;
export type DataClass = (typeof DATA_CLASSES)[number];
