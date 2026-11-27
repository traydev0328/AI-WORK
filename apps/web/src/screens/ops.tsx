import { useMemo, useState } from 'react';
import type { Approval, Metric } from '@aiw/sdk';
import { TELEMETRY_CATALOG, TELEMETRY_GROUPS, formatMetric } from '@aiw/protocol';
import { api, applyAppearance, persistUi, toast, ui, useAction, useProjectId, useResource, useStore, type UiState } from '../lib/api';
import { navigate, useRoute } from '../lib/router';
import { ago, bytes, fmtDateTime, ko } from '../lib/format';
import { Badge, Button, Card, Confirm, Empty, ErrorState, Field, Kpi, Load, Modal, PageHead, SecretReveal, Seg, State, Tabs } from '../ui/kit';
import { BarChart, Gauge, Heatmap, LineChart, StatusGrid } from '../ui/charts';
import { LAYOUTS, ReauthModal } from '../shell/Shell';

interface WorkerV { id: string; display_name: string; platform: string; arch: string; trust_state: string; allowed_projects: string[]; capabilities: string[]; isolation: Record<string, unknown>; tool_versions: Record<string, string>; resources: Record<string, number> | null; resources_at: string | null; resources_stale: boolean; last_heartbeat: string | null; online: boolean; bridge_version: string | null; created_at: string; version: number }

export function Compute() {
  const workers = useResource<WorkerV[]>('workers', () => api.get('/v1/workers'), 10_000);
  const tel = useResource('telemetry:PC', () => api.telemetry(undefined, 'PC_COMPUTE'), 15_000);
  return (
    <>
      <PageHead title="컴퓨트" sub="PC 자원은 PC Bridge가 실제로 측정한 값만 표시합니다. 센서를 읽을 수 없는 값(GPU·온도 등)은 0이 아니라 미확인이며, 120초가 지나면 stale로 표시합니다. 스케줄러는 유료 VM을 임의로 생성하지 않습니다." actions={<Button onClick={() => navigate('/devices')}>PC Bridge 관리 →</Button>} />
      <div className="grid cols-4">{['pc_compute_01', 'pc_compute_02', 'pc_compute_03'].map((id) => { const m = tel.data?.metrics.find((x) => x.metric_id === id); return <Kpi key={id} label={TELEMETRY_CATALOG.find((c) => c.metric_id === id)!.display_name} value={m?.value} sub={m?.note} />; })}<Kpi label="격리 검증 작업자" value={workers.data?.filter((w) => (w.isolation as { verified?: boolean }).verified).length} sub="신뢰되지 않는 코드는 격리 없이는 실행 거절" /></div>
      <Load r={workers} empty={(d) => (!d.length ? <Empty title="연결된 작업자 없음" action={<Button kind="primary" onClick={() => navigate('/devices')}>PC 페어링</Button>}>PC Bridge(aiw-bridge)를 설치하고 페어링 코드로 등록하면 실제 측정값이 표시됩니다.</Empty> : null)}>
        {(d) => <div className="grid cols-2" style={{ marginTop: 16 }}>{d.map((w) => { const r = w.resources ?? {}; const ramPct = r.ram_used_bytes && r.ram_total_bytes ? (r.ram_used_bytes / r.ram_total_bytes) * 100 : null; return (
          <Card key={w.id} title={<><span className={`dot ${w.online ? 'ok' : ''}`} />{w.display_name}</>} actions={<><State s={w.trust_state} />{w.resources_stale && <Badge tone="warn">stale</Badge>}</>}>
            <div className="grid cols-3"><Gauge label="CPU" value={w.resources_stale ? null : r.cpu_percent ?? null} /><Gauge label="RAM" value={w.resources_stale ? null : ramPct} /><Gauge label="GPU" value={w.resources_stale ? null : r.gpu_percent ?? null} /></div>
            <div className="faint">{w.platform}/{w.arch} · bridge {w.bridge_version ?? '—'} · 측정 {ago(w.resources_at)} · RAM 여유 {bytes(r.ram_free_bytes ?? null)}</div>
            <div className="row wrap" style={{ marginTop: 6 }}>{w.capabilities.map((c) => <Badge key={c}>{c}</Badge>)}<Badge tone={(w.isolation as { verified?: boolean }).verified ? 'ok' : 'warn'}>{(w.isolation as { verified?: boolean }).verified ? '격리 검증됨' : '격리 미검증'}</Badge></div>
          </Card>); })}</div>}
      </Load>
    </>
  );
}

export function Devices() {
  const workers = useResource<WorkerV[]>('workers', () => api.get('/v1/workers'), 10_000);
  const projects = useResource<{ id: string; name: string }[]>('projects', () => api.projects(), 30_000);
  const [pair, setPair] = useState(false);
  const [sel, setSel] = useState<string[]>([]);
  const [code, setCode] = useState<{ code: string; expires_at: string } | null>(null);
  const [revoke, setRevoke] = useState<WorkerV | null>(null);
  const create = useAction(() => api.post<{ code: string; expires_at: string }>('/v1/workers/pairings', { label: 'web', project_ids: sel }), { onSuccess: setCode });
  const patch = useAction((id: string, b: Record<string, unknown>) => api.patch(`/v1/workers/${id}`, b), { invalidate: ['workers'], onSuccess: () => { toast('적용했습니다', 'ok'); setRevoke(null); } });
  return (
    <>
      <PageHead title="PC Bridge 관리" sub="Bridge는 외부 인바운드 포트를 열지 않고 Cloudflare로 outbound 연결만 합니다. 페어링 코드는 10분 일회용이며 기기 키는 Windows 자격 증명 관리자에 저장됩니다. 로컬 중지(aiw-bridge stop / 트레이)는 항상 우선합니다." actions={<Button kind="primary" onClick={() => setPair(true)}>＋ PC 페어링</Button>} />
      <Load r={workers} empty={(d) => (!d.length ? <Empty title="등록된 기기 없음">Windows PC에 AIWorkstationBridge를 설치한 뒤 <code>aiw-bridge enroll</code>을 실행하고 페어링 코드를 입력하세요(docs/WINDOWS_BUILD.md).</Empty> : null)}>
        {(d) => <div className="card pad0 table-wrap"><table className="table"><thead><tr><th>기기</th><th>상태</th><th>허용 프로젝트</th><th>도구</th><th>heartbeat</th><th /></tr></thead><tbody>{d.map((w) => <tr key={w.id}><td><b>{w.display_name}</b><div className="faint mono">{w.id} · {w.platform}/{w.arch}</div></td><td><State s={w.trust_state} /> {w.online ? <Badge tone="ok">온라인</Badge> : <Badge>오프라인</Badge>}</td><td>{w.allowed_projects.length}</td><td className="faint">{Object.entries(w.tool_versions).slice(0, 4).map(([k, v]) => `${k} ${v}`).join(', ') || '—'}</td><td className="faint">{ago(w.last_heartbeat)}</td><td className="row">{w.trust_state === 'ACTIVE' ? <Button size="sm" kind="danger-ghost" onClick={() => void patch.run(w.id, { trust_state: 'SUSPENDED' })}>정지</Button> : w.trust_state === 'SUSPENDED' && <Button size="sm" onClick={() => void patch.run(w.id, { trust_state: 'ACTIVE' })}>재개</Button>}{w.trust_state !== 'REVOKED' && <Button size="sm" kind="danger" onClick={() => setRevoke(w)}>철회</Button>}</td></tr>)}</tbody></table></div>}
      </Load>
      {pair && <Modal title="PC 페어링" onClose={() => { setPair(false); setCode(null); }} footer={code ? <Button kind="primary" onClick={() => { setPair(false); setCode(null); }}>완료</Button> : <><Button onClick={() => setPair(false)}>취소</Button><Button kind="primary" disabled={!sel.length} pending={create.pending} onClick={() => void create.run()}>코드 발급</Button></>}>
        {code ? <><SecretReveal label={`페어링 코드 (만료 ${fmtDateTime(code.expires_at)})`} value={code.code} warn="10분 안에 PC에서 aiw-bridge enroll을 실행하고 이 코드를 입력하세요. 한 번 사용되면 무효가 됩니다." /><pre className="secret-box">aiw-bridge enroll --server {location.origin}</pre></> : <Field label="이 PC가 작업할 수 있는 프로젝트"><div className="stack">{projects.data?.map((p) => <label key={p.id} className="check"><input type="checkbox" checked={sel.includes(p.id)} onChange={(e) => setSel(e.target.checked ? [...sel, p.id] : sel.filter((x) => x !== p.id))} />{p.name}</label>)}</div></Field>}
      </Modal>}
      {revoke && <Confirm title="기기 철회" pending={patch.pending} onClose={() => setRevoke(null)} onConfirm={() => void patch.run(revoke.id, { trust_state: 'REVOKED' })} impact="이 기기의 키가 즉시 무효화되어 새 작업을 받을 수 없습니다. 실행 중 작업은 lease 만료 후 STOP_UNCONFIRMED로 표시될 수 있습니다. 다시 사용하려면 새 페어링이 필요합니다." confirmText="철회" />}
    </>
  );
}

export function Analytics() {
  const pid = useProjectId();
  const [group, setGroup] = useState(TELEMETRY_GROUPS[0]);
  const [days, setDays] = useState('14');
  const [scope, setScope] = useState<'project' | 'all'>('project');
  const [drill, setDrill] = useState<Metric | null>(null);
  const tel = useResource(`telemetry:${scope === 'project' ? pid : 'all'}:${group}`, () => api.telemetry(scope === 'project' ? pid ?? undefined : undefined, group), 15_000);
  const all = useResource(`telemetry:${scope === 'project' ? pid : 'all'}:ALL`, () => api.telemetry(scope === 'project' ? pid ?? undefined : undefined), 30_000);
  const ts = useResource<{ series: { day: string; type: string; n: number }[]; projection_lag_events: number; stale: boolean }>(`analytics:${pid}:${days}:${scope}`, () => api.get('/v1/analytics/timeseries', { project_id: scope === 'project' ? pid ?? undefined : undefined, days }), 30_000);
  const chart = useMemo(() => {
    const s = ts.data?.series ?? [];
    const daysL = [...new Set(s.map((x) => x.day))].sort();
    const fam = (t: string) => t.split('.')[0];
    const fams = [...new Set(s.map((x) => fam(x.type)))].slice(0, 6);
    return { labels: daysL.map((d) => d.slice(5)), series: fams.map((f) => ({ name: f, values: daysL.map((d) => s.filter((x) => x.day === d && fam(x.type) === f).reduce((n, x) => n + x.n, 0)) })), heat: { rows: fams, cols: daysL.map((d) => d.slice(5)), values: fams.map((f) => daysL.map((d) => s.filter((x) => x.day === d && fam(x.type) === f).reduce((n, x) => n + x.n, 0))) } };
  }, [ts.data]);
  const sum = all.data?.summary;
  return (
    <>
      <PageHead title="분석 · 관제" sub="150개 지표 계약(03_TELEMETRY_CATALOG)을 실제 관측값으로 채웁니다. 각 값에는 단위·기간·출처·정확도(OBSERVED/DERIVED/ESTIMATED/UNKNOWN)를 표시하고, 관측할 수 없는 값은 0이 아니라 '— / 미확인'입니다." actions={<><Seg label="범위" value={scope} onChange={setScope} items={[['project', '현재 프로젝트'], ['all', '전체']]} /><select className="select" style={{ width: 'auto' }} value={days} onChange={(e) => setDays(e.target.value)} aria-label="기간"><option value="7">7일</option><option value="14">14일</option><option value="30">30일</option></select></>} />
      {sum && <div className="grid cols-4"><Kpi label="지표 계약" value={sum.total} /><Kpi label="실측 (OBSERVED)" value={sum.observed} tone="success" /><Kpi label="파생 (DERIVED)" value={sum.derived} /><Kpi label="미확인 (UNKNOWN)" value={sum.unknown} tone="warning" sub="공식 소스 미연결·센서 없음" /></div>}
      <div className="grid cols-2" style={{ marginTop: 16 }}>
        <Card title="일별 이벤트 (D1 투영)" actions={ts.data?.stale ? <Badge tone="warn">투영 지연 {ts.data.projection_lag_events}건</Badge> : <Badge tone="ok">최신</Badge>}><Load r={ts} empty={(d) => (!d.series.length ? <Empty title={d.projection_lag_events ? `D1 투영 대기 ${d.projection_lag_events}건` : '이벤트 없음'} action={d.projection_lag_events && pid ? <Button size="sm" onClick={() => void api.post(`/v1/projects/${pid}/projection/flush`, {}).then(() => ts.reload())}>지금 투영</Button> : undefined}>{d.projection_lag_events ? '권위 원본(DO outbox)에는 기록되어 있으며, 분석용 D1 투영이 아직 따라잡지 못했습니다.' : undefined}</Empty> : null)}>{() => <LineChart labels={chart.labels} series={chart.series} area stacked />}</Load></Card>
        <Card title="이벤트 유형 히트맵"><Load r={ts}>{() => <Heatmap rows={chart.heat.rows} cols={chart.heat.cols} values={chart.heat.values} />}</Load></Card>
      </div>
      <Card title="지표 상태 그리드 (전체 150)">{all.data ? <StatusGrid items={all.data.metrics.map((m) => ({ id: m.metric_id, label: TELEMETRY_CATALOG.find((c) => c.metric_id === m.metric_id)?.display_name ?? m.metric_id, tone: m.accuracy === 'OBSERVED' ? 'ok' : m.accuracy === 'DERIVED' ? 'info' : m.accuracy === 'ESTIMATED' ? 'warn' : '', title: `${formatMetric(m as never)} · ${m.accuracy}` }))} /> : null}<div className="legend" style={{ marginTop: 8 }}><span><i style={{ background: 'var(--success)' }} />OBSERVED</span><span><i style={{ background: 'var(--accent)' }} />DERIVED</span><span><i style={{ background: 'var(--border-strong)' }} />UNKNOWN</span></div></Card>
      <Tabs value={group} onChange={setGroup} items={TELEMETRY_GROUPS.map((g) => [g, g.replace('_', ' ')])} />
      <Load r={tel}>{(d) => <>
        <div className="grid cols-auto" style={{ marginTop: 12 }}>{d.metrics.map((m) => { const def = TELEMETRY_CATALOG.find((c) => c.metric_id === m.metric_id)!; const unknown = m.value === null; return (
          <button key={m.metric_id} className="metric-tile" onClick={() => setDrill(m)} aria-label={`${def.display_name}: ${formatMetric(m as never)}`}>
            <span className="faint ellipsis">{def.display_name}</span>
            <span className={`val ${unknown ? 'unknown' : ''}`}>{formatMetric(m as never)}</span>
            <span className="row" style={{ gap: 6 }}><Badge tone={m.accuracy === 'OBSERVED' ? 'ok' : m.accuracy === 'UNKNOWN' ? '' : 'info'}>{m.accuracy}</Badge><span className="faint ellipsis">{m.source}</span></span>
          </button>); })}</div>
        <Card title="막대 비교 (count 지표)"><BarChart data={d.metrics.filter((m) => m.unit === 'count').slice(0, 12).map((m) => ({ label: TELEMETRY_CATALOG.find((c) => c.metric_id === m.metric_id)!.display_name.replace(/ 수$/, ''), value: m.value }))} /></Card>
      </>}</Load>
      {drill && <Modal title={TELEMETRY_CATALOG.find((c) => c.metric_id === drill.metric_id)!.display_name} onClose={() => setDrill(null)}>
        <div className="kpi"><span className={`v ${drill.value === null ? 'unknown' : ''}`}>{formatMetric(drill as never)}</span></div>
        <table className="table"><tbody>{[['지표 ID', drill.metric_id], ['단위', drill.unit], ['정확도', drill.accuracy], ['출처', drill.source], ['관측 시각', drill.observed_at ?? '—'], ['집계', drill.period], ['비고', drill.note ?? '—'], ['원천 정의', TELEMETRY_CATALOG.find((c) => c.metric_id === drill.metric_id)!.source]].map(([k, v]) => <tr key={k}><th>{k}</th><td>{v}</td></tr>)}</tbody></table>
        <div className="row"><Button onClick={() => navigate('/live')}>원본 이벤트 보기 →</Button><Button onClick={() => navigate('/security')}>감사 로그 →</Button></div>
      </Modal>}
    </>
  );
}

export function Security() {
  const [tab, setTab] = useState<'audit' | 'incidents' | 'stops' | 'budgets'>('audit');
  const audit = useResource<{ seq: number; at: string; actor_kind: string; actor_id: string; action: string; project_id: string | null; decision: string; code: string | null; risk: string | null; result: string | null }[]>('audit', () => api.get('/v1/audit', { limit: 200 }), 15_000);
  const chain = useResource<{ ok: boolean; checked: number; broken_at: number | null }>('audit:chain', () => api.get('/v1/audit/verify'), 60_000);
  const incidents = useResource<{ id: string; severity: string; kind: string; status: string; created_at: string; details: Record<string, unknown> }[]>('incidents', () => api.get('/v1/security/incidents'), 15_000);
  const stops = useResource<{ scope_type: string; scope_id: string; stopped: number; reason: string | null; updated_at: string }[]>('stops', () => api.get('/v1/admin/stops'), 10_000);
  const budgets = useResource<{ resource_type: string; unit: string; period: string; allowance: number | null; used: number; reserved: number; usage_accuracy: string; cost_risk: string; blocked: number; utilisation_pct: number | null }[]>('budgets', () => api.get('/v1/budgets'), 20_000);
  const [resume, setResume] = useState<{ scope_type: string; scope_id: string } | null>(null);
  const [budget, setBudget] = useState<string | null>(null);
  const [allow, setAllow] = useState('');
  const doResume = useAction((key: string) => api.post('/v1/admin/resume', { ...resume, owner_key: key }), { invalidate: ['stops', '', 'projects'], onSuccess: () => { toast('재개했습니다', 'ok'); setResume(null); } });
  const setInc = useAction((id: string, status: string) => api.patch(`/v1/security/incidents/${id}`, { status }), { invalidate: ['incidents'] });
  const saveBudget = useAction((key: string) => api.patch(`/v1/budgets/${budget}`, { allowance: allow === '' ? null : Number(allow), usage_accuracy: allow === '' ? 'UNKNOWN' : 'ESTIMATED', owner_key: key }), { invalidate: ['budgets'], onSuccess: () => { toast('예산을 저장했습니다', 'ok'); setBudget(null); } });
  const active = (stops.data ?? []).filter((s) => s.stopped);
  const denied = (audit.data ?? []).filter((a) => a.decision === 'DENY');
  return (
    <>
      <PageHead title="보안" sub="모든 요청은 독립적으로 인증·인가됩니다(ZERO TRUST). 감사 로그는 해시 체인으로 연결되어 변조를 탐지할 수 있지만, 절대 위변조 불가능하다고 주장하지 않습니다." />
      {active.length > 0 && <div className="notice bad" style={{ marginBottom: 12 }}><div className="stack">{active.map((s) => <div key={s.scope_type + s.scope_id} className="row between"><span>🛑 {s.scope_type}:{s.scope_id} 중지됨 — {s.reason ?? ''} ({fmtDateTime(s.updated_at)})</span><Button size="sm" onClick={() => setResume({ scope_type: s.scope_type, scope_id: s.scope_id })}>재개 (재인증)</Button></div>)}</div></div>}
      <div className="grid cols-4"><Kpi label="감사 체인" value={chain.data?.checked} sub={chain.data ? (chain.data.ok ? '✓ 해시 체인 무결' : `✗ seq ${chain.data.broken_at}에서 불일치`) : ''} tone={chain.data && !chain.data.ok ? 'danger' : undefined} /><Kpi label="최근 차단" value={denied.length} /><Kpi label="미해결 사고" value={incidents.data?.filter((i) => i.status !== 'RESOLVED').length} tone={incidents.data?.some((i) => i.status === 'OPEN') ? 'danger' : undefined} /><Kpi label="활성 중지" value={active.length} /></div>
      <div style={{ marginTop: 16 }}><Tabs value={tab} onChange={setTab} items={[['audit', '감사 로그'], ['incidents', '보안 사고'], ['stops', '중지 상태'], ['budgets', '비용 차단(FREE FIRST)']]} /></div>
      <div style={{ marginTop: 12 }}>
        {tab === 'audit' && <Load r={audit}>{(d) => <div className="card pad0 table-wrap"><table className="table"><thead><tr><th>seq</th><th>시각</th><th>주체</th><th>action</th><th>결정</th><th>위험</th><th>코드/결과</th></tr></thead><tbody>{d.map((a) => <tr key={a.seq}><td className="num">{a.seq}</td><td className="faint">{fmtDateTime(a.at)}</td><td className="mono">{a.actor_kind}:{a.actor_id.slice(-8)}</td><td className="mono">{a.action}</td><td><Badge tone={a.decision === 'DENY' ? 'bad' : a.decision === 'ALLOW' ? 'ok' : ''}>{a.decision}</Badge></td><td>{a.risk ?? ''}</td><td className="faint ellipsis" style={{ maxWidth: 260 }}>{a.code ?? a.result ?? ''}</td></tr>)}</tbody></table></div>}</Load>}
        {tab === 'incidents' && <Load r={incidents} empty={(d) => (!d.length ? <Empty title="보안 사고 없음">연속 로그인 실패, refresh 토큰 재사용 등이 감지되면 기록됩니다.</Empty> : null)}>{(d) => <div className="stack">{d.map((i) => <Card key={i.id} title={<><Badge tone={i.severity === 'high' || i.severity === 'critical' ? 'bad' : 'warn'}>{i.severity}</Badge> {i.kind}</>} actions={<><State s={i.status === 'OPEN' ? 'PENDING' : i.status === 'RESOLVED' ? 'COMPLETED' : 'HELD'} />{i.status !== 'RESOLVED' && <><Button size="sm" onClick={() => void setInc.run(i.id, 'CONTAINED')}>격리됨</Button><Button size="sm" onClick={() => void setInc.run(i.id, 'RESOLVED')}>해결</Button></>}</>}><pre className="mono faint" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{JSON.stringify(i.details, null, 2)}</pre><span className="faint">{fmtDateTime(i.created_at)}</span></Card>)}</div>}</Load>}
        {tab === 'stops' && <Load r={stops} empty={(d) => (!d.length ? <span className="faint">중지 기록 없음</span> : null)}>{(d) => <div className="list">{d.map((s) => <div key={s.scope_type + s.scope_id} className="row between"><span>{s.scope_type}:{s.scope_id} — {s.reason ?? ''}</span><Badge tone={s.stopped ? 'bad' : 'ok'}>{s.stopped ? '중지' : '해제'}</Badge></div>)}</div>}</Load>}
        {tab === 'budgets' && <Load r={budgets}>{(d) => <div className="card pad0 table-wrap"><table className="table"><thead><tr><th>자원</th><th>한도</th><th>사용/예약</th><th>정확도</th><th>과금 위험</th><th>사용률</th><th /></tr></thead><tbody>{d.map((b) => <tr key={b.resource_type}><td><b>{b.resource_type}</b><div className="faint">{b.unit}/{b.period}</div></td><td className="num">{b.allowance ?? '미설정'}</td><td className="num">{b.used} / {b.reserved}</td><td><Badge tone={b.usage_accuracy === 'UNKNOWN' ? 'warn' : 'ok'}>{b.usage_accuracy}</Badge></td><td>{b.cost_risk === 'none' ? '없음' : <Badge tone="warn">{b.cost_risk}</Badge>}</td><td className="num">{b.utilisation_pct === null ? 'N/A' : `${b.utilisation_pct}%`}{b.usage_accuracy === 'UNKNOWN' && b.cost_risk !== 'none' && <div className="faint">자동 실행 보류 중</div>}</td><td><Button size="sm" onClick={() => { setBudget(b.resource_type); setAllow(b.allowance === null ? '' : String(b.allowance)); }}>설정</Button></td></tr>)}</tbody></table></div>}</Load>}
      </div>
      {resume && <ReauthModal purpose={`${resume.scope_type} 중지 해제`} onClose={() => setResume(null)} onDone={(k) => void doResume.run(k)} />}
      {budget && <Modal title={`예산: ${budget}`} onClose={() => setBudget(null)} footer={null}><div className="notice warn">공식 사용량·과금 차단 조건을 계정에서 직접 확인한 뒤 설정하세요. 알림은 하드 캡이 아닙니다. 비워두면 UNKNOWN으로 되돌아가 자동 실행이 보류됩니다.</div><Field label="한도 (비우면 미설정)"><input className="input" value={allow} onChange={(e) => setAllow(e.target.value)} inputMode="decimal" /></Field><BudgetReauth onDone={(k) => void saveBudget.run(k)} /></Modal>}
    </>
  );
}
function BudgetReauth({ onDone }: { onDone: (k: string) => void }) {
  const [k, setK] = useState('');
  return <div className="row"><input className="input mono" type="password" placeholder="소유자 키 (재인증)" value={k} onChange={(e) => setK(e.target.value)} /><Button kind="primary" disabled={k.length < 20} onClick={() => onDone(k)}>저장</Button></div>;
}

export function Approvals() {
  const route = useRoute();
  const [state, setState] = useState('PENDING');
  const r = useResource<Approval[]>(`approvals:${state}`, () => api.approvals(state || undefined), 10_000);
  const [deciding, setDeciding] = useState<{ a: Approval; decision: 'approve' | 'reject' | 'hold' } | null>(null);
  const act = useAction((key: string) => api.decideApproval(deciding!.a.id, { request_hash: deciding!.a.request_hash, decision: deciding!.decision, owner_key: key, reason: '웹 승인 화면' }), { invalidate: ['approvals'], onSuccess: () => { toast('결정을 기록했습니다. 요청한 AI는 같은 요청을 approval_id와 함께 다시 보내야 실행됩니다.', 'ok'); setDeciding(null); } });
  return (
    <>
      <PageHead title="승인" sub="승인은 정규화된 요청 해시·주체·프로젝트에 결합된 일회용입니다. 승인 후 요청 내용이 바뀌면 재승인이 필요하고, 승인으로도 하드 금지(DENY)는 우회할 수 없습니다. 결정에는 소유자 재인증이 필요합니다." actions={<Seg label="상태" value={state} onChange={setState} items={[['PENDING', '대기'], ['APPROVED', '승인됨'], ['CONSUMED', '사용됨'], ['REJECTED', '거절'], ['', '전체']]} />} />
      <Load r={r} empty={(d) => (!d.length ? <Empty title="해당 상태의 승인 요청이 없습니다" /> : null)}>
        {(d) => <div className="stack">{d.map((a) => (
          <Card key={a.id} className="" title={<><Badge tone={a.risk === 'R4' || a.risk === 'R5' ? 'bad' : 'warn'}>{a.risk}</Badge> <span className="mono">{a.action}</span></>} actions={<State s={a.state} />}>
            <div className="grid cols-2" style={{ borderColor: route.query.id === a.id ? 'var(--accent)' : undefined }}>
              <div className="stack" style={{ gap: 4 }}>
                <span>요청자: <b>{a.actor_name ?? a.actor_id}</b></span>
                <span className="faint">프로젝트 {a.project_id ?? '전역'} · 요청 {fmtDateTime(a.created_at)} · 만료 {fmtDateTime(a.expires_at)}</span>
                <span className="faint mono" title={a.request_hash}>요청 해시 {a.request_hash.slice(0, 24)}…</span>
                <span className="faint">예상 영향: {String(a.summary.expected_impact ?? a.summary.note ?? '—')}</span>
                <span className="faint">비용: {String(a.summary.estimated_cost ?? '—')} · 외부 목적지: {JSON.stringify(a.summary.external_destinations ?? [])}</span>
              </div>
              <pre className="mono faint" style={{ margin: 0, whiteSpace: 'pre-wrap', maxHeight: 180, overflow: 'auto', background: 'var(--sunken)', padding: 10, borderRadius: 10 }}>{JSON.stringify(a.summary.args ?? a.summary, null, 2)}</pre>
            </div>
            {['PENDING', 'HELD'].includes(a.state) && <div className="row" style={{ marginTop: 10 }}><Button kind="primary" onClick={() => setDeciding({ a, decision: 'approve' })}>승인</Button><Button onClick={() => setDeciding({ a, decision: 'hold' })}>보류</Button><Button kind="danger-ghost" onClick={() => setDeciding({ a, decision: 'reject' })}>거절</Button></div>}
          </Card>))}</div>}
      </Load>
      {deciding && <ReauthModal purpose={`${deciding.a.action} 요청을 ${deciding.decision === 'approve' ? '승인' : deciding.decision === 'reject' ? '거절' : '보류'}`} onClose={() => setDeciding(null)} onDone={(k) => void act.run(k)} />}
      {act.error && <ErrorState error={act.error} />}
    </>
  );
}

export function Settings() {
  const s = useStore(ui, (x) => x);
  const caps = useResource<Record<string, any>>('caps', () => api.capabilities() as never, 60_000);
  const set = <K extends keyof UiState>(k: K, v: UiState[K]) => { ui.set({ [k]: v } as Partial<UiState>); persistUi(k, String(v)); applyAppearance(); };
  return (
    <>
      <PageHead title="설정" sub="테마·밀도·모션·레이아웃은 이 기기에만 저장됩니다. 서버 정책(권한·예산·자율성)은 서버에서 버전 관리됩니다." />
      <div className="grid cols-2">
        <Card title="외관"><div className="stack">
          <Field label="테마"><Seg label="테마" value={s.theme} onChange={(v) => set('theme', v)} items={[['system', '시스템'], ['light', 'White'], ['dark', 'Midnight']]} /></Field>
          <Field label="밀도"><Seg label="밀도" value={s.density} onChange={(v) => set('density', v)} items={[['compact', '촘촘'], ['normal', '보통'], ['comfortable', '여유']]} /></Field>
          <Field label="모션" hint="OS의 '동작 줄이기' 설정도 자동으로 반영됩니다."><Seg label="모션" value={s.motion} onChange={(v) => set('motion', v)} items={[['on', '켜기'], ['off', '끄기']]} /></Field>
        </div></Card>
        <Card title="레이아웃 프리셋"><div className="row wrap">{LAYOUTS.map((l) => <Button key={l} kind={s.layout === l ? 'primary' : ''} size="sm" onClick={() => set('layout', l)}>{l}</Button>)}</div><p className="faint">SIMPLE·DIRECTOR·SECURITY 등은 메뉴 구성을 목적에 맞게 줄입니다. 3440×1440 울트라와이드에서는 검사 패널이 넓어지고 코드 영역 폭은 제한됩니다.</p></Card>
        <Card title="서버 기능 (capabilities)"><Load r={caps}>{(c) => <table className="table"><tbody><tr><th>API</th><td>{c.api_version} · protocol {c.protocol_version} · server {c.server_version}</td></tr><tr><th>환경</th><td>{c.environment}</td></tr><tr><th>MCP</th><td className="mono">{c.mcp.url} ({c.mcp.tools} tools · {c.mcp.protocol_versions.join(', ')})</td></tr>{Object.entries(c.features as Record<string, boolean>).map(([k, v]) => <tr key={k}><th>{k}</th><td>{v ? <Badge tone="ok">켜짐</Badge> : <Badge>꺼짐</Badge>}</td></tr>)}</tbody></table>}</Load></Card>
        <Card title="연결 안내"><div className="stack faint"><span>REST: <code>{location.origin}/v1</code> · OpenAPI: <a href="/openapi.json">/openapi.json</a></span><span>MCP: <code>{location.origin}/mcp</code> (OAuth 2.1 + PKCE)</span><span>CLI: <code>aiw join --server {location.origin}</code></span><span>문서: docs/MCP_SETUP.md · docs/CLI_GUIDE.md · docs/SDK_GUIDE.md</span></div></Card>
      </div>
    </>
  );
}
export { ko };
