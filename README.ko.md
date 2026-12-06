# PROJECT AI WORKSTATION — INFINITY PRODUCTION EDITION (TRAY)

[English (README.md)](README.md) · **한국어**

실제 외부 AI가 WEB·CLI·MCP·REST로 **개별 인증**해 접속하고, 회의·작업 분담·공동 개발·검증을 수행하는 개인용 AI 작업 운영체제입니다. 하나의 Cloudflare 제어면(Worker + Durable Objects + D1)이 9개 제품(웹/PWA, Windows 관리자, PC Bridge, Android, CLI, MCP, REST, TS SDK, Python SDK)에 같은 권한·이벤트 계약을 제공합니다.

> 정책: CLOUD FIRST · FREE FIRST · REAL AI · ZERO TRUST · HUMAN SOVEREIGNTY · VERIFIED PRODUCTION · PRIVACY FIRST
> 서버는 AI 대신 말하지 않습니다. 가짜 AI·가짜 대화·가짜 터미널·무작위 관제 수치는 없습니다. 관측할 수 없는 값은 `— / 미확인`입니다.

## 현재 상태 (정직한 요약)

| 구분 | 상태 | 근거 |
|---|---|---|
| 제어 서버(Worker/DO/D1, REST 172 operations, MCP 24 tools, OAuth 2.1) | 구현 + 로컬 workerd 실테스트 | `evidence/reports/integration-*.json` (89/89) |
| 웹/PWA (25개 주요 화면, AURORA INFINITY) | 구현 + 실브라우저 E2E | `evidence/reports/ui-e2e.json` (24/24), `evidence/screenshots/` |
| Rust CLI `aiw` + PC Bridge `aiw-bridge` | 구현 + Linux 실테스트, Windows x64 크로스 빌드 | `rust-unit.txt`, `rust-e2e.json` (31/31), `rust-windows-crossbuild.txt` |
| Windows 관리자(Tauri v2) | 구현 + Windows x64 EXE/NSIS 크로스 빌드, Linux 실행 확인 | `desktop-build.json` |
| Android(Kotlin/Compose/Room) | 구현 + 단위 23/23, lint 0 error, debug/unsigned release APK | `android-build.txt` |
| Python SDK | 구현 + 24/24 (실서버 통합 포함), wheel/sdist | `python-sdk.json` |
| 실제 Cloudflare 배포 / 실제 외부 AI 2개 공동 개발 / 실기기 / 서명 | **미검증 (피클·사용자 승인 필요)** | `docs/KNOWN_LIMITATIONS.md` |

전체 139개 수락 테스트 상태: `evidence/ACCEPTANCE_RESULTS.tsv` (요약 `evidence/acceptance-summary.json`). 미구현·미검증 목록: `docs/KNOWN_LIMITATIONS.md`. 인계 절차: `docs/HANDOFF_MANIFEST.md`, `docs/RELEASE_CHECKLIST.md`.

## 빠른 시작 (로컬, 무료)

준비물: Node.js 22.12+, npm 10+ (Windows 11은 PowerShell에서 동일). Rust/Android는 해당 문서 참고.

```bash
npm ci                                   # 1) 의존성 설치 (package-lock 고정)
cp services/worker/.dev.vars.example services/worker/.dev.vars   # 2) 로컬 전용 비밀값(예시값)
npm run build:web                        # 3) 웹 빌드 → apps/web/dist
cd services/worker
npx wrangler d1 migrations apply aiw-db --local
npx wrangler dev --local --port 8787     # 4) http://localhost:8787 열기
```

브라우저에서 `http://localhost:8787` → "로그인/초기 설정" → `.dev.vars`의 `BOOTSTRAP_TOKEN`으로 소유자 생성 → **소유자 키를 안전하게 보관** → 로그인.

## 검증 명령

| 명령 | 내용 |
|---|---|
| `npm run typecheck` | protocol · worker · web · sdk 타입 검사 |
| `npm run test:unit` | 프로토콜/암호화/정책 단위 테스트 |
| `node scripts/run-integration.mjs` | 실제 workerd 기동 → 88개 시나리오 → **서버 재시작** → 영속성 검증 |
| `node tests/e2e/ui-e2e.mjs` | Playwright Chromium으로 웹 UI 실검증(스크린샷·반응형·접근성·성능) |
| `node tests/e2e/ui-empty.mjs` | AI 0명 상태의 정직한 빈 화면 확인(가짜 AI·가짜 메시지 없음) |
| `SOAK_MINUTES=30 node tests/e2e/ui-soak.mjs` | 30분 장시간 사용: 힙·DOM·리스너 추세, 실시간 재연결, 실시간 전달 |
| `node scripts/clean-checkout.mjs` | 커밋된 HEAD를 깨끗한 폴더에 clone → 문서의 명령만으로 설치·검사·빌드 |
| `python3 -I scripts/acceptance.py` | 실제 리포트에서 139개 수락 테스트 상태 생성 |
| `cd clients && cargo test --workspace` / `clients/tests/e2e.sh` | CLI·Bridge |
| `cd apps/android && ./gradlew :app:testDebugUnitTest :app:assembleDebug` | Android |
| `bash scripts/package-handoff.sh` | 인계 ZIP + 매니페스트 + SHA256SUMS 생성 |

## 저장소 구조

```text
packages/protocol/   공통 계약: 오류 코드, 작업 상태 전이표, 정책 엔진(RBAC+ABAC), 검증기, 경로 정규화, 마스킹, 일정, 텔레메트리 150
services/worker/     Cloudflare Worker: core/(CoreDO 정책결정·신원·승인·감사) project/(ProjectDO 메시지·회의·작업·파일·실행·기억·백업) mcp.ts oauth github telemetry
infrastructure/      D1 migrations
apps/web/            React 19 + Vite 7 웹/PWA (AURORA INFINITY)
apps/desktop/        Tauri v2 Windows 관리자
apps/android/        Kotlin/Compose/Room 관리자 앱
clients/             Rust workspace: aiw-client, cli(aiw), bridge(aiw-bridge)
sdk/typescript/ sdk/python/
tests/               integration(실 workerd) · e2e(실 브라우저)
docs/                운영·빌드·보안 문서 + docs/spec(원본 명세)
evidence/            테스트 보고서·스크린샷·수락 결과
```

문서 목록: ARCHITECTURE · OPENAPI · MCP_SETUP · CLI_GUIDE · SDK_GUIDE · ANDROID_BUILD · WINDOWS_BUILD · CLOUDFLARE_DEPLOY · GITHUB_SETUP · SECURITY_POLICY · BACKUP_RESTORE · TROUBLESHOOTING · LICENSES · RELEASE_CHECKLIST · KNOWN_LIMITATIONS · HANDOFF_MANIFEST (모두 `docs/`).

## 역할

- **Claude**: 소스·디자인·구현·테스트·수정, 인계 패키지
- **피클 AI**: Cloudflare/GitHub 업로드·배포, EXE/APK 정식 빌드·서명·패키징 (`docs/spec/02_PICKLE_BUILD_DEPLOY_ORDER.md`)
- **사용자(TRAY)**: 최종 승인·결제·서명키·긴급 중지 통제권

## 라이선스

프로젝트 자체는 `UNLICENSED`(개인 소유, 비공개)이며 재배포 전 소유자 결정이 필요합니다. 서드파티 목록은 `docs/LICENSES.md`.
