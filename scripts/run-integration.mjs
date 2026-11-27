#!/usr/bin/env node
/**
 * Integration runner: starts a REAL local workerd (wrangler dev --local) with a fresh
 * persisted state directory, runs phase A, restarts the server process (Durable
 * Objects/D1 reload from disk), then runs phase B (persistence checks, INFRA-005).
 * Reports: evidence/reports/integration-phase-{a,b}.json + integration-run.json
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const worker = join(root, 'services/worker');
const port = Number(process.env.AIW_IT_PORT ?? 8799);
const state = resolve(process.env.AIW_IT_STATE ?? join(root, '.wrangler-it-state'));
const reports = join(root, 'evidence/reports');
mkdirSync(reports, { recursive: true });
rmSync(state, { recursive: true, force: true });
mkdirSync(state, { recursive: true });
if (!existsSync(join(worker, '.dev.vars'))) writeFileSync(join(worker, '.dev.vars'), readFileSync(join(worker, '.dev.vars.example')));
if (!existsSync(join(root, 'apps/web/dist/index.html'))) { mkdirSync(join(root, 'apps/web/dist'), { recursive: true }); writeFileSync(join(root, 'apps/web/dist/index.html'), '<!doctype html><title>AI Workstation</title>'); }

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const log = [];
function sh(args, cwd) {
  const t0 = Date.now();
  const out = execFileSync(npx, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  log.push({ cmd: `npx ${args.join(' ')}`, cwd, ms: Date.now() - t0, exit: 0 });
  return out;
}
async function startServer() {
  const p = spawn(npx, ['wrangler', 'dev', '--local', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', state], { cwd: worker, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1' }, detached: process.platform !== 'win32' });
  let buf = '';
  p.stdout.on('data', (d) => (buf += d));
  p.stderr.on('data', (d) => (buf += d));
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try { const r = await fetch(`http://127.0.0.1:${port}/healthz`); if (r.ok) return { p, logs: () => buf }; } catch { /* not yet */ }
  }
  p.kill('SIGTERM');
  throw new Error('server did not start:\n' + buf.slice(-3000));
}
async function stop(s) {
  // kill the whole process group (npx → wrangler → workerd), otherwise workerd keeps the port
  const kill = (sig) => { try { if (process.platform === 'win32') s.p.kill(sig); else process.kill(-s.p.pid, sig); } catch { /* gone */ } };
  kill('SIGINT');
  await new Promise((r) => setTimeout(r, 1500));
  kill('SIGKILL');
  for (let i = 0; i < 40; i++) {
    try { await fetch(`http://127.0.0.1:${port}/healthz`); await new Promise((r) => setTimeout(r, 250)); } catch { return; }
  }
  throw new Error('server still listening after stop');
}
async function ensurePortFree() {
  try { await fetch(`http://127.0.0.1:${port}/healthz`); throw new Error(`port ${port} already in use — stop the other server first`); } catch (e) { if (String(e.message).includes('already in use')) throw e; }
}
function vitest(file, outFile) {
  const t0 = Date.now();
  try {
    execFileSync(npx, ['vitest', 'run', '--config', 'tests/integration/vitest.config.ts', file, '--reporter=default', '--reporter=json', `--outputFile.json=${outFile}`], { cwd: root, stdio: 'inherit', env: { ...process.env, AIW_BASE: `http://127.0.0.1:${port}`, AIW_IT_STATE: state } });
    log.push({ cmd: `vitest ${file}`, ms: Date.now() - t0, exit: 0 });
    return 0;
  } catch (e) {
    log.push({ cmd: `vitest ${file}`, ms: Date.now() - t0, exit: e.status ?? 1 });
    return e.status ?? 1;
  }
}

const started = new Date().toISOString();
await ensurePortFree();
sh(['wrangler', 'd1', 'migrations', 'apply', 'aiw-db', '--local', '--persist-to', state], worker);
let s = await startServer();
const a = vitest('tests/integration/phase-a.test.ts', join(reports, 'integration-phase-a.json'));
writeFileSync(join(reports, 'wrangler-phase-a.log'), s.logs().replace(/AIW_[A-Z]+_[A-Za-z0-9_-]{16,}/g, '«masked»').slice(-200_000));
await stop(s);
log.push({ cmd: 'restart workerd (DO/D1 state reloaded from disk)', exit: 0 });
s = await startServer();
const b = vitest('tests/integration/phase-b.test.ts', join(reports, 'integration-phase-b.json'));
writeFileSync(join(reports, 'wrangler-phase-b.log'), s.logs().replace(/AIW_[A-Z]+_[A-Za-z0-9_-]{16,}/g, '«masked»').slice(-200_000));
await stop(s);
let commit = null;
try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(); } catch { /* no git */ }
writeFileSync(join(reports, 'integration-run.json'), JSON.stringify({ started, finished: new Date().toISOString(), environment: { runtime: 'wrangler dev --local (workerd)', node: process.version, platform: `${process.platform}-${process.arch}` }, source_commit: commit, steps: log, exit: { phase_a: a, phase_b: b } }, null, 2));
rmSync(state, { recursive: true, force: true });
process.exit(a || b);
