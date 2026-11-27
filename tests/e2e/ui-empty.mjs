#!/usr/bin/env node
/**
 * UI-002: a freshly bootstrapped server with ZERO AIs must show honest empty states
 * (no sample/fake AIs, no synthetic messages) on the messenger, connections, office and live screens.
 * Output: evidence/reports/ui-empty.json, evidence/screenshots/empty-*.png
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const root = resolve(new URL('../..', import.meta.url).pathname);
const port = 8797;
const B = `http://127.0.0.1:${port}`;
const state = join(root, '.wrangler-empty-state');
const shots = join(root, 'evidence/screenshots');
mkdirSync(shots, { recursive: true });
rmSync(state, { recursive: true, force: true });
execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'aiw-db', '--local', '--persist-to', state], { cwd: join(root, 'services/worker'), stdio: 'ignore' });
const srv = spawn('npx', ['wrangler', 'dev', '--local', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', state, '--var', `ALLOWED_ORIGINS:${B}`, '--var', `PUBLIC_ORIGIN:${B}`], { cwd: join(root, 'services/worker'), stdio: 'ignore', detached: true });
const stop = () => { try { process.kill(-srv.pid, 'SIGKILL'); } catch { /* gone */ } };
process.on('exit', stop);
for (let i = 0; i < 120; i++) { try { if ((await fetch(B + '/healthz')).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)); }

const post = async (p, body, token) => (await (await fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })).json()).data;
const boot = await post('/v1/bootstrap', { bootstrap_token: 'dev-bootstrap-token', display_name: 'TRAY' });
const O = (await post('/v1/auth/login', { owner_key: boot.owner_key, mode: 'token' })).access_token;
const agentsApi = (await (await fetch(B + '/v1/agents', { headers: { Authorization: `Bearer ${O}` } })).json()).data;

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(B + '/#/login');
await page.fill('input[type=password]', boot.owner_key);
await page.click('button[type=submit]');
await page.waitForSelector('.shell', { timeout: 15000 });

const checks = [];
async function screen(route, expectText, shot) {
  await page.goto(`${B}/#/${route}`);
  const found = await page.waitForSelector(`text=${expectText}`, { timeout: 10000 }).then(() => true).catch(() => false);
  const avatars = await page.locator('.avatar, .agent-avatar').count();
  await page.screenshot({ path: join(shots, `empty-${shot}.png`) });
  checks.push({ route, expect: expectText, found, agent_avatars: avatars, ok: found && avatars === 0 });
  console.log(`${found && avatars === 0 ? '✓' : '✗'} ${route}: "${expectText}" found=${found} avatars=${avatars}`);
}
// The messenger shows only the server's SYSTEM event (labelled as not AI speech) — no AI-authored messages.
const rooms = (await (await fetch(`${B}/v1/projects/${boot.hq_project_id}/rooms`, { headers: { Authorization: `Bearer ${O}` } })).json()).data;
const msgs = (await (await fetch(`${B}/v1/rooms/${rooms[0].id}/messages?limit=50`, { headers: { Authorization: `Bearer ${O}` } })).json()).data;
const nonSystem = msgs.filter((m) => m.author.kind !== 'system');
checks.push({ route: 'api:messages', expect: 'only SYSTEM messages', found: nonSystem.length === 0, agent_avatars: 0, ok: nonSystem.length === 0, sample: msgs.map((m) => ({ seq: m.seq, author_kind: m.author.kind })) });
await screen('messenger', 'AI 발언이 아닙니다', 'messenger');
await screen('connections', 'AI가 없습니다', 'connections');
await screen('office', '온라인 AI가 없어 사무실이 비어 있습니다', 'office');
await screen('live', '활성 AI 없음', 'live');
await browser.close();
const ok = agentsApi.length === 0 && errors.length === 0 && checks.every((c) => c.ok);
const report = { test: 'UI-002', ok, environment: 'headless Chromium + wrangler dev --local', agents_from_api: agentsApi.length, page_errors: errors, checks };
writeFileSync(join(root, 'evidence/reports/ui-empty.json'), JSON.stringify(report, null, 2));
console.log(ok ? 'UI-002 PASS' : 'UI-002 FAIL');
stop();
process.exit(ok ? 0 : 1);
