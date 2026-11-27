#!/usr/bin/env node
/**
 * Builds AI_WORKSTATION_SOURCE_AND_EVIDENCE.zip
 *
 *   AI_WORKSTATION_SOURCE_AND_EVIDENCE/
 *     README_FIRST.md          – what is inside, status, how to verify
 *     HANDOFF_MANIFEST.json    – 05 template filled from real data (commit, toolchains, commands, artifacts, reports)
 *     SHA256SUMS.txt           – every file in the package (except itself)
 *     SOURCE/                  – `git archive HEAD` (committed files only → no .dev.vars, node_modules, build output)
 *     EVIDENCE/                – test reports, screenshots, acceptance results (separate path, per spec §17)
 *     TEST_BUILDS/             – UNSIGNED development test builds (not release deliverables)
 *
 * Refuses to package when the tracked working tree is dirty or a secret pattern is found.
 * After zipping it extracts the ZIP into a temp dir and re-verifies every checksum
 * → evidence/reports/handoff-verify.json
 *
 * Optional env: AIW_ARTIFACT_DIRS (colon-separated extra dirs with built artifacts), HANDOFF_OUT (output dir)
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const NAME = 'AI_WORKSTATION_SOURCE_AND_EVIDENCE';
const outDir = resolve(process.env.HANDOFF_OUT ?? join(root, 'dist'));
const git = (...a) => execFileSync('git', a, { cwd: root }).toString().trim();
const sh = (cmd, args, cwd = root) => { const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' }); return r.status === 0 ? `${r.stdout}${r.stderr}`.trim().split('\n')[0] : null; };
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const die = (m) => { console.error('✗ ' + m); process.exit(1); };

// ── 0. preconditions
const commit = git('rev-parse', 'HEAD');
const dirty = git('status', '--porcelain', '--untracked-files=no');
if (dirty && !process.env.ALLOW_DIRTY) die(`tracked working tree is dirty — commit first:\n${dirty}`);
const branch = git('rev-parse', '--abbrev-ref', 'HEAD');

const stage = join(mkdtempSync(join(tmpdir(), 'aiw-handoff-')), NAME);
mkdirSync(stage, { recursive: true });

// ── 1. SOURCE = committed tree only
const tarPath = join(stage, '..', 'source.tar');
execFileSync('git', ['archive', '--format=tar', '-o', tarPath, 'HEAD'], { cwd: root });
const sourceArchiveSha = sha(tarPath);
mkdirSync(join(stage, 'SOURCE'));
execFileSync('tar', ['-xf', tarPath, '-C', join(stage, 'SOURCE')]);

// ── 2. EVIDENCE (reports, screenshots, acceptance) — separate path
mkdirSync(join(stage, 'EVIDENCE'));
for (const p of ['reports', 'screenshots', 'ACCEPTANCE_RESULTS.tsv', 'acceptance-summary.json']) {
  if (existsSync(join(root, 'evidence', p))) cpSync(join(root, 'evidence', p), join(stage, 'EVIDENCE', p), { recursive: true });
}

// ── 3. TEST_BUILDS (unsigned, built in the dev container)
const artifactDirs = [join(root, 'evidence/artifacts'), ...(process.env.AIW_ARTIFACT_DIRS ?? '').split(':').filter(Boolean)];
const findArtifact = (name) => artifactDirs.map((d) => join(d, name)).find((p) => existsSync(p));
const candidates = [
  { kind: 'android-apk-debug', platform: 'android', src: join(root, 'apps/android/app/build/outputs/apk/debug/app-debug.apk'), dest: 'android/AIWorkstationMobile-debug.apk', signed: 'debug key (development only)' },
  { kind: 'android-apk-release-unsigned', platform: 'android', src: join(root, 'apps/android/app/build/outputs/apk/release/app-release-unsigned.apk'), dest: 'android/AIWorkstationMobile-release-unsigned.apk', signed: 'UNSIGNED' },
  { kind: 'cli', platform: 'windows-x64', src: join(root, 'clients/target/x86_64-pc-windows-gnu/release/aiw.exe'), dest: 'windows/aiw.exe', signed: 'UNSIGNED' },
  { kind: 'pc-bridge', platform: 'windows-x64', src: join(root, 'clients/target/x86_64-pc-windows-gnu/release/aiw-bridge.exe'), dest: 'windows/aiw-bridge.exe', signed: 'UNSIGNED' },
  { kind: 'desktop-admin', platform: 'windows-x64', src: findArtifact('AIWorkstationDesktop.exe'), dest: 'windows/AIWorkstationDesktop.exe', signed: 'UNSIGNED' },
  { kind: 'desktop-admin-installer', platform: 'windows-x64', src: findArtifact('AIWorkstationDesktopSetup.exe'), dest: 'windows/AIWorkstationDesktopSetup.exe', signed: 'UNSIGNED' },
  { kind: 'cli', platform: 'linux-x64', src: join(root, 'clients/target/release/aiw'), dest: 'linux/aiw', signed: 'n/a' },
  { kind: 'pc-bridge', platform: 'linux-x64', src: join(root, 'clients/target/release/aiw-bridge'), dest: 'linux/aiw-bridge', signed: 'n/a' },
  { kind: 'python-sdk-wheel', platform: 'any', src: findArtifact('aiworkstation-0.1.0-py3-none-any.whl'), dest: 'sdk/aiworkstation-0.1.0-py3-none-any.whl', signed: 'n/a' },
  { kind: 'python-sdk-sdist', platform: 'any', src: findArtifact('aiworkstation-0.1.0.tar.gz'), dest: 'sdk/aiworkstation-0.1.0.tar.gz', signed: 'n/a' },
];
const artifacts = [];
const missingArtifacts = [];
for (const c of candidates) {
  if (!c.src || !existsSync(c.src)) { missingArtifacts.push({ kind: c.kind, platform: c.platform, reason: 'not built in this environment / not found' }); continue; }
  const dest = join(stage, 'TEST_BUILDS', c.dest);
  mkdirSync(join(dest, '..'), { recursive: true });
  copyFileSync(c.src, dest);
  const st = statSync(c.src);
  artifacts.push({ kind: c.kind, platform: c.platform, path: `TEST_BUILDS/${c.dest}`, bytes: st.size, sha256: sha(dest), signing: c.signed, built_at: st.mtime.toISOString(), release_ready: false,
    note: 'Development test build from the session container. Rebuild from SOURCE for release; provenance is the build time, not necessarily source_commit.' });
}
// TypeScript SDK tarball from the committed source (npm pack is reproducible from SOURCE)
try {
  const packDir = join(stage, 'TEST_BUILDS', 'sdk');
  mkdirSync(packDir, { recursive: true });
  const out = execFileSync('npm', ['pack', '--silent', '--pack-destination', packDir], { cwd: join(root, 'sdk/typescript') }).toString().trim().split('\n').pop();
  const p = join(packDir, out);
  artifacts.push({ kind: 'typescript-sdk-tarball', platform: 'any', path: `TEST_BUILDS/sdk/${out}`, bytes: statSync(p).size, sha256: sha(p), signing: 'n/a', built_at: new Date().toISOString(), release_ready: false, note: 'npm pack of sdk/typescript (not published)' });
} catch (e) { missingArtifacts.push({ kind: 'typescript-sdk-tarball', platform: 'any', reason: String(e.message).slice(0, 200) }); }

// ── 4. secret scan of everything staged
const SECRET_PATTERNS = [
  /AIW_(OWN|KEY|AT|RT|DEV|MCP|INV|REG|TKT|DL)_[A-Za-z0-9_-]{32,}/,
  /-----BEGIN (RSA |EC |OPENSSH |)PRIVATE KEY-----/,
  /ghp_[A-Za-z0-9]{36}/, /github_pat_[A-Za-z0-9_]{60,}/,
  /sk-[A-Za-z0-9]{32,}/, /AKIA[0-9A-Z]{16}/,
];
const FORBIDDEN_FILES = [/(^|\/)\.dev\.vars$/, /\.jks$/, /\.keystore$/, /(^|\/)\.env$/, /\.pem$/, /\.p12$/, /\.pfx$/];
const findings = [];
function walk(d, out = []) { for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p, out) : out.push(p); } return out; }
const files = walk(stage);
for (const f of files) {
  const rel = relative(stage, f);
  if (FORBIDDEN_FILES.some((r) => r.test(rel))) findings.push({ file: rel, reason: 'forbidden file type' });
  if (statSync(f).size > 5 * 1024 * 1024 || /\.(png|apk|exe|whl|gz|tgz|jpg|woff2?)$/.test(f)) continue;
  const text = readFileSync(f, 'latin1');
  for (const r of SECRET_PATTERNS) {
    const m = text.match(r);
    // test fixtures intentionally contain fake key *shapes*; only flag long, non-placeholder values
    if (m && !/x{8,}|example|REPLACE|dummy|test|abcdefghij|(.)\1{15,}/i.test(m[0])) findings.push({ file: rel, reason: `pattern ${r.source.slice(0, 30)}…` });
  }
}
if (findings.length) die(`secret scan failed:\n${JSON.stringify(findings, null, 2)}`);

// ── 5. manifest (05 template, filled)
const ver = (cmd, args, cwd) => sh(cmd, args, cwd) ?? 'not available in packaging environment';
const acceptance = JSON.parse(readFileSync(join(root, 'evidence/acceptance-summary.json'), 'utf8'));
const reports = readdirSync(join(root, 'evidence/reports')).filter((n) => /\.(json|txt|xml|log)$/.test(n)).sort().map((n) => {
  const p = join(root, 'evidence/reports', n);
  let ok = null;
  if (n.endsWith('.json')) { try { const j = JSON.parse(readFileSync(p, 'utf8')); ok = j.ok ?? (typeof j.numFailedTests === 'number' ? j.numFailedTests === 0 : j.failed !== undefined ? j.failed === 0 : null); } catch { /* not json report */ } }
  return { path: `EVIDENCE/reports/${n}`, sha256: sha(p), passed: ok };
});
const migrations = readdirSync(join(root, 'infrastructure/migrations')).filter((n) => n.endsWith('.sql')).map((n) => ({ path: `infrastructure/migrations/${n}`, sha256: sha(join(root, 'infrastructure/migrations', n)), target: 'D1 aiw-db' }));
migrations.push({ path: 'services/worker/wrangler.jsonc (migrations tag v1: new_sqlite_classes CoreDO, ProjectDO)', sha256: sha(join(root, 'services/worker/wrangler.jsonc')), target: 'Durable Objects' });
const envExample = readFileSync(join(root, 'services/worker/.dev.vars.example'), 'utf8');
const secretNames = [...envExample.matchAll(/^([A-Z_][A-Z0-9_]*)=/gm)].map((m) => m[1]);
const wr = readFileSync(join(root, 'services/worker/wrangler.jsonc'), 'utf8');
const varNames = [...new Set([...wr.matchAll(/"([A-Z][A-Z0-9_]{2,})"\s*:/g)].map((m) => m[1]))];
const limitations = readFileSync(join(root, 'docs/KNOWN_LIMITATIONS.md'), 'utf8').split('\n').filter((l) => /^\| (PC-|DATA-|—)/.test(l)).map((l) => l.split('|').slice(1, 3).map((x) => x.trim()).join(': '));

const manifest = {
  schema_version: 1,
  product: 'PROJECT AI WORKSTATION',
  source_commit: commit,
  source_branch: branch,
  source_archive_sha256: sourceArchiveSha,
  source_archive_note: 'sha256 of `git archive --format=tar HEAD` (re-create with that command to compare; depends on git version tar header format)',
  status: 'DEVELOPMENT_COMPLETE_LOCAL_VERIFIED__EXTERNAL_VERIFICATION_PENDING',
  status_detail: 'Not a finished product: real external-AI co-development, Cloudflare staging/production, GitHub App, Windows and Android device verification are pending (see known_limitations, required_approvals).',
  generated_at: new Date().toISOString(),
  toolchains: {
    node: process.version, npm: ver('npm', ['-v']), wrangler: ver('npx', ['wrangler', '--version'], join(root, 'services/worker')),
    rustc: ver('rustc', ['--version']), cargo: ver('cargo', ['--version']), java: ver('java', ['-version']), python: ver('python3', ['--version']),
    pinned: { node: readFileSync(join(root, '.nvmrc'), 'utf8').trim(), android: 'Gradle wrapper in apps/android (see docs/ANDROID_BUILD.md)', windows: 'WebView2 Evergreen runtime required by AIWorkstationDesktop (Tauri 2)' },
  },
  environment_variable_names: { worker_secrets: secretNames, worker_vars: varNames.filter((n) => !['CORE', 'PROJECT', 'DB', 'CACHE'].includes(n)), bindings: ['CORE (DO CoreDO)', 'PROJECT (DO ProjectDO)', 'DB (D1)', 'CACHE (KV)', 'ASSETS'] },
  build_commands: {
    install: 'npm ci', typecheck: 'npm run typecheck', unit_tests: 'npm run test:unit', integration_tests: 'node scripts/run-integration.mjs', ui_e2e: 'node tests/e2e/ui-e2e.mjs',
    web: 'npm run build:web', worker_bundle_check: 'cd services/worker && npx wrangler deploy --dry-run --outdir .dry-run',
    cli_linux: 'bash scripts/build-cli.sh', bridge_windows: 'pwsh scripts/build-bridge.ps1', desktop_windows: 'pwsh scripts/build-desktop.ps1',
    android: 'bash scripts/build-android.sh', python_sdk: 'cd sdk/python && python -m build', typescript_sdk: 'npm run build -w sdk/typescript',
    acceptance_matrix: 'python3 -I scripts/acceptance.py', clean_checkout: 'node scripts/clean-checkout.mjs', handoff_package: 'bash scripts/package-handoff.sh',
  },
  deploy_commands: {
    note: 'NOT executed by Claude. Pickle runs these after owner approval (docs/CLOUDFLARE_DEPLOY.md, docs/RELEASE_CHECKLIST.md).',
    staging: ['npx wrangler d1 migrations apply aiw-db --env staging --remote', 'npx wrangler secret put TOKEN_PEPPER --env staging', 'npx wrangler secret put BACKUP_ENCRYPTION_KEY --env staging', 'npx wrangler secret put BOOTSTRAP_TOKEN --env staging', 'npm run build:web && npx wrangler deploy --env staging'],
    production: 'same as staging with --env production — requires explicit owner approval',
  },
  migrations,
  artifacts,
  artifacts_not_included: missingArtifacts,
  test_reports: reports,
  acceptance_summary: acceptance,
  known_limitations: [...limitations, 'Full list: SOURCE/docs/KNOWN_LIMITATIONS.md and EVIDENCE/ACCEPTANCE_RESULTS.tsv', 'No secrets are included (secret scan passed at packaging time).'],
  required_approvals: [
    'Cloudflare account/plan/billing check and staging deployment (owner + Pickle)',
    'Production deployment (owner)',
    'GitHub App creation + repository installation + Actions budget (owner)',
    'Android release signing key (owner-held; Pickle signs)',
    'Windows code-signing certificate (optional; otherwise ship as UNSIGNED)',
    'npm / PyPI publication of SDKs (owner)',
    'Connecting two or more real external AIs for the end-to-end co-development proof (owner)',
  ],
};
writeFileSync(join(stage, 'HANDOFF_MANIFEST.json'), JSON.stringify(manifest, null, 2));

const c = acceptance.counts;
writeFileSync(join(stage, 'README_FIRST.md'), `# ${NAME}

- source_commit: \`${commit}\` (branch \`${branch}\`)
- 생성: ${manifest.generated_at}
- 상태: **개발 완료 + 로컬 검증**, 실제 외부 환경 검증 대기 (완성품 아님)
- 수락 테스트 139건: TESTED_LOCAL ${c.TESTED_LOCAL ?? 0} · IMPLEMENTED ${c.IMPLEMENTED ?? 0} · BLOCKED ${c.BLOCKED ?? 0} · PLANNED ${c.PLANNED ?? 0} · FAILED ${c.FAILED ?? 0}

## 구성
| 경로 | 내용 |
|---|---|
| SOURCE/ | 커밋된 전체 소스(\`git archive\`). 비밀값·node_modules·빌드 산출물 없음 |
| EVIDENCE/ | 실제 테스트 리포트·스크린샷·수락 결과(ACCEPTANCE_RESULTS.tsv) |
| TEST_BUILDS/ | 개발 컨테이너에서 만든 **미서명 테스트 빌드** — 릴리스 산출물 아님 |
| HANDOFF_MANIFEST.json | 툴체인·명령·마이그레이션·산출물 해시·리포트·제한·필요 승인 |
| SHA256SUMS.txt | 패키지 내 모든 파일의 SHA-256 |

## 검증
\`\`\`bash
cd ${NAME} && sha256sum -c SHA256SUMS.txt --quiet && echo OK
\`\`\`

## 다음 단계 (피클)
SOURCE/docs/RELEASE_CHECKLIST.md 순서대로 진행하세요. 미구현/미검증 항목은 SOURCE/docs/KNOWN_LIMITATIONS.md에 있습니다.
TEST_BUILDS의 EXE/APK는 서명되지 않았으며, Windows/Android 실기기에서 실행 검증되지 않았습니다.
`);

// ── 6. checksums (every file except SHA256SUMS.txt itself)
const all = walk(stage).map((f) => relative(stage, f)).sort();
writeFileSync(join(stage, 'SHA256SUMS.txt'), all.map((r) => `${sha(join(stage, r))}  ${r}`).join('\n') + '\n');

// ── 7. zip
mkdirSync(outDir, { recursive: true });
const zipPath = join(outDir, `${NAME}.zip`);
rmSync(zipPath, { force: true });
execFileSync('zip', ['-r', '-X', '-q', '-9', zipPath, NAME], { cwd: join(stage, '..') });
const zipSha = sha(zipPath);
writeFileSync(`${zipPath}.sha256`, `${zipSha}  ${basename(zipPath)}\n`);

// ── 8. independent verification: extract and re-check every checksum
const vdir = mkdtempSync(join(tmpdir(), 'aiw-handoff-verify-'));
execFileSync('unzip', ['-q', zipPath, '-d', vdir]);
const sums = readFileSync(join(vdir, NAME, 'SHA256SUMS.txt'), 'utf8').trim().split('\n').map((l) => { const i = l.indexOf('  '); return [l.slice(0, i), l.slice(i + 2)]; });
const mismatches = sums.filter(([h, r]) => !existsSync(join(vdir, NAME, r)) || sha(join(vdir, NAME, r)) !== h).map(([, r]) => r);
const extracted = walk(join(vdir, NAME)).map((f) => relative(join(vdir, NAME), f)).filter((r) => r !== 'SHA256SUMS.txt');
const unlisted = extracted.filter((r) => !sums.some(([, s]) => s === r));
const verify = {
  test: 'RELEASE-010 handoff integrity', ok: mismatches.length === 0 && unlisted.length === 0 && findings.length === 0,
  zip: basename(zipPath), zip_sha256: zipSha, zip_bytes: statSync(zipPath).size, source_commit: commit,
  files_checked: sums.length, mismatches, unlisted, secret_findings: findings.length,
  artifacts: artifacts.map((a) => ({ path: a.path, sha256: a.sha256, signing: a.signing })), artifacts_not_included: missingArtifacts,
  note: 'This report describes the ZIP produced by the run that wrote it. The copy inside a ZIP is from the previous packaging run.',
  generated_at: new Date().toISOString(),
};
writeFileSync(join(root, 'evidence/reports/handoff-verify.json'), JSON.stringify(verify, null, 2));
rmSync(vdir, { recursive: true, force: true });
rmSync(join(stage, '..'), { recursive: true, force: true });
console.log(`${verify.ok ? '✓' : '✗'} ${zipPath}\n  sha256 ${zipSha}\n  ${(verify.zip_bytes / 1048576).toFixed(1)} MiB, ${sums.length} files, artifacts ${artifacts.length}, missing ${missingArtifacts.length}`);
process.exit(verify.ok ? 0 : 1);
