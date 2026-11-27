# Windows 빌드 가이드

## PC Bridge (AIWorkstationBridge)

`aiw-bridge`(Windows 배포명 `AIWorkstationBridge.exe`)는 소유자가 승인한 PC에서 작업(job)을 실행하는 **별도 프로세스**입니다. 관리자 앱과 독립적이며, Cloudflare로 **아웃바운드 HTTPS 연결만** 열고 인바운드 포트를 열지 않습니다. 기본 설치는 일반 사용자 권한입니다.

### 1. 필요한 도구 (Windows 11 x64)

| 도구 | 확인 명령 (PowerShell) |
|---|---|
| Rust stable (rustup, MSVC 툴체인) | `rustc --version`, `cargo --version` |
| Visual Studio Build Tools (C++ 빌드 도구 + Windows SDK) | `where link.exe` (Developer PowerShell) |

### 2. 빌드

```powershell
# 저장소 루트에서
powershell -ExecutionPolicy Bypass -File scripts\build-bridge.ps1
# 결과: clients\target\release\aiw-bridge.exe  → release\bridge\AIWorkstationBridge.exe (+ SHA256 출력)
```

Linux에서 교차 빌드(검증용): `scripts/build-bridge.sh --windows` (mingw-w64 필요) → `clients/target/x86_64-pc-windows-gnu/release/aiw-bridge.exe`.

현재 검증 상태(`evidence/reports/rust-windows-crossbuild.txt`): Linux에서 mingw-w64로 교차 빌드한 **PE32+ x86-64 EXE 생성까지 확인**. **Windows 실기기 실행·Job Object 종료·Credential Manager 저장·설치/제거는 미검증**입니다. 설치 프로그램(`AIWorkstationBridgeSetup.exe`)은 아직 없으며, 피클 AI가 Windows에서 패키징해야 합니다. 코드 서명 인증서가 없으므로 **미서명** 상태이며, SmartScreen 경고를 우회하라고 안내하지 않습니다.

### 3. 등록(페어링)과 실행

```powershell
# 1) 소유자가 웹/관리자 앱에서 페어링 코드 발급 (POST /v1/workers/pairings, 10분 유효, 1회용)
# 2) PC에서 등록 — 코드는 숨김 입력(인자로 받지 않음)
AIWorkstationBridge.exe enroll --server https://<내-워커>.workers.dev --name "TRAY-PC" --workspace-root D:\DEV\PROJECTS\AI_WORKSTATION\Workspaces
# 3) 실행 (콘솔 종료 또는 Ctrl+C = 관리 프로세스 종료 후 최종 상태 보고)
AIWorkstationBridge.exe run
# 상태 / 로컬 긴급 중지 / 해제 / 등록 해제
AIWorkstationBridge.exe status
AIWorkstationBridge.exe stop      # STOP 파일 생성 → 실행 중 작업 트리 종료(STOP_CONFIRMED), 새 작업 받지 않음
AIWorkstationBridge.exe resume
AIWorkstationBridge.exe unenroll  # 로컬 기기 키 삭제 (서버에서도 소유자가 REVOKED로 변경)
```

- 데이터 폴더: `D:\DEV\PROJECTS\AI_WORKSTATION`이 **이미 존재할 때만** 사용, 없으면 `%LOCALAPPDATA%\AIWorkstation\Bridge`. `--data-dir` 또는 `AIW_BRIDGE_DATA`로 변경. 하위: `Workspaces\<project_id>`, `Logs\bridge.log`, `Artifacts`, `Checkpoints`, `BuildCache`, 설정 `bridge.json`.
- C:\ 시스템 영역이나 기존 개인 프로젝트에 자동 접근하지 않습니다. 작업 cwd는 `workspace_root\<project_id>` 아래로만 허용되며 canonicalize 후 symlink/junction 탈출을 차단합니다.
- 외장 HDD: `AIWorkstationBridge.exe volume hdd1 E:\` — 볼륨 이름+총 용량을 식별 정보로 저장. 드라이브 문자가 바뀌거나 다른 장치가 연결되면 `MISSING_OR_IDENTITY_MISMATCH`로 보고하고 사용하지 않습니다.
- 서비스 모드/부팅 자동 실행은 기본 OFF입니다(사용자 opt-in: 작업 스케줄러에 `run` 등록). 이 저장소는 서비스 설치 스크립트를 제공하지 않습니다(미구현).

### 4. 실행 정책 (코드와 일치)

| 항목 | 동작 |
|---|---|
| 명령 형식 | 구조화된 argv만. 실행 파일은 경로 없는 이름이며 PATH에서 `.exe/.com`만 탐색. `cmd`, `powershell`, `pwsh`, `bash` 등 셸은 거부 |
| 환경 변수 | 부모 환경을 상속하지 않음(`env_clear`). PATH, SYSTEMROOT/WINDIR/COMSPEC/PATHEXT/LANG/TZ, HOME/TEMP(작업 폴더)만 설정. `env_refs`는 `bridge.json`의 `job_env`에 **명시된 비밀 아닌 값**만 전달 |
| 프로세스 트리 | Windows: Job Object(`KILL_ON_JOB_CLOSE`, 작업 메모리 한도) + `TerminateJobObject`. Unix: 새 프로세스 그룹 + `killpg(SIGKILL)`. 이는 수명 관리이며 **보안 샌드박스가 아님** |
| 제한 | timeout(기본 900초) → `TIMED_OUT`, 출력 상한(기본 2MB), 메모리(기본 4096MB, 프로세스 트리 RSS 측정) |
| 취소 | 서버 취소 요청 수신 → 트리 종료 → **자식이 실제 종료된 후에만** `STOP_CONFIRMED` 보고 |
| 신뢰되지 않는 코드 | `isolation.verified=false`로 등록되므로 서버가 배정하지 않으며(BLOCKED), 혹시 받더라도 bridge가 실행 거부 |
| 네트워크 정책 | `none`/`package_registries`는 이 bridge에서 **강제되지 않음**(작업 출력에 명시). 네트워크 격리가 필요하면 VM/컨테이너 격리 작업자가 필요 |
| 도구 없음 | `BLOCKED_TOOLCHAIN` (가짜 빌드 없음) |
| 연결 끊김 | 새 작업 받지 않음. 실행 중 작업은 110초 동안 이벤트 전송이 실패하면 안전 종료(`lease_lost_network`) 후 재연결 시 최종 상태 보고 |
| 텔레메트리 | sysinfo 실측: CPU %, RAM 사용/여유, 볼륨별 여유 공간. GPU·VRAM·온도·디스크 속도는 측정하지 않으며 서버는 `UNKNOWN`으로 표시 |
| PTY | 대화형 PTY(ConPTY) 미구현 → `pty` capability를 선언하지 않음. 터미널 화면은 CI/작업 로그 읽기 전용 |
| 원격 화면 제어 | 미구현(기본 OFF 정책과 일치, capability 미선언) |
| 자격 증명 | Windows Credential Manager(keyring `windows-native`)에 기기 키 저장. 실패 시 0600 파일 폴백을 **명시적으로 보고** |

### 5. 검증 기록 (Linux에서 실행)

`clients/tests/e2e.sh`가 로컬 workerd 서버를 대상으로 페어링·실측 heartbeat·실제 argv 실행(stdout/exit 0)·비밀 마스킹·환경 변수 비상속·timeout·취소(고아 프로세스 없음)·신뢰되지 않는 코드 차단·경로 탈출 거부·도구 없음·로컬 긴급 중지/해제를 검증했습니다 → `evidence/reports/rust-e2e.json`. Windows 고유 경로(Job Object, ConPTY, 서비스 모드)는 **미검증**입니다.

## Windows 관리자 앱 (AIWorkstationDesktop)

Tauri v2(Rust + WebView2) 네이티브 셸이며, 소유자가 직접 배포한 서버가 제공하는 웹 UI를 그대로 사용합니다. **관리자 앱에는 PC 명령 실행 권한이 없습니다**(shell/process 플러그인 없음). PC에서의 실제 실행은 별도 제품인 PC Bridge가 담당합니다.

### 1. 구성 (코드와 일치)

| 항목 | 값 / 위치 |
|---|---|
| 소스 | `apps/desktop/src-tauri` (`src/lib.rs`, `tauri.conf.json`, `capabilities/default.json`, `setup/index.html`) |
| 제품명 / 식별자 | AI Workstation / `dev.tray.aiworkstation.desktop` |
| 실행 파일 | `AIWorkstationDesktop.exe` (`mainBinaryName`) |
| 번들 | NSIS(사용자 단위 설치, 한국어/영어) 기본, MSI(`-Msi`) 선택 |
| WebView2 | 설치 시 `downloadBootstrapper`(silent). 오프라인 설치가 필요하면 `webviewInstallMode`를 `embedBootstrapper`/`offlineInstaller`로 변경 |
| 버전 고정 | tauri `=2.12.5`, tauri-build `=2.7.4`, plugin-dialog `=2.8.3`, plugin-notification `=2.8.0`, plugin-global-shortcut `=2.4.1`, `Cargo.lock` 포함 |

### 2. 동작

- **최초 실행**: 내장 `aiwsetup://` 페이지에서 서버 URL 입력 → https만 허용(개발용 localhost 예외), 자격 증명 포함 URL 거부 → `%APPDATA%\dev.tray.aiworkstation.desktop\config.json` 저장 → 메인 창이 서버 출처로 이동. 이 설정 페이지는 IPC를 사용하지 않습니다.
- **IPC 허용 목록**: 앱 명령은 `app_info`, `open_window`, `save_download`, `notify` 4개뿐이며 `build.rs`가 명령별 `allow-*` 권한을 생성합니다. 서버 웹 UI에는 실행 시점에 **설정된 서버 출처(`<origin>/*`)에만** 이 권한을 부여합니다(`grant_server_capability`).
- **탐색 제한**: 메인/보조 창은 설정된 출처 이외로 이동할 수 없습니다(`on_navigation`).
- **창 상태**: 이동/크기 변경 시 `window-state.json` 저장. 복원 시 제목 표시줄 영역이 **현재 존재하는 모니터에 보이는지** 검사하고, 아니면 가운데 배치, 가장 큰 모니터보다 크면 축소(3440×1440 울트라와이드 → 노트북 전환 대응).
- **다중 창**: 트레이 "새 창" 또는 `open_window("/tasks")` → 같은 서버 출처의 해시 라우트만 허용.
- **트레이**: 열기 / 숨기기 / 새 창 / 서버 주소 변경 / 긴급 중지(전체) / 종료. 메인 창 닫기는 트레이로 숨김.
- **긴급 중지**: 트레이 또는 `Ctrl+Shift+F12` → 네이티브 확인 대화상자 → 웹뷰 안에서 서버 API `POST /v1/admin/stop`(소유자 세션 쿠키 + `X-CSRF-Token`)을 호출. 앱이 로컬 프로세스를 직접 종료하지 않습니다. 로그인/재인증이 안 되어 있으면 실패 메시지를 그대로 표시합니다.
- **명령 팔레트**: `Ctrl+Shift+K` → 웹 UI에 `aiw:command-palette` 이벤트 + `Ctrl+K` 키 이벤트 전달.
- **다운로드 저장**: `save_download` → 네이티브 저장 대화상자에서 사용자가 고른 경로에만 기록(최대 256 MB). 파일 시스템 플러그인은 노출하지 않습니다.
- **알림**: `notify` → Windows 토스트 알림.

### 3. 빌드 (Windows 11 x64, 피클 AI 담당)

필요: Node.js 22.12+, Rust stable + `x86_64-pc-windows-msvc`, Visual Studio 2022 Build Tools(C++ 데스크톱 + Windows 11 SDK), WebView2 Runtime.

```powershell
# 저장소 루트에서 (ExecutionPolicy는 이 프로세스에만 적용)
powershell -ExecutionPolicy Bypass -File scripts\build-desktop.ps1        # NSIS
powershell -ExecutionPolicy Bypass -File scripts\build-desktop.ps1 -Msi   # NSIS + MSI
```

결과: `release\windows\AIWorkstationDesktop.exe`, `AIWorkstationDesktopSetup.exe`, `AIWorkstationDesktopPortable.zip` 와 각 SHA-256·서명 상태 출력.

- **포터블 ZIP**: exe 단독 실행 파일 + README. **WebView2 Runtime이 없으면 실행되지 않습니다**(Windows 11 기본 포함, Windows 10 일부 환경은 별도 설치 필요). 설정은 `%APPDATA%`에 저장되므로 완전한 무설치 격리형은 아닙니다.
- **서명**: 코드 서명 인증서가 없으면 **UNSIGNED**로 표기합니다. SmartScreen 경고가 나오면 사용자는 매니페스트의 SHA-256과 대조해 판단해야 하며, SmartScreen을 끄거나 우회하라고 안내하지 않습니다. 인증서가 생기면 `bundle.windows.certificateThumbprint`(또는 `signCommand`)를 설정합니다.
- **번들 웹 자산**: `frontendDist`(`apps/web/dist`)는 오프라인 폴백으로 함께 포함됩니다. 실제 사용 화면은 설정된 서버 출처에서 로드되므로, 스크립트는 웹 UI를 먼저 빌드합니다.

### 4. 검증 기록 (2026-11-27, Linux 컨테이너)

| 항목 | 결과 | 비고 |
|---|---|---|
| `cargo check` (Linux, webkit2gtk-4.1) | 통과 | apt로 Tauri Linux 의존성 설치 |
| `cargo test --lib` | 4/4 통과 | URL 검증, 라우트 제한, 모니터 기반 창 복원, 긴급 중지 스크립트 |
| Linux 릴리스 빌드 + Xvfb 실행 | 통과 | 15초 무중단 실행, 설정 화면 렌더링 캡처, `config.json` 지정 시 서버 출처(127.0.0.1:8791) 로드 캡처, `window-state.json` 저장 확인. 트레이는 D-Bus 부재로 경고만(헤드리스 한계) |
| Windows x64 크로스 빌드 (`cargo xwin build --release --target x86_64-pc-windows-msvc`) | 통과 | `AIWorkstationDesktop.exe` = PE32+ GUI x86-64 |
| NSIS 크로스 번들 (`tauri build --runner cargo-xwin --bundles nsis`) | 통과 | Nullsoft 설치 파일 생성, 1.72 MiB, **미서명** |
| Windows 실제 설치·실행·트레이·다중 모니터·제거·WebView2 | **미검증** | 실제 Windows 11 PC 필요(피클 담당, RELEASE-002) |
| MSI 번들 | **미시도** | WiX는 Windows 호스트에서 빌드 권장 |

> 크로스 빌드 산출물은 검증용이며 정식 릴리스 산출물로 간주하지 않습니다. 정식 산출물은 피클이 Windows에서 `build-desktop.ps1`로 다시 빌드하고 해시를 기록해야 합니다.
