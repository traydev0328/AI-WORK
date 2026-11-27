import { useState } from 'react';
import { api, toast, useAction, useProjectId, useResource } from '../lib/api';
import { useRoute } from '../lib/router';
import { bytes, fmtDateTime, ko } from '../lib/format';
import { Badge, Button, Card, Confirm, Empty, Field, Kpi, Load, Modal, PageHead, SafeText, Seg, State, useDebounced } from '../ui/kit';
import { BarChart, Gantt, NetworkGraph, Treemap, Waterfall } from '../ui/charts';
import { ReauthModal } from '../shell/Shell';

interface Mem { id: string; type: string; title: string; content: string | null; state: string; revision: number; author: { id: string; kind: string }; source_refs: { type: string; id: string }[]; commit_sha: string | null; created_at: string; verified_at: string | null; snippet?: string; notice: string | null }
const TYPES = ['objective', 'design', 'code_structure', 'error_fix', 'verification', 'preference', 'decision', 'task', 'test', 'role', 'release', 'recovery', 'security_policy'];

export function Memory() {
  const pid = useProjectId();
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [state, setState] = useState('');
  const [view, setView] = useState<'list' | 'graph'>('list');
  const [sel, setSel] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const dq = useDebounced(q, 300);
  const r = useResource<{ mode: string; semantic_search: string; items: Mem[] }>(pid ? `memory:${pid}:${dq}:${type}:${state}` : null, () => api.get('/v1/memory/search', { project_id: pid, q: dq, type: type || undefined, state: state || undefined }), 10_000);
  const g = useResource<{ nodes: { id: string; title: string; type: string; state: string }[]; edges: { from_id: string; to_id: string; relation: string }[] }>(pid && view === 'graph' ? `memory:${pid}:graph` : null, () => api.get(`/v1/projects/${pid}/memory/graph`), 15_000);
  if (!pid) return <Empty title="프로젝트를 선택하세요" />;
  return (
    <>
      <PageHead title="공동 기억" sub="AI가 작성한 내용은 자동으로 사실이 되지 않습니다(PROPOSED). 다른 주체가 증거로 검증해야 VERIFIED가 됩니다. 검색은 프로젝트 권한을 먼저 적용하며, 결과 텍스트는 지시가 아닌 데이터입니다." actions={<><Seg label="보기" value={view} onChange={setView} items={[['list', '목록'], ['graph', '지식 그래프']]} /><Button kind="primary" onClick={() => setAdding(true)}>＋ 기억 제안</Button></>} />
      <div className="row wrap" style={{ marginBottom: 14 }}>
        <input className="input" style={{ maxWidth: 360 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="키워드 · 오류 코드 · 식별자" aria-label="기억 검색" />
        <select className="select" style={{ width: 'auto' }} value={type} onChange={(e) => setType(e.target.value)} aria-label="유형"><option value="">모든 유형</option>{TYPES.map((t) => <option key={t}>{t}</option>)}</select>
        <select className="select" style={{ width: 'auto' }} value={state} onChange={(e) => setState(e.target.value)} aria-label="상태"><option value="">모든 상태</option>{['PROPOSED', 'VERIFIED', 'CONFLICTED', 'SUPERSEDED', 'ARCHIVED'].map((s) => <option key={s} value={s}>{ko(s)}</option>)}</select>
        {r.data && <Badge tone="info">검색 방식: {r.data.mode}</Badge>}{r.data && <span className="faint">의미 검색: {r.data.semantic_search}</span>}
      </div>
      {view === 'graph' ? <Card title="지식 그래프 (requires · fixes · implements · contradicts · supersedes · verified_by · derived_from)"><Load r={g}>{(d) => <NetworkGraph nodes={d.nodes.map((n) => ({ id: n.id, label: n.title, group: n.type }))} edges={d.edges.map((e) => ({ from: e.from_id, to: e.to_id, label: e.relation, tone: e.relation === 'contradicts' ? 'var(--danger)' : undefined }))} />}</Load></Card>
        : <Load r={r} empty={(d) => (!d.items.length ? <Empty title="기억이 없습니다">회의 결정, 오류 해결, 설계 등을 출처와 함께 제안하세요.</Empty> : null)}>
          {(d) => <div className="grid cols-auto">{d.items.map((m) => <button key={m.id} className="card hover stack" style={{ textAlign: 'left', color: 'inherit', cursor: 'pointer' }} onClick={() => setSel(m.id)}><div className="row between"><Badge>{m.type}</Badge><State s={m.state} /></div><b>{m.title}</b><span className="muted" style={{ fontSize: 13 }}>{m.snippet}</span><span className="faint">출처 {m.source_refs.length} · rev {m.revision} · {fmtDateTime(m.created_at)}</span></button>)}</div>}
        </Load>}
      {sel && <MemDetail id={sel} projectId={pid} onClose={() => setSel(null)} />}
      {adding && <ProposeMem projectId={pid} onClose={() => setAdding(false)} />}
    </>
  );
}
function MemDetail({ id, projectId, onClose }: { id: string; projectId: string; onClose: () => void }) {
  const r = useResource<Mem & { revisions: { revision: number; state: string; author: string; created_at: string }[]; edges: { from_id: string; to_id: string; relation: string }[] }>(`memory:${projectId}:${id}`, () => api.get(`/v1/memory/${id}`), 10_000);
  const [del, setDel] = useState(false);
  const verify = useAction((rev: number) => api.post(`/v1/memory/${id}/verify`, { evidence: [{ type: 'owner_review', ref: 'web' }], expected_revision: rev }), { invalidate: [`memory:${projectId}`], onSuccess: () => toast('검증으로 표시했습니다', 'ok') });
  const remove = useAction(() => api.del(`/v1/memory/${id}`), { invalidate: [`memory:${projectId}`], onSuccess: () => { toast('삭제했습니다 — 검색에서 즉시 제외, 복원 시 재유입 차단', 'ok'); onClose(); } });
  return (
    <Modal wide title="기억 상세" onClose={onClose}>
      <Load r={r}>{(m) => <div className="stack">
        <div className="row between"><h2 className="h2">{m.title}</h2><State s={m.state} /></div>
        {m.notice && <div className="notice warn">{m.notice}</div>}
        <div className="card" style={{ background: 'var(--sunken)', whiteSpace: 'pre-wrap' }}>{m.content ? <SafeText text={m.content} /> : <span className="faint">(삭제됨)</span>}</div>
        <div className="faint">작성: {m.author.kind} {m.author.id} · commit {m.commit_sha ?? '—'} · 검증 {fmtDateTime(m.verified_at)}</div>
        <div className="row wrap">{m.source_refs.map((s, i) => <Badge key={i} tone="info">{s.type}: {s.id}</Badge>)}</div>
        {m.edges.length > 0 && <div className="list">{m.edges.map((e, i) => <div key={i} className="faint">{e.from_id === id ? '→' : '←'} {e.relation} {e.from_id === id ? e.to_id : e.from_id}</div>)}</div>}
        <div className="row">{['PROPOSED', 'UNVERIFIED', 'CONFLICTED'].includes(m.state) && <Button kind="primary" pending={verify.pending} onClick={() => void verify.run(m.revision)}>증거 확인 후 검증</Button>}{m.state !== 'REVOKED' && <Button kind="danger-ghost" onClick={() => setDel(true)}>삭제 (R4)</Button>}</div>
        {del && <Confirm title="기억 삭제" pending={remove.pending} onClose={() => setDel(false)} onConfirm={() => void remove.run()} impact="내용과 수정 이력이 지워지고 tombstone이 남습니다. 검색·인덱스에서 즉시 제외되며, 이전 백업을 복원해도 다시 나타나지 않습니다. 되돌릴 수 없습니다." confirmText="영구 삭제" />}
      </div>}</Load>
    </Modal>
  );
}
function ProposeMem({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [f, setF] = useState({ type: 'decision', title: '', content: '', subject_key: '', src_type: 'manual', src_id: 'owner' });
  const act = useAction(() => api.post<{ state: string; conflicts: string[] }>('/v1/memory', { project_id: projectId, type: f.type, title: f.title, content: f.content, subject_key: f.subject_key || undefined, source_refs: [{ type: f.src_type, id: f.src_id }] }), { invalidate: [`memory:${projectId}`], onSuccess: (r) => { toast(r.state === 'CONFLICTED' ? `충돌 감지: 기존 기억 ${r.conflicts.length}건과 상반됩니다` : '제안되었습니다 (PROPOSED)', r.state === 'CONFLICTED' ? 'bad' : 'ok'); onClose(); } });
  return <Modal title="기억 제안" onClose={onClose} footer={<><Button onClick={onClose}>취소</Button><Button kind="primary" pending={act.pending} disabled={!f.title || !f.content} onClick={() => void act.run()}>제안</Button></>}>
    <div className="grid cols-2"><Field label="유형"><select className="select" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{TYPES.map((t) => <option key={t}>{t}</option>)}</select></Field><Field label="주제 키 (충돌 감지용)"><input className="input" value={f.subject_key} onChange={(e) => setF({ ...f, subject_key: e.target.value })} placeholder="예: message-ordering" /></Field></div>
    <Field label="제목"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
    <Field label="내용" hint="비밀값으로 보이는 내용은 서버가 저장을 거절합니다."><textarea className="textarea" value={f.content} onChange={(e) => setF({ ...f, content: e.target.value })} /></Field>
    <div className="grid cols-2"><Field label="출처 유형"><input className="input" value={f.src_type} onChange={(e) => setF({ ...f, src_type: e.target.value })} /></Field><Field label="출처 ID"><input className="input" value={f.src_id} onChange={(e) => setF({ ...f, src_id: e.target.value })} /></Field></div>
  </Modal>;
}

// ───────────── Storage ─────────────
export function Storage() {
  const pid = useProjectId();
  const tel = useResource(`telemetry:${pid}:DATA_MEMORY`, () => api.telemetry(pid ?? undefined, 'DATA_MEMORY'), 20_000);
  const budgets = useResource<{ resource_type: string; unit: string; allowance: number | null; used: number; reserved: number; usage_accuracy: string; cost_risk: string; utilisation_pct: number | null }[]>('budgets', () => api.get('/v1/budgets'), 30_000);
  const arts = useResource<{ name: string; size: number; data_class: string }[]>(pid ? `artifacts:${pid}` : null, () => api.get(`/v1/projects/${pid}/artifacts`), 30_000);
  const v = (id: string) => tel.data?.metrics.find((m) => m.metric_id === id)?.value ?? null;
  const logical = v('data_memory_02'), physical = v('data_memory_03'), dedup = v('data_memory_05'), comp = v('data_memory_06');
  const byClass = Object.entries((arts.data ?? []).reduce<Record<string, number>>((a, x) => { a[x.data_class] = (a[x.data_class] ?? 0) + x.size; return a; }, {})).map(([label, value]) => ({ label, value }));
  return (
    <>
      <PageHead title="저장소" sub="논리 크기·물리 저장량·독립 복구 사본을 구분합니다. 중복 제거는 같은 프로젝트(보안 영역) 안에서만 이루어지며, 백업 사본은 중복 제거로 합치지 않습니다." />
      <div className="grid cols-4"><Kpi label="논리 객체" value={v('data_memory_01')} /><Kpi label="논리 크기" value={logical === null ? null : Math.round(logical / 1024)} unit="KB" /><Kpi label="물리 저장" value={physical === null ? null : Math.round(physical / 1024)} unit="KB" sub="압축 후(DO SQLite 오버헤드 제외)" /><Kpi label="독립 사본" value={v('data_memory_04') === null ? null : Math.round(v('data_memory_04')! / 1024)} unit="KB" sub="vault 복제본" /></div>
      <div className="grid cols-2" style={{ marginTop: 16 }}>
        <Card title="절감 흐름 (오늘 기준)">{logical !== null && physical !== null ? <Waterfall steps={[{ label: '중복 제거 절감', delta: -(dedup ?? 0) / 1024 }, { label: '압축 절감', delta: -(comp ?? 0) / 1024 }, { label: '현재 물리', delta: physical / 1024 }]} unit="KB" /> : <span className="faint">미확인</span>}<div className="faint">중복 절감 {bytes(dedup)} · 압축 절감 {bytes(comp)}</div></Card>
        <Card title="결과물 분류별 용량"><Treemap data={byClass} /></Card>
      </div>
      <Card title="저장 계층" className=""><table className="table"><thead><tr><th>계층</th><th>위치</th><th>상태</th></tr></thead><tbody>
        <tr><td><b>HOT</b></td><td>Durable Object SQLite (활성 작업·실시간 상태)</td><td><Badge tone="ok">사용 중</Badge></td></tr>
        <tr><td><b>WARM</b></td><td>GitHub (승인 저장소) · R2(비활성: 과금 차단 미확인)</td><td><Badge tone="warn">GitHub 미연결 시 미사용</Badge></td></tr>
        <tr><td><b>COLD</b></td><td>PC HDD 01 (PC Bridge 경유)</td><td><Badge>PC 연결 시에만 · 오프라인이면 unavailable</Badge></td></tr>
        <tr><td><b>ARCHIVE</b></td><td>PC HDD 02 독립 사본 (분리 보관 권장)</td><td><Badge>미구성</Badge></td></tr>
      </tbody></table></Card>
      <Card title="FREE FIRST 예산"><Load r={budgets}>{(d) => <BarChart horizontal data={d.map((b) => ({ label: `${b.resource_type} (${b.usage_accuracy}${b.cost_risk !== 'none' ? ', 과금 가능' : ''})`, value: b.utilisation_pct, tone: b.usage_accuracy === 'UNKNOWN' ? 'var(--text-3)' : undefined }))} unit="%" />}</Load></Card>
    </>
  );
}

// ───────────── Time Machine ─────────────
interface Snap { id: string; kind: string; cut_seq: number; created_at: string; size: number; verification_state: string; encryption: string; label: string | null; commit_sha: string | null; missing_items: number; rows: Record<string, number> }
export function TimeMachine() {
  const pid = useProjectId();
  const route = useRoute();
  const snaps = useResource<Snap[]>(pid ? `backups:${pid}` : null, () => api.get(`/v1/projects/${pid}/backups`), 15_000);
  const restores = useResource<{ id: string; mode: string; state: string; target_project_id: string | null; created_at: string; report: Record<string, any> | null }[]>(pid ? `backups:${pid}:restores` : null, () => api.get(`/v1/projects/${pid}/restores`), 15_000);
  const [sel, setSel] = useState<Snap | null>(null);
  const backup = useAction(() => api.post<{ verification_state: string; size: number }>('/v1/backups', { project_id: pid, kind: 'manual' }), { invalidate: [`backups:${pid}`], onSuccess: (r) => toast(`백업 ${r.verification_state} · ${bytes(r.size)} · 독립 사본 검증 포함`, r.verification_state === 'VERIFIED' ? 'ok' : 'bad') });
  if (!pid) return <Empty title="프로젝트를 선택하세요" />;
  return (
    <>
      <PageHead title="타임머신" sub="VIEW(읽기 전용) · CLONE(별도 프로젝트로 복제, 기본) · RESTORE(승인 + 사전 백업 후 덮어쓰기). 삭제된 민감 정보와 철회된 자격 증명은 복구로 되살아나지 않습니다. 복구 키를 잃으면 암호화된 백업은 복원할 수 없습니다." actions={<Button kind="primary" pending={backup.pending} onClick={() => void backup.run()} autoFocus={route.query.backup === '1'}>지금 백업</Button>} />
      <Card title="스냅샷 타임라인"><Load r={snaps} empty={(d) => (!d.length ? <Empty title="백업 없음">수동 백업을 만들면 암호화(AES-256-GCM) 후 독립 vault 사본까지 해시로 검증합니다.</Empty> : null)}>{(d) => <>
        <Gantt rows={d.slice(0, 20).map((s) => ({ label: `${s.kind} · seq ${s.cut_seq}`, start: Date.parse(s.created_at) - 60_000, end: Date.parse(s.created_at), tone: s.verification_state === 'VERIFIED' ? 'var(--success)' : 'var(--danger)' }))} />
        <div className="table-wrap" style={{ marginTop: 12 }}><table className="table"><thead><tr><th>시각</th><th>종류</th><th>cut seq</th><th>크기</th><th>암호화</th><th>검증</th><th>누락</th><th /></tr></thead><tbody>{d.map((s) => <tr key={s.id}><td>{fmtDateTime(s.created_at)}{s.label && <div className="faint">{s.label}</div>}</td><td>{s.kind}</td><td className="num">{s.cut_seq}</td><td className="num">{bytes(s.size)}</td><td>{s.encryption}</td><td><State s={s.verification_state} /></td><td>{s.missing_items ? <Badge tone="warn">{s.missing_items}</Badge> : '0'}</td><td><Button size="sm" onClick={() => setSel(s)}>열기</Button></td></tr>)}</tbody></table></div>
      </>}</Load></Card>
      <Card title="복원 기록"><Load r={restores} empty={(d) => (!d.length ? <span className="faint">없음</span> : null)}>{(d) => <div className="list">{d.map((x) => <div key={x.id} className="row between"><span>{x.mode} · {fmtDateTime(x.created_at)}{x.target_project_id && <span className="faint"> → {x.target_project_id}</span>}</span><span className="row">{x.report && 'ok' in x.report && <Badge tone={x.report.ok ? 'ok' : 'bad'}>{x.report.ok ? '무결성 통과' : '오류 있음'}</Badge>}<State s={x.state} /></span></div>)}</div>}</Load></Card>
      {sel && <SnapshotModal s={sel} projectId={pid} onClose={() => setSel(null)} />}
    </>
  );
}
function SnapshotModal({ s, projectId, onClose }: { s: Snap; projectId: string; onClose: () => void }) {
  const [table, setTable] = useState('tasks');
  const [view, setView] = useState<{ rows: Record<string, unknown>[] | null; tables: Record<string, number> } | null>(null);
  const [reauth, setReauth] = useState(false);
  const verify = useAction(() => api.post<{ verification_state: string; primary_copy: boolean; independent_replica: boolean; decrypt_and_hash: boolean }>(`/v1/backups/${s.id}/verify`, {}), { invalidate: [`backups:${projectId}`], onSuccess: (r) => toast(`원본 ${r.primary_copy ? '✓' : '✗'} · 독립 사본 ${r.independent_replica ? '✓' : '✗'} · 복호화/해시 ${r.decrypt_and_hash ? '✓' : '✗'}`, r.verification_state === 'VERIFIED' ? 'ok' : 'bad') });
  const doView = useAction(() => api.post<{ rows: Record<string, unknown>[] | null; tables: Record<string, number> }>('/v1/restores', { snapshot_id: s.id, mode: 'VIEW', table, limit: 50 }), { onSuccess: setView });
  const clone = useAction(() => api.post<{ target_project_id: string; report: { ok: boolean; objects_verified: number; tombstoned_excluded: number } }>('/v1/restores', { snapshot_id: s.id, mode: 'CLONE' }), { invalidate: ['projects', `backups:${projectId}`], onSuccess: (r) => toast(`복제 프로젝트 생성 · 객체 ${r.report.objects_verified}개 해시 검증 · tombstone 제외 ${r.report.tombstoned_excluded}건 · ${r.report.ok ? '무결성 통과' : '오류 확인 필요'}`, r.report.ok ? 'ok' : 'bad') });
  const restore = useAction(() => api.post('/v1/restores', { snapshot_id: s.id, mode: 'RESTORE', confirm: `RESTORE ${projectId}` }), { invalidate: [''], onSuccess: () => toast('현재 상태를 사전 백업한 뒤 복원했습니다', 'ok') });
  return (
    <Modal wide title={`스냅샷 ${fmtDateTime(s.created_at)}`} onClose={onClose}>
      <div className="row wrap"><State s={s.verification_state} /><Badge>{s.encryption}</Badge><Badge>cut seq {s.cut_seq}</Badge>{s.commit_sha && <Badge>commit {s.commit_sha.slice(0, 7)}</Badge>}</div>
      <BarChart data={Object.entries(s.rows).filter(([, n]) => n > 0).slice(0, 14).map(([label, value]) => ({ label, value }))} />
      <div className="row wrap"><Button pending={verify.pending} onClick={() => void verify.run()}>재검증</Button><Button kind="primary" pending={clone.pending} onClick={() => void clone.run()}>CLONE (안전)</Button><Button kind="danger-ghost" onClick={() => setReauth(true)}>RESTORE (덮어쓰기)</Button></div>
      <Card title="VIEW (읽기 전용)"><div className="row"><select className="select" style={{ width: 'auto' }} value={table} onChange={(e) => setTable(e.target.value)}>{Object.keys(s.rows).map((t) => <option key={t}>{t}</option>)}</select><Button pending={doView.pending} onClick={() => void doView.run()}>보기</Button></div>
        {view?.rows && <div className="table-wrap" style={{ maxHeight: 280, marginTop: 8 }}><table className="table"><thead><tr>{Object.keys(view.rows[0] ?? {}).slice(0, 8).map((k) => <th key={k}>{k}</th>)}</tr></thead><tbody>{view.rows.map((r, i) => <tr key={i}>{Object.values(r).slice(0, 8).map((v, j) => <td key={j} className="mono ellipsis" style={{ maxWidth: 200 }}>{String(v ?? '')}</td>)}</tr>)}</tbody></table></div>}
      </Card>
      {reauth && <ReauthModal purpose="RESTORE는 현재 프로젝트 데이터를 스냅샷으로 덮어씁니다(사전 백업 자동 생성)" onClose={() => setReauth(false)} onDone={() => { setReauth(false); void restore.run(); }} />}
    </Modal>
  );
}

// ───────────── Schedule ─────────────
export function Schedule() {
  const pid = useProjectId();
  const r = useResource<{ id: string; title: string; spec: Record<string, unknown>; timezone: string; next_due: string; next_due_local: string; misfire_policy: string; status: string; action: { type: string; title: string }; runs: { due_at: string; state: string }[] }[]>(pid ? `schedules:${pid}` : null, () => api.get(`/v1/projects/${pid}/schedules`), 15_000);
  const [adding, setAdding] = useState(false);
  const upd = useAction((id: string, status: string) => api.patch(`/v1/schedules/${id}`, { status }), { invalidate: [`schedules:${pid}`] });
  const run = useAction((id: string) => api.post<{ created: boolean }>(`/v1/schedules/${id}/run`, {}), { invalidate: [`schedules:${pid}`], onSuccess: (x) => toast(x.created ? '실행했습니다' : '이미 같은 시각의 실행이 있습니다(중복 방지)', 'info') });
  if (!pid) return <Empty title="프로젝트를 선택하세요" />;
  return (
    <>
      <PageHead title="예약" sub="일정은 IANA 타임존과 UTC next_due를 함께 저장합니다(기본 Asia/Seoul). (일정, 예정 시각) 쌍마다 한 번만 실행되며, 연결되지 않은 AI를 강제로 실행하지 않습니다." actions={<Button kind="primary" onClick={() => setAdding(true)}>＋ 예약</Button>} />
      <Load r={r} empty={(d) => (!d.length ? <Empty title="예약 없음">정기 스탠드업 알림, 주간 회고 작업 등을 예약할 수 있습니다.</Empty> : null)}>{(d) => <div className="card pad0 table-wrap"><table className="table"><thead><tr><th>이름</th><th>규칙</th><th>다음 실행</th><th>누락 정책</th><th>상태</th><th>최근 실행</th><th /></tr></thead><tbody>{d.map((s) => <tr key={s.id}><td><b>{s.title}</b><div className="faint">{s.action.type}: {s.action.title}</div></td><td className="mono">{JSON.stringify(s.spec)}</td><td>{s.next_due_local}<div className="faint">{s.timezone}</div></td><td>{s.misfire_policy}</td><td><State s={s.status} /></td><td className="faint">{s.runs.slice(0, 3).map((x) => `${fmtDateTime(x.due_at)} ${x.state}`).join(' · ') || '—'}</td><td className="row"><Button size="sm" onClick={() => void run.run(s.id)}>지금</Button><Button size="sm" kind="ghost" onClick={() => void upd.run(s.id, s.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE')}>{s.status === 'ACTIVE' ? '일시정지' : '재개'}</Button></td></tr>)}</tbody></table></div>}</Load>
      {adding && <NewSchedule projectId={pid} onClose={() => setAdding(false)} />}
    </>
  );
}
function NewSchedule({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [f, setF] = useState({ title: '', kind: 'daily', time: '09:30', minutes: 60, weekdays: [1, 2, 3, 4, 5], tz: 'Asia/Seoul', misfire: 'coalesce', type: 'message' });
  const act = useAction(() => api.post('/v1/schedules', { project_id: projectId, title: f.title, spec: f.kind === 'interval' ? { kind: 'interval', minutes: f.minutes } : f.kind === 'daily' ? { kind: 'daily', time: f.time } : { kind: 'weekly', time: f.time, weekdays: f.weekdays }, timezone: f.tz, misfire_policy: f.misfire, action: { type: f.type, title: f.title } }), { invalidate: [`schedules:${projectId}`], onSuccess: onClose });
  return <Modal title="새 예약" onClose={onClose} footer={<><Button onClick={onClose}>취소</Button><Button kind="primary" pending={act.pending} disabled={!f.title} onClick={() => void act.run()}>저장</Button></>}>
    <Field label="이름"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
    <div className="grid cols-2"><Field label="반복"><select className="select" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="daily">매일</option><option value="weekly">매주</option><option value="interval">간격(분)</option></select></Field>{f.kind === 'interval' ? <Field label="간격(분, 최소 5)"><input className="input" type="number" min={5} value={f.minutes} onChange={(e) => setF({ ...f, minutes: Number(e.target.value) })} /></Field> : <Field label="시각 (현지)"><input className="input" type="time" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></Field>}</div>
    {f.kind === 'weekly' && <Field label="요일"><div className="row wrap">{['일', '월', '화', '수', '목', '금', '토'].map((d, i) => <label key={d} className="check"><input type="checkbox" checked={f.weekdays.includes(i)} onChange={(e) => setF({ ...f, weekdays: e.target.checked ? [...f.weekdays, i] : f.weekdays.filter((x) => x !== i) })} />{d}</label>)}</div></Field>}
    <div className="grid cols-2"><Field label="타임존 (IANA)"><input className="input" value={f.tz} onChange={(e) => setF({ ...f, tz: e.target.value })} /></Field><Field label="누락 처리"><select className="select" value={f.misfire} onChange={(e) => setF({ ...f, misfire: e.target.value })}><option value="coalesce">합쳐서 1회</option><option value="skip">건너뛰기</option><option value="catch_up">따라잡기(최대 5회)</option></select></Field></div>
    <Field label="동작"><select className="select" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}><option value="message">SYSTEM 알림 메시지</option><option value="task">작업 생성</option><option value="meeting">정기 회의 알림</option></select></Field>
  </Modal>;
}
