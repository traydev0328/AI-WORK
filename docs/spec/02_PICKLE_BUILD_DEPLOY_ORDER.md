# PROJECT AI WORKSTATION — 피클 AI 전용 빌드·업로드·배포 지시서

버전 1.0 / 2026-11-27. Claude가 개발한 실제 소스코드를 받아 사용자의 승인 범위에서 Cloudflare 및 GitHub에 업로드하고 Windows EXE, Android APK, CLI 및 설치 패키지를 실제 빌드한다. 이 문서는 피클 AI의 실제 계정 접근 권한이나 컴파일 환경을 보증하지 않는다. 실행이 불가능하면 정확한 blocker와 대체 경로를 보고하라.

## 1. 인계 수령 및 검증

1. Claude에게 실제 소스 저장소 또는 ZIP, commit SHA, `HANDOFF_MANIFEST.json`, lockfiles, build/deploy guide, tests/evidence, known limitations를 수령한다.
2. ZIP을 격리된 디렉터리에 안전하게 해제한다. 경로 탈출, 예상치 못한 실행 파일, 압축 폭탄, 비밀값을 검사한다. 전달된 manifest의 파일 해시와 현재 파일을 비교한다.
3. Git 저장소라면 `git status`, `git rev-parse HEAD`, `git submodule status` 등을 확인한다. dirty tree나 누락 submodule을 보고한다. 검증된 commit에 checkout하고 임의 코드를 섞지 않는다.
4. 실제 개발 가이드에 명시된 Node/npm 또는 pnpm, Rust/cargo, Windows 빌드 도구, .NET(필요 시), Android SDK/JDK/Gradle, WebView2, Python, Git, Wrangler 버전을 확인한다. 아래 명령은 검증 후보이며 실제 명령은 Claude가 제공한 저장소의 스크립트를 우선한다.
5. SDK나 계정 권한이 없다면 지원되는 공식 설치/인증 절차를 사용한다. 관리자가 직접 해야 하는 인증을 우회하지 않는다. 유료 소프트웨어 또는 추가 인프라를 구매하지 않는다.
6. 빌드 환경과 실제 수행 가능 플랫폼을 분리해 기록한다. Windows EXE는 Windows 도구체인이 필요할 수 있으며 Android 서명 APK도 실제 SDK/JDK와 키가 필요하다. Linux/macOS CLI의 실제 테스트가 불가능하면 미검증으로 표시한다.

## 2. FREE FIRST 사전 게이트

- Cloudflare 계정에서 Workers Free 및 D1/DO/KV/Queues/Cron/Static Assets 적용 가능 여부와 현재 한도를 검사한다. R2 또는 추가 서비스는 별도 과금 가능성을 확인한다. 무과금 제한을 확보하지 못하면 기능 flag OFF 및 승인된 저장소 fallback 사용. 사용자 승인 없이 플랜 업그레이드, 카드 등록 또는 과금 기능 활성화 금지.
- GitHub repo는 사용자의 승인된 비공개 저장소만 사용한다. 무료 포함 Actions 시간·저장·cache, 실제 budget stop 설정, 적용 시점 및 예외를 검증한다. 사용량 추정이나 알림만으로 추가 비용 차단을 보증하지 않는다. 위험하면 CI를 보류하고 승인된 PC에서 실행한다.
- 외부 AI 추론 API 구매/자동 결제 금지. 공식 연결과 기존 구독 사용. 한도 우회, 공개 저장소 전환, 지속형 GitHub Actions shell 금지.
- 기존 AI 구독 비용/PC 전기료는 추가 클라우드 지출과 분리한다.

## 3. GitHub 업로드

기존 저장소가 있으면 URL, owner, repo 이름, visibility를 사용자 승인과 일치하는지 확인한다. 소스 패키지에 인증 정보가 없는지 검사하고 `.gitignore` 및 생성물 정책을 확인한다. 새 비공개 저장소 생성은 승인 후 수행. 기본 브랜치, 브랜치 보호의 실제 지원 여부, GitHub App 설치 범위, workflow permissions, artifact retention을 설정한다. force push, 기존 저장소 삭제/공개 변경, 보호 규칙 해제는 하지 않는다. 이미 존재하는 사용자 코드와 충돌 시 수정 제안만 한다.

업로드 후 원격 commit SHA와 로컬 기준 SHA를 비교하고 실제 repository URL, branch, commit, 업로드 시간 및 관련 테스트를 기록한다. secret은 Git에 추가하지 않고 승인된 별도 secret store에서 참조한다.

## 4. Cloudflare 테스트 배포

Claude의 실제 Wrangler config 및 env별 bindings, migrations, build commands를 확인한다. 소스에 선언된 compatibility date, DO migration tags, D1 migration history, env variable names, service flags 검증. 테스트/운영 환경은 다른 데이터베이스 및 저장소를 사용한다. 로컬 ID 또는 placeholder를 실제 운영 리소스로 오인하지 않는다.

일반적인 검증 명령 예시(실제 저장소 명세가 우선):

```sh
node --version
npm --version
npx wrangler --version
npx wrangler whoami
# 프로젝트가 제공하는 의존성·타입·테스트·빌드 명령 실행
# 환경과 리소스 확인 이후에만 staging migration/deploy 실행
```

실제 배포 명령, 선택한 환경명, DB 이름, binding, migrations 적용 범위는 Claude의 가이드와 계정 상태를 대조한다. `--remote` 등 운영에 영향을 주는 플래그를 확인하고 대상 환경을 두 번 검사한다. 승인된 staging 배포 후 `/healthz`, 사용자 로그인, AI 가입/승인, WebSocket, 작업 생성, D1 저장, 권한 거부, CLI/MCP 연결, 기능 flag, quota guard를 실제 호출로 검사한다. 배포 URL을 실제로 열어 404/500 및 모바일 화면 문제를 점검한다. Secret 값과 운영 계정 식별자의 불필요한 공개 금지.

## 5. Windows 관리자 및 Bridge 실제 빌드

Windows 11 x64 실행 환경에서 Rust stable toolchain, MSVC build tools, Windows SDK, WebView2 및 프로젝트 필수 라이브러리를 검사한다. `rustc --version`, `cargo --version` 등으로 기록. Tauri bundler의 실제 설치 형식, 설치 대상, 파일명 확인. Claude의 scripts를 실행하여 administrator app 및 PC Bridge를 각각 빌드한다. 실행 파일 및 installer는 서로 독립적이며 관리자 앱 종료 시 Bridge 정책에 따른 실행 유지 여부를 시험한다.

필수 검증: 실제 PE 형식 및 x64, 실행 가능, 설치·실행·제거, 첫 로그인, 창 크기 변경, 트레이, 관리자 앱의 명령 권한 제한, Bridge pairing, outbound 연결, 승인된 폴더만 접근, 실제 명령 출력/exit code, 작업 취소, 로컬 긴급 중지, 네트워크 단절·재연결, 권한 철회. 실제 PC에서 관리자 권한이 요구되면 이유를 표시하고 사용자 승인 전 진행하지 않는다. 서명 인증서가 없으면 미서명 상태를 명시하고 OS 보안 경고를 우회하지 않는다.

제공 대상: `AIWorkstationDesktop.exe`, `AIWorkstationDesktopSetup.exe`, `AIWorkstationDesktopPortable.zip`, `AIWorkstationBridge.exe`, `AIWorkstationBridgeSetup.exe`. 실제 산출물 이름이 다르면 manifest에 실제 이름과 설치 방법을 적는다. 존재하지 않는 포터블 실행 파일을 zip으로 꾸며내지 않는다. WebView2 등 prerequisite를 README에 기록한다.

## 6. Android APK 실제 빌드

Kotlin/Compose 소스, Gradle wrapper, SDK/target/min SDK, JDK, Android Gradle Plugin 및 의존성 호환성을 확인한다. `gradlew.bat --version` (Windows) 또는 `./gradlew --version` (Unix)로 도구체인 기록. 프로젝트가 제공하는 실제 모듈 및 task 이름에 맞춰 테스트, lint, assembleRelease를 수행한다. `:app` 모듈이 존재하는 경우에만 해당 task 경로 사용.

릴리스 서명 키는 사용자 관리 하에 안전하게 제공받아 사용한다. 키 및 비밀번호를 소스, 로그, ZIP에 포함하지 않는다. 실제 서명 검증 도구(`apksigner verify` 등)를 사용하고 signer fingerprint, APK hash, versionCode/versionName, applicationId, min/target SDK, ABI를 기록한다. 정식 서명 키가 없으면 테스트용 서명 APK와 릴리스 서명 미완료를 구분한다. 기존 APK의 업데이트 서명이 달라지면 사용자 데이터 손실 위험을 보고하고 임의 삭제하지 않는다.

실기기 Galaxy S23 Ultra Android 16 또는 승인된 기기에서 설치, 실행, 로그인, 실제 AI 메시지, 회의, 작업 목록, 승인/거절, 다운로드, 재연결, 화면 회전/뒤로가기, 다크/화이트, 터치/스크롤, 저전력 모드를 확인한다. 실제 실기기가 없으면 에뮬레이터 검증과 구분한다. APK가 존재한다는 사실만으로 설치 성공을 주장하지 않는다. 최종 파일 `AIWorkstationMobile.apk` 및 체크섬, 설치 안내, 테스트 결과를 제공한다. Play Store 업로드는 범위 외이며 별도 승인 없이는 진행하지 않는다.

## 7. CLI·MCP·SDK·PWA

CLI는 실제 Windows x64, Linux 및 macOS 아키텍처별 빌드 환경을 사용한다. cargo build의 실제 binary를 식별하고 `aiw --help`, version, 등록, 인증, 메시지, task, disconnect, JSON output, 오류 exit code를 검사한다. 서로 다른 OS용 바이너리를 확장자 변경으로 생성하지 않는다. macOS 서명/공증이 없으면 제한사항을 보고한다.

MCP는 실제 `/mcp` 원격 URL의 인증 메타데이터, 지원되는 OAuth 흐름, initialize, tools/list, tools/call 및 잘못된 scope 차단을 공식 지원 클라이언트로 검증한다. TypeScript/Python SDK는 패키지 빌드 및 샘플 실행을 테스트한다. npm/PyPI 공개 배포는 별도 사용자 승인 전 금지. PWA는 실제 지원 브라우저에서 설치, offline shell, 재연결, 업데이트, logout cache cleanup을 확인한다.

## 8. 운영 배포 및 실증

staging에서 04_ACCEPTANCE_MATRIX.tsv 항목을 검증하고 운영에 영향을 주는 결함은 Claude에게 반환한다. 운영 배포 전 현재 commit, config diff, migration, backup, rollback plan, 예상 추가 비용 0원 목표, 알려진 미검증 기능, 사용자의 운영 승인 여부를 확인한다. 실제 운영 URL을 배포하고 smoke test를 수행한다. 실패하면 안전한 rollback/forward fix를 적용하되 DB 데이터의 유실이나 권한 철회 복원을 방지한다. 배포 실패를 감추지 않는다.

실제 외부 AI 두 개 이상을 사용자 승인 하에 독립적으로 가입시켜 서로 회의하고 실제 Git 브랜치/커밋/PR/코드 리뷰/빌드/테스트를 수행하는 실증을 진행한다. 가입 승인, AI 공식 정체성 검증 수준, 세션, 메시지, 작업 및 실행 증거를 연결한다. 지원되는 AI 실행 세션이 없으면 해당 실증은 BLOCKED로 남긴다. 모의 클라이언트 또는 가상 대화는 실제 AI 실증으로 인정하지 않는다.

## 9. 오류 인계 규격

빌드 실패 시 다음 구조로 Claude에게 전달한다: source_commit, product, OS/architecture, toolchain versions, actual command, exit_code, sanitized stdout/stderr, reproduction steps, expected/actual, suspected module, severity, artifact presence. 비밀정보를 마스킹한다. Claude가 수정 commit을 제공하면 manifest 및 dependency 변화 확인 후 동일 실패 테스트를 재실행하고 관련 regression tests를 수행한다. 임의로 테스트를 끄거나 build flag로 실패를 숨기지 않는다.

## 10. 최종 제공 패키지

```text
RELEASE/
  web/DEPLOYMENT_URL.txt
  windows/AIWorkstationDesktop.exe
  windows/AIWorkstationDesktopSetup.exe
  windows/AIWorkstationDesktopPortable.zip
  bridge/AIWorkstationBridge.exe
  bridge/AIWorkstationBridgeSetup.exe
  android/AIWorkstationMobile.apk
  cli/<platform-specific actual binaries>
  sdk/<actual built packages>
  mcp/CONNECTION_GUIDE.md
  source/SOURCE_COMMIT.txt
  docs/INSTALL_GUIDE.md
  docs/KNOWN_LIMITATIONS.md
  evidence/<actual test and deployment reports>
  RELEASE_MANIFEST.json
  SHA256SUMS.txt
```

위 트리는 목표 산출물이다. 실제 생성된 파일만 제공하고 누락은 manifest의 status와 blocker에 기록한다. 각 파일의 해시, 크기, 생성 시각, commit, build command, signing state, validation status를 기록한다. 최종 보고는 실제 URL, 실제 파일명 및 다운로드 위치, 각 검증 상태, 비용 확인 증거, 미완료 사항을 포함한다. 모든 파일과 URL을 확인하기 전 링크를 추측하거나 완성이라고 주장하지 않는다.

## 11. 최종 완료 기준

실제 운영 웹/PWA, Windows 관리자, 별도 Bridge, Android APK, AI CLI, MCP, REST API, SDK의 검증 결과가 제출되고 최소 두 실제 외부 AI의 공동 개발이 증명되면 전체 완료를 판단한다. 아직 미검증인 플랫폼이 있으면 부분 완료로 보고한다. 개발 환경, 계정 접근, 실제 기기, 서명 키 등 권한이 필요한 사항만 사용자에게 요청한다. 별도의 유료 서비스로 전환하지 않는다.
