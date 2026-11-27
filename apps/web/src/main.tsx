import { StrictMode, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/aurora.css';
import { applyAppearance, connectRealtime, refreshSession, session, ui, useStore } from './lib/api';
import { match, navigate, useRoute } from './lib/router';
import { Shell, NAV } from './shell/Shell';
import { Skeleton, Toasts } from './ui/kit';
import { Intro, Login } from './screens/public';
import { Home, Projects } from './screens/home';
import { Meetings, Messenger } from './screens/messenger';
import { TaskCenter } from './screens/tasks';
import { Artifacts, Builds, GitHub, IDE, Terminals } from './screens/dev';
import { Connections, Invitations, LiveView, Office } from './screens/ai';
import { Memory, Schedule, Storage, TimeMachine } from './screens/data';
import { Analytics, Approvals, Compute, Devices, Security, Settings } from './screens/ops';

const SCREENS: { pattern: string; title: string; el: () => ReactNode; flush?: boolean }[] = [
  { pattern: '/home', title: '홈', el: () => <Home /> },
  { pattern: '/messenger', title: '메신저', el: () => <Messenger />, flush: true },
  { pattern: '/meetings', title: '회의', el: () => <Meetings /> },
  { pattern: '/meetings/:id', title: '회의', el: () => <Meetings /> },
  { pattern: '/projects', title: '프로젝트', el: () => <Projects /> },
  { pattern: '/tasks', title: '작업 센터', el: () => <TaskCenter /> },
  { pattern: '/tasks/:id', title: '작업 센터', el: () => <TaskCenter /> },
  { pattern: '/ide', title: '클라우드 IDE', el: () => <IDE />, flush: true },
  { pattern: '/terminals', title: '터미널 매트릭스', el: () => <Terminals /> },
  { pattern: '/github', title: 'GitHub', el: () => <GitHub /> },
  { pattern: '/builds', title: '빌드 센터', el: () => <Builds kind="build" /> },
  { pattern: '/tests', title: '테스트 센터', el: () => <Builds kind="test" /> },
  { pattern: '/artifacts', title: '결과물', el: () => <Artifacts /> },
  { pattern: '/office', title: 'AI 사무실', el: () => <Office /> },
  { pattern: '/live', title: '라이브 뷰', el: () => <LiveView /> },
  { pattern: '/connections', title: 'AI 연결', el: () => <Connections /> },
  { pattern: '/invitations', title: '초대·가입 승인', el: () => <Invitations /> },
  { pattern: '/memory', title: '공동 기억', el: () => <Memory /> },
  { pattern: '/storage', title: '저장소', el: () => <Storage /> },
  { pattern: '/timemachine', title: '타임머신', el: () => <TimeMachine /> },
  { pattern: '/schedule', title: '예약', el: () => <Schedule /> },
  { pattern: '/compute', title: '컴퓨트', el: () => <Compute /> },
  { pattern: '/devices', title: 'PC Bridge 관리', el: () => <Devices /> },
  { pattern: '/analytics', title: '분석·관제', el: () => <Analytics /> },
  { pattern: '/security', title: '보안', el: () => <Security /> },
  { pattern: '/approvals', title: '승인', el: () => <Approvals /> },
  { pattern: '/settings', title: '설정', el: () => <Settings /> },
];
void NAV;

function App() {
  const route = useRoute();
  const st = useStore(session, (s) => s);
  const pid = useStore(ui, (s) => s.projectId);
  useEffect(() => { applyAppearance(); void refreshSession(); }, []);
  useEffect(() => { if (st.status === 'authed') connectRealtime(pid); }, [st.status, pid]);
  useEffect(() => {
    if (st.status === 'unknown') return;
    if (st.status === 'anonymous' && !['/intro', '/login'].includes(route.path)) navigate(route.path === '/' ? '/intro' : '/login');
    if (st.status === 'authed' && ['/', '/login'].includes(route.path)) navigate('/home');
  }, [st.status, route.path]);
  if (route.path === '/intro') return <Intro />;
  if (st.status === 'unknown') return <div className="auth"><div className="card" style={{ width: 360 }}><Skeleton lines={4} /></div></div>;
  if (route.path === '/login' || st.status === 'anonymous') return <Login />;
  const scr = SCREENS.find((s) => match(s.pattern, route.path));
  if (!scr) return <Shell title="찾을 수 없음"><div className="empty"><h3>페이지를 찾을 수 없습니다</h3><a href="#/home">홈으로</a></div></Shell>;
  return <Shell title={scr.title} flush={scr.flush}>{scr.el()}</Shell>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /><Toasts /></StrictMode>);

if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => { navigator.serviceWorker?.register('/sw.js').catch(() => undefined); });
}
