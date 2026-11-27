#!/usr/bin/env node
/**
 * INFRA-001 / RELEASE-012: prove the committed source builds from a clean clone using only
 * the documented commands. Clones HEAD into a temp dir (no node_modules, no .dev.vars,
 * no build output), then runs the README "Quick start" verification steps.
 * Output: evidence/reports/clean-checkout.json
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, existsSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root }).toString().trim();
const dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: root }).toString().trim();
const dir = mkdtempSync(join(process.env.CLEAN_CHECKOUT_TMP ?? tmpdir(), 'aiw-clean-'));
const steps = [];
function run(name, cmd, args, opts = {}) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { cwd: opts.cwd ?? dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, CI: '1', ...(opts.env ?? {}) }, timeout: opts.timeout ?? 900_000 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const step = { name, command: [cmd, ...args].join(' '), exit_code: r.status, ok: r.status === 0, duration_ms: Date.now() - t0, tail: out.split('\n').filter(Boolean).slice(-8) };
  steps.push(step);
  console.log(`${step.ok ? '✓' : '✗'} ${name} (${step.duration_ms} ms)`);
  return step.ok;
}
let ok = run('git clone (committed HEAD only)', 'git', ['clone', '--quiet', '--no-hardlinks', root, dir], { cwd: root });
if (ok) {
  const secretsPresent = ['services/worker/.dev.vars'].filter((p) => existsSync(join(dir, p)));
  steps.push({ name: 'no secrets in clone', ok: secretsPresent.length === 0, found: secretsPresent });
  ok = run('npm ci', 'npm', ['ci', '--no-audit', '--no-fund']) && ok;
  ok = run('npm run typecheck', 'npm', ['run', 'typecheck']) && ok;
  ok = run('npm run test:unit', 'npm', ['run', 'test:unit']) && ok;
  ok = run('npm run build:web', 'npm', ['run', 'build:web']) && ok;
  // documented local secret bootstrap: copy the example, never a real secret
  copyFileSync(join(dir, 'services/worker/.dev.vars.example'), join(dir, 'services/worker/.dev.vars'));
  ok = run('wrangler deploy --dry-run (bundle check, no upload)', 'npx', ['wrangler', 'deploy', '--dry-run', '--outdir', join(dir, '.dry-run')], { cwd: join(dir, 'services/worker') }) && ok;
  ok = run('python venv', 'python3', ['-m', 'venv', '.venv']) && ok;
  ok = run('pip install sdk/python + pytest', join(dir, '.venv/bin/pip'), ['install', '--quiet', './sdk/python', 'pytest']) && ok;
  ok = run('python sdk unit tests (pytest)', join(dir, '.venv/bin/python'), ['-m', 'pytest', '-q', 'sdk/python/tests/test_unit.py']) && ok;
}
ok = ok && steps.every((s) => s.ok);
const report = {
  test: 'INFRA-001/RELEASE-012 clean checkout', ok, source_commit: commit, working_tree_dirty_at_run: dirty.length > 0,
  environment: { host: `${process.platform} ${process.arch} (cloud container)`, node: process.version, npm: execFileSync('npm', ['-v']).toString().trim() },
  not_covered: ['GitHub-hosted CI runner (not executed: FREE FIRST budget unverified)', 'Windows/macOS clean build', 'Android/Rust builds (separate reports: android-build.txt, rust-*.txt)'],
  generated_at: new Date().toISOString(), steps,
};
writeFileSync(join(root, 'evidence/reports/clean-checkout.json'), JSON.stringify(report, null, 2));
rmSync(dir, { recursive: true, force: true });
console.log(ok ? 'CLEAN CHECKOUT PASS' : 'CLEAN CHECKOUT FAIL', commit);
process.exit(ok ? 0 : 1);
