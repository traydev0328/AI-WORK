import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, applyAppearance, logout, persistUi, setProject, ui, useAction, useProjectId, useResource, useStore, session, toast } from '../lib/api';
import { navigate, useRoute } from '../lib/router';
import type { Project } from '@aiw/sdk';
import { Button, Confirm, Field, Modal } from '../ui/kit';
import { Icon } from '../ui/icons';

export interface NavEntry { path: string; label: string; icon: string; group: string; keywords?: string }
export const NAV: NavEntry[] = [
  { path: '/home', label: '홈', icon: '⌂', group: '작업' },
  { path: '/messenger', label: '메신저', icon: '✉', group: '작업', keywords: 'chat room message' },
  { path: '/meetings', label: '회의', icon: '◎', group: '작업', keywords: 'meeting decision vote' },
  { path: '/projects', label: '프로젝트', icon: '▦', group: '작업' },
  { path: '/tasks', label: '작업 센터', icon: '☑', group: '작업', keywords: 'task kanban dag' },
  { path: '/ide', label: '클라우드 IDE', icon: '⌨', group: '개발', keywords: 'editor monaco code' },
  { path: '/terminals', label: '터미널 매트릭스', icon: '▤', group: '개발', keywords: 'terminal pty' },
  { path: '/github', label: 'GitHub', icon: '⑂', group: '개발', keywords: 'git pr branch' },
  { path: '/builds', label: '빌드 센터', icon: '⚙', group: '개발' },
  { path: '/tests', label: '테스트 센터', icon: '✓', group: '개발' },
  { path: '/artifacts', label: '결과물', icon: '◫', group: '개발', keywords: 'artifact download' },
  { path: '/office', label: 'AI 사무실', icon: '◇', group: 'AI', keywords: 'office 3d' },
  { path: '/live', label: '라이브 뷰', icon: '◉', group: 'AI' },
  { path: '/connections', label: 'AI 연결', icon: '⚇', group: 'AI', keywords: 'agent connection' },
  { path: '/invitations', label: '초대', icon: '✦', group: 'AI', keywords: 'invite registration' },
  { path: '/memory', label: '공동 기억', icon: '❖', group: '데이터', keywords: 'memory knowledge graph' },
  { path: '/storage', label: '저장소', icon: '◰', group: '데이터' },
  { path: '/timemachine', label: '타임머신', icon: '↺', group: '데이터', keywords: 'backup restore snapshot' },
  { path: '/schedule', label: '예약', icon: '◷', group: '데이터' },
  { path: '/compute', label: '컴퓨트', icon: '▣', group: '운영', keywords: 'cpu gpu worker' },
  { path: '/devices', label: 'PC Bridge', icon: '⇄', group: '운영', keywords: 'bridge pairing device' },
  { path: '/analytics', label: '분석·관제', icon: '▲', group: '운영', keywords: 'telemetry metrics chart' },
  { path: '/security', label: '보안', icon: '⛨', group: '운영', keywords: 'audit incident stop' },
  { path: '/approvals', label: '승인', icon: '✔', group: '운영' },
  { path: '/settings', label: '설정', icon: '⚙', group: '운영', keywords: 'theme layout' },
];
export const LAYOUTS = ['SIMPLE', 'DEVELOPER', 'DIRECTOR', 'OBSERVER', 'ANALYTICS', 'SECURITY', 'OFFICE', 'MOBILE', 'ULTRAWIDE', 'CUSTOM'] as const;
const LAYOUT_NAV: Record<string, string[] | null> = {
  SIMPLE: ['/home', '/messenger', '/tasks', '/approvals', '/settings'],
  DEVELOPER: null, CUSTOM: null, ULTRAWIDE: null,
  DIRECTOR: ['/home', '/messenger', '/meetings', '/projects', '/tasks', '/office', '/connections', '/approvals', '/analytics', '/settings'],
  OBSERVER: ['/home', '/messenger', '/meetings', '/tasks', '/live', '/analytics', '/settings'],
  ANALYTICS: ['/home', '/analytics', '/compute', '/storage', '/builds', '/tests', '/settings'],
  SECURITY: ['/home', '/security', '/approvals', '/connections', '/invitations', '/devices', '/timemachine', '/settings'],
  OFFICE: ['/home', '/office', '/live', '/messenger', '/meetings', '/settings'],
  MOBILE: ['/home', '/messenger', '/tasks', '/approvals', '/settings'],
};

export function Shell({ title, children, inspector, flush }: { title: string; children: ReactNode; inspector?: ReactNode; flush?: boolean }) {
  const route = useRoute();
  const s = useStore(ui, (x) => x);
  const me = useStore(session, (x) => x.me);
  const pid = useProjectId();
  const projects = useResource<Project[]>('projects', () => api.projects(), 30_000);
  const approvals = useResource('approvals', () => api.approvals('PENDING'), 20_000);
  const [palette, setPalette] = useState(false);
  const [stopOpen, setStopOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  useEffect(() => { if (!pid && projects.data?.length) setProject(projects.data[0].id); }, [pid, projects.data]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((v) => !v); }
      if (e.key === 'Escape') setNavOpen(false);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const visible = useMemo(() => { const only = LAYOUT_NAV[s.layout]; return only ? NAV.filter((n) => only.includes(n.path)) : NAV; }, [s.layout]);
  const groups = [...new Set(visible.map((n) => n.group))];
  const pending = approvals.data?.length ?? 0;
  const rtTone = s.realtime === 'open' ? 'ok' : s.realtime === 'reconnecting' || s.realtime === 'connecting' ? 'warn' : s.realtime === 'revoked' ? 'bad' : '';
  const rtLabel = !s.online ? '오프라인' : s.realtime === 'open' ? '실시간 연결' : s.realtime === 'reconnecting' ? '재연결 중' : s.realtime === 'connecting' ? '연결 중' : s.realtime === 'revoked' ? '권한 철회됨' : '실시간 미연결';
  return (
    <div className={`shell ${s.navCollapsed ? 'collapsed' : ''} ${inspector ? 'with-inspector' : ''}`}>
      <a className="skip-link" href="#main">본문으로 건너뛰기</a>
      <nav className={`nav ${navOpen ? 'open' : ''}`} aria-label="주 메뉴">
        <div className="brand"><img src="/icon.svg" width="26" height="26" alt="" /><span className="brand-text">AI WORKSTATION<br /><small>INFINITY</small></span></div>
        <div className="nav-scroll">
          {groups.map((g) => <div key={g}><div className="nav-group">{g}</div>{visible.filter((n) => n.group === g).map((n) => (
            <a key={n.path} className="nav-item" href={`#${n.path}`} aria-current={route.path.startsWith(n.path) ? 'page' : undefined} title={n.label} onClick={() => setNavOpen(false)}>
              <Icon name={n.path.slice(1)} /><span className="nav-label">{n.label}</span>
              {n.path === '/approvals' && pending > 0 && <span className="count" aria-label={`승인 대기 ${pending}건`}>{pending}</span>}
            </a>))}</div>)}
        </div>
        <div className="nav-foot">
          <Button kind="ghost" size="sm" onClick={() => { const v = !s.navCollapsed; ui.set({ navCollapsed: v }); persistUi('navCollapsed', v ? '1' : '0'); }} aria-label="메뉴 접기/펼치기">{s.navCollapsed ? '»' : '« 접기'}</Button>
        </div>
      </nav>
      <header className="bar">
        <MobileMenuButton onClick={() => setNavOpen((v) => !v)} />
        <h1 className="title">{title}</h1>
        <select className="select" style={{ width: 'auto', maxWidth: 220, minHeight: 32 }} aria-label="현재 프로젝트" value={pid ?? ''} onChange={(e) => setProject(e.target.value)}>
          {!projects.data?.length && <option value="">프로젝트 없음</option>}
          {projects.data?.map((p) => <option key={p.id} value={p.id}>{p.name}{p.stopped ? ' (중지됨)' : ''}</option>)}
        </select>
        <div className="spacer" />
        <span className={`badge rt-badge ${rtTone === 'ok' ? 'live' : rtTone}`} aria-label={rtLabel} title={`실시간 이벤트: ${rtLabel}${s.lastEventAt ? ` · 마지막 이벤트 ${new Date(s.lastEventAt).toLocaleTimeString('ko-KR')}` : ''}`}><span className={`dot ${rtTone === 'ok' ? 'live' : rtTone}`} /><span className="rt-label">{rtLabel}</span></span>
        <Button kind="ghost" size="sm" className="hide-mobile" onClick={() => setPalette(true)} aria-label="명령 팔레트 열기"><Icon name="search" size={16} /> 검색 <kbd>Ctrl K</kbd></Button>
        <Button kind="ghost" icon aria-label={`승인 ${pending}건`} onClick={() => navigate('/approvals')} title="승인 요청">{pending ? <b style={{ color: 'var(--danger)' }}>{pending}</b> : <Icon name="approvals" />}</Button>
        <Button kind="ghost" icon className="hide-mobile" aria-label="테마 전환" title="화이트/미드나잇 전환" onClick={() => { const dark = document.documentElement.dataset.theme === 'dark' || (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches); const t = dark ? 'light' : 'dark'; ui.set({ theme: t }); persistUi('theme', t); applyAppearance(); }}><Icon name="theme" /></Button>
        <Button className="stop-btn" size="sm" onClick={() => setStopOpen(true)} aria-label="긴급 중지">■ STOP</Button>
        <Button kind="ghost" size="sm" className="hide-mobile" onClick={() => void logout()} title={me?.principal?.display_name}>로그아웃</Button>
      </header>
      <main className="main" id="main">
        <div className={`page ${flush ? 'flush' : ''}`} key={route.path}>{children}</div>
        {inspector && <aside className="inspector" aria-label="상세 정보">{inspector}</aside>}
      </main>
      <nav className="tabbar" aria-label="하단 탭">
        {[['/home', '홈'], ['/messenger', '대화'], ['/ide', '개발'], ['/connections', 'AI'], ['/settings', '설정']].map(([p, l]) => <button key={p} aria-current={route.path.startsWith(p) ? 'page' : undefined} onClick={() => navigate(p)}><Icon name={p.slice(1)} size={20} />{l}</button>)}
      </nav>
      {palette && <CommandPalette onClose={() => setPalette(false)} projects={projects.data ?? []} />}
      {stopOpen && <StopDialog projectId={pid} onClose={() => setStopOpen(false)} />}
    </div>
  );
}

function MobileMenuButton({ onClick }: { onClick: () => void }) {
  const [mobile, set] = useState(matchMedia('(max-width: 900px)').matches);
  useEffect(() => { const m = matchMedia('(max-width: 900px)'); const f = () => set(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  return mobile ? <Button kind="ghost" icon aria-label="메뉴 열기" onClick={onClick}>☰</Button> : null;
}

function CommandPalette({ onClose, projects }: { onClose: () => void; projects: Project[] }) {
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const items = useMemo(() => {
    const ql = q.toLowerCase();
    const nav = NAV.filter((n) => !q || n.label.toLowerCase().includes(ql) || n.path.includes(ql) || (n.keywords ?? '').includes(ql)).map((n) => ({ k: n.path, label: n.label, hint: '화면', run: () => navigate(n.path) }));
    const proj = projects.filter((p) => !q || p.name.toLowerCase().includes(ql)).map((p) => ({ k: p.id, label: `▦  ${p.name}`, hint: '프로젝트 전환', run: () => setProject(p.id) }));
    const cmds = [
      { k: 'new-task', label: '＋  새 작업 만들기', hint: '명령', run: () => navigate('/tasks', { new: '1' }) },
      { k: 'new-meeting', label: '＋  새 회의 시작', hint: '명령', run: () => navigate('/meetings', { new: '1' }) },
      { k: 'invite', label: '✦  AI 초대 코드 발급', hint: '명령', run: () => navigate('/invitations', { new: '1' }) },
      { k: 'backup', label: '↺  지금 백업', hint: '명령', run: () => navigate('/timemachine', { backup: '1' }) },
    ].filter((c) => !q || c.label.toLowerCase().includes(ql));
    return [...cmds, ...nav, ...proj].slice(0, 30);
  }, [q, projects]);
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal palette" role="dialog" aria-modal="true" aria-label="명령 팔레트">
        <input className="input" autoFocus placeholder="화면, 프로젝트, 명령 검색…" value={q} onChange={(e) => { setQ(e.target.value); setI(0); }} aria-label="명령 검색"
          onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setI((x) => Math.min(items.length - 1, x + 1)); } if (e.key === 'ArrowUp') { e.preventDefault(); setI((x) => Math.max(0, x - 1)); } if (e.key === 'Enter' && items[i]) { items[i].run(); onClose(); } if (e.key === 'Escape') onClose(); }} />
        <div className="list" role="listbox">{items.map((it, k) => <button key={it.k} role="option" aria-selected={k === i} className="list-item" onMouseEnter={() => setI(k)} onClick={() => { it.run(); onClose(); }}><span className="ellipsis" style={{ flex: 1 }}>{it.label}</span><span className="faint">{it.hint}</span></button>)}{!items.length && <div className="empty">결과 없음</div>}</div>
      </div>
    </div>
  );
}

function StopDialog({ projectId, onClose }: { projectId: string | null; onClose: () => void }) {
  const [scope, setScope] = useState<'global' | 'project'>('global');
  const [reason, setReason] = useState('');
  const act = useAction((b: Record<string, unknown>) => api.stop(b as { scope_type: string; scope_id?: string; reason?: string }), { invalidate: ['', 'stops'], onSuccess: (r) => { const x = r as { propagation: { jobs_cancel_requested: number }[] }; toast(`긴급 중지 활성화 — 실행 작업 ${x.propagation.reduce((n, p) => n + p.jobs_cancel_requested, 0)}건 취소 요청`, 'ok'); onClose(); } });
  return (
    <Confirm title="긴급 중지" confirmText="지금 중지" pending={act.pending} onClose={onClose}
      impact={<>신규 작업 점유·실행 명령 발급을 즉시 차단하고, 실행 중인 작업에는 취소를 요청합니다. 실제 종료가 확인되기 전까지는 <b>STOP_PENDING / CANCEL_REQUESTED</b>로 표시됩니다. 읽기는 계속 가능합니다. 재개에는 소유자 재인증이 필요합니다.</>}
      onConfirm={() => void act.run({ scope_type: scope, scope_id: scope === 'project' ? projectId ?? undefined : undefined, reason: reason || '긴급 중지(웹)' })}>
      <Field label="범위"><select className="select" value={scope} onChange={(e) => setScope(e.target.value as 'global' | 'project')}><option value="global">전체 시스템</option><option value="project" disabled={!projectId}>현재 프로젝트만</option></select></Field>
      <Field label="사유 (감사 로그에 기록)"><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="예: 의도하지 않은 대량 실행" /></Field>
    </Confirm>
  );
}

export function ReauthModal({ onDone, onClose, purpose }: { onDone: (ownerKey: string) => void; onClose: () => void; purpose: string }) {
  const [key, setKey] = useState('');
  return (
    <Modal title="재인증 필요" onClose={onClose} footer={<><Button onClick={onClose}>취소</Button><Button kind="primary" disabled={key.length < 20} onClick={() => onDone(key)}>확인</Button></>}>
      <p className="muted" style={{ margin: 0 }}>{purpose} — 고위험 작업이므로 소유자 키로 다시 확인합니다. 키는 저장되지 않으며 이 요청에만 사용됩니다.</p>
      <Field label="소유자 키 (AIW_OWN_…)"><input className="input mono" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} autoFocus /></Field>
    </Modal>
  );
}
