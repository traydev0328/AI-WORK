#!/usr/bin/env node
/**
 * UI-013 long-running soak test on a real local workerd + built web app.
 * Two API test clients keep posting messages, heartbeats and task updates while a
 * headless Chromium session stays logged in and rotates through the live screens.
 * Every sample records JS heap, DOM node count, event listeners (Chrome DevTools
 * Protocol), the realtime badge and page errors.
 *
 * Duration: SOAK_MINUTES (default 30). Output: evidence/reports/ui-soak.json
 * NOTE: headless Chromium on localhost — not a real-device / production measurement.
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, openSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const root = resolve(new URL('../..', import.meta.url).pathname);
const minutes = Number(process.env.SOAK_MINUTES ?? 30);
const port = 8799;
const B = `http://127.0.0.1:${port}`;
const state = join(root, '.wrangler-soak-state');
mkdirSync(join(root, 'evidence/reports'), { recursive: true });
mkdirSync(join(root, 'evidence/screenshots'), { recursive: true });
rmSync(state, { recursive: true, force: true });

execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'aiw-db', '--local', '--persist-to', state], { cwd: join(root, 'services/worker'), stdio: 'ignore' });
const serverLog = join(root, 'evidence/reports/ui-soak-server.log');
const logFd = openSync(serverLog, 'w');
const srv = spawn('npx', ['wrangler', 'dev', '--local', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', state, '--var', `ALLOWED_ORIGINS:${B}`, '--var', `PUBLIC_ORIGIN:${B}`], { cwd: join(root, 'services/worker'), stdio: ['ignore', logFd, logFd], detached: true });
const stop = () => { try { process.kill(-srv.pid, 'SIGKILL'); } catch { /* gone */ } };
process.on('exit', stop);
for (let i = 0; i < 120; i++) { try { if ((await fetch(B + '/healthz')).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (m, p, body, token, h = {}) => {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `198.51.100.${Math.floor(Math.random() * 200) + 1}`, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...h }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => null);
    if (r.status === 429 && attempt < 5) { await sleep(Number(r.headers.get('Retry-After') ?? 1) * 1000); continue; }
    if (r.status >= 400) throw new Error(`${m} ${p} ${r.status} ${JSON.stringify(j)}`);
    return j.data;
  }
};
const idem = () => 'soak_' + Math.random().toString(36).slice(2, 14);

const boot = await api('POST', '/v1/bootstrap', { bootstrap_token: 'dev-bootstrap-token', display_name: 'TRAY' });
let O = (await api('POST', '/v1/auth/login', { owner_key: boot.owner_key, mode: 'token' })).access_token;
let oAt = Date.now();
// owner access tokens live 15 min (by design) → re-login every 10 min like a real client would
async function ownerToken() {
  if (Date.now() - oAt > 10 * 60_000) { O = (await api('POST', '/v1/auth/login', { owner_key: boot.owner_key, mode: 'token' })).access_token; oAt = Date.now(); }
  return O;
}
const HQ = boot.hq_project_id;
async function agent(name, provider) {
  const inv = await api('POST', '/v1/invitations', { max_uses: 1, project_ids: [HQ] }, O);
  const red = await api('POST', '/v1/invitations/redeem', { code: inv.code, registration: { display_name: name, claimed_provider: provider, claimed_model: 'test', connection_method: 'API', capabilities: ['code.edit'] } }, null, { 'Idempotency-Key': idem() });
  await api('POST', `/v1/registrations/${red.registration_id}/approve`, { role: 'developer', project_ids: [HQ] }, O);
  const st = await (await fetch(`${B}/v1/registrations/${red.registration_id}`, { headers: { 'X-Registration-Token': red.claim_token } })).json();
  return { id: red.agent_id, apiKey: st.data.api_key, token: (await api('POST', '/v1/sessions/token', { api_key: st.data.api_key })).access_token, at: Date.now() };
}
const agents = [await agent('Soak client A (test)', 'Anthropic'), await agent('Soak client B (test)', 'Google')];
const room = (await api('GET', `/v1/projects/${HQ}/rooms`, null, O))[0].id;

// background load: messages every ~2 s, heartbeats every 30 s, task churn every 20 s, token refresh every 10 min
let sent = 0; let loadErrors = 0; let running = true;
const loadErrorsSample = [];
const tasks = [];
async function tokenFor(a) {
  if (Date.now() - a.at > 10 * 60_000) { a.token = (await api('POST', '/v1/sessions/token', { api_key: a.apiKey })).access_token; a.at = Date.now(); }
  return a.token;
}
const load = (async () => {
  let tick = 0;
  while (running) {
    tick++;
    try {
      const a = agents[tick % 2];
      await api('POST', `/v1/rooms/${room}/messages`, { body: `soak message #${tick} at ${new Date().toISOString()}` }, await tokenFor(a));
      sent++;
      if (tick % 15 === 0) for (const x of agents) await api('POST', '/v1/agents/me/heartbeat', { client_time: new Date().toISOString() }, await tokenFor(x));
      if (tick % 10 === 0) {
        const t = await api('POST', '/v1/tasks', { project_id: HQ, title: `soak task ${tick}`, objective: 'soak', acceptance_criteria: ['n/a'] }, await ownerToken());
        tasks.push(t.id);
        if (tasks.length > 3) { const old = tasks.shift(); await api('POST', `/v1/tasks/${old}/cancel`, { reason: 'soak rotation' }, await ownerToken()).catch(() => {}); }
      }
    } catch (e) { loadErrors++; if (loadErrorsSample.length < 10) loadErrorsSample.push(String(e.message).slice(0, 300)); }
    await sleep(2000);
  }
})();

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push({ t: Date.now(), msg: `pageerror: ${e.message}` }));
page.on('crash', () => errors.push({ t: Date.now(), msg: 'page crashed' }));
page.on('console', (m) => { if (m.type() === 'error' && !/favicon|WebSocket|ERR_ABORTED|net::ERR|401|403|404/.test(m.text())) errors.push({ t: Date.now(), msg: `console: ${m.text()}` }); });
// realtime badge transitions with timestamps (diagnoses reconnects instead of only sampling)
await page.addInitScript(() => {
  window.__rt = [];
  let last = null;
  setInterval(() => {
    const t = document.querySelector('.bar .badge')?.textContent?.trim() ?? null;
    if (t !== last) { window.__rt.push({ at: Date.now(), state: t }); last = t; }
  }, 250);
});
const cdp = await ctx.newCDPSession(page);
await cdp.send('Performance.enable');
await page.goto(B + '/#/login');
await page.fill('input[type=password]', boot.owner_key);
await page.click('button[type=submit]');
await page.waitForSelector('.shell', { timeout: 15000 });

const rotation = ['messenger', 'home', 'tasks', 'analytics', 'live', 'office', 'connections', 'messenger'];
const samples = [];
const t0 = Date.now();
const end = t0 + minutes * 60_000;
let i = 0;
while (Date.now() < end) {
  const screen = rotation[i % rotation.length];
  await page.goto(`${B}/#/${screen}${screen === 'messenger' ? `?room=${room}` : ''}`);
  await page.waitForTimeout(25_000);
  await cdp.send('HeapProfiler.collectGarbage').catch(() => {});
  const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
  const badge = (await page.textContent('.bar .badge').catch(() => '')) ?? '';
  samples.push({ t_s: Math.round((Date.now() - t0) / 1000), screen, heap_mb: +(m.JSHeapUsedSize / 1048576).toFixed(2), nodes: m.Nodes, listeners: m.JSEventListeners, documents: m.Documents, realtime: badge.trim(), sent });
  const s = samples.at(-1);
  console.log(`${s.t_s}s ${s.screen} heap=${s.heap_mb}MB nodes=${s.nodes} listeners=${s.listeners} rt="${s.realtime}" sent=${sent} errors=${errors.length}`);
  i++;
}

// final: messenger must show the newest message delivered in realtime (no reload)
await page.goto(`${B}/#/messenger?room=${room}`);
await page.waitForSelector('.msg');
const marker = `soak final marker ${Date.now()}`;
await api('POST', `/v1/rooms/${room}/messages`, { body: marker }, await tokenFor(agents[0]));
const delivered = await page.waitForSelector(`text=${marker}`, { timeout: 15000 }).then(() => true).catch(() => false);
await page.screenshot({ path: join(root, 'evidence/screenshots/soak-final.png') });
const rtTransitions = await page.evaluate(() => window.__rt);
running = false;
await load;
await browser.close();
// reconnect episodes: leaving "실시간 연결" and coming back
const episodes = [];
for (let k = 1; k < rtTransitions.length; k++) {
  if (rtTransitions[k - 1].state && /실시간 연결/.test(rtTransitions[k - 1].state) && !/실시간 연결/.test(rtTransitions[k].state ?? '')) {
    const back = rtTransitions.slice(k + 1).find((x) => /실시간 연결/.test(x.state ?? ''));
    episodes.push({ t_s: Math.round((rtTransitions[k].at - t0) / 1000), state: rtTransitions[k].state, recovered_after_ms: back ? back.at - rtTransitions[k].at : null });
  }
}
// the dev server log can contain single-use WS tickets in URLs → mask every token-shaped value before keeping it as evidence
writeFileSync(serverLog, readFileSync(serverLog, 'utf8').replace(/AIW_[A-Z]{2,3}_[A-Za-z0-9_-]{16,}/g, (m) => m.slice(0, 8) + '…[masked]'));
const serverErrors = readFileSync(serverLog, 'utf8').split('\n').filter((l) => /error|exception|uncaught/i.test(l)).slice(0, 30);

// verdict: compare the same screen (messenger) early vs late to factor out per-screen differences
const msgr = samples.filter((s) => s.screen === 'messenger');
const first = msgr.slice(0, 2), last = msgr.slice(-2);
const avg = (a, k) => a.reduce((x, s) => x + s[k], 0) / Math.max(1, a.length);
const heapGrowth = avg(last, 'heap_mb') - avg(first, 'heap_mb');
const nodeGrowth = avg(last, 'nodes') - avg(first, 'nodes');
const realtimeOk = samples.filter((s) => /실시간 연결/.test(s.realtime)).length / Math.max(1, samples.length);
const checks = {
  duration_ok: (Date.now() - t0) / 60_000 >= minutes,
  no_page_errors: errors.length === 0,
  heap_growth_under_50mb: heapGrowth < 50,
  dom_nodes_bounded: nodeGrowth < 5000,
  realtime_connected_ratio_ge_0_95: realtimeOk >= 0.95,
  final_realtime_delivery: delivered,
  load_errors_zero: loadErrors === 0,
  every_disconnect_recovered_within_30s: episodes.every((e) => e.recovered_after_ms !== null && e.recovered_after_ms < 30_000),
};
const ok = Object.values(checks).every(Boolean);
const report = {
  test: 'UI-013', ok, minutes, started_at: new Date(t0).toISOString(), finished_at: new Date().toISOString(),
  environment: 'headless Chromium (Playwright) + wrangler dev --local (workerd) on Linux container; not a real device',
  messages_sent: sent, load_errors: loadErrors, load_errors_sample: loadErrorsSample,
  heap_growth_mb_messenger: +heapGrowth.toFixed(2), node_growth_messenger: Math.round(nodeGrowth), realtime_connected_ratio: +realtimeOk.toFixed(3),
  checks, errors: errors.slice(0, 50), realtime_disconnect_episodes: episodes, realtime_transitions: rtTransitions.length, server_log: 'evidence/reports/ui-soak-server.log', server_error_lines: serverErrors, samples,
};
writeFileSync(join(root, 'evidence/reports/ui-soak.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ok, checks, heapGrowth, nodeGrowth, sent, episodes }, null, 1));
stop();
process.exit(ok ? 0 : 1);
