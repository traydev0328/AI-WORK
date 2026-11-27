import { describe, expect, it } from 'vitest';
import {
  ApiError, canTransition, capScopes, canonicalJson, dueRuns, evaluate, globMatch, maskSecrets, newId, newProjectScopedId,
  newSecret, nextDue, normalizeWorkspacePath, percentile, projectOf, ratio, riskOf, scoreCandidate, sha256Hex, TASK_STATES,
  TASK_TRANSITIONS, TELEMETRY_CATALOG, tzOffsetMinutes, v, wouldCreateCycle, formatMetric,
} from '../src/index';

const agent = (scopes: string[] = ['*']) => ({ kind: 'agent' as const, id: 'agt_x', status: 'ACTIVE', scopes, policy_version: 1 });
const noStop = { global: false, project: false, agent: false };

describe('ids', () => {
  it('project scoped ids route to their project', () => {
    const p = newId('project');
    const t = newProjectScopedId('task', p);
    expect(projectOf(t)).toBe(p);
    expect(projectOf(p)).toBe(p);
    expect(projectOf('agt_abc')).toBeNull();
  });
  it('secrets have 256 bits', () => {
    const s = newSecret('AIW_INV_');
    expect(s.startsWith('AIW_INV_')).toBe(true);
    expect(s.length).toBe(8 + 43);
  });
});

describe('task state machine', () => {
  it('every target state is a known state and COMPLETED only from VERIFIED', () => {
    for (const [from, tos] of Object.entries(TASK_TRANSITIONS)) {
      for (const to of tos) expect(TASK_STATES).toContain(to);
      if (tos.includes('COMPLETED')) expect(from).toBe('VERIFIED');
    }
    expect(canTransition('RUNNING', 'COMPLETED')).toBe(false);
    expect(canTransition('VERIFIED', 'COMPLETED')).toBe(true);
    expect(canTransition('ARCHIVED', 'READY')).toBe(false);
  });
  it('detects dependency cycles (TASK-001)', () => {
    const edges = new Map<string, string[]>([['a', ['b']], ['b', ['c']]]);
    expect(wouldCreateCycle(edges, 'c', 'a')).toBe(true);
    expect(wouldCreateCycle(edges, 'a', 'c')).toBe(false);
    expect(wouldCreateCycle(edges, 'a', 'a')).toBe(true);
  });
  it('candidate scoring treats unknown as unknown, not zero', () => {
    const full = scoreCandidate({ capability: 1, history: 1, executability: 1, context: 1, usage: 1, load: 1 });
    expect(full.score).toBe(1);
    const partial = scoreCandidate({ capability: 1, history: null, executability: 1, context: null, usage: null, load: null });
    expect(partial.unknown).toEqual(['history', 'context', 'usage', 'load']);
    expect(partial.score).toBeGreaterThan(0.5);
    expect(partial.score).toBeLessThan(1);
  });
});

describe('policy engine', () => {
  it('risk levels follow spec', () => {
    expect(riskOf('chat.read')).toBe('R0');
    expect(riskOf('chat.write')).toBe('R1');
    expect(riskOf('build.request')).toBe('R2');
    expect(riskOf('git.merge')).toBe('R3');
    expect(riskOf('deploy.production')).toBe('R4');
    expect(riskOf('admin.billing')).toBe('R5');
    expect(riskOf('audit.modify')).toBe('DENY');
    expect(riskOf('made.up')).toBe('DENY');
  });
  it('denies non-members and pending agents (IDENTITY-005)', () => {
    expect(evaluate({ principal: agent(), action: 'project.read', stop: noStop, membership: null, projectScoped: true }).code).toBe('NOT_MEMBER');
    expect(evaluate({ principal: { ...agent(), status: 'PENDING_APPROVAL' }, action: 'project.read', stop: noStop, membership: null, projectScoped: true }).code).toBe('PENDING_APPROVAL');
  });
  it('scope ceiling and role both apply (SECURITY-001)', () => {
    const m = { role: 'developer' as const, status: 'ACTIVE' };
    expect(evaluate({ principal: agent(['chat.read']), action: 'chat.write', stop: noStop, membership: m, projectScoped: true }).code).toBe('SCOPE_DENIED');
    expect(evaluate({ principal: agent(), action: 'task.review', stop: noStop, membership: m, projectScoped: true }).code).toBe('FORBIDDEN');
    expect(evaluate({ principal: agent(), action: 'chat.write', stop: noStop, membership: m, projectScoped: true }).allow).toBe(true);
  });
  it('agents can never perform owner-only actions', () => {
    const m = { role: 'director' as const, status: 'ACTIVE' };
    expect(evaluate({ principal: agent(), action: 'admin.stop', stop: noStop, membership: m, projectScoped: false }).allow).toBe(false);
    expect(evaluate({ principal: agent(), action: 'approval.decide', stop: noStop, membership: m, projectScoped: true }).allow).toBe(false);
  });
  it('R3/R4 require approval; hard deny cannot be approved', () => {
    const m = { role: 'developer' as const, status: 'ACTIVE' };
    const d = evaluate({ principal: agent(), action: 'git.merge', stop: noStop, membership: m, projectScoped: true });
    expect(d.code).toBe('APPROVAL_REQUIRED');
    expect(d.needsApproval).toBe(true);
    expect(evaluate({ principal: agent(), action: 'git.merge', stop: noStop, membership: m, projectScoped: true, approvalValid: true }).allow).toBe(true);
    expect(evaluate({ principal: agent(), action: 'audit.modify', stop: noStop, membership: m, projectScoped: true, approvalValid: true }).code).toBe('HARD_DENY');
  });
  it('stop blocks mutations but not reads (SECURITY-012)', () => {
    const m = { role: 'developer' as const, status: 'ACTIVE' };
    const stop = { global: true, project: false, agent: false };
    expect(evaluate({ principal: agent(), action: 'task.claim', stop, membership: m, projectScoped: true }).code).toBe('STOPPED');
    expect(evaluate({ principal: agent(), action: 'task.read', stop, membership: m, projectScoped: true }).allow).toBe(true);
    expect(evaluate({ principal: { ...agent(), kind: 'owner' }, action: 'task.claim', stop, membership: null, projectScoped: true }).code).toBe('STOPPED');
  });
  it('explicit deny override wins over role allow', () => {
    const m = { role: 'developer' as const, status: 'ACTIVE', overrides: [{ action: 'chat.*', effect: 'deny' as const }] };
    expect(evaluate({ principal: agent(), action: 'chat.write', stop: noStop, membership: m, projectScoped: true }).allow).toBe(false);
  });
  it('caps requested scopes to invitation ceiling (IDENTITY-008)', () => {
    const r = capScopes(['chat.read', 'chat.write', 'git.merge', '*'], ['chat.*', 'task.read']);
    expect(r.granted).toEqual(['chat.read', 'chat.write']);
    expect(r.dropped).toEqual(['git.merge', '*']);
  });
});

describe('validation', () => {
  const S = v.object({ name: v.string({ min: 1, max: 5 }), n: v.optional(v.int({ min: 0 })) });
  it('rejects unknown fields (actor spoofing)', () => {
    expect(() => S.parse({ name: 'a', actor_id: 'agt_evil' })).toThrow(ApiError);
  });
  it('validates bounds', () => {
    expect(() => S.parse({ name: '' })).toThrow(/at least/);
    expect(() => S.parse({ name: 'toolong' })).toThrow(/at most/);
    expect(S.parse({ name: 'ok', n: 3 })).toEqual({ name: 'ok', n: 3 });
  });
  it('canonical json is key-order independent', async () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('paths (IDE_GIT-002, PC-005)', () => {
  it.each(['../etc/passwd', '/etc/passwd', 'C:\\Windows', 'a/../../b', '\\\\server\\share', 'a/CON', 'a/file.txt:stream', 'a/b.', '~/.ssh/id_rsa', 'a\u0000b'])(
    'rejects %s', (p) => { expect(() => normalizeWorkspacePath(p)).toThrow(ApiError); },
  );
  it('normalises safe paths', () => {
    expect(normalizeWorkspacePath('./src//app\\main.ts')).toBe('src/app/main.ts');
  });
  it('glob matches allowed paths', () => {
    expect(globMatch('apps/web/src/auth/**', 'apps/web/src/auth/a/b.tsx')).toBe(true);
    expect(globMatch('apps/web/src/auth/**', 'apps/web/src/other.tsx')).toBe(false);
    expect(globMatch('*.md', 'README.md')).toBe(true);
  });
});

describe('masking (SECURITY-009)', () => {
  it('masks known secret formats', () => {
    const r = maskSecrets('token=AIW_AT_abcdefghijklmnopqrstuvwxyz123456 and ghp_' + 'a'.repeat(36) + ' password: hunter22');
    expect(r.text).not.toContain('AIW_AT_abc');
    expect(r.text).not.toContain('ghp_aaaa');
    expect(r.text).not.toContain('hunter22');
    expect(r.masked).toBeGreaterThanOrEqual(3);
  });
});

describe('schedule', () => {
  it('computes Asia/Seoul offset and daily next due', () => {
    expect(tzOffsetMinutes('Asia/Seoul', Date.UTC(2026, 10, 27))).toBe(540);
    const after = Date.UTC(2026, 10, 27, 0, 0); // 09:00 KST
    const n = nextDue({ kind: 'daily', time: '10:30' }, 'Asia/Seoul', after);
    expect(new Date(n).toISOString()).toBe('2026-11-27T01:30:00.000Z');
  });
  it('misfire policies are bounded (TASK-009 related)', () => {
    const spec = { kind: 'interval' as const, minutes: 10 };
    const start = Date.UTC(2026, 0, 1);
    const now = start + 95 * 60000;
    expect(dueRuns(spec, 'UTC', start, now, 'coalesce').runs.length).toBe(1);
    expect(dueRuns(spec, 'UTC', start, now, 'catch_up', 3).runs.length).toBe(3);
    expect(dueRuns(spec, 'UTC', start, now, 'skip').runs.length).toBe(0);
  });
});

describe('telemetry', () => {
  it('catalog has 150 metrics with unique ids', () => {
    expect(TELEMETRY_CATALOG.length).toBe(150);
    expect(new Set(TELEMETRY_CATALOG.map((m) => m.metric_id)).size).toBe(150);
  });
  it('unknown is never rendered as zero; 0 denominators are N/A', () => {
    expect(formatMetric({ value: null, unit: 'count', accuracy: 'UNKNOWN' })).toBe('— / 미확인');
    expect(ratio(1, 0)).toBeNull();
    expect(percentile([5, 1, 3, 2, 4], 95)).toBe(5);
  });
});
