/**
 * Telemetry: maps the 150-metric catalog (03_TELEMETRY_CATALOG.tsv) to real
 * observations. Values that cannot be observed are UNKNOWN (never 0) with the
 * reason. Ratios with a zero denominator are null (N/A).
 */
import { ApiError, projectOf, percentile, ratio, TELEMETRY_CATALOG, type Accuracy, type MetricValue } from '@aiw/protocol';
import type { AuthCtx, Env } from './env';
import { core, project } from './api';
import { fromWireResult } from './lib/http';
import type { Route } from './routes';

type PM = Record<string, unknown> & { tasks_by_state: Record<string, number>; jobs_by_state: Record<string, number>; tests: Record<string, number> };
type V = { value: number | null; accuracy: Accuracy; source: string; note?: string };
const O = (value: number, source: string, note?: string): V => ({ value, accuracy: 'OBSERVED', source, note });
const D = (value: number | null, source: string, note?: string): V => (value === null ? { value: null, accuracy: 'DERIVED', source, note: note ?? '분모 0 → N/A' } : { value, accuracy: 'DERIVED', source, note });
const U = (note: string, source = 'unavailable'): V => ({ value: null, accuracy: 'UNKNOWN', source, note });

function sum(pms: PM[], k: string): number { return pms.reduce((n, p) => n + Number(p[k] ?? 0), 0); }
function arr(pms: PM[], k: string): number[] { return pms.flatMap((p) => (p[k] as number[]) ?? []); }
function st(pms: PM[], ...states: string[]): number { return pms.reduce((n, p) => n + states.reduce((m, s) => m + (p.tasks_by_state[s] ?? 0), 0), 0); }
function jobs(pms: PM[], kinds: string[], states: string[]): number { return pms.reduce((n, p) => n + Object.entries(p.jobs_by_state).filter(([k]) => kinds.includes(k.split(':')[0]) && states.includes(k.split(':')[1])).reduce((m, [, x]) => m + x, 0), 0); }
function tests(pms: PM[], o: string): number { return pms.reduce((n, p) => n + (p.tests[o] ?? 0), 0); }

export function computeMetrics(c: Record<string, any>, pms: PM[], workerResources: { resources: Record<string, any> | null; resources_at: number | null; stale: boolean }[]): Record<string, V> {
  const hb = c.heartbeat_samples as number[];
  const projectStates = (c.projects as { status: string }[]);
  const fresh = workerResources.filter((w) => w.resources && !w.stale);
  const res = (k: string, unit: string): V => {
    if (!workerResources.length) return U('PC Bridge 미연결 — 실측값 없음', 'pc_bridge');
    if (!fresh.length) return U('작업자 telemetry가 stale(120초 초과)입니다', 'pc_bridge');
    const vals = fresh.map((w) => w.resources![k]).filter((x) => typeof x === 'number') as number[];
    if (!vals.length) return U(`작업자가 ${k} 값을 제공하지 않음(센서/플랫폼 미지원)`, 'pc_bridge');
    return O(unit === '%' ? vals.reduce((a, b) => a + b, 0) / vals.length : vals.reduce((a, b) => a + b, 0), 'pc_bridge');
  };
  const built = jobs(pms, ['build', 'ci'], ['SUCCEEDED']) + jobs(pms, ['build', 'ci'], ['FAILED', 'TIMED_OUT']);
  const testsRun = tests(pms, 'passed') + tests(pms, 'failed') + tests(pms, 'flaky');
  return {
    agent_connection_01: O(c.agents_total, 'core.agents'),
    agent_connection_02: O(c.agents_active, 'core.agents'),
    agent_connection_03: O(c.agents_pending, 'core.registrations'),
    agent_connection_04: O(c.agents_revoked, 'core.agents'),
    agent_connection_05: O(c.agents_online, 'core.heartbeat', '최근 120초 내 heartbeat'),
    agent_connection_06: O(c.agents_offline, 'core.heartbeat'),
    agent_connection_07: O(c.agents_unverified_connection, 'core.identity', '독립 연결 heartbeat 미확인'),
    agent_connection_08: O(c.sessions_active, 'core.sessions'),
    agent_connection_09: O(c.sessions_by_type.WEB, 'core.sessions'),
    agent_connection_10: O(c.sessions_by_type.CLI, 'core.sessions'),
    agent_connection_11: O(c.sessions_by_type.MCP, 'core.sessions'),
    agent_connection_12: O(c.sessions_by_type.API, 'core.sessions'),
    agent_connection_13: O(c.reconnects, 'core.counters', '오늘(UTC) 기준'),
    agent_connection_14: O(c.auth_failed, 'core.counters', '오늘(UTC) 기준'),
    agent_connection_15: hb.length ? D(percentile(hb, 95), 'core.samples', `샘플 ${hb.length}개(24h)`) : U('heartbeat 지연 샘플 없음(클라이언트가 client_time을 보내야 측정)', 'core.samples'),
    communication_01: O(sum(pms, 'msg_total_24h'), 'project.messages', '24h'),
    communication_02: O(sum(pms, 'msg_owner'), 'project.counters', '오늘'),
    communication_03: O(sum(pms, 'msg_agent'), 'project.counters', '오늘 · 인증된 실제 AI 세션 발언만'),
    communication_04: O(sum(pms, 'msg_system'), 'project.counters', '오늘'),
    communication_05: O(sum(pms, 'msg_failed'), 'project.messages', '서버 확정 실패 기준(클라이언트 로컬 실패는 각 클라이언트에 표시)'),
    communication_06: O(sum(pms, 'duplicate_blocked'), 'project.counters'),
    communication_07: O(sum(pms, 'deliveries_pending'), 'project.deliveries'),
    communication_08: O(sum(pms, 'rooms_active'), 'project.messages', '24h 내 메시지가 있는 방'),
    communication_09: O(sum(pms, 'meetings_active'), 'project.meetings'),
    communication_10: O(sum(pms, 'meetings_closed_24h'), 'project.meetings', '24h'),
    communication_11: O(sum(pms, 'speaking_agents_24h'), 'project.messages', '24h'),
    communication_12: O(sum(pms, 'meeting_messages_24h'), 'project.messages', '24h'),
    communication_13: O(sum(pms, 'decisions_24h'), 'project.meeting_decisions', '24h'),
    communication_14: O(sum(pms, 'agenda_open'), 'project.meeting_agendas'),
    communication_15: arr(pms, 'message_commit_ms').length ? D(percentile(arr(pms, 'message_commit_ms'), 95), 'project.samples', '조정자 내부 확정 시간(네트워크 제외)') : U('메시지 확정 샘플 없음', 'project.samples'),
    tasks_01: O(sum(pms, 'tasks_total'), 'project.tasks'),
    tasks_02: O(st(pms, 'READY'), 'project.tasks'),
    tasks_03: O(st(pms, 'ASSIGNED'), 'project.tasks'),
    tasks_04: O(st(pms, 'CLAIMED', 'RUNNING', 'CHECKPOINTING', 'TESTING'), 'project.tasks'),
    tasks_05: O(st(pms, 'WAITING_DEPENDENCY'), 'project.tasks'),
    tasks_06: O(st(pms, 'RATE_LIMITED'), 'project.tasks'),
    tasks_07: O(st(pms, 'BLOCKED'), 'project.tasks'),
    tasks_08: O(st(pms, 'REVIEW_REQUESTED', 'REVIEWING'), 'project.tasks'),
    tasks_09: O(st(pms, 'VERIFIED', 'COMPLETED'), 'project.tasks'),
    tasks_10: O(st(pms, 'FAILED'), 'project.tasks'),
    tasks_11: O(st(pms, 'CANCELED'), 'project.tasks'),
    tasks_12: O(sum(pms, 'handoffs'), 'project.counters', '오늘'),
    tasks_13: O(sum(pms, 'retries'), 'project.task_attempts', '24h'),
    tasks_14: O(sum(pms, 'lease_expired'), 'project.counters', '오늘'),
    tasks_15: arr(pms, 'task_completion_s').length ? D(arr(pms, 'task_completion_s').reduce((a, b) => a + b, 0) / arr(pms, 'task_completion_s').length, 'project.samples', '24h 완료 작업 평균') : U('완료된 작업 없음', 'project.samples'),
    project_git_01: O(projectStates.length, 'core.projects'),
    project_git_02: O(projectStates.filter((p) => p.status === 'ACTIVE').length, 'core.projects'),
    project_git_03: O(projectStates.filter((p) => p.status === 'PAUSED').length, 'core.projects'),
    project_git_04: O(projectStates.filter((p) => p.status === 'COMPLETED').length, 'core.projects'),
    project_git_05: U('GitHub API 사용량/저장소 목록은 GitHub App 설정 후 조회', 'github'),
    project_git_06: O(sum(pms, 'branches_active'), 'project.tasks', '작업에 배정된 ai/* 브랜치 이름 기준(원격 ref 확인은 GitHub 연결 후)'),
    project_git_07: O(sum(pms, 'commits_submitted'), 'project.tasks', '제출된 commit SHA 기준'),
    project_git_08: O(sum(pms, 'files_changed_24h'), 'project.file_versions', '클라우드 작업 공간 24h'),
    project_git_09: U('줄 단위 추가 수는 GitHub 연결 후 PR diff stat에서 관측', 'github'),
    project_git_10: U('줄 단위 삭제 수는 GitHub 연결 후 PR diff stat에서 관측', 'github'),
    project_git_11: U('GitHub App 미설정 — PR 상태 미관측', 'github'),
    project_git_12: U('GitHub App 미설정 — PR 상태 미관측', 'github'),
    project_git_13: U('GitHub App 미설정 — PR 상태 미관측', 'github'),
    project_git_14: U('GitHub App 미설정 — PR 상태 미관측', 'github'),
    project_git_15: D(ratio(sum(pms, 'criteria_verified'), sum(pms, 'criteria_total')), 'project.tasks', '검증된 필수 기준 / 전체 필수 기준'),
    build_test_01: O(jobs(pms, ['build', 'ci'], ['QUEUED', 'WAITING_WORKER']), 'project.jobs'),
    build_test_02: O(jobs(pms, ['build', 'ci'], ['CLAIMED', 'RUNNING']), 'project.jobs'),
    build_test_03: O(jobs(pms, ['build', 'ci'], ['SUCCEEDED']), 'project.jobs'),
    build_test_04: O(jobs(pms, ['build', 'ci'], ['FAILED', 'TIMED_OUT']), 'project.jobs'),
    build_test_05: O(jobs(pms, ['build', 'ci'], ['STOP_CONFIRMED', 'CANCEL_REQUESTED']), 'project.jobs'),
    build_test_06: D(ratio(jobs(pms, ['build', 'ci'], ['SUCCEEDED']), built), 'project.jobs'),
    build_test_07: arr(pms, 'build_duration_s').length ? D(percentile(arr(pms, 'build_duration_s'), 95), 'project.samples') : U('완료된 빌드 소요 샘플 없음', 'project.samples'),
    build_test_08: O(sum(pms, 'test_suites'), 'project.test_results'),
    build_test_09: O(testsRun, 'project.test_results'),
    build_test_10: O(tests(pms, 'passed'), 'project.test_results'),
    build_test_11: O(tests(pms, 'failed'), 'project.test_results'),
    build_test_12: O(tests(pms, 'skipped'), 'project.test_results'),
    build_test_13: O(tests(pms, 'flaky'), 'project.test_results'),
    build_test_14: D(ratio(tests(pms, 'passed'), testsRun), 'project.test_results'),
    build_test_15: arr(pms, 'test_duration_s').length ? D(percentile(arr(pms, 'test_duration_s'), 95), 'project.samples') : U('완료된 테스트 job 소요 샘플 없음', 'project.samples'),
    cloud_01: D(c.policy_allowed + c.policy_denied, 'core.counters', '자체 계수: 정책 평가된 위험 요청(R1+) 수 — Cloudflare 공식 요청 수와 다름'),
    cloud_02: U('Cloudflare 공식 분석 API 토큰 미설정', 'cloudflare'),
    cloud_03: U('Cloudflare 공식 분석 API 토큰 미설정', 'cloudflare'),
    cloud_04: U('D1 공식 사용량 미연결', 'cloudflare'),
    cloud_05: U('D1 공식 사용량 미연결', 'cloudflare'),
    cloud_06: U('D1 저장량은 Cloudflare 대시보드/API에서 확인', 'cloudflare'),
    cloud_07: O(pms.length + 1, 'self', '이 요청에서 조회한 조정자 수(core + projects)'),
    cloud_08: O(sum(pms, 'events_total') + Number(c.core_events ?? 0), 'coordinator.events', '보존 구간 내 이벤트 seq'),
    cloud_09: O(sum(pms, 'ws_connections') + Number(c.ws_connections ?? 0), 'coordinator.websockets'),
    cloud_10: O(sum(pms, 'events_unprojected'), 'project.outbox', 'Queues 비활성(FREE FIRST) — DO outbox 대기 수'),
    cloud_11: U('Cloudflare Queues 비활성화(FEATURE_QUEUES=off)', 'cloudflare'),
    cloud_12: O(sum(pms, 'events_dead_letter'), 'project.outbox', 'outbox 투영 dead-letter'),
    cloud_13: U('Cron 실행 횟수는 Cloudflare 관측 필요', 'cloudflare'),
    cloud_14: U('R2 비활성화(FEATURE_R2=off) — 과금 차단 확인 전 사용 안 함', 'cloudflare'),
    cloud_15: U('KV 캐시 적중률 계수 미구현(권한 원본 아님)', 'cloudflare'),
    github_usage_01: O(jobs(pms, ['ci'], ['QUEUED', 'WAITING_WORKER', 'CLAIMED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'STOP_CONFIRMED', 'BLOCKED']), 'project.jobs'),
    github_usage_02: O(sum(pms, 'ci_queue'), 'project.jobs'),
    github_usage_03: O(jobs(pms, ['ci'], ['RUNNING']), 'project.jobs'),
    github_usage_04: O(jobs(pms, ['ci'], ['SUCCEEDED']), 'project.jobs'),
    github_usage_05: O(jobs(pms, ['ci'], ['FAILED', 'TIMED_OUT']), 'project.jobs'),
    github_usage_06: O(jobs(pms, ['ci'], ['STOP_CONFIRMED']), 'project.jobs'),
    github_usage_07: U('GitHub 공식 billing usage API 미연결', 'github'),
    github_usage_08: U('GitHub 공식 billing usage API 미연결', 'github'),
    github_usage_09: U('GitHub 공식 billing usage API 미연결', 'github'),
    github_usage_10: U('포함 사용량 잔여는 GitHub 공식 값 확인 전 미확인', 'github'),
    github_usage_11: U('GitHub artifact 저장량 미연결', 'github'),
    github_usage_12: U('GitHub cache 저장량 미연결', 'github'),
    github_usage_13: O(c.github_webhooks, 'core.counters', '오늘'),
    github_usage_14: O(c.github_signature_failures, 'core.counters', '오늘'),
    github_usage_15: U('공식 청구 관측값 없음 — 0원이라고 단정하지 않음', 'github'),
    pc_compute_01: O(c.workers_online, 'core.workers'),
    pc_compute_02: O(sum(pms, 'worker_processes'), 'project.jobs', '관리 중인 실행 job 수(OS 전체 프로세스 아님)'),
    pc_compute_03: O(sum(pms, 'pc_queue'), 'project.jobs'),
    pc_compute_04: res('cpu_percent', '%'),
    pc_compute_05: res('ram_used_bytes', 'bytes'),
    pc_compute_06: res('ram_free_bytes', 'bytes'),
    pc_compute_07: res('gpu_percent', '%'),
    pc_compute_08: res('vram_used_bytes', 'bytes'),
    pc_compute_09: res('cpu_temp_c', '%'),
    pc_compute_10: res('gpu_temp_c', '%'),
    pc_compute_11: res('ssd_free_bytes', 'bytes'),
    pc_compute_12: res('hdd1_free_bytes', 'bytes'),
    pc_compute_13: res('hdd2_free_bytes', 'bytes'),
    pc_compute_14: res('disk_read_bps', 'bytes'),
    pc_compute_15: res('disk_write_bps', 'bytes'),
    data_memory_01: O(sum(pms, 'objects'), 'project.objects'),
    data_memory_02: O(sum(pms, 'logical_bytes'), 'project.objects'),
    data_memory_03: O(sum(pms, 'physical_bytes'), 'project.objects', '압축 후 저장 크기(DO SQLite 오버헤드 제외)'),
    data_memory_04: O(sum(pms, 'replica_bytes'), 'project.snapshots', '독립 vault 사본 크기'),
    data_memory_05: O(sum(pms, 'dedup_saved'), 'project.counters', '오늘'),
    data_memory_06: O(sum(pms, 'compress_saved'), 'project.counters', '오늘'),
    data_memory_07: O(sum(pms, 'events_unprojected'), 'project.outbox'),
    data_memory_08: O(sum(pms, 'events_dead_letter'), 'project.outbox'),
    data_memory_09: O(sum(pms, 'sync_conflicts_open'), 'project.sync_conflicts'),
    data_memory_10: O(sum(pms, 'memory_total'), 'project.memory'),
    data_memory_11: O(sum(pms, 'memory_verified'), 'project.memory'),
    data_memory_12: O(sum(pms, 'memory_conflicted'), 'project.memory'),
    data_memory_13: O(sum(pms, 'backups_ok'), 'project.snapshots'),
    data_memory_14: O(sum(pms, 'restores_ok'), 'project.restores'),
    data_memory_15: O(sum(pms, 'integrity_failures'), 'project.counters', '오늘'),
    security_budget_01: O(c.policy_allowed, 'core.audit', '오늘 · R1 이상'),
    security_budget_02: O(c.policy_denied, 'core.audit', '오늘'),
    security_budget_03: O(c.risk_R3, 'core.counters', '오늘'),
    security_budget_04: O(c.risk_R4, 'core.counters', '오늘'),
    security_budget_05: O(c.risk_R5, 'core.counters', '오늘'),
    security_budget_06: O(c.approvals_pending, 'core.approvals'),
    security_budget_07: O(c.approvals_rejected, 'core.counters', '오늘'),
    security_budget_08: O(c.credentials_revoked, 'core.counters', '오늘'),
    security_budget_09: O(c.incidents_open, 'core.incidents'),
    security_budget_10: O(sum(pms, 'isolated_jobs'), 'project.jobs', '격리 요구 job 수'),
    security_budget_11: O(c.stop_requests, 'core.counters', '오늘'),
    security_budget_12: O(sum(pms, 'stop_unconfirmed'), 'project.jobs'),
    security_budget_13: O(c.budget_blocked, 'core.counters', '오늘'),
    security_budget_14: D((c.reserved as { reserved: number }[]).reduce((n, r) => n + Number(r.reserved), 0), 'core.reservations', '자원별 단위 합(혼합 단위 — 상세는 /v1/budgets)'),
    security_budget_15: U('공식 청구 데이터 미연결 — 추가 비용 0원 목표는 관측값이 아님', 'billing'),
  };
}

async function visibleProjects(env: Env, ctx: AuthCtx, projectId: string | null): Promise<string[]> {
  if (projectId) return [projectId];
  const list = fromWireResult(await core(env).listProjects(ctx)) as { id: string }[];
  return list.map((p) => p.id);
}

export const TELEMETRY_ROUTES: Route[] = [
  {
    method: 'GET', path: '/v1/telemetry', action: 'telemetry.read', tag: 'telemetry', summary: '150-metric catalog with accuracy/source/stale', project: (a) => (a.query.project_id ? projectOf(a.query.project_id) : null), optionalProject: true,
    core: async (c, ctx, a) => {
      const now = new Date().toISOString();
      const cm = (await c.coreMetrics()) as Record<string, any>;
      const ids = await visibleProjects(a.env, ctx, a.query.project_id ?? null);
      const pms = (await Promise.all(ids.slice(0, 50).map((id) => project(a.env, id).metrics()))) as PM[];
      const vals = computeMetrics(cm, pms, cm.worker_resources as never);
      const group = a.query.group;
      const metrics: MetricValue[] = TELEMETRY_CATALOG.filter((m) => !group || m.group === group).map((m) => {
        const v = vals[m.metric_id] ?? U('not mapped');
        return { metric_id: m.metric_id, value: v.value, unit: m.unit, accuracy: v.accuracy, source: v.source, observed_at: v.accuracy === 'UNKNOWN' ? null : now, period: m.aggregation, stale: false, note: v.note };
      });
      const summary = { total: metrics.length, observed: metrics.filter((m) => m.accuracy === 'OBSERVED').length, derived: metrics.filter((m) => m.accuracy === 'DERIVED').length, unknown: metrics.filter((m) => m.accuracy === 'UNKNOWN').length };
      return { ok: true, value: { generated_at: now, scope: a.query.project_id ?? 'all-visible', projects: ids.length, summary, metrics } };
    },
  },
  {
    method: 'GET', path: '/v1/analytics/timeseries', action: 'telemetry.read', tag: 'telemetry', summary: 'Daily event counts from the D1 projection', project: (a) => (a.query.project_id ? projectOf(a.query.project_id) : null), optionalProject: true,
    core: async (_c, ctx, a) => {
      const days = Math.max(1, Math.min(90, Number(a.query.days ?? 14) || 14));
      const since = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
      const ids = await visibleProjects(a.env, ctx, a.query.project_id ?? null);
      if (!ids.length) return { ok: true, value: { days, series: [], accuracy: 'OBSERVED' } };
      const ph = ids.map(() => '?').join(',');
      const rows = await a.env.DB.prepare(`SELECT day, type, COUNT(*) AS n FROM events_projection WHERE project_id IN (${ph}) AND day >= ? GROUP BY day, type ORDER BY day`).bind(...ids, since).all();
      const lag = (await Promise.all(ids.map((id) => project(a.env, id).metrics()))).reduce((n, m) => n + Number((m as PM).events_unprojected ?? 0), 0);
      return { ok: true, value: { days, since, series: rows.results, accuracy: 'OBSERVED', source: 'd1.events_projection', projection_lag_events: lag, stale: lag > 0 } };
    },
  },
  {
    method: 'POST', path: '/v1/projects/:project_id/projection/flush', action: 'telemetry.read', tag: 'telemetry', summary: 'Drain outbox to D1 now', project: (a) => projectOf(a.params.project_id),
    core: async (_c, _ctx, a) => ({ ok: true, value: await project(a.env, a.params.project_id).project(500) }),
  },
  {
    method: 'GET', path: '/v1/projects/:project_id/summary', action: 'project.read', tag: 'projects', summary: 'Project live summary', project: (a) => projectOf(a.params.project_id),
    core: async (_c, ctx, a) => project(a.env, a.params.project_id).summary(ctx),
  },
  {
    method: 'GET', path: '/v1/projects/:project_id/events', action: 'project.read', tag: 'projects', summary: 'Event stream replay (after_seq; resync_required on gap)', project: (a) => projectOf(a.params.project_id),
    core: async (_c, ctx, a) => project(a.env, a.params.project_id).eventsSince(ctx, Number(a.query.after_seq ?? 0) || 0, Number(a.query.limit ?? 500) || 500),
  },
  {
    method: 'POST', path: '/v1/approvals/requests', action: 'approval.request', tag: 'security', summary: 'Ask the owner for a permission (never auto-granted)', project: (a) => { const p = (a.body as { project_id?: string })?.project_id; return p ? projectOf(p) : null; }, optionalProject: true,
    core: async (c, ctx, a) => c.requestPermission(ctx, a.body),
  },
];
export { ApiError };
