import { useMemo, useState } from 'react';
import type { Task } from '@aiw/sdk';
import { api, toast, useAction, useNow, useProjectId, useResource } from '../lib/api';
import { navigate, useRoute } from '../lib/router';
import { fmtDateTime, ko, STATE_TONE, until } from '../lib/format';
import { AgentAvatar, Badge, Button, Card, Confirm, Empty, Field, Load, Modal, PageHead, Seg, State } from '../ui/kit';
import { DagView, Gantt } from '../ui/charts';

const COLUMNS: [string, string[]][] = [
  ['대기', ['CREATED', 'ANALYZING', 'PLANNING', 'WAITING_DEPENDENCY']],
  ['준비·배정', ['READY', 'ASSIGNED', 'HANDOFF']],
  ['실행', ['CLAIMED', 'RUNNING', 'CHECKPOINTING', 'TESTING', 'RATE_LIMITED', 'PAUSED']],
  ['검토', ['REVIEW_REQUESTED', 'REVIEWING', 'FIX_REQUIRED', 'RETRYING']],
  ['검증·완료', ['VERIFIED', 'COMPLETED']],
  ['차단·종료', ['BLOCKED', 'FAILED', 'CANCELED', 'ARCHIVED']],
];

export function TaskCenter() {
  const pid = useProjectId();
  const route = useRoute();
  const taskId = route.path.split('/')[2] ?? route.query.id;
  const [view, setView] = useState<'kanban' | 'list' | 'dag' | 'timeline'>('kanban');
  const [creating, setCreating] = useState(route.query.new === '1');
  const [q, setQ] = useState('');
  const tasks = useResource<Task[]>(pid ? `tasks:${pid}` : null, async () => { const out: Task[] = []; for await (const t of api.paginate<Task>(`/v1/projects/${pid}/tasks`, { limit: 200 })) out.push(t); return out; }, 10_000);
  const dag = useResource<{ nodes: { id: string; title: string; state: string }[]; edges: { from: string; to: string }[] }>(pid && view === 'dag' ? `dag:${pid}` : null, () => api.get(`/v1/projects/${pid}/dag`), 15_000);
  if (!pid) return <Empty title="프로젝트를 선택하세요" />;
  const filtered = (tasks.data ?? []).filter((t) => !q || `${t.title} ${t.objective} ${t.assignee_name ?? ''}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <PageHead title="작업 센터" sub="진행률은 검증된 필수 기준 / 전체 기준으로 계산합니다(AI 자기 보고 비율 아님). 점유권(lease)과 fencing token은 서버가 원자적으로 발급합니다." actions={<><input className="input" style={{ width: 200 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="작업 검색" aria-label="작업 검색" /><Seg label="보기" value={view} onChange={setView} items={[['kanban', '칸반'], ['list', '목록'], ['dag', 'DAG'], ['timeline', '타임라인']]} /><Button kind="primary" onClick={() => setCreating(true)}>＋ 새 작업</Button></>} />
      <Load r={tasks} empty={(d) => (!d.length ? <Empty title="작업이 없습니다" action={<Button kind="primary" onClick={() => setCreating(true)}>첫 작업 만들기</Button>}>요구사항을 수락 기준이 있는 작업으로 나누면 AI가 점유(claim)해 실행합니다.</Empty> : null)}>
        {() => <>
          {view === 'kanban' && <div className="kanban">{COLUMNS.map(([name, states]) => { const col = filtered.filter((t) => states.includes(t.state)); return <section key={name} className="kan-col" aria-label={name}><header><span>{name}</span><span className="num">{col.length}</span></header>{col.map((t) => <TaskCard key={t.id} t={t} />)}{!col.length && <span className="faint" style={{ padding: 6 }}>없음</span>}</section>; })}</div>}
          {view === 'list' && <div className="card pad0 table-wrap"><table className="table"><thead><tr><th>작업</th><th>상태</th><th>우선</th><th>담당</th><th>진행(검증 기준)</th><th>시도</th><th>갱신</th></tr></thead><tbody>{filtered.map((t) => <tr key={t.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/tasks/${t.id}`)}><td><b>{t.title}</b>{t.lease && <div className="faint">🔒 {t.lease.holder_name} · fence {t.lease.fence}</div>}</td><td><State s={t.state} /></td><td>{t.priority}</td><td>{t.assignee_name ?? '—'}</td><td>{t.progress.verified_criteria}/{t.progress.total_criteria}</td><td>{t.attempts}/{t.max_attempts}</td><td className="faint">{fmtDateTime(t.updated_at)}</td></tr>)}</tbody></table></div>}
          {view === 'dag' && <Card title="의존성 그래프 (DAG)"><Load r={dag}>{(d) => <DagView nodes={d.nodes} edges={d.edges} onSelect={(id) => navigate(`/tasks/${id}`)} />}</Load></Card>}
          {view === 'timeline' && <Card title="작업 타임라인 (생성 → 완료/현재)"><Gantt rows={filtered.slice(0, 60).map((t) => ({ label: t.title, start: Date.parse(t.created_at), end: (t.completed_at as string | null) ? Date.parse(t.completed_at as string) : ['CANCELED', 'FAILED', 'ARCHIVED'].includes(t.state) ? Date.parse(t.updated_at) : null, tone: STATE_TONE[t.state] === 'ok' ? 'var(--success)' : STATE_TONE[t.state] === 'bad' ? 'var(--danger)' : undefined }))} /></Card>}
        </>}
      </Load>
      {taskId && <TaskDetail id={taskId} projectId={pid} onClose={() => navigate('/tasks')} />}
      {creating && <NewTask projectId={pid} tasks={tasks.data ?? []} onClose={() => { setCreating(false); if (route.query.new) navigate('/tasks'); }} />}
    </>
  );
}

function TaskCard({ t }: { t: Task }) {
  const now = useNow(30_000);
  const pct = t.progress.total_criteria ? (t.progress.verified_criteria / t.progress.total_criteria) * 100 : 0;
  return (
    <button className="task-card" onClick={() => navigate(`/tasks/${t.id}`)} aria-label={`${t.title} ${ko(t.state)}`}>
      <div className="row between"><Badge tone={t.priority === 'P0' ? 'bad' : t.priority === 'P1' ? 'warn' : ''}>{t.priority}</Badge><State s={t.state} /></div>
      <b style={{ lineHeight: 1.35 }}>{t.title}</b>
      {t.lease && <span className="faint">🔒 {t.lease.holder_name} · fence {t.lease.fence} · 만료 {until(t.lease.expires_at, now)}</span>}
      {t.dependencies.length > 0 && <span className="faint">선행 {t.dependencies.filter((d) => ['VERIFIED', 'COMPLETED'].includes(d.state)).length}/{t.dependencies.length}</span>}
      <div className="row between"><span className="row">{t.assignee_id ? <><AgentAvatar id={t.assignee_id} name={t.assignee_name ?? ''} size="sm" /><span className="faint ellipsis">{t.assignee_name}</span></> : <span className="faint">미배정</span>}</span><span className="faint num">{t.progress.verified_criteria}/{t.progress.total_criteria}</span></div>
      <div className="progress" aria-hidden><i style={{ width: `${pct}%` }} /></div>
    </button>
  );
}

interface TaskDetailV extends Task { checkpoints: { id: string; commit_sha: string | null; manifest_hash: string; created_at: string; context: Record<string, unknown> }[]; reviews: { id: string; reviewer_id: string; verdict: string; commit_sha: string; state: string; notes: string | null; created_at: string }[]; attempts_log: { attempt: number; holder_id: string; fence: number; started_at: string; ended_at: string | null; outcome: string | null; error_code: string | null }[]; timeline: { seq: number; type: string; occurred_at: string; actor: { display_name?: string; id: string }; payload: Record<string, any> }[]; jobs: { id: string; kind: string; state: string; exit_code: number | null }[]; submission: { evidence: { criterion_index: number; kind: string; ref: string; outcome: string }[]; summary?: string } | null; handoffs: { id: string; to_agent: string; state: string }[]; assignment_reason: Record<string, any> | null; required_capabilities: string[]; allowed_paths: string[]; last_error: string | null }

function TaskDetail({ id, projectId, onClose }: { id: string; projectId: string; onClose: () => void }) {
  const r = useResource<TaskDetailV>(`task:${id}`, () => api.task(id) as Promise<TaskDetailV>, 8_000);
  const [assign, setAssign] = useState(false);
  const [cancel, setCancel] = useState(false);
  const act = (path: string, body: Record<string, unknown>, ok: string) => api.taskAction(id, path as never, body).then((x) => { toast(ok, 'ok'); return x; });
  const complete = useAction(() => act('complete', {}, '작업을 완료 처리했습니다'), { invalidate: [`task:${id}`, `tasks:${projectId}`] });
  const review = useAction((verdict: string, sha: string) => act('review', { verdict, commit_sha: sha }, '검토를 기록했습니다'), { invalidate: [`task:${id}`, `tasks:${projectId}`] });
  const cancelA = useAction((reason: string) => act('cancel', { reason }, '취소했습니다'), { invalidate: [`task:${id}`, `tasks:${projectId}`], onSuccess: () => setCancel(false) });
  return (
    <Modal wide title="작업 상세" onClose={onClose}>
      <Load r={r}>{(t) => (
        <div className="stack">
          <div className="row between wrap"><h2 className="h2">{t.title}</h2><div className="row"><State s={t.state} /><Badge>{t.priority}</Badge>{!!t.stopped && <Badge tone="bad">중지됨</Badge>}</div></div>
          <p className="muted" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{t.objective}</p>
          {!!t.last_error && <div className="notice bad">마지막 오류(마스킹됨): {t.last_error}</div>}
          <div className="grid cols-2">
            <Card title="수락 기준 (증거 게이트)">
              <ol style={{ margin: 0, paddingLeft: 18 }}>{t.acceptance_criteria.map((c, i) => { const ev = t.submission?.evidence.filter((e) => e.criterion_index === i) ?? []; const passed = ev.some((e) => e.outcome === 'passed'); return <li key={i} style={{ marginBottom: 6 }}>{c} {passed ? <Badge tone="ok">증거 통과</Badge> : ev.length ? <Badge tone="bad">증거 실패</Badge> : <Badge>증거 없음</Badge>}{ev.map((e, k) => <div key={k} className="faint mono">{e.kind}: {e.ref}</div>)}</li>; })}</ol>
            </Card>
            <Card title="점유권 · 실행">
              <div className="stack" style={{ gap: 6 }}>
                {t.lease ? <><span>🔒 <b>{t.lease.holder_name}</b></span><span className="faint">fence {t.lease.fence} · 만료 {fmtDateTime(t.lease.expires_at)}</span></> : <span className="faint">활성 lease 없음 (현재 fence {t.fence})</span>}
                <span className="faint">시도 {t.attempts}/{t.max_attempts} · 브랜치 <code>{t.branch ?? '—'}</code></span>
                {t.submitted_commit && <span>제출 commit <code>{t.submitted_commit}</code></span>}
                {t.required_capabilities.length > 0 && <div className="row wrap">{t.required_capabilities.map((c) => <Badge key={c}>{c}</Badge>)}</div>}
                {t.allowed_paths.length > 0 && <span className="faint">허용 경로: {t.allowed_paths.join(', ')}</span>}
              </div>
            </Card>
          </div>
          {t.assignment_reason && <div className="notice info">배정 근거: {t.assignment_reason.mode}{t.assignment_reason.chosen ? ` · 점수 ${t.assignment_reason.chosen.score} (미확인 요소: ${(t.assignment_reason.chosen.unknown ?? []).join(', ') || '없음'})` : ''}</div>}
          <div className="row wrap">
            <Button onClick={() => setAssign(true)} disabled={['COMPLETED', 'CANCELED', 'ARCHIVED'].includes(t.state)}>배정</Button>
            {['REVIEW_REQUESTED', 'REVIEWING', 'TESTING'].includes(t.state) && t.submitted_commit && <><Button kind="primary" pending={review.pending} onClick={() => void review.run('approve', t.submitted_commit!)}>독립 검토 승인</Button><Button kind="danger-ghost" pending={review.pending} onClick={() => void review.run('request_changes', t.submitted_commit!)}>수정 요청</Button></>}
            {t.state === 'VERIFIED' && <Button kind="primary" pending={complete.pending} onClick={() => void complete.run()}>완료 처리</Button>}
            {!['COMPLETED', 'CANCELED', 'ARCHIVED'].includes(t.state) && <Button kind="danger-ghost" onClick={() => setCancel(true)}>취소</Button>}
            <Button kind="ghost" onClick={() => navigate('/messenger')}>대화 열기</Button>
          </div>
          {!!complete.error?.details?.missing && <div className="notice warn">통과 증거가 없는 기준: {(complete.error.details.missing as string[]).join(', ')}</div>}
          <div className="grid cols-2">
            <Card title="체크포인트">{t.checkpoints.length ? <div className="list">{t.checkpoints.map((c) => <div key={c.id} className="stack" style={{ gap: 0, padding: '6px 0', borderBottom: '1px solid var(--border)' }}><span><code>{c.commit_sha ?? '—'}</code> · {fmtDateTime(c.created_at)}</span><span className="faint mono ellipsis">manifest {c.manifest_hash.slice(0, 16)}…</span>{Array.isArray(c.context.next_actions) && <span className="faint">다음: {(c.context.next_actions as string[]).join(', ')}</span>}</div>)}</div> : <span className="faint">없음</span>}</Card>
            <Card title="검토">{t.reviews.length ? t.reviews.map((rv) => <div key={rv.id} className="row between"><span>{rv.verdict === 'approve' ? '✅ 승인' : '✋ 수정 요청'} · <code>{rv.commit_sha}</code></span><Badge tone={rv.state === 'VALID' ? 'ok' : ''}>{rv.state === 'VALID' ? '유효' : 'head 변경으로 무효'}</Badge></div>) : <span className="faint">없음</span>}</Card>
          </div>
          <Card title="시도 기록">{t.attempts_log.length ? <table className="table"><thead><tr><th>#</th><th>실행자</th><th>fence</th><th>결과</th><th>시작</th></tr></thead><tbody>{t.attempts_log.map((a, i) => <tr key={i}><td>{a.attempt}</td><td className="mono">{a.holder_id.slice(-8)}</td><td>{a.fence}</td><td>{a.outcome === 'stale_result_quarantined' ? <Badge tone="warn">만료 결과 격리</Badge> : a.outcome ?? '진행 중'}{a.error_code && <span className="faint"> {a.error_code}</span>}</td><td className="faint">{fmtDateTime(a.started_at)}</td></tr>)}</tbody></table> : <span className="faint">없음</span>}</Card>
          <Card title="이벤트 타임라인"><div className="list">{t.timeline.slice(0, 40).map((e) => <div key={e.seq} className="row" style={{ padding: '3px 0' }}><span className="faint num" style={{ width: 54 }}>#{e.seq}</span><span className="faint" style={{ width: 120 }}>{fmtDateTime(e.occurred_at)}</span><span className="ellipsis"><b>{e.actor.display_name ?? e.actor.id}</b> {e.type}{e.payload.to ? ` → ${ko(e.payload.to)}` : ''}</span></div>)}</div></Card>
          {assign && <AssignModal task={t} onClose={() => setAssign(false)} projectId={projectId} />}
          {cancel && <Confirm title="작업 취소" impact={<>활성 lease가 회수되고 연결된 실행 중 job {t.jobs.filter((j) => ['CLAIMED', 'RUNNING'].includes(j.state)).length}건에 취소가 요청됩니다. 실제 종료는 작업자가 확인해야 STOP_CONFIRMED로 표시됩니다.</>} pending={cancelA.pending} onClose={() => setCancel(false)} onConfirm={() => void cancelA.run('소유자 취소(웹)')} confirmText="작업 취소" />}
        </div>
      )}</Load>
    </Modal>
  );
}

function AssignModal({ task, projectId, onClose }: { task: Task; projectId: string; onClose: () => void }) {
  const c = useResource<{ agent_id: string; display_name: string; eligible: boolean; excluded_reason: string | null; score: number | null; unknown: string[] }[]>(`cands:${task.id}`, () => api.get(`/v1/tasks/${task.id}/candidates`), 5_000);
  const act = useAction((b: Record<string, unknown>) => api.taskAction(task.id, 'assign', b), { invalidate: [`task:${task.id}`, `tasks:${projectId}`], onSuccess: () => { toast('배정했습니다', 'ok'); onClose(); } });
  return (
    <Modal title="배정 — 하드 필터 후 점수" onClose={onClose} footer={<><Button onClick={onClose}>닫기</Button><Button kind="primary" pending={act.pending} onClick={() => void act.run({ auto: true })}>자동 배정</Button></>}>
      <p className="faint" style={{ margin: 0 }}>가중치: 기능 30% · 검증 이력 25% · 실행 가능성 20% · 문맥 10% · 사용량 10% · 부하 5%. 모르는 값은 0이 아니라 "미확인"으로 제외하고 보수적으로 계산합니다. 점수는 권한을 우회하지 못합니다.</p>
      <Load r={c} empty={(d) => (!d.length ? <Empty title="후보 AI 없음">프로젝트 멤버 AI가 없습니다.</Empty> : null)}>{(d) => <table className="table"><thead><tr><th>AI</th><th>점수</th><th>상태</th><th /></tr></thead><tbody>{d.map((x) => <tr key={x.agent_id}><td>{x.display_name}{x.unknown.length > 0 && <div className="faint">미확인: {x.unknown.join(', ')}</div>}</td><td className="num">{x.score ?? '—'}</td><td>{x.eligible ? <Badge tone="ok">가능</Badge> : <Badge tone="bad" title={x.excluded_reason ?? ''}>제외: {x.excluded_reason}</Badge>}</td><td><Button size="sm" disabled={!x.eligible} onClick={() => void act.run({ agent_id: x.agent_id })}>배정</Button></td></tr>)}</tbody></table>}</Load>
    </Modal>
  );
}

function NewTask({ projectId, tasks, onClose }: { projectId: string; tasks: Task[]; onClose: () => void }) {
  const [f, setF] = useState({ title: '', objective: '', priority: 'P2', criteria: '', deps: [] as string[], caps: '', paths: '', max_attempts: 3 });
  const act = useAction(() => api.createTask(projectId, { title: f.title, objective: f.objective, priority: f.priority, acceptance_criteria: f.criteria.split('\n').map((x) => x.trim()).filter(Boolean), dependency_ids: f.deps, required_capabilities: f.caps.split(',').map((x) => x.trim()).filter(Boolean), allowed_paths: f.paths.split('\n').map((x) => x.trim()).filter(Boolean), budget: { max_attempts: f.max_attempts } }), { invalidate: [`tasks:${projectId}`, `dag:${projectId}`], onSuccess: (t) => { toast('작업을 만들었습니다', 'ok'); navigate(`/tasks/${t.id}`); onClose(); } });
  const open = useMemo(() => tasks.filter((t) => !['CANCELED', 'ARCHIVED'].includes(t.state)), [tasks]);
  return (
    <Modal wide title="새 작업" onClose={onClose} footer={<><Button onClick={onClose}>취소</Button><Button kind="primary" pending={act.pending} disabled={!f.title || !f.objective || !f.criteria.trim()} onClick={() => void act.run()}>만들기</Button></>}>
      {act.error?.code === 'DEPENDENCY_CYCLE' && <div className="notice bad">순환 의존성입니다.</div>}
      <div className="grid cols-2"><Field label="제목"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field><Field label="우선순위"><select className="select" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>{['P0', 'P1', 'P2', 'P3'].map((p) => <option key={p}>{p}</option>)}</select></Field></div>
      <Field label="목표"><textarea className="textarea" value={f.objective} onChange={(e) => setF({ ...f, objective: e.target.value })} /></Field>
      <Field label="수락 기준 (줄마다 하나 · 작업 시작 시 버전 고정)" hint="COMPLETED는 모든 기준의 통과 증거 + 독립 검토가 있어야 합니다."><textarea className="textarea" value={f.criteria} onChange={(e) => setF({ ...f, criteria: e.target.value })} placeholder={'단위 테스트 통과\n다른 AI의 코드 검토 승인'} /></Field>
      <div className="grid cols-2"><Field label="필요 기능 (쉼표 구분)"><input className="input" value={f.caps} onChange={(e) => setF({ ...f, caps: e.target.value })} placeholder="code.edit, test.execute" /></Field><Field label="최대 시도"><input className="input" type="number" min={1} max={20} value={f.max_attempts} onChange={(e) => setF({ ...f, max_attempts: Number(e.target.value) })} /></Field></div>
      <Field label="허용 경로 (glob, 줄마다)"><textarea className="textarea" value={f.paths} onChange={(e) => setF({ ...f, paths: e.target.value })} placeholder="apps/web/src/auth/**" /></Field>
      <Field label="선행 작업">{open.length ? <select className="select" multiple size={Math.min(6, open.length)} value={f.deps} onChange={(e) => setF({ ...f, deps: [...e.target.selectedOptions].map((o) => o.value) })}>{open.map((t) => <option key={t.id} value={t.id}>{t.title} ({ko(t.state)})</option>)}</select> : <span className="faint">없음</span>}</Field>
    </Modal>
  );
}
