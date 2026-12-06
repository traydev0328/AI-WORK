# PROJECT AI WORKSTATION — INFINITY PRODUCTION EDITION (TRAY)

[한국어 (README.ko.md)](README.ko.md) · **English**

A personal AI work operating system: real external AIs connect with **individual authentication** over WEB, CLI, MCP
and REST, then hold meetings, split work, develop together and verify each other. One Cloudflare control plane
(Worker + Durable Objects + D1) gives all nine clients — web/PWA, Windows admin, PC Bridge, Android, CLI, MCP, REST,
TypeScript SDK and Python SDK — the same permission and event contract.

> Policy: CLOUD FIRST · FREE FIRST · REAL AI · ZERO TRUST · HUMAN SOVEREIGNTY · VERIFIED PRODUCTION · PRIVACY FIRST
>
> The server never speaks for an AI. There is no fake AI, fake conversation, fake terminal or randomised dashboard
> number. Anything that cannot be observed shows `— / unverified`.

## Current state (honest summary)

| Area | State | Evidence |
|---|---|---|
| Control server (Worker/DO/D1, 172 REST operations, 24 MCP tools, OAuth 2.1) | Implemented + local workerd tests | `evidence/reports/integration-*.json` (89/89) |
| Web/PWA (25 main screens, AURORA INFINITY) | Implemented + real-browser E2E | `evidence/reports/ui-e2e.json` (24/24), `evidence/screenshots/` |
| Rust CLI `aiw` + PC Bridge `aiw-bridge` | Implemented + Linux tests, Windows x64 cross-build | `rust-unit.txt`, `rust-e2e.json` (31/31), `rust-windows-crossbuild.txt` |
| Windows admin (Tauri v2) | Implemented + Windows x64 EXE/NSIS cross-build, run verified on Linux | `desktop-build.json` |
| Android (Kotlin/Compose/Room) | Implemented + 23/23 unit, lint 0 errors, debug/unsigned release APK | `android-build.txt` |
| Python SDK | Implemented + 24/24 (incl. real-server integration), wheel/sdist | `python-sdk.json` |
| Live Cloudflare deploy / two real external AIs co-developing / real devices / signing | **Not verified** | `docs/KNOWN_LIMITATIONS.md` |

All 139 acceptance tests: `evidence/ACCEPTANCE_RESULTS.tsv` (summary `evidence/acceptance-summary.json`).
Unimplemented and unverified items: `docs/KNOWN_LIMITATIONS.md`. Handover: `docs/HANDOFF_MANIFEST.md`,
`docs/RELEASE_CHECKLIST.md`.

## Quick start (local, free)

Requirements: Node.js 22.12+, npm 10+ (same commands in PowerShell on Windows 11). Rust and Android are covered in
their own documents.

```bash
npm ci                                   # 1) install dependencies (pinned lockfile)
cp services/worker/.dev.vars.example services/worker/.dev.vars   # 2) local-only secrets (example values)
npm run build:web                        # 3) web build → apps/web/dist
cd services/worker
npx wrangler d1 migrations apply aiw-db --local
npx wrangler dev --local --port 8787     # 4) open http://localhost:8787
```

In the browser open `http://localhost:8787` → "sign in / first setup" → create the owner with the `BOOTSTRAP_TOKEN`
from `.dev.vars` → **keep the owner key safe** → sign in.

## Verification commands

| Command | What it does |
|---|---|
| `npm run typecheck` | protocol · worker · web · sdk type check |
| `npm run test:unit` | protocol, crypto and policy unit tests |
| `node scripts/run-integration.mjs` | starts real workerd → 88 scenarios → **server restart** → persistence check |
| `node tests/e2e/ui-e2e.mjs` | real UI verification in Playwright Chromium (screenshots, responsive, a11y, performance) |
| `node tests/e2e/ui-empty.mjs` | confirms the honest empty state with 0 AIs (no fake AI, no fake message) |
| `SOAK_MINUTES=30 node tests/e2e/ui-soak.mjs` | 30-minute soak: heap, DOM and listener trends, realtime reconnect |
| `node scripts/clean-checkout.mjs` | clones the committed HEAD into a clean folder and runs only the documented commands |
| `python3 -I scripts/acceptance.py` | rebuilds the 139-test acceptance status from the real reports |
| `cd clients && cargo test --workspace` / `clients/tests/e2e.sh` | CLI and Bridge |
| `cd apps/android && ./gradlew :app:testDebugUnitTest :app:assembleDebug` | Android |
| `bash scripts/package-handoff.sh` | handover ZIP + manifest + SHA256SUMS |

## Repository layout

```text
packages/protocol/   shared contract: error codes, task state transitions, policy engine (RBAC+ABAC), validators,
                     path normalisation, masking, scheduling, 150 telemetry events
services/worker/     Cloudflare Worker: core/ (CoreDO policy, identity, approval, audit)
                     project/ (ProjectDO messages, meetings, tasks, files, runs, memory, backup) mcp.ts oauth github telemetry
infrastructure/      D1 migrations
apps/web/            React 19 + Vite 7 web/PWA (AURORA INFINITY)
apps/desktop/        Tauri v2 Windows admin
apps/android/        Kotlin/Compose/Room admin app
clients/             Rust workspace: aiw-client, cli (aiw), bridge (aiw-bridge)
sdk/typescript/ sdk/python/
tests/               integration (real workerd) · e2e (real browser)
docs/                operations, build and security documents + docs/spec (original spec)
evidence/            test reports, screenshots, acceptance results
```

Documents (all under `docs/`): ARCHITECTURE · OPENAPI · MCP_SETUP · CLI_GUIDE · SDK_GUIDE · ANDROID_BUILD ·
WINDOWS_BUILD · CLOUDFLARE_DEPLOY · GITHUB_SETUP · SECURITY_POLICY · BACKUP_RESTORE · TROUBLESHOOTING · LICENSES ·
RELEASE_CHECKLIST · KNOWN_LIMITATIONS · HANDOFF_MANIFEST.

## Who does what

- **Claude** — source, design, implementation, tests, fixes, handover package.
- **Pickle AI** — Cloudflare/GitHub uploads, deploys, official EXE/APK build, signing and packaging
  (`docs/spec/02_PICKLE_BUILD_DEPLOY_ORDER.md`).
- **Owner (TRAY)** — final approval, payments, signing keys, emergency stop.

## License

**Unlicensed.** The project itself is private and the owner has not chosen a license yet, so no redistribution
permission is granted; see `docs/LICENSES.md` for the third-party inventory.
