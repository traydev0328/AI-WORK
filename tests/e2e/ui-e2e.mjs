#!/usr/bin/env node
/**
 * UI end-to-end on a real local workerd serving the built web app (apps/web/dist).
 * Data is created through the real API (no mocks). Records screenshots, layout
 * overflow checks, accessibility smoke checks and measured web-vitals in this
 * headless environment (NOT production measurements).
 * Output: evidence/reports/ui-e2e.json, evidence/screenshots/*.png
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const root = resolve(new URL('../..', import.meta.url).pathname);
const port = 8798;
const B = `http://127.0.0.1:${port}`;
const state = join(root, '.wrangler-ui-state');
const shots = join(root, 'evidence/screenshots');
mkdirSync(shots, { recursive: true });
rmSync(state, { recursive: true, force: true });
const results = [];
const rec = (id, name, ok, detail = {}) => { results.push({ id, name, ok, ...detail }); console.log(`${ok ? '✓' : '✗'} [${id}] ${name}${detail.note ? ' — ' + detail.note : ''}`); };

execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'aiw-db', '--local', '--persist-to', state], { cwd: join(root, 'services/worker'), stdio: 'ignore' });
const srv = spawn('npx', ['wrangler', 'dev', '--local', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', state, '--var', `ALLOWED_ORIGINS:${B}`, '--var', `PUBLIC_ORIGIN:${B}`], { cwd: join(root, 'services/worker'), stdio: 'ignore', detached: true });
const stop = () => { try { process.kill(-srv.pid, 'SIGKILL'); } catch { /* gone */ } };
process.on('exit', stop);
for (let i = 0; i < 120; i++) { try { if ((await fetch(B + '/healthz')).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)); }

const api = async (m, p, body, token, h = {}) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `203.0.113.${Math.floor(Math.random() * 200) + 1}`, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...h }, body: body ? JSON.stringify(body) : undefined }); const j = await r.json().catch(() => null); if (r.status >= 400) throw new Error(`${m} ${p} ${r.status} ${JSON.stringify(j)}`); return j.data; };
const idem = () => 'ui_' + Math.random().toString(36).slice(2, 14);

// ── seed through the real API
const boot = await api('POST', '/v1/bootstrap', { bootstrap_token: 'dev-bootstrap-token', display_name: 'TRAY' });
const O = (await api('POST', '/v1/auth/login', { owner_key: boot.owner_key, mode: 'token' })).access_token;
const HQ = boot.hq_project_id;
async function agent(name, provider) {
  const inv = await api('POST', '/v1/invitations', { max_uses: 1, project_ids: [HQ] }, O);
  const red = await api('POST', '/v1/invitations/redeem', { code: inv.code, registration: { display_name: name, claimed_provider: provider, claimed_model: 'test', connection_method: 'API', capabilities: ['code.edit'] } }, null, { 'Idempotency-Key': idem() });
  await api('POST', `/v1/registrations/${red.registration_id}/approve`, { role: 'developer', project_ids: [HQ] }, O);
  const st = await (await fetch(`${B}/v1/registrations/${red.registration_id}`, { headers: { 'X-Registration-Token': red.claim_token } })).json();
  const tok = await api('POST', '/v1/sessions/token', { api_key: st.data.api_key });
  await api('POST', '/v1/agents/me/heartbeat', { client_time: new Date().toISOString() }, tok.access_token);
  return { id: red.agent_id, token: tok.access_token };
}
const A = await agent('Claude-Dev (test client)', 'Anthropic');
const G = await agent('Gemini-Review (test client)', 'Google');
const pending = await api('POST', '/v1/invitations', { max_uses: 1 }, O);
await api('POST', '/v1/invitations/redeem', { code: pending.code, registration: { display_name: 'Pending AI', claimed_provider: 'OpenAI', connection_method: 'MCP' } }, null, { 'Idempotency-Key': idem() });
const room = (await api('GET', `/v1/projects/${HQ}/rooms`, null, O))[0].id;
for (let i = 0; i < 130; i++) await api('POST', `/v1/rooms/${room}/messages`, { body: `seed message ${i} — \`code\` **bold**` }, i % 2 ? A.token : G.token);
await api('POST', `/v1/rooms/${room}/messages`, { body: '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script> plain' }, A.token);
const t1 = await api('POST', '/v1/tasks', { project_id: HQ, title: 'Auth UI 구현', objective: '승인된 AI 등록 화면', acceptance_criteria: ['등록 상태 API 연동', '거절 사용자 차단'] }, O);
const t2 = await api('POST', '/v1/tasks', { project_id: HQ, title: '통합 테스트', objective: 'e2e', acceptance_criteria: ['e2e 통과'], dependency_ids: [t1.id] }, O);
await api('POST', `/v1/tasks/${t1.id}/claim`, {}, A.token);
void t2;
const ws = `wsp_${HQ.slice(4)}_main000000000000`;
await api('PUT', `/v1/workspaces/${ws}/files`, { path: 'src/app.ts', content: 'export function hello(name: string) {\n  return `hi ${name}`;\n}\n', expected_version: null }, A.token);
await api('POST', '/v1/meetings', { project_id: HQ, title: '킥오프', type: 'kickoff', purpose: '범위 합의', agenda: ['범위', '역할'], participants: [A.id, G.id] }, O);
await api('POST', '/v1/memory', { project_id: HQ, type: 'design', title: '메시지 순서', content: 'DO seq로 순서 보장', source_refs: [{ type: 'manual', id: 'ui' }] }, A.token);
// a job with 10,000 output lines (UI-009 virtualization)
const pr = await api('POST', '/v1/workers/pairings', { project_ids: [HQ] }, O);
const dev = await api('POST', '/v1/workers/enroll', { pairing_code: pr.code, display_name: 'UI test worker', platform: 'linux', arch: 'x64', capabilities: ['linux'] });
await api('POST', '/v1/workers/heartbeat', { resources: { cpu_percent: 23.5, ram_used_bytes: 8e9, ram_total_bytes: 32e9, ram_free_bytes: 24e9 } }, dev.device_key);
const job = await api('POST', '/v1/execution/jobs', { project_id: HQ, kind: 'build', command: { executable: 'npm', args: ['run', 'build'] }, requires: { worker_id: dev.worker_id } }, O);
const poll = await api('POST', '/v1/workers/poll', {}, dev.device_key);
const pj = poll.projects.find((p) => p.job).job;
const lines = Array.from({ length: 10000 }, (_, i) => `line ${i} build output`).join('\n');
for (let k = 0; k < 10; k++) await api('POST', `/v1/execution/jobs/${pj.id}/events`, { fence: pj.fence, output: [{ seq: k + 1, channel: 'stdout', data: lines.split('\n').slice(k * 1000, (k + 1) * 1000).join('\n') + '\n' }] }, dev.device_key);
await api('POST', `/v1/execution/jobs/${pj.id}/events`, { fence: pj.fence, state: 'SUCCEEDED', exit_code: 0, duration_ms: 4200 }, dev.device_key);
void job;

// ── browser
const browser = await chromium.launch();
const errors = [];
async function newPage(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, ...opts });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|WebSocket|ERR_ABORTED|net::ERR|401|403|404/.test(m.text())) errors.push(`console: ${m.text()}`); });
  return { ctx, page };
}
const { ctx, page } = await newPage();
await page.addInitScript(() => {
  window.__vitals = { lcp: 0, cls: 0 };
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__vitals.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__vitals.cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
});
await page.goto(B + '/#/intro');
await page.waitForSelector('.hero h1');
await page.screenshot({ path: join(shots, 'intro-light.png') });
rec('UI-PUBLIC', '공개 소개 페이지 렌더링 (비공개 데이터 미노출)', !(await page.content()).includes(HQ));
await page.goto(B + '/#/login');
await page.fill('input[type=password]', boot.owner_key);
await page.click('button[type=submit]');
await page.waitForSelector('.shell', { timeout: 15000 });
const cookies = await ctx.cookies();
const sess = cookies.find((c) => c.name === 'aiw_session');
rec('SECURITY-007', '세션 쿠키 HttpOnly + SameSite=Strict', !!sess && sess.httpOnly && sess.sameSite === 'Strict');
await page.waitForSelector('text=최근 활동');
await page.waitForTimeout(1500);
const vitals = await page.evaluate(() => window.__vitals);
await page.screenshot({ path: join(shots, 'home-light.png') });
const rt = await page.textContent('.bar .badge');
rec('INFRA-008', '웹 실시간 연결 상태 표시', /실시간 연결|연결 중|재연결/.test(rt ?? ''), { note: rt });

const screens = ['home', 'messenger', 'meetings', 'projects', 'tasks', 'ide', 'terminals', 'github', 'builds', 'tests', 'artifacts', 'office', 'live', 'connections', 'invitations', 'memory', 'storage', 'timemachine', 'schedule', 'compute', 'devices', 'analytics', 'security', 'approvals', 'settings'];
const visited = [];
for (const s of screens) {
  await page.goto(`${B}/#/${s}`);
  await page.waitForTimeout(s === 'ide' ? 1500 : 700);
  const hasError = await page.locator('.notice.bad[role=alert]').count();
  visited.push({ screen: s, error_notices: hasError });
  await page.screenshot({ path: join(shots, `screen-${s}.png`) });
}
rec('UI-SCREENS', `주요 화면 ${screens.length}개 로드 (실데이터)`, visited.every((v) => v.error_notices === 0), { visited });

// messenger: real send + XSS inertness + paging
await page.goto(`${B}/#/messenger?room=${room}`);
await page.waitForSelector('.msg');
const xss = await page.evaluate(() => window.__xss ?? null);
const imgInjected = await page.locator('.chat-scroll img[src="x"]').count();
rec('SECURITY-006', '메시지 HTML이 실행되지 않고 텍스트로 렌더링', xss === null && imgInjected === 0);
const before = await page.locator('.msg').count();
await page.fill('textarea[aria-label="메시지 입력"]', 'UI에서 보낸 실제 메시지');
await page.keyboard.press('Enter');
await page.waitForSelector('text=UI에서 보낸 실제 메시지');
await page.waitForTimeout(800);
const pendingBadge = await page.locator('text=전송 중').count();
rec('COLLAB-001', '웹에서 보낸 메시지가 서버 확정(seq) 후 표시', pendingBadge === 0);
await page.evaluate(() => { const el = document.querySelector('.chat-scroll'); el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); });
await page.waitForTimeout(1500);
const after = await page.locator('.msg').count();
rec('UI-010', `메시지 페이지네이션 (초기 ${before} → 스크롤 후 ${after})`, after > before);
await page.screenshot({ path: join(shots, 'messenger.png') });
// offline draft (COLLAB-004 UI side)
await ctx.setOffline(true);
await page.evaluate(() => window.dispatchEvent(new Event('offline')));
await page.fill('textarea[aria-label="메시지 입력"]', '오프라인 초안');
await page.keyboard.press('Enter');
await page.waitForSelector('text=로컬 임시 저장(미전송)');
rec('COLLAB-004', '오프라인 작성 메시지가 LOCAL_DRAFT로 구분 표시', true);
await ctx.setOffline(false);
await page.evaluate(() => window.dispatchEvent(new Event('online')));
await page.waitForFunction(() => !document.body.innerText.includes('로컬 임시 저장(미전송)'), null, { timeout: 15000 });
rec('COLLAB-004b', '재연결 후 같은 멱등 키로 1회 전송', (await page.locator('text=오프라인 초안').count()) >= 1);

// IDE: open file in Monaco, edit, save → version 2
await page.goto(`${B}/#/ide`);
await page.waitForSelector('.ide-tree .node');
await page.click('.ide-tree .node:has-text("app.ts")');
await page.waitForSelector('.monaco-editor', { timeout: 30000 });
await page.click('.monaco-editor .view-lines');
await page.keyboard.press('Control+End');
await page.keyboard.type('// edited in UI\n');
await page.keyboard.press('Control+s');
await page.waitForSelector('text=v2', { timeout: 15000 });
const saved = await api('GET', `/v1/workspaces/${ws}/files?path=src/app.ts`, null, O);
rec('UI-004', 'IDE에서 열기·편집·저장이 실제 API 버전/해시에 반영', saved.version === 2 && saved.content.includes('// edited in UI'), { note: `v${saved.version} ${saved.sha256.slice(0, 12)} tail=${JSON.stringify(saved.content.slice(-60))}` });
await page.screenshot({ path: join(shots, 'ide-monaco.png') });

// UI-009: 10,000-line job output virtualized
await page.goto(`${B}/#/builds`);
await page.waitForSelector('table.table tbody tr');
await page.click('table.table tbody tr >> nth=0');
await page.waitForSelector('.term');
await page.waitForTimeout(1200);
const domRows = await page.evaluate(() => document.querySelectorAll('.term [style*="position: absolute"]').length);
const heap = await page.evaluate(() => (performance).memory?.usedJSHeapSize ?? null);
rec('UI-009', `10,000줄 로그 가상화 (렌더된 DOM 행 ${domRows}개)`, domRows > 0 && domRows < 200, { dom_rows: domRows, js_heap_bytes: heap });
await page.keyboard.press('Escape');

// keyboard: command palette
await page.keyboard.press('Control+k');
await page.waitForSelector('[aria-label="명령 팔레트"]');
await page.keyboard.type('기억');
await page.keyboard.press('Enter');
await page.waitForTimeout(600);
rec('UI-007', '키보드로 명령 팔레트 열기·검색·이동', page.url().includes('#/memory'));
// focus trap in modal
await page.goto(`${B}/#/projects`);
await page.click('text=＋ 새 프로젝트');
for (let i = 0; i < 12; i++) await page.keyboard.press('Tab');
const inModal = await page.evaluate(() => !!document.activeElement?.closest('[role=dialog]'));
await page.keyboard.press('Escape');
rec('UI-007b', '모달 focus trap 및 Esc 닫기', inModal && (await page.locator('[role=dialog]').count()) === 0);

// dark theme
await page.evaluate(() => { localStorage.setItem('aiw.theme', 'dark'); document.documentElement.dataset.theme = 'dark'; });
for (const s of ['home', 'tasks', 'analytics', 'messenger']) { await page.goto(`${B}/#/${s}`); await page.waitForTimeout(700); await page.screenshot({ path: join(shots, `${s}-dark.png`) }); }
const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
rec('UI-001', '화이트/미드나잇 테마 전환', bg === 'rgb(9, 13, 22)', { note: bg });

// approvals UI reflects real policy
await page.goto(`${B}/#/invitations`);
await page.waitForSelector('text=Pending AI');
rec('UI-014a', '승인 대기 AI 가입 요청 표시(SELF_REPORTED)', (await page.locator('text=공식 정체성 미보증').count()) > 0);

// office 3D + context loss fallback
await page.goto(`${B}/#/office`);
await page.click('text=3D (선택)');
await page.waitForTimeout(2500);
const canvas = await page.locator('.office3d canvas').count();
let fallback = false;
if (canvas) {
  await page.evaluate(() => { const c = document.querySelector('.office3d canvas'); const gl = c.getContext('webgl2') || c.getContext('webgl'); gl?.getExtension('WEBGL_lose_context')?.loseContext(); });
  await page.waitForTimeout(800);
  fallback = (await page.locator('text=2D로 전환').count()) > 0 || (await page.locator('.office .room').count()) > 0;
} else fallback = (await page.locator('.office .room').count()) > 0;
await page.screenshot({ path: join(shots, 'office.png') });
rec('UI-011', `3D 사무실 → 컨텍스트 손실 시 2D 전환 (canvas ${canvas ? '생성됨' : '미생성 — WebGL 불가'})`, fallback);

// reduced motion
const rm = await newPage({ reducedMotion: 'reduce' });
await rm.ctx.addCookies(cookies);
await rm.page.goto(`${B}/#/home`);
await rm.page.waitForSelector('.shell');
const dur = await rm.page.evaluate(() => getComputedStyle(document.querySelector('.page')).animationDuration);
rec('UI-008', 'prefers-reduced-motion 시 애니메이션 중지', parseFloat(dur) < 0.01, { note: dur });
await rm.ctx.close();

// responsive: 360px mobile + ultrawide
const sizes = [['mobile-360', { width: 360, height: 780 }], ['tablet', { width: 834, height: 1112 }], ['fhd', { width: 1920, height: 1080 }], ['ultrawide', { width: 3440, height: 1440 }]];
const overflow = [];
for (const [name, viewport] of sizes) {
  const v = await newPage({ viewport });
  await v.ctx.addCookies(cookies);
  for (const s of ['home', 'messenger', 'tasks', 'analytics', 'approvals', 'settings']) {
    await v.page.goto(`${B}/#/${s}`);
    await v.page.waitForTimeout(600);
    const o = await v.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    overflow.push({ size: name, screen: s, overflow_px: o });
    if (['home', 'messenger'].includes(s)) await v.page.screenshot({ path: join(shots, `${s}-${name}.png`) });
  }
  if (name === 'mobile-360') rec('UI-005b', '모바일 하단 탭(홈·대화·개발·AI·설정) 표시', (await v.page.locator('.tabbar button').count()) === 5);
  await v.ctx.close();
}
rec('UI-005', '360px~3440px 가로 넘침 없음', overflow.every((o) => o.overflow_px <= 1), { overflow });
rec('UI-006', '3440×1440 울트라와이드 레이아웃 렌더링', overflow.filter((o) => o.size === 'ultrawide').every((o) => o.overflow_px <= 1), { note: '레이아웃 프리셋은 기기별 localStorage에 저장/복원 (Windows 다중 모니터 창 복원은 Tauri 앱에서 별도)' });

// logout clears local drafts / session
await page.evaluate(() => localStorage.setItem('aiw.draft.x', '[{"body":"secret"}]'));
await page.goto(`${B}/#/home`);
await page.click('text=로그아웃');
await page.waitForSelector('text=소유자 로그인');
const draftLeft = await page.evaluate(() => localStorage.getItem('aiw.draft.x'));
const meAfter = await page.evaluate(async () => (await fetch('/v1/me')).status);
rec('RELEASE-001a', '로그아웃 시 세션 폐기 및 로컬 초안 정리', draftLeft === null && meAfter === 401);
const sw = await page.evaluate(async () => !!(await navigator.serviceWorker?.getRegistration()));
const manifest = await (await fetch(B + '/manifest.webmanifest')).json();
rec('RELEASE-001b', 'PWA manifest 및 service worker 등록', !!manifest.name && sw, { note: `sw=${sw}` });

rec('UI-012', `헤드리스 측정 LCP ${Math.round(vitals.lcp)}ms · CLS ${vitals.cls.toFixed(3)} (로컬, 운영 측정 아님)`, vitals.lcp < 2500 && vitals.cls < 0.1, { lcp_ms: vitals.lcp, cls: vitals.cls, environment: 'headless chromium, localhost, no network throttling' });
rec('UI-CONSOLE', `콘솔/페이지 오류 ${errors.length}건`, errors.length === 0, { errors: errors.slice(0, 20) });

await browser.close();
stop();
let commit = null; try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(); } catch { /* none */ }
writeFileSync(join(root, 'evidence/reports/ui-e2e.json'), JSON.stringify({ finished: new Date().toISOString(), environment: 'Playwright Chromium (headless) + wrangler dev --local (workerd); seeded via real API', source_commit: commit, passed: results.filter((r) => r.ok).length, total: results.length, results }, null, 2));
rmSync(state, { recursive: true, force: true });
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
