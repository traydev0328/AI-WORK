import { useState } from 'react';
import type { Agent, Approval, Metric, Project } from '@aiw/sdk';
import { api, invalidate, setProject, toast, useAction, useNow, useProjectId, useResource } from '../lib/api';
import { navigate } from '../lib/router';
import { ago, fmtDateTime, ko } from '../lib/format';
import { AgentAvatar, AgentChip, Badge, Button, Card, Empty, Field, Kpi, Load, Modal, PageHead, Skeleton, State } from '../ui/kit';
import { Donut, Sparkline } from '../ui/charts';

interface Summary { tasks_by_state: Record<string, number>; connections: { principal_id: string; display_name: string }[]; members: { principal_id: string; kind: string; display_name: string; role: string; accent: string | null }[]; recent_events: { seq: number; type: string; occurred_at: string; actor: { kind: string; id: string; display_name?: string }; payload: Record<string, unknown> }[]; meetings_open: number; storage_used_bytes: number; stopped: boolean; head_sequence: number }

const EVENT_KO: Record<string, string> = { 'message.created': '메시지', 'task.created': '작업 생성', 'task.state_changed': '작업 상태 변경', 'task.claimed': '작업 점유', 'task.submitted': '결과 제출', 'task.reviewed': '검토', 'task.completed': '작업 완료', 'meeting.created': '회의 생성', 'meeting.decision_resolved': '결정 확정', 'file.saved': '파일 저장', 'job.state_changed': '실행 상태', 'artifact.created': '결과물 등록', 'member.added': '멤버 추가', 'backup.completed': '백업 완료', 'memory.proposed': '기억 제안', 'stop.activated': '긴급 중지', 'agent.revoked': 'AI 철회' };
const NOISY = new Set(['job.output', 'terminal.output', 'terminal.input', 'task.lease_renewed', 'document.updated', 'agent.presence']);
export function eventText(e: Summary['recent_events'][number]): string {
  const p = e.payload as Record<string, any>;
  if (e.type === 'message.created') return `${p.message?.body?.slice(0, 80) ?? ''}`;
  if (e.type === 'task.state_changed') return `${ko(p.from)} → ${ko(p.to)}${p.reason ? ` · ${p.reason}` : ''}`;
  if (e.type === 'task.created') return p.title ?? '';
  if (e.type === 'file.saved') return `${p.path} v${p.version}`;
  if (e.type === 'job.state_changed') return `${p.kind} ${ko(p.from)} → ${ko(p.to)}`;
  return p.title ?? p.name ?? p.reason ?? '';
}

export function Home() {
  const pid = useProjectId();
  const now = useNow(30_000);
  const summary = useResource<Summary>(pid ? `summary:${pid}` : null, () => api.summary(pid!) as unknown as Promise<Summary>, 10_000);
  const tel = useResource(`telemetry:home:${pid}`, () => api.telemetry(pid ?? undefined), 30_000);
  const approvals = useResource<Approval[]>('approvals', () => api.approvals('PENDING'), 20_000);
  const agents = useResource<Agent[]>('agents', () => api.agents(), 20_000);
  const [goal, setGoal] = useState('');
  const create = useAction(async (g: string) => {
    const p = await api.createProject({ name: g.slice(0, 60), objective: g });
    setProject(p.id);
    return p;
  }, { invalidate: ['projects'], onSuccess: () => { setGoal(''); toast('프로젝트를 만들었습니다. 이제 AI를 초대하거나 작업을 추가하세요.', 'ok'); } });
  const m = (id: string) => tel.data?.metrics.find((x: Metric) => x.metric_id === id);
  const s = summary.data;
  const taskData = s ? Object.entries(s.tasks_by_state).map(([k, v]) => ({ label: ko(k), value: v })) : [];
  return (
    <>
      <PageHead title="홈" sub="실제 연결된 AI의 활동과 확인이 필요한 승인만 표시합니다. 관측되지 않은 값은 0이 아니라 '미확인'으로 표시됩니다." actions={<><Button onClick={() => navigate('/invitations', { new: '1' })}>✦ AI 초대</Button><Button kind="primary" onClick={() => navigate('/tasks', { new: '1' })}>＋ 새 작업</Button></>} />
      {s?.stopped && <div className="notice bad" style={{ marginBottom: 16 }}>🛑 이 프로젝트는 긴급 중지 상태입니다. 신규 점유·실행이 차단됩니다. <a href="#/security">보안 화면에서 재개</a></div>}
      <Card title="목표로 시작하기" className="" actions={<span className="faint">새 프로젝트가 생성되고 기본 방이 열립니다</span>}>
        <form className="row" onSubmit={(e) => { e.preventDefault(); if (goal.trim()) void create.run(goal.trim()); }}>
          <input className="input" placeholder="예: Windows용 개인 일정 관리 앱을 만들고 테스트까지 완료" value={goal} onChange={(e) => setGoal(e.target.value)} aria-label="프로젝트 목표" />
          <Button kind="primary" pending={create.pending} type="submit" disabled={!goal.trim()}>시작</Button>
        </form>
      </Card>
      <div className="grid cols-4" style={{ marginTop: 16 }}>
        <Kpi label="온라인 AI" value={m('agent_connection_05')?.value} sub={`승인된 AI ${m('agent_connection_02')?.value ?? '—'} · 대기 ${m('agent_connection_03')?.value ?? '—'}`} />
        <Kpi label="실행 중 작업" value={m('tasks_04')?.value} sub={`검토 대기 ${m('tasks_08')?.value ?? '—'} · 차단 ${m('tasks_07')?.value ?? '—'}`} />
        <Kpi label="승인 대기" value={approvals.data?.length} tone={approvals.data?.length ? 'danger' : undefined} sub="R3/R4 요청 · 권한 요청" />
        <Kpi label="필수 기준 검증률" value={m('project_git_15')?.value === null || m('project_git_15')?.value === undefined ? null : Math.round(m('project_git_15')!.value!)} unit="%" sub="검증된 기준 / 전체 기준 (AI 자기보고 아님)" />
      </div>
      <div className="grid cols-3" style={{ marginTop: 16 }}>
        <Card title="최근 활동" className="" actions={<Button size="sm" kind="ghost" onClick={() => navigate('/live')}>라이브 뷰 →</Button>}>
          <Load r={summary} empty={(d) => (!d.recent_events.length ? <Empty title="아직 활동이 없습니다">AI를 초대하고 작업을 만들면 실제 이벤트가 여기에 표시됩니다.</Empty> : null)}>
            {(d) => <div className="list">{d.recent_events.filter((e) => !NOISY.has(e.type)).slice(0, 12).map((e) => (
              <div key={e.seq} className="list-item" style={{ cursor: 'default' }}>
                {e.actor.kind === 'agent' ? <AgentAvatar id={e.actor.id} name={e.actor.display_name} size="sm" /> : <span className="avatar sm" style={{ background: 'var(--sunken)' }}>{e.actor.kind === 'owner' ? '나' : 'S'}</span>}
                <div className="stack" style={{ gap: 0, flex: 1, minWidth: 0 }}><span className="ellipsis"><b>{e.actor.display_name ?? e.actor.id}</b> · {EVENT_KO[e.type] ?? e.type}</span><span className="faint ellipsis">{eventText(e)}</span></div>
                <span className="faint" title={e.occurred_at}>{ago(e.occurred_at, now)}</span>
              </div>))}</div>}
          </Load>
        </Card>
        <Card title="작업 상태 분포">
          <Load r={summary} empty={(d) => (!Object.keys(d.tasks_by_state).length ? <Empty title="작업 없음">목표를 작업으로 분해해 추가하세요.</Empty> : null)}>{() => <Donut data={taskData} center="작업" />}</Load>
        </Card>
        <Card title="중요 승인" actions={<Button size="sm" kind="ghost" onClick={() => navigate('/approvals')}>전체 →</Button>}>
          <Load r={approvals} empty={(d) => (!d.length ? <Empty title="대기 중인 승인 없음">R3/R4 위험 작업이 요청되면 여기에 표시됩니다.</Empty> : null)}>
            {(d) => <div className="list">{d.slice(0, 6).map((a) => <button key={a.id} className="list-item" onClick={() => navigate('/approvals', { id: a.id })}><Badge tone={a.risk === 'R4' ? 'bad' : 'warn'}>{a.risk}</Badge><div className="stack" style={{ gap: 0, minWidth: 0, flex: 1 }}><b className="ellipsis">{a.action}</b><span className="faint ellipsis">{a.actor_name} · {fmtDateTime(a.created_at)}</span></div></button>)}</div>}
          </Load>
        </Card>
      </div>
      <div className="grid cols-2" style={{ marginTop: 16 }}>
        <Card title="AI 연결 상태" actions={<Button size="sm" kind="ghost" onClick={() => navigate('/connections')}>관리 →</Button>}>
          <Load r={agents} empty={(d) => (!d.length ? <Empty title="연결된 AI가 없습니다" action={<Button kind="primary" onClick={() => navigate('/invitations', { new: '1' })}>초대 코드 발급</Button>}>가짜 AI나 가상 대화는 표시하지 않습니다. 실제 AI를 초대하면 연결 상태가 나타납니다.</Empty> : null)}>
            {(d) => <div className="row wrap">{d.filter((a) => a.status !== 'REJECTED').map((a) => <span key={a.id} title={`${a.display_name} · ${ko(a.presence)} · ${ko(a.identity_status)}`}><AgentChip id={a.id} name={a.display_name} provider={a.claimed_provider} accent={a.accent} online={a.presence === 'ONLINE'} /></span>)}</div>}
          </Load>
        </Card>
        <Card title="메시지 확정 지연 (조정자 내부)">
          {tel.data ? <div className="row between"><div className="kpi"><span className="v num">{m('communication_15')?.value === null ? '— / 미확인' : `${Math.round(m('communication_15')!.value!)} ms`}</span><span className="faint">p95 · {m('communication_15')?.note}</span></div><Sparkline values={[]} /></div> : <Skeleton />}
        </Card>
      </div>
    </>
  );
}

export function Projects() {
  const projects = useResource<Project[]>('projects', () => api.projects(), 15_000);
  const [q, setQ] = useState('');
  const [view, setView] = useState<'cards' | 'list'>('cards');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Project | null>(null);
  const pid = useProjectId();
  return (
    <>
      <PageHead title="프로젝트" sub="프로젝트마다 독립된 조정자·저장 공간·권한 경계를 가집니다. 다른 프로젝트의 데이터는 서로 노출되지 않습니다." actions={<><input className="input" style={{ width: 220 }} placeholder="검색" value={q} onChange={(e) => setQ(e.target.value)} aria-label="프로젝트 검색" /><div className="seg" role="group" aria-label="보기"><button aria-pressed={view === 'cards'} onClick={() => setView('cards')}>카드</button><button aria-pressed={view === 'list'} onClick={() => setView('list')}>목록</button></div><Button kind="primary" onClick={() => setCreating(true)}>＋ 새 프로젝트</Button></>} />
      <Load r={projects} empty={(d) => (!d.length ? <Empty title="프로젝트가 없습니다" action={<Button kind="primary" onClick={() => setCreating(true)}>만들기</Button>} /> : null)}>
        {(d) => {
          const list = d.filter((p) => !q || `${p.name} ${p.objective}`.toLowerCase().includes(q.toLowerCase()));
          return view === 'cards' ? (
            <div className="grid cols-auto">{list.map((p) => (
              <article key={p.id} className="card hover stack" style={{ borderColor: p.id === pid ? 'var(--accent)' : undefined }}>
                <div className="row between"><h2 className="h2 ellipsis">{p.name}</h2><State s={p.stopped ? 'STOPPED' : p.status} /></div>
                <p className="muted" style={{ margin: 0, display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{p.objective}</p>
                <div className="row wrap">{p.members.slice(0, 6).map((m) => <AgentAvatar key={m.principal_id} id={m.principal_id} name={`${m.display_name} (${m.role})`} accent={m.accent} online={m.online} size="sm" />)}{!p.members.length && <span className="faint">AI 멤버 없음</span>}</div>
                <div className="row between"><span className="faint">v{p.version} · {fmtDateTime(p.created_at)}</span><div className="row"><Button size="sm" kind="ghost" onClick={() => setEditing(p)}>설정</Button><Button size="sm" kind={p.id === pid ? 'primary' : ''} onClick={() => { setProject(p.id); navigate('/home'); }}>{p.id === pid ? '현재' : '열기'}</Button></div></div>
              </article>))}</div>
          ) : (
            <div className="card pad0 table-wrap"><table className="table"><thead><tr><th>이름</th><th>상태</th><th>멤버</th><th>내 역할</th><th>생성</th><th /></tr></thead><tbody>{list.map((p) => <tr key={p.id}><td><b>{p.name}</b><div className="faint ellipsis" style={{ maxWidth: 420 }}>{p.objective}</div></td><td><State s={p.status} /></td><td>{p.members.length}</td><td>{p.my_role}</td><td className="faint">{fmtDateTime(p.created_at)}</td><td><Button size="sm" onClick={() => setProject(p.id)}>열기</Button></td></tr>)}</tbody></table></div>
          );
        }}
      </Load>
      {creating && <ProjectModal onClose={() => setCreating(false)} />}
      {editing && <ProjectModal project={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function ProjectModal({ project, onClose }: { project?: Project; onClose: () => void }) {
  const agents = useResource<Agent[]>('agents', () => api.agents(), 30_000);
  const [f, setF] = useState({ name: project?.name ?? '', objective: project?.objective ?? '', status: project?.status ?? 'ACTIVE', director_id: project?.director_id ?? '' });
  const save = useAction(async () => {
    if (project) return api.patch(`/v1/projects/${project.id}`, { name: f.name, objective: f.objective, status: f.status, director_id: f.director_id || null, expected_version: project.version });
    const p = await api.createProject({ name: f.name, objective: f.objective, director_id: f.director_id || undefined });
    setProject(p.id);
    return p;
  }, { invalidate: ['projects', 'summary:'], onSuccess: () => { toast(project ? '저장했습니다' : '프로젝트를 만들었습니다', 'ok'); onClose(); } });
  return (
    <Modal title={project ? '프로젝트 설정' : '새 프로젝트'} onClose={onClose} footer={<><Button onClick={onClose}>취소</Button><Button kind="primary" pending={save.pending} disabled={!f.name || !f.objective} onClick={() => void save.run()}>저장</Button></>}>
      {save.error?.code === 'VERSION_CONFLICT' && <div className="notice warn">다른 곳에서 먼저 수정되었습니다. 창을 닫고 최신 내용을 다시 불러오세요.</div>}
      <Field label="이름"><input className="input" value={f.name} maxLength={120} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="목표"><textarea className="textarea" value={f.objective} maxLength={4000} onChange={(e) => setF({ ...f, objective: e.target.value })} /></Field>
      {project && <Field label="상태"><select className="select" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>{['ACTIVE', 'PAUSED', 'COMPLETED', 'ARCHIVED'].map((s) => <option key={s} value={s}>{ko(s) ?? s}</option>)}</select></Field>}
      <Field label="총괄 AI (director)" hint="총괄 AI는 작업을 분해·제안하지만 최종 배정은 서버 정책이 검증합니다."><select className="select" value={f.director_id} onChange={(e) => setF({ ...f, director_id: e.target.value })}><option value="">없음</option>{agents.data?.filter((a) => a.status === 'ACTIVE' || a.status === 'APPROVED').map((a) => <option key={a.id} value={a.id}>{a.display_name}</option>)}</select></Field>
    </Modal>
  );
}
export { invalidate };
