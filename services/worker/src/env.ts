import type { CoreDO } from './core/CoreDO';
import type { ProjectDO } from './project/ProjectDO';

export interface Env {
  CORE: DurableObjectNamespace<CoreDO>;
  PROJECT: DurableObjectNamespace<ProjectDO>;
  DB: D1Database;
  CACHE?: KVNamespace;
  ASSETS?: Fetcher;
  ENVIRONMENT: 'development' | 'test' | 'staging' | 'production';
  PUBLIC_ORIGIN: string;
  ALLOWED_ORIGINS: string;
  FEATURE_R2?: string;
  FEATURE_QUEUES?: string;
  ENABLE_TEST_HOOKS?: string;
  // secrets (wrangler secret put ...)
  TOKEN_PEPPER?: string;
  BOOTSTRAP_TOKEN?: string;
  BACKUP_ENCRYPTION_KEY?: string;
  GITHUB_WEBHOOK_SECRET?: string;
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
}

/** Authenticated, policy-checked context passed from the Worker to a project coordinator. */
export interface AuthCtx {
  request_id: string;
  principal: { kind: 'owner' | 'agent' | 'device'; id: string; display_name: string; accent?: string | null };
  session_id: string | null;
  connection: 'WEB' | 'CLI' | 'MCP' | 'API' | 'DEVICE';
  project_id: string | null;
  role: string | null;
  scopes: string[];
  policy_version: number;
  action: string;
  risk: string;
  approval_id: string | null;
  stop: { global: boolean; project: boolean; agent: boolean };
  /** capabilities verified for this principal (agents) or worker device */
  capabilities: string[];
  now: number;
}

export function testHooksEnabled(env: Env): boolean {
  return env.ENABLE_TEST_HOOKS === '1' && (env.ENVIRONMENT === 'development' || env.ENVIRONMENT === 'test');
}
