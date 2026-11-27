import { ApiError, ROLE_ACTIONS, scopesAllow, type Role } from '@aiw/protocol';
import type { AuthCtx, Env } from '../env';
import type { Sql } from '../lib/sql';
import type { EventRow, RealtimeHub } from '../lib/realtime';
import type { CoreDO } from '../core/CoreDO';

export interface MemberRow { principal_id: string; kind: string; display_name: string; role: string; status: string; accent: string | null; rate_limited_until: number | null; stopped: number }

export interface EmitOpts { correlation_id?: string | null; cause_event_id?: string | null; depth?: number; visibility?: 'owner'; principals?: string[] }

export interface P {
  sql: Sql;
  env: Env;
  state: DurableObjectState;
  hub: RealtimeHub;
  projectId: string;
  emit(type: string, actor: { kind: string; id: string; display_name?: string }, payload: Record<string, unknown>, opts?: EmitOpts): EventRow;
  core(): DurableObjectStub<CoreDO>;
  member(id: string): MemberRow | null;
  count(name: string, by?: number): void;
  sample(name: string, v: number): void;
  scheduleAlarm(inMs: number): Promise<void>;
  stopped(): boolean;
  /** side effects that must persist even when the handler throws (run after rollback) */
  onRollback(fn: () => void): void;
}

export interface Args {
  params: Record<string, string>;
  query: Record<string, string>;
  body: unknown;
  headers: Record<string, string>;
  raw?: ArrayBuffer | null;
}

export type Handler = (p: P, ctx: AuthCtx, a: Args) => unknown | Promise<unknown>;

/** Secondary in-coordinator permission check for actions beyond the route's primary action. */
export function can(ctx: AuthCtx, action: string): boolean {
  if (ctx.principal.kind === 'owner') return true;
  if (ctx.principal.kind === 'device') return action === 'worker.run';
  const role = (ctx.role ?? 'observer') as Role;
  return (ROLE_ACTIONS[role] as readonly string[] | undefined)?.includes(action) === true && scopesAllow(ctx.scopes, action);
}
export function require(ctx: AuthCtx, action: string): void {
  if (!can(ctx, action)) throw new ApiError('FORBIDDEN', `missing permission ${action}`);
}
export function actorOf(ctx: AuthCtx): { kind: 'owner' | 'agent' | 'device'; id: string; display_name: string } {
  return { kind: ctx.principal.kind, id: ctx.principal.id, display_name: ctx.principal.display_name };
}
export const SYSTEM = { kind: 'system', id: 'system', display_name: 'SYSTEM' } as const;
