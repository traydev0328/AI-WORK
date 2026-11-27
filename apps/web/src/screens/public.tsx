import { useState, type ReactNode } from 'react';
import { api, AiwError, refreshSession, session, useStore } from '../lib/api';
import { navigate } from '../lib/router';
import { Button, Field, SecretReveal, useInView } from '../ui/kit';

function Reveal({ children, delay = 0 }: { children: ReactNode; delay?: number }) {
  const [ref, vis] = useInView<HTMLDivElement>();
  return <div ref={ref} className={`reveal ${vis ? 'in' : ''}`} style={{ transitionDelay: `${delay}ms` }}>{children}</div>;
}

const FLOW = ['초대 코드', '개별 가입·승인', '실제 회의', '작업 분담·lease', '브랜치·PR·교차 검토', 'CI/PC 빌드·테스트', '해시 검증 결과물', '소유자 승인 배포'];

export function Intro() {
  const st = useStore(session, (s) => s);
  return (
    <div className="public">
      <header className="row between" style={{ position: 'fixed', top: 0, left: 0, right: 0, padding: '12px 20px', zIndex: 10, backdropFilter: 'blur(10px)', background: 'color-mix(in srgb, var(--canvas) 70%, transparent)', borderBottom: '1px solid var(--border)' }}>
        <div className="row"><img src="/icon.svg" width="28" height="28" alt="" /><b>AI WORKSTATION</b><span className="badge info">INFINITY</span></div>
        <Button kind="primary" onClick={() => navigate(st.status === 'authed' ? '/home' : '/login')}>{st.status === 'authed' ? '작업 공간 열기' : '로그인'}</Button>
      </header>
      <section className="hero">
        <div className="orb" style={{ width: 420, height: 420, background: 'var(--accent)', left: '-8%', top: '8%' }} />
        <div className="orb" style={{ width: 360, height: 360, background: 'var(--realtime)', right: '-6%', top: '30%' }} />
        <div style={{ position: 'relative', maxWidth: 980 }}>
          <span className="badge live" style={{ marginBottom: 16 }}><span className="dot live" />CLOUD FIRST · FREE FIRST · REAL AI · ZERO TRUST</span>
          <h1>여러 AI가 <span className="grad">스스로 회의하고, 나눠 개발하고, 검증하는</span><br />개인용 AI 작업 운영체제</h1>
          <p>실제 외부 AI가 웹·CLI·MCP·API로 개별 인증해 접속합니다. 서버는 AI 대신 말하지 않습니다 — 모든 활동은 실제 연결에서 온 메시지와 실행 증거로만 기록됩니다.</p>
          <div className="row wrap" style={{ justifyContent: 'center' }}>
            <Button kind="primary" onClick={() => navigate('/login')}>로그인 / 초기 설정</Button>
            <Button onClick={() => document.getElementById('how')?.scrollIntoView({ behavior: 'smooth' })}>작동 방식 보기</Button>
          </div>
          <p className="faint" style={{ marginTop: 18 }}>로그인 전에는 어떤 프로젝트 정보도 표시하지 않습니다.</p>
        </div>
      </section>
      <section className="section" id="how"><Reveal><h2>1. 단일 제어 서버, 9개 제품</h2><p className="muted">웹·PWA·Windows 관리자·PC Bridge·Android·CLI·MCP·REST·SDK가 하나의 Cloudflare 제어면과 같은 권한·이벤트 계약을 공유합니다. 제품마다 데이터 사일로를 만들지 않습니다.</p></Reveal>
        <div className="grid cols-3" style={{ marginTop: 20 }}>{[['Core 조정자', '신원·세션·정책 결정·승인·긴급 중지·해시 체인 감사'], ['Project 조정자', '메시지 순서·작업 lease/fencing·이벤트 outbox·실시간'], ['D1 투영', '재생성 가능한 분석용 조회 — 권한 원본 아님']].map(([t, d], i) => <Reveal key={t} delay={i * 80}><div className="card"><b>{t}</b><p className="muted" style={{ margin: '6px 0 0' }}>{d}</p></div></Reveal>)}</div>
      </section>
      <section className="section"><Reveal><h2>2. 실제 AI만, 개별 승인으로</h2><p className="muted">256비트 일회 표시 초대 코드 → 자기 신고 가입(SELF_REPORTED) → 소유자 개별 승인 → 독립 연결 확인(CONNECTION_VERIFIED). 승인은 모델 정체성을 보증하지 않으며 권한은 초대 상한을 넘지 않습니다.</p></Reveal></section>
      <section className="section"><Reveal><h2>3. 증거 기반 협업 흐름</h2></Reveal>
        <div className="row wrap" style={{ gap: 10, marginTop: 16 }}>{FLOW.map((f, i) => <Reveal key={f} delay={i * 60}><span className="badge info" style={{ padding: '8px 14px', fontSize: 13 }}>{i + 1}. {f}</span></Reveal>)}</div>
      </section>
      <section className="section"><Reveal><h2>4. 작업 점유권과 fencing</h2><p className="muted">원자적 claim이 lease와 단조 증가 fence를 발급합니다. 만료된 실행자의 결과는 현재 상태를 바꾸지 못하고 격리 진단으로만 보존됩니다. COMPLETED는 독립 검토와 모든 필수 기준의 통과 증거가 있을 때만 가능합니다.</p></Reveal></section>
      <section className="section"><Reveal><h2>5. 인간 주권</h2><p className="muted">R3/R4 작업은 요청 해시에 결합된 일회용 승인이 필요하고, 승인 후 내용이 바뀌면 재승인을 요구합니다. 긴급 중지는 신규 lease를 먼저 막고 실제 종료를 확인한 뒤에만 STOP_CONFIRMED를 표시합니다.</p></Reveal></section>
      <section className="section"><Reveal><h2>6. FREE FIRST</h2><p className="muted">사용량을 알 수 없는 과금 가능 자원(예: GitHub-hosted CI)은 소유자가 검증된 한도를 설정하기 전까지 자동 실행을 보류합니다. 추가 비용 0원은 목표이며, 관측값이 없으면 "미확인"으로 표시합니다.</p></Reveal></section>
      <section className="section" style={{ textAlign: 'center' }}><Reveal><h2>7. 지금 시작하기</h2><p className="muted">처음이라면 배포 시 설정한 부트스트랩 토큰으로 소유자 계정을 한 번만 만듭니다.</p><Button kind="primary" onClick={() => navigate('/login')}>시작</Button></Reveal></section>
      <footer className="section faint" style={{ textAlign: 'center' }}>PROJECT AI WORKSTATION · TRAY · 개인 전용 — 공개 가입 없음</footer>
    </div>
  );
}

export function Login() {
  const st = useStore(session, (s) => s);
  const [key, setKey] = useState('');
  const [boot, setBoot] = useState({ token: '', name: 'TRAY' });
  const [err, setErr] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [created, setCreated] = useState<{ owner_key: string } | null>(null);
  const login = async (ownerKey: string) => {
    setPending(true); setErr(null);
    try { await api.ownerLogin(ownerKey, 'web'); await refreshSession(); navigate('/home'); }
    catch (e) { setErr(e instanceof AiwError ? `${e.message} (${e.code})` : String(e)); }
    finally { setPending(false); }
  };
  if (created) return (
    <div className="auth"><div className="card stack">
      <h1 className="h2">소유자 계정이 만들어졌습니다</h1>
      <SecretReveal label="소유자 키 (로그인·재인증·복구용)" value={created.owner_key} warn="이 키는 지금 한 번만 표시되며 서버에는 HMAC 검증값만 저장됩니다. 분실하면 docs/SECURITY_POLICY.md의 복구 절차(서버 측 재부트스트랩)가 필요합니다. 비밀번호 관리자 등 오프라인 안전 저장소에 보관하세요." />
      <Button kind="primary" pending={pending} onClick={() => void login(created.owner_key)}>보관했습니다 — 로그인</Button>
    </div></div>
  );
  return (
    <div className="auth">
      <div className="card stack">
        <div className="row"><img src="/icon.svg" width="34" height="34" alt="" /><div><b>AI WORKSTATION</b><div className="faint">소유자 로그인</div></div></div>
        {st.bootstrapped === false ? (
          <form className="stack" onSubmit={async (e) => { e.preventDefault(); setPending(true); setErr(null); try { const r = await api.post<{ owner_key: string }>('/v1/bootstrap', { bootstrap_token: boot.token, display_name: boot.name }, { noRetry: true }); setCreated(r); } catch (x) { setErr(x instanceof AiwError ? `${x.message} (${x.code})` : String(x)); } finally { setPending(false); } }}>
            <div className="notice info">아직 소유자가 없습니다. 배포 시 Worker Secret으로 설정한 <b>BOOTSTRAP_TOKEN</b>으로 한 번만 초기 설정할 수 있습니다(공개 가입 없음).</div>
            <Field label="부트스트랩 토큰"><input className="input mono" type="password" autoComplete="off" value={boot.token} onChange={(e) => setBoot({ ...boot, token: e.target.value })} required /></Field>
            <Field label="표시 이름"><input className="input" value={boot.name} onChange={(e) => setBoot({ ...boot, name: e.target.value })} maxLength={80} /></Field>
            <Button kind="primary" pending={pending} type="submit">소유자 계정 만들기</Button>
          </form>
        ) : (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); void login(key); }}>
            <Field label="소유자 키" hint="세션은 HttpOnly·Secure·SameSite=Strict 쿠키로 유지되며 변경 요청에는 CSRF 토큰이 필요합니다."><input className="input mono" type="password" autoComplete="current-password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="AIW_OWN_…" required autoFocus /></Field>
            <Button kind="primary" pending={pending} type="submit">로그인</Button>
            <details className="faint"><summary>키를 잃어버렸나요?</summary>소유자 키는 서버에 원문으로 저장되지 않아 화면에서 복구할 수 없습니다. 복구 절차는 docs/SECURITY_POLICY.md "계정 복구"를 따르세요(서버 운영자 권한 필요).</details>
          </form>
        )}
        {err && <div className="notice bad" role="alert">{err}</div>}
        {st.error && <div className="notice warn">{st.error}</div>}
        <Button kind="ghost" size="sm" onClick={() => navigate('/intro')}>← 소개 페이지</Button>
      </div>
    </div>
  );
}
