/**
 * Stable error codes shared by Worker, SDKs, CLI, MCP adapter and native apps.
 * Each code maps to exactly one HTTP status. Messages are safe for display
 * (no stack traces, secrets or private paths).
 */
export const ERROR_CODES = {
  BAD_REQUEST: 400,
  VALIDATION_FAILED: 400,
  INVALID_JSON: 400,
  PATH_REJECTED: 400,
  UNAUTHENTICATED: 401,
  TOKEN_EXPIRED: 401,
  TOKEN_REVOKED: 401,
  REFRESH_REUSED: 401,
  INVALID_AUDIENCE: 401,
  REAUTH_REQUIRED: 401,
  FORBIDDEN: 403,
  SCOPE_DENIED: 403,
  CSRF_REJECTED: 403,
  ORIGIN_REJECTED: 403,
  NOT_MEMBER: 403,
  PENDING_APPROVAL: 403,
  STOPPED: 403,
  HARD_DENY: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  VERSION_CONFLICT: 409,
  IDEMPOTENCY_CONFLICT: 409,
  INVALID_TRANSITION: 409,
  LEASE_EXPIRED: 409,
  LEASE_HELD: 409,
  FENCE_MISMATCH: 409,
  DEPENDENCY_CYCLE: 409,
  DEPENDENCY_PENDING: 409,
  ALREADY_EXISTS: 409,
  INVITE_EXHAUSTED: 409,
  APPROVAL_CONSUMED: 409,
  APPROVAL_MISMATCH: 409,
  PAYLOAD_TOO_LARGE: 413,
  POLICY_BLOCKED: 422,
  APPROVAL_REQUIRED: 422,
  EVIDENCE_REQUIRED: 422,
  ISOLATION_REQUIRED: 422,
  BUDGET_EXCEEDED: 422,
  COST_UNKNOWN: 422,
  INTEGRITY_FAILED: 422,
  QUOTA_EXCEEDED: 422,
  REVIEWER_CONFLICT: 422,
  UNSUPPORTED: 422,
  RATE_LIMITED: 429,
  WORKER_UNAVAILABLE: 503,
  STORAGE_UNAVAILABLE: 503,
  NOT_CONFIGURED: 503,
  INTERNAL: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

export interface ApiErrorBody {
  request_id: string;
  error: { code: ErrorCode; message: string; retryable: boolean; details: Record<string, unknown> };
}

export interface ApiOkBody<T> {
  request_id: string;
  data: T;
  meta: { server_time: string; next_cursor?: string | null; [k: string]: unknown };
}

const RETRYABLE: ReadonlySet<ErrorCode> = new Set(['RATE_LIMITED', 'WORKER_UNAVAILABLE', 'STORAGE_UNAVAILABLE', 'INTERNAL']);

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: Record<string, unknown>;
  readonly retryAfter?: number;
  constructor(code: ErrorCode, message: string, details: Record<string, unknown> = {}, retryAfter?: number) {
    super(message);
    this.code = code;
    this.status = ERROR_CODES[code];
    this.details = details;
    this.retryAfter = retryAfter;
  }
  get retryable(): boolean {
    return RETRYABLE.has(this.code);
  }
  toBody(requestId: string): ApiErrorBody {
    return { request_id: requestId, error: { code: this.code, message: this.message, retryable: this.retryable, details: this.details } };
  }
}

export function isApiError(e: unknown): e is ApiError {
  return e instanceof ApiError || (typeof e === 'object' && e !== null && (e as { name?: string }).name === 'ApiError');
}

/** Serialisable form used to pass errors across Durable Object RPC boundaries. */
export interface WireError { __aiw_error: true; code: ErrorCode; message: string; details: Record<string, unknown>; retryAfter?: number }
export function toWire(e: ApiError): WireError {
  return { __aiw_error: true, code: e.code, message: e.message, details: e.details, retryAfter: e.retryAfter };
}
export function fromWire(w: WireError): ApiError {
  return new ApiError(w.code, w.message, w.details, w.retryAfter);
}
export function isWireError(v: unknown): v is WireError {
  return typeof v === 'object' && v !== null && (v as WireError).__aiw_error === true;
}
