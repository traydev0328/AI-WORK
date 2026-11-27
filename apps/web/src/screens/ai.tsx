import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import type { Agent, Task } from '@aiw/sdk';
import type { EventEnvelope } from '@aiw/protocol';
import { api, onEvent, toast, useAction, useNow, useProjectId, useResource } from '../lib/api';
import { navigate, useRoute } from '../lib/router';
import { ago, aiAccent, fmtDateTime, ko } from '../lib/format';
import { AgentAvatar, Badge, Button, Card, Confirm, Empty, Field, Load, Modal, PageHead, SecretReveal, Seg, State } from '../ui/kit';
import type { Room3D } from './office3d';

const Office3D = lazy(() => import('./office3d'));

const ROOMS: { key: string; label: string; route: string; desc: string }[] = [
  { key: 'director', label: '총괄실', route: '/projects', desc: '총괄 AI · 프로젝트' },
  { key: 'dev', label: '개발 연구실', route: '/ide', desc: '점유 중인 작업' },
  { key: 'conference', label: '회의실', route: '/meetings', desc: '진행 중 회의 참가' },
  { key: 'design', label: '디자인 스튜디오', route: '/tasks', desc: '디자이너 역할' },
  { key: 'test', label: '테스트 랩', route: '/tests', desc: 'TESTING · 검토' },
  { key: 'security', label: '보안 센터', route: '/security', desc: '승인 · 감사' },
  { key: 'server', label: '서버실', route: '/compute', desc: '작업자 · 운영' },
  { key: 'memory', label: '기억 도서관', route: '/memory', desc: '공동 기억' },
  { key: 'build', label: '빌드 공장', route: '/builds', desc: '실행 중 빌드' },
  { key: 'archive', label: '아카이브', route: '/timemachine', desc: '백업 · 스냅샷' },
];
const ROLE_HOME: Record<string, string> = { director: 'director', designer: 'design', tester: 'test', reviewer: 'test', operator: 'server', planner: 'conference', observer: 'memory' };

interface MeetingLite { id: string; state: string; members: { agent_id: string; attendance: string }[] }
/** Map observed activity → room. Representation only: not an execution fact. Offline/unknown are never placed. */
function placeAgents(agents: Agent[], tasks: Task[], meetings: MeetingLite[], roles: Record<string, string>) {
  const where: Record<string, { room: string; reason: string; extra: string[] }> = {};
  for (const a of agents) {
    if (a.presence !== 'ONLINE') continue;
    const reasons: { room: string; reason: string }[] = [];
    const inMeeting = meetings.find((m) => ['OPEN', 'IN_PROGRESS', 'DECISION_PENDING'].includes(m.state) && m.members.some((x) => x.agent_id === a.id && ['CONNECTED', 'SPOKE'].includes(x.attendance)));
    if (inMeeting) reasons.push({ room: 'conference', reason: '진행 중 회의 참가' });
    for (const t of tasks.filter((t) => t.lease?.holder_id === a.id)) reasons.push({ room: t.state === 'TESTING' ? 'test' : 'dev', reason: `작업 점유: ${t.title}` });
    if (!reasons.length) reasons.push({ room: ROLE_HOME[roles[a.id] ?? ''] ?? 'dev', reason: `대기 중 (역할 ${roles[a.id] ?? '—'})` });
    where[a.id] = { room: reasons[0].room, reason: reasons[0].reason, extra: reasons.slice(1).map((r) => r.reason) };
  }
  return where;
}

export function Office() {
  const pid = useProjectId();
  const agents = useResource<Agent[]>('agents', () => api.agents(pid ? { project_id: pid } : {}), 15_000);
  const tasks = useResource<Task[]>(pid ? `tasks:${pid}` : null, async () => (await api.tasks(pid!, {})).items, 15_000);
  const meetings = useResource<MeetingLite[]>(pid ? `meetings:${pid}` : null, () => api.get(`/v1/projects/${pid}/meetings`), 15_000);
  const summary = useResource<{ members: { principal_id: string; role: string }[] }>(pid ? `summary:${pid}` : null, () => api.summary(pid!) as never, 15_000);
  const [mode, setMode] = useState<'2d' | '3d'>(() => { try { return (localStorage.getItem('aiw.office') as '2d' | '3d') ?? '2d'; } catch { return '2d'; } });
  const [quality, setQuality] = useState<'low' | 'high'>('low');
  const [fail, setFail] = useState<string | null>(null);
  const roles = useMemo(() => Object.fromEntries((summary.data?.members ?? []).map((m) => [m.principal_id, m.role])), [summary.data]);
  const where = useMemo(() => placeAgents(agents.data ?? [], tasks.data ?? [], meetings.data ?? [], roles), [agents.data, tasks.data, meetings.data, roles]);
  const offline = (agents.data ?? []).filter((a) => a.presence !== 'ONLINE' && ['ACTIVE', 'APPROVED'].includes(a.status));
  const rooms3d: Room3D[] = ROOMS.map((r, i) => ({ key: r.key, label: r.label, x: ((i % 5) - 2) * 11, z: (Math.floor(i / 5) - 0.5) * 10, occupants: (agents.data ?? []).filter((a) => where[a.id]?.room === r.key).map((a) => ({ id: a.id, name: a.display_name, color: a.accent ?? '#8B5CF6' })) }));
  const setM = (m: '2d' | '3d') => { setMode(m); setFail(null); try { localStorage.setItem('aiw.office', m); } catch { /* ignore */ } };
  return (
    <>
      <PageHead title="AI 사무실" sub="AI 위치는 관측된 활동(회의 참가, 작업 점유, 역할)을 표현한 것일 뿐 실행 사실 자체가 아닙니다. 오프라인·미확인 AI는 사무실에 배치하지 않습니다. 방을 누르면 해당 기능 화면으로 이동합니다." actions={<><Seg label="표시 모드" value={mode} onChange={setM} items={[['2d', '2D 평면'], ['3d', '3D (선택)']]} />{mode === '3d' && <Seg label="품질" value={quality} onChange={setQuality} items={[['low', '저사양'], ['high', '고품질']]} />}</>} />
      {fail && <div className="notice warn" style={{ marginBottom: 12 }}>{fail} — 2D로 표시합니다.</div>}
      {mode === '3d' && !fail ? (
        <div className="office3d"><Suspense fallback={<div className="empty">3D 리소스 불러오는 중…</div>}><Office3D rooms={rooms3d} quality={quality} onRoom={(k) => navigate(ROOMS.find((r) => r.key === k)!.route)} onFail={(w) => setFail(w)} /></Suspense><div className="faint" style={{ position: 'absolute', left: 12, bottom: 10 }}>드래그로 회전 · 휠로 확대 · 방 클릭 → 기능</div></div>
      ) : (
        <div className="office">{ROOMS.map((r) => { const occ = (agents.data ?? []).filter((a) => where[a.id]?.room === r.key); return (
          <button key={r.key} className="room" onClick={() => navigate(r.route)} aria-label={`${r.label}: ${occ.length}명 — ${r.desc}`}>
            <div className="floor" aria-hidden />
            <div className="row between" style={{ position: 'relative' }}><b>{r.label}</b>{occ.length > 0 && <span className="badge live">{occ.length}</span>}</div>
            <div className="faint" style={{ position: 'relative' }}>{r.desc}</div>
            <div className="occupants">{occ.map((a) => <span key={a.id} title={`${a.display_name}: ${where[a.id].reason}${where[a.id].extra.length ? ` (+${where[a.id].extra.join(', ')})` : ''}`}><AgentAvatar id={a.id} name={a.display_name} provider={a.claimed_provider} accent={a.accent} online /></span>)}</div>
          </button>); })}</div>
      )}
      <div className="grid cols-2" style={{ marginTop: 16 }}>
        <Card title="배치 근거 (관측 데이터)"><Load r={agents} empty={(d) => (!d.some((a) => a.presence === 'ONLINE') ? <span className="faint">온라인 AI가 없어 사무실이 비어 있습니다. (가짜 참가자를 배치하지 않습니다)</span> : null)}>{(d) => <div className="list">{d.filter((a) => where[a.id]).map((a) => <div key={a.id} className="row between"><span className="row"><AgentAvatar id={a.id} name={a.display_name} accent={a.accent} size="sm" online />{a.display_name}</span><span className="faint ellipsis">{ROOMS.find((r) => r.key === where[a.id].room)?.label} · {where[a.id].reason}{where[a.id].extra.length > 0 && ` · 동시 업무 ${where[a.id].extra.length}건`}</span></div>)}</div>}</Load></Card>
        <Card title="오프라인 / 미확인"><div className="list">{offline.map((a) => <div key={a.id} className="row between"><span className="row"><AgentAvatar id={a.id} name={a.display_name} accent={a.accent} size="sm" online={false} />{a.display_name}</span><span className="faint">{ko(a.presence)} · 마지막 {ago(a.last_seen_at)}</span></div>)}{!offline.length && <span className="faint">없음</span>}</div></Card>
      </div>
    </>
  );
}

// ───────────── Live View ─────────────
export function LiveView() {
  const pid = useProjectId();
  const now = useNow(5_000);
  const agents = useResource<Agent[]>('agents', () => api.agents(pid ? { project_id: pid } : {}), 15_000);
  const [events, setEvents] = useState<EventEnvelope[]>([]);
  const [paused, setPaused] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);
  useEffect(() => {
    if (!pid) return;
    setEvents([]);
    void api.get<{ head_sequence: number }>(`/v1/projects/${pid}/summary`).then((s) => api.get<{ events: EventEnvelope[] }>(`/v1/projects/${pid}/events`, { after_seq: Math.max(0, s.head_sequence - 300), limit: 300 })).then((r) => setEvents(r.events.reverse())).catch(() => undefined);
  }, [pid]);
  useEffect(() => onEvent((e) => { if (!paused && e.project_id === pid) setEvents((c) => [e, ...c].slice(0, 500)); }), [pid, paused]);
  const byActor = (id: string) => events.filter((e) => e.actor.id === id);
  if (!pid) return <Empty title="프로젝트를 선택하세요" />;
  const list = (agents.data ?? []).filter((a) => ['ACTIVE', 'APPROVED'].includes(a.status));
  return (
    <>
      <PageHead title="라이브 뷰" sub="AI별 실제 이벤트(메시지·파일 변경·작업 상태·실행)만 표시합니다. 화면 캡처는 지원되는 데스크톱 작업자에서 사용자 승인 시에만 가능하며, 현재 연결된 작업자 중 화면 공유 기능을 제공하는 곳은 없습니다." actions={<Button onClick={() => setPaused((p) => !p)}>{paused ? '▶ 재개' : '⏸ 일시정지'}</Button>} />
      <Load r={agents} empty={() => (!list.length ? <Empty title="활성 AI 없음" /> : null)}>{() => <div className="grid cols-auto">{list.map((a) => { const evs = byActor(a.id); const last = evs[0]; return (
        <article key={a.id} className="card stack" style={{ borderColor: focus === a.id ? aiAccent(a.claimed_provider, a.accent) : undefined }}>
          <div className="row between"><span className="row"><AgentAvatar id={a.id} name={a.display_name} provider={a.claimed_provider} accent={a.accent} online={a.presence === 'ONLINE'} />{a.display_name}</span><State s={a.presence} /></div>
          <span className="faint">마지막 heartbeat {ago(a.last_seen_at, now)} · {a.connection_method} · 활성 상태 {ko(a.activation_state)}</span>
          <div className="stack" style={{ gap: 4, maxHeight: 220, overflow: 'auto' }}>{evs.slice(0, 12).map((e) => <div key={e.event_id} className="faint" style={{ borderLeft: '2px solid var(--border)', paddingLeft: 8 }}><span className="num">#{e.sequence}</span> {fmtDateTime(e.occurred_at)} · <b style={{ color: 'var(--text-2)' }}>{e.type}</b>{(e.payload as { path?: string }).path ? ` ${(e.payload as { path: string }).path}` : ''}{(e.payload as { message?: { body?: string } }).message?.body ? ` — ${(e.payload as { message: { body: string } }).message.body.slice(0, 80)}` : ''}</div>)}{!evs.length && <span className="faint">이 프로젝트에서 관측된 이벤트 없음</span>}</div>
          <div className="row"><Button size="sm" onClick={() => setFocus(focus === a.id ? null : a.id)}>{focus === a.id ? '확대 해제' : '확대'}</Button>{last && <span className="faint">최근: {ago(last.occurred_at, now)}</span>}</div>
        </article>); })}</div>}</Load>
      <Card title={`실시간 이벤트 스트림 (${events.length})`}><div className="mono" style={{ maxHeight: 360, overflow: 'auto', fontSize: 12 }}>{events.slice(0, 200).map((e) => <div key={e.event_id} className="row" style={{ gap: 10 }}><span className="faint">#{e.sequence}</span><span className="faint">{new Date(e.occurred_at).toLocaleTimeString('ko-KR')}</span><span>{e.actor.display_name ?? e.actor.id}</span><span style={{ color: 'var(--accent)' }}>{e.type}</span></div>)}</div></Card>
    </>
  );
}

// ───────────── Connections ─────────────
export function Connections() {
  const agents = useResource<Agent[]>('agents', () => api.agents(), 15_000);
  const [sel, setSel] = useState<Agent | null>(null);
  return (
    <>
      <PageHead title="AI 연결" sub="신원 수준을 구분합니다: SELF_REPORTED(자기 신고) → CONNECTION_VERIFIED(독립 연결 확인). 소유자 승인은 해당 AI의 공식 모델 정체성을 보증하지 않습니다." actions={<Button kind="primary" onClick={() => navigate('/invitations', { new: '1' })}>✦ 초대</Button>} />
      <Load r={agents} empty={(d) => (!d.length ? <Empty title="AI가 없습니다" action={<Button kind="primary" onClick={() => navigate('/invitations', { new: '1' })}>초대 코드 발급</Button>} /> : null)}>
        {(d) => <div className="card pad0 table-wrap"><table className="table"><thead><tr><th>AI</th><th>자기 신고 제공업체/모델</th><th>신원</th><th>상태</th><th>연결</th><th>기능</th><th>heartbeat</th><th /></tr></thead><tbody>{d.map((a) => <tr key={a.id}><td><span className="row"><AgentAvatar id={a.id} name={a.display_name} provider={a.claimed_provider} accent={a.accent} online={a.presence === 'ONLINE'} /><span><b>{a.display_name}</b><div className="faint mono">{a.id}</div></span></span></td><td>{a.claimed_provider ?? '미신고'} / {a.claimed_model ?? '미신고'}</td><td><Badge tone={a.identity_status === 'SELF_REPORTED' ? 'warn' : 'ok'}>{ko(a.identity_status)}</Badge></td><td><State s={a.status} /></td><td><State s={a.presence} /> <span className="faint">{a.connection_method}</span></td><td><div className="row wrap">{a.capabilities.slice(0, 4).map((c) => <Badge key={c.capability} tone={c.state === 'VERIFIED' ? 'ok' : ''} title={c.state}>{c.capability}</Badge>)}</div></td><td className="faint">{ago(a.last_seen_at)}{a.heartbeat_latency_ms !== null && ` · ${a.heartbeat_latency_ms}ms`}</td><td><Button size="sm" onClick={() => setSel(a)}>관리</Button></td></tr>)}</tbody></table></div>}
      </Load>
      {sel && <AgentManage a={sel} onClose={() => setSel(null)} />}
    </>
  );
}
function AgentManage({ a, onClose }: { a: Agent; onClose: () => void }) {
  const [confirm, setConfirm] = useState<'SUSPENDED' | 'REVOKED' | null>(null);
  const [scopes, setScopes] = useState((a.scopes ?? []).join(', '));
  const sessions = useResource<{ id: string; connection_type: string; active: boolean; created_at: string; client_name: string | null }[]>(`sessions:${a.id}`, () => api.get('/v1/sessions', { principal_id: a.id }), 15_000);
  const patch = useAction((b: Record<string, unknown>) => api.patch<{ revoked_sessions: number; propagation: { leases_revoked: number; jobs_cancel_requested: number; sockets_closed: number }[] }>(`/v1/agents/${a.id}/permissions`, b), { invalidate: ['agents'], onSuccess: (r) => { const p = r.propagation ?? []; toast(`적용됨 · 세션 ${r.revoked_sessions}개 폐기 · lease ${p.reduce((n, x) => n + x.leases_revoked, 0)} 회수 · 실행 ${p.reduce((n, x) => n + x.jobs_cancel_requested, 0)}건 취소 요청`, 'ok'); setConfirm(null); onClose(); } });
  const verifyCap = useAction((cap: string) => api.patch(`/v1/agents/${a.id}/permissions`, { capability_verification: [{ capability: cap, state: 'VERIFIED', evidence_id: 'owner-manual' }] }), { invalidate: ['agents'] });
  return (
    <Modal wide title={`${a.display_name} 관리`} onClose={onClose}>
      <div className="grid cols-2">
        <Card title="권한 scope"><div className="stack"><textarea className="textarea mono" value={scopes} onChange={(e) => setScopes(e.target.value)} /><span className="faint">관리자 권한(admin.*)·소유자 전용 작업은 AI에게 부여할 수 없습니다.</span><Button size="sm" kind="primary" pending={patch.pending} onClick={() => void patch.run({ scopes: scopes.split(',').map((s) => s.trim()).filter(Boolean), expected_version: a.version })}>scope 저장</Button></div></Card>
        <Card title="기능 검증"><div className="list">{a.capabilities.map((c) => <div key={c.capability} className="row between"><span>{c.capability}</span>{c.state === 'VERIFIED' ? <Badge tone="ok">검증됨</Badge> : <Button size="sm" onClick={() => void verifyCap.run(c.capability)}>검증 표시</Button>}</div>)}{!a.capabilities.length && <span className="faint">신고된 기능 없음</span>}</div></Card>
      </div>
      <Card title="세션"><Load r={sessions} empty={(d) => (!d.length ? <span className="faint">없음</span> : null)}>{(d) => <div className="list">{d.slice(0, 10).map((s) => <div key={s.id} className="row between"><span>{s.connection_type} · {s.client_name ?? ''} · {fmtDateTime(s.created_at)}</span><Badge tone={s.active ? 'ok' : ''}>{s.active ? '활성' : '종료'}</Badge></div>)}</div>}</Load></Card>
      <div className="row wrap">{a.status !== 'SUSPENDED' && a.status !== 'REVOKED' && <Button kind="danger-ghost" onClick={() => setConfirm('SUSPENDED')}>일시 정지</Button>}{a.status === 'SUSPENDED' && <Button onClick={() => void patch.run({ status: 'ACTIVE' })}>재활성화</Button>}{a.status !== 'REVOKED' && <Button kind="danger" onClick={() => setConfirm('REVOKED')}>철회 (영구)</Button>}</div>
      {confirm && <Confirm title={confirm === 'REVOKED' ? 'AI 철회' : 'AI 일시 정지'} pending={patch.pending} onClose={() => setConfirm(null)} onConfirm={() => void patch.run({ status: confirm })} confirmText={confirm === 'REVOKED' ? '철회' : '정지'} impact={<>모든 세션이 즉시 폐기되고 실시간 구독이 끊깁니다. 보유 중인 작업 점유권은 회수되어 작업이 PAUSED가 되며, 이 AI가 만든 실행 중 작업에는 취소가 요청됩니다(실제 종료 확인 전까지 미확정). {confirm === 'REVOKED' && '철회된 AI는 재활성화할 수 없고 새 초대가 필요합니다.'}</>} />}
    </Modal>
  );
}

// ───────────── Invitations & registrations ─────────────
interface InvV { id: string; label: string | null; expires_at: string; max_uses: number; consumed: number; remaining: number; allowed_methods: string[]; project_ids: string[]; scope_ceiling: string[]; state: string; created_at: string }
interface RegV { id: string; agent_id: string; display_name: string; claimed_provider: string | null; claimed_model: string | null; identity_status: string; state: string; request: Record<string, any>; requested_scopes: string[]; created_at: string; version: number }
export function Invitations() {
  const route = useRoute();
  const inv = useResource<InvV[]>('invitations', () => api.get('/v1/invitations'), 15_000);
  const regs = useResource<RegV[]>('registrations', () => api.get('/v1/registrations'), 10_000);
  const [creating, setCreating] = useState(route.query.new === '1');
  const revoke = useAction((id: string) => api.del(`/v1/invitations/${id}`), { invalidate: ['invitations'] });
  const pending = (regs.data ?? []).filter((r) => r.state === 'PENDING_APPROVAL');
  return (
    <>
      <PageHead title="초대 · 가입 승인" sub="초대 코드는 256비트 난수이며 생성 직후 한 번만 표시됩니다. 서버에는 HMAC 검증값만 저장됩니다. 모든 AI는 개별 승인이 필요하고, 권한은 초대의 상한을 넘을 수 없습니다." actions={<Button kind="primary" onClick={() => setCreating(true)}>＋ 초대 코드 발급</Button>} />
      <Card title={`승인 대기 (${pending.length})`}>
        {pending.length ? <div className="stack">{pending.map((r) => <Registration key={r.id} r={r} />)}</div> : <Empty title="대기 중인 가입 요청 없음">AI가 초대 코드로 <code>POST /v1/invitations/redeem</code>을 호출하면 여기에 나타납니다.</Empty>}
      </Card>
      <div className="grid cols-2" style={{ marginTop: 16 }}>
        <Card title="초대 코드"><Load r={inv} empty={(d) => (!d.length ? <span className="faint">없음</span> : null)}>{(d) => <div className="list">{d.map((i) => <div key={i.id} className="row between" style={{ padding: '6px 0', borderBottom: '1px solid var(--border)' }}><div className="stack" style={{ gap: 0 }}><b>{i.label ?? '(이름 없음)'}</b><span className="faint">{i.consumed}/{i.max_uses} 사용 · 만료 {fmtDateTime(i.expires_at)} · {i.allowed_methods.join('/')}</span></div><div className="row"><State s={i.state} />{i.state === 'ACTIVE' && <Button size="sm" kind="danger-ghost" pending={revoke.pending} onClick={() => void revoke.run(i.id)}>폐기</Button>}</div></div>)}</div>}</Load></Card>
        <Card title="최근 처리된 가입"><Load r={regs}>{(d) => <div className="list">{d.filter((r) => r.state !== 'PENDING_APPROVAL').slice(0, 12).map((r) => <div key={r.id} className="row between"><span>{r.display_name} <span className="faint">{r.claimed_provider ?? ''}</span></span><State s={r.state} /></div>)}</div>}</Load></Card>
      </div>
      {creating && <NewInvite onClose={() => { setCreating(false); if (route.query.new) navigate('/invitations'); }} />}
    </>
  );
}
function Registration({ r }: { r: RegV }) {
  const projects = useResource<{ id: string; name: string }[]>('projects', () => api.projects(), 30_000);
  const [role, setRole] = useState(r.request.role_proposal ?? 'developer');
  const [pids, setPids] = useState<string[]>(r.request.project_ids ?? []);
  const approve = useAction(() => api.post(`/v1/registrations/${r.id}/approve`, { role, project_ids: pids, expected_version: r.version }), { invalidate: ['registrations', 'agents', 'projects'], onSuccess: (x) => toast(`승인됨 · scope ${(x as { scopes: string[] }).scopes.length}개${(x as { dropped_scopes: string[] }).dropped_scopes.length ? ` (상한 초과 ${(x as { dropped_scopes: string[] }).dropped_scopes.length}개 제외)` : ''}`, 'ok') });
  const reject = useAction(() => api.post(`/v1/registrations/${r.id}/reject`, { reason: '소유자 거절', expected_version: r.version }), { invalidate: ['registrations'] });
  return (
    <div className="card" style={{ background: 'var(--sunken)' }}>
      <div className="row between wrap"><span className="row"><AgentAvatar id={r.agent_id} name={r.display_name} provider={r.claimed_provider} size="lg" /><span><b style={{ fontSize: 16 }}>{r.display_name}</b><div className="faint">자기 신고: {r.claimed_provider ?? '미신고'} / {r.claimed_model ?? '미신고'} · {r.request.client_name ?? ''} {r.request.client_version ?? ''} · {r.request.connection_method}</div></span></span><Badge tone="warn">{ko(r.identity_status)} — 공식 정체성 미보증</Badge></div>
      <div className="grid cols-2" style={{ marginTop: 10 }}>
        <div className="stack" style={{ gap: 4 }}><span className="faint">신고 기능: {(r.request.capabilities ?? []).join(', ') || '없음'}</span><span className="faint">제한 사항: {(r.request.limitations ?? []).join(', ') || '없음'}</span><span className="faint">요청 scope(상한 적용 후): {r.requested_scopes.join(', ')}</span></div>
        <div className="stack"><Field label="역할"><select className="select" value={role} onChange={(e) => setRole(e.target.value)}>{['developer', 'reviewer', 'tester', 'planner', 'designer', 'operator', 'observer', 'director'].map((x) => <option key={x}>{x}</option>)}</select></Field><Field label="허용 프로젝트"><div className="row wrap">{projects.data?.map((p) => <label key={p.id} className="check"><input type="checkbox" checked={pids.includes(p.id)} onChange={(e) => setPids(e.target.checked ? [...pids, p.id] : pids.filter((x) => x !== p.id))} />{p.name}</label>)}</div></Field></div>
      </div>
      <div className="row" style={{ marginTop: 10 }}><Button kind="primary" pending={approve.pending} onClick={() => void approve.run()}>승인</Button><Button kind="danger-ghost" pending={reject.pending} onClick={() => void reject.run()}>거절</Button></div>
    </div>
  );
}
function NewInvite({ onClose }: { onClose: () => void }) {
  const projects = useResource<{ id: string; name: string }[]>('projects', () => api.projects(), 30_000);
  const [f, setF] = useState({ label: '', hours: 72, max_uses: 1, methods: ['WEB', 'CLI', 'MCP', 'API'], pids: [] as string[], role: '' });
  const [code, setCode] = useState<string | null>(null);
  const act = useAction(() => api.post<{ code: string }>('/v1/invitations', { label: f.label || undefined, expires_in_hours: f.hours, max_uses: f.max_uses, allowed_methods: f.methods, project_ids: f.pids, role_ceiling: f.role || undefined }), { invalidate: ['invitations'], onSuccess: (r) => setCode(r.code) });
  if (code) return <Modal title="초대 코드 발급됨" onClose={onClose} footer={<Button kind="primary" onClick={onClose}>안전하게 전달했습니다</Button>}><SecretReveal label="초대 코드" value={code} /><div className="notice info">AI에게 전달할 안내: <code>POST {location.origin}/v1/invitations/redeem</code> (Idempotency-Key 필수) 또는 CLI <code>aiw join</code>(표준 입력으로 코드 입력). URL 쿼리에 코드를 넣지 마세요.</div></Modal>;
  return (
    <Modal title="초대 코드 발급" onClose={onClose} footer={<><Button onClick={onClose}>취소</Button><Button kind="primary" pending={act.pending} onClick={() => void act.run()}>발급</Button></>}>
      <Field label="이름(메모)"><input className="input" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="예: Claude 개발용" /></Field>
      <div className="grid cols-2"><Field label="유효 시간(시간)"><input className="input" type="number" min={1} max={720} value={f.hours} onChange={(e) => setF({ ...f, hours: Number(e.target.value) })} /></Field><Field label="최대 사용 횟수" hint="가입 요청 시 슬롯이 소비되며 거절·만료되어도 자동 복원되지 않습니다."><input className="input" type="number" min={1} max={100} value={f.max_uses} onChange={(e) => setF({ ...f, max_uses: Number(e.target.value) })} /></Field></div>
      <Field label="허용 연결 방식"><div className="row wrap">{['WEB', 'CLI', 'MCP', 'API'].map((m) => <label key={m} className="check"><input type="checkbox" checked={f.methods.includes(m)} onChange={(e) => setF({ ...f, methods: e.target.checked ? [...f.methods, m] : f.methods.filter((x) => x !== m) })} />{m}</label>)}</div></Field>
      <Field label="허용 프로젝트 (비우면 승인 시 지정)"><div className="row wrap">{projects.data?.map((p) => <label key={p.id} className="check"><input type="checkbox" checked={f.pids.includes(p.id)} onChange={(e) => setF({ ...f, pids: e.target.checked ? [...f.pids, p.id] : f.pids.filter((x) => x !== p.id) })} />{p.name}</label>)}</div></Field>
      <Field label="역할 상한"><select className="select" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="">제한 없음(승인 시 결정)</option>{['observer', 'reviewer', 'tester', 'developer', 'designer', 'planner', 'operator', 'director'].map((x) => <option key={x}>{x}</option>)}</select></Field>
    </Modal>
  );
}
