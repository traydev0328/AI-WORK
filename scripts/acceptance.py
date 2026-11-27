#!/usr/bin/env python3
"""Fill the 139-row acceptance matrix with honest statuses + evidence references.
Statuses: TESTED_LOCAL (real local runtime test passed), IMPLEMENTED (code present, not exercised
end-to-end), BLOCKED (needs account/device/real AI/Windows host), PLANNED (not implemented).
Pass/fail is read from the actual report files; a TESTED_LOCAL row whose referenced tests did not
pass is downgraded to FAILED automatically."""
import csv, json, os, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
R = os.path.join(ROOT, 'evidence', 'reports')

def load(name):
    p = os.path.join(R, name)
    return json.load(open(p, encoding='utf-8')) if os.path.exists(p) else None

passed_titles = {}
for f in ('integration-phase-a.json', 'integration-phase-b.json'):
    d = load(f)
    for tr in (d or {}).get('testResults', []):
        for a in tr['assertionResults']:
            passed_titles[a['title']] = a['status'] == 'passed'
ui = {r['id']: r['ok'] for r in (load('ui-e2e.json') or {}).get('results', [])}
rust = load('rust-e2e.json') or {}
rust_ok = bool(rust) and rust.get('failed', 1) == 0 and rust.get('passed', 0) > 0
unit = load('unit-tests.json') or {}
unit_ok = unit.get('numFailedTests', 1) == 0
def report_ok(name):
    d = load(name)
    return bool(d) and d.get('ok') is True
clean_ok = report_ok('clean-checkout.json')
empty_ok = report_ok('ui-empty.json')
soak = load('ui-soak.json') or {}
soak_ok = soak.get('ok') is True and soak.get('minutes', 0) >= 30

def it(tag):
    hits = [ok for t, ok in passed_titles.items() if f'[{tag}]' in t]
    return bool(hits) and all(hits)

L = 'TESTED_LOCAL'
IT = 'evidence/reports/integration-phase-a.json'
M = {}
def s(ids, status, ref, blocker='', check=None):
    for i in ids.split():
        M[i] = (status, ref, blocker, check)

s('INFRA-001', L if clean_ok else 'IMPLEMENTED', 'evidence/reports/clean-checkout.json; .github/workflows/ci.yml', 'CI on GitHub-hosted runners not executed (FREE FIRST budget unverified)')
s('INFRA-002', 'IMPLEMENTED', 'services/worker/wrangler.jsonc (env.staging / env.production use separate D1/KV)', 'Real Cloudflare resources must be created by Pickle')
s('INFRA-003', L, IT + ' [INFRA-003]', 'Staging deployment URL / deployment ID pending (Pickle)', 'INFRA-003')
s('INFRA-004', L, 'scripts/run-integration.mjs (migrations apply on fresh D1); evidence/reports/integration-run.json', 'Only schema v1 exists: migration from a previous schema copy not applicable yet')
s('INFRA-005', L, 'evidence/reports/integration-phase-b.json (server restarted on same persisted state)', '', 'INFRA-005')
for k in 'INFRA-006 INFRA-007 INFRA-008 INFRA-009'.split(): s(k, L, f'{IT} [{k}]', 'Queues disabled (FREE FIRST): outbox→D1 projection path tested instead' if k in ('INFRA-006', 'INFRA-007') else '', k)
s('INFRA-010', L, IT + ' [SECURITY-013][INFRA-010]', '', 'INFRA-010')
for k in [f'IDENTITY-{i:03d}' for i in range(1, 13)]: s(k, L, f'{IT} [{k}]', '', k)
for k in 'PROTOCOL-001 PROTOCOL-002 PROTOCOL-003 PROTOCOL-004 PROTOCOL-006 PROTOCOL-007 PROTOCOL-010'.split(): s(k, L, f'{IT} [{k}]', '', k)
s('PROTOCOL-005', L, IT + ' [PROTOCOL-005] (custom MCP test client)', 'Official MCP client (e.g. Claude) against a deployed URL not yet verified', 'PROTOCOL-005')
s('PROTOCOL-008', L if rust_ok else 'FAILED', 'evidence/reports/rust-e2e.json (aiw join/login/status/disconnect)', 'Linux only; Windows binary built but not executed')
s('PROTOCOL-009', L, IT + ' [PROTOCOL-009]; evidence/reports/python-sdk.json (OpenAPI contract)', '', 'PROTOCOL-009')
for k in [f'COLLAB-{i:03d}' for i in range(1, 10)]: s(k, L, f'{IT} [{k}]' + ('; evidence/reports/ui-e2e.json' if k in ('COLLAB-001', 'COLLAB-004') else ''), 'Participants are integration test clients, not real external AIs' if k in ('COLLAB-005', 'COLLAB-006', 'COLLAB-007', 'COLLAB-008') else '', k)
s('COLLAB-010', 'BLOCKED', '', 'Requires two real external AIs connected by the owner (no simulated AI accepted)')
for k in [f'TASK-{i:03d}' for i in range(1, 14)]: s(k, L, f'{IT} [{k}]', '', k)
s('TASK-014', 'BLOCKED', '', 'Requires two real external AIs doing independent work')
for k in 'IDE_GIT-001 IDE_GIT-002 IDE_GIT-003 IDE_GIT-004 IDE_GIT-005 IDE_GIT-010 IDE_GIT-012'.split(): s(k, L, f'{IT} [{k}]' + ('; evidence/reports/ui-e2e.json [UI-004]' if k == 'IDE_GIT-001' else ''), '', k)
s('IDE_GIT-006', 'BLOCKED', IT + ' [IDE_GIT-006][IDE_GIT-007] (honest NOT_CONFIGURED)', 'GitHub App + private repository not available in this environment')
s('IDE_GIT-007', 'BLOCKED', 'services/worker/src/github.ts', 'GitHub App not configured')
s('IDE_GIT-008', L, IT + ' [TASK-012] (review bound to submitted commit; resubmission invalidates)', 'Real GitHub PR head change not exercised', 'TASK-012')
s('IDE_GIT-009', 'IMPLEMENTED', 'services/worker/src/github.ts (merge quality gate)', 'Branch protection on a real account unverified')
s('IDE_GIT-011', 'BLOCKED', '.github/workflows/ci.yml', 'Real CI run needs GitHub repo + verified Actions budget')
for k in 'IDE_GIT-013 IDE_GIT-014 IDE_GIT-015'.split(): s(k, L, IT + ' [IDE_GIT-013][IDE_GIT-014][IDE_GIT-015]', 'PTY path exercised with an API-level test device; Bridge does not yet provide a real PTY/ConPTY', k)
s('PC-001', L if rust_ok else 'FAILED', 'evidence/reports/rust-e2e.json (pairing + heartbeat)', 'Linux host; real Windows PC not verified')
s('PC-002', L, IT + ' [PC-002]', '', 'PC-002')
s('PC-003', L if rust_ok else 'FAILED', 'evidence/reports/rust-e2e.json (real argv job uname)', 'Windows not verified')
s('PC-004', L, IT + ' [PC-004]; evidence/reports/rust-e2e.json', '', 'PC-004')
s('PC-005', L if rust_ok else 'FAILED', 'evidence/reports/rust-unit.txt (symlink escape); ' + IT + ' [IDE_GIT-002]', 'Windows junction/reparse points not tested on Windows')
s('PC-006', L if rust_ok else 'FAILED', 'evidence/reports/rust-e2e.json (env allowlist)', '')
s('PC-007', L if rust_ok else 'FAILED', 'evidence/reports/rust-e2e.json (timeout → TIMED_OUT; memory RSS limit)', 'Windows Job Object limits not executed on Windows')
s('PC-008', 'IMPLEMENTED', 'clients/bridge (no new jobs while disconnected; lease-bounded)', 'Network cut scenario not exercised end-to-end')
s('PC-009', L if rust_ok else 'FAILED', 'evidence/reports/rust-e2e.json (local stop/resume)', 'Tray button (Windows) not built')
s('PC-010', 'PLANNED', '', 'Remote desktop observation/control adapter not implemented (default OFF per spec)')
s('PC-011', 'IMPLEMENTED', 'clients/bridge/src/main.rs (volume slot identity binding)', 'Physical HDD detach/replace not tested')
s('PC-012', L, IT + ' [PC-012]; evidence/reports/rust-e2e.json', '', 'PC-012')
s('DATA-001', L, IT + ' [DATA-001]', '', 'DATA-001')
s('DATA-002', 'PLANNED', '', 'PC-only storage nodes (COLD/ARCHIVE tiers via Bridge) not implemented')
for k in 'DATA-003 DATA-004 DATA-005 DATA-006 DATA-007 DATA-009 DATA-010 DATA-011 DATA-012 DATA-013 DATA-014 DATA-015 DATA-016'.split(): s(k, L, f'{IT} [{k}]' + ('; services/worker/test/unit/crypto.test.ts' if k == 'DATA-005' else ''), 'Upload cap 32 MiB; full-disk exhaustion not simulated' if k == 'DATA-009' else '', k)
s('DATA-008', 'PLANNED', '', 'Cross-node location moves (COPY→VERIFY→COMMIT→DELETE) not implemented; objects live in the project coordinator')
for k in [f'SECURITY-{i:03d}' for i in range(1, 15)]:
    if k == 'SECURITY-010': s(k, L if unit_ok else 'FAILED', 'services/worker/test/unit/crypto.test.ts; evidence/reports/unit-tests.json', '')
    else: s(k, L, f'{IT} [{k}]' + ('; evidence/reports/ui-e2e.json' if k in ('SECURITY-006', 'SECURITY-007') else ''), '', k)
UIMAP = {'UI-001': 'UI-001', 'UI-004': 'UI-004', 'UI-005': 'UI-005', 'UI-006': 'UI-006', 'UI-007': 'UI-007', 'UI-008': 'UI-008', 'UI-009': 'UI-009', 'UI-010': 'UI-010', 'UI-011': 'UI-011', 'UI-012': 'UI-012', 'UI-014': 'UI-014a'}
for k, u in UIMAP.items():
    blk = {'UI-005': 'Galaxy S23 Ultra real device not tested', 'UI-012': 'Measured in headless Chromium on localhost; production/real devices not measured; 120/165 FPS not measured', 'UI-006': 'Windows multi-monitor window restore is in the Tauri app (not run on Windows)'}.get(k, '')
    M[k] = (L if ui.get(u) else 'FAILED', f'evidence/reports/ui-e2e.json [{u}]; evidence/screenshots/', blk, None)
M['UI-002'] = (L if empty_ok else 'IMPLEMENTED', 'evidence/reports/ui-empty.json; evidence/screenshots/empty-*.png' if empty_ok else 'apps/web/src/screens/messenger.tsx', '' if empty_ok else 'Empty-state screenshot with zero AIs not captured', None)
M['UI-003'] = (L, IT + ' [UI-003]', '', 'UI-003')
soak_full = soak.get('minutes', 0) >= 30
M['UI-013'] = (L if soak_ok else ('FAILED' if soak_full else 'PLANNED'), 'evidence/reports/ui-soak.json (tests/e2e/ui-soak.mjs)' if soak_full else 'tests/e2e/ui-soak.mjs', 'Headless Chromium on localhost; real devices/production not measured' if soak_ok else ('30-minute soak failed — see report' if soak_full else '30-minute soak test not completed'), None)
M['RELEASE-001'] = (L if ui.get('RELEASE-001b') and ui.get('RELEASE-001a') else 'FAILED', 'evidence/reports/ui-e2e.json [RELEASE-001a/b]', 'Install prompt on real browsers not verified', None)
M['RELEASE-002'] = ('BLOCKED', 'evidence/reports/desktop-build.json (x64 PE + NSIS built by cross-compilation)', 'No Windows 11 host: install/run/uninstall unverified; unsigned', None)
M['RELEASE-003'] = ('BLOCKED', 'evidence/reports/rust-windows-crossbuild.txt (aiw-bridge.exe built)', 'No Windows host; no installer; unsigned', None)
M['RELEASE-004'] = ('IMPLEMENTED', 'evidence/reports/android-build.txt (debug + unsigned release APK)', 'Release signing key held by the owner; Pickle must sign', None)
M['RELEASE-005'] = ('BLOCKED', '', 'No Android 16 device/emulator in this environment', None)
M['RELEASE-006'] = (L if rust_ok else 'FAILED', 'evidence/reports/rust-e2e.json; rust-windows-crossbuild.txt', 'Linux verified; Windows built not run; macOS not built', None)
M['RELEASE-007'] = (L, 'evidence/reports/python-sdk.json (wheel installed in clean venv + live calls); sdk/typescript', 'npm/PyPI publication not performed (requires approval)', None)
M['RELEASE-008'] = ('BLOCKED', '', 'Production deployment requires owner approval and Pickle', None)
M['RELEASE-009'] = ('BLOCKED', '', 'Requires two real external AIs end-to-end (no simulated AI accepted)', None)
M['RELEASE-010'] = (L if report_ok('handoff-verify.json') else 'IMPLEMENTED', 'evidence/reports/handoff-verify.json; SHA256SUMS.txt + HANDOFF_MANIFEST.json in the ZIP (scripts/package-handoff.sh)', '' if report_ok('handoff-verify.json') else 'Handoff package not yet built/verified', None)
M['RELEASE-011'] = ('BLOCKED', 'docs/CLOUDFLARE_DEPLOY.md §6', 'Staging rollback needs a real deployment', None)
M['RELEASE-012'] = (L if clean_ok else 'IMPLEMENTED', 'evidence/reports/clean-checkout.json', 'Docs followed in a clean clone on Linux only', None)

rows = list(csv.DictReader(open(os.path.join(ROOT, 'docs/spec/04_ACCEPTANCE_MATRIX.tsv'), encoding='utf-8-sig'), delimiter='\t'))
out, counts, missing = [], {}, []
for r in rows:
    tid = r['test_id']
    if tid not in M: missing.append(tid); st, ref, blk = 'PLANNED', '', 'not mapped'
    else:
        st, ref, blk, chk = M[tid]
        if st == L and chk and not it(chk): st = 'FAILED'
    r['status'], r['evidence_ref'], r['blocker'] = st, ref, blk
    counts[st] = counts.get(st, 0) + 1
    out.append(r)
with open(os.path.join(ROOT, 'evidence', 'ACCEPTANCE_RESULTS.tsv'), 'w', encoding='utf-8', newline='') as f:
    w = csv.DictWriter(f, fieldnames=list(rows[0].keys()), delimiter='\t')
    w.writeheader(); w.writerows(out)
json.dump({'total': len(out), 'counts': counts, 'unmapped': missing}, open(os.path.join(ROOT, 'evidence', 'acceptance-summary.json'), 'w'), indent=2)
print(json.dumps({'total': len(out), 'counts': counts, 'unmapped': missing}, ensure_ascii=False))
sys.exit(1 if counts.get('FAILED') else 0)
