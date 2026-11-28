# TRAY Control Deck v1.3.0 — 테스트 보고서

## v1.3.0 추가 검증 (2026-11-28)
| 항목 | 결과 | 근거 |
|---|---|---|
| .NET xUnit | **65 / 65 통과**. 위젯 검증, 날씨 파싱·좌표 반올림·꺼짐=UNAVAILABLE 테스트 추가 | build-all.sh 로그 |
| T010 간헐 실패 → **수정** | 원인: 서버가 연결을 닫을 때 수신 대기 토큰도 함께 취소 → .NET이 소켓을 즉시 Abort → 해제 사유(DEVICE_REVOKED) 프레임 유실. 수신 토큰을 분리해 close handshake 후에만 취소하도록 변경. **CPU 부하(영상 렌더링) 상태에서 전체 스위트 10회 연속 통과** | `DeckServer.cs ClientSession.Close` |
| Android JVM 단위 테스트 | **12 / 12 통과**. 위젯 슬라이드쇼·테마 자산이 캐시 정리 대상에서 빠지지 않는지, 위젯 설정이 재직렬화 후에도 보존되는지 검증 | testTabletDebugUnitTest |
| Android ↔ .NET 상호운용 | **1 / 1 통과** — `INTEROP OK` (페어링→동기화→센서→명령→RTT→재연결), 빌드 스크립트 실행 중 측정 | scripts/interop-test.sh |
| 태블릿·폰 HTML UI | 위젯 페이지(타이머 실행·날씨·달력·메모), 폰 레이아웃, 설정(그래픽 품질) 렌더링 — **JS 오류 0** | `evidence/ui-preview` |
| Studio HTML UI | 테마 스튜디오(갤러리·편집기·랜덤), 편집기 고급 스타일·일괄 편집·효과 미리보기·폰 미리보기, 매크로 플로우(조건 분기 삽입) 렌더링 — **JS 오류 0**. 이 검증으로 테마 스튜디오의 "초기 화면 렌더 누락" 버그를 발견·수정 | `evidence/studio-preview` |
| 성능 안전장치 | 헤드리스 Chromium(소프트웨어 렌더링)에서 자동으로 '절전'까지 내려가는 것 확인(4 FPS 측정). 실기기 FPS는 **미검증** | 설정 화면 스크린샷 |
| 공식 영상 테마팩 | 1920×1080 H.264 High 30fps 20초 루프 생성. ffprobe로 코덱·해상도·길이 확인. 팩 형식은 엔진 가져오기 규칙(경로·해시·확장자)과 일치 | `themes/tools/make-video-packs.cjs` |
| 날씨(Open-Meteo) 실제 호출 | **미검증**: 이 컨테이너에서 외부 API 실호출 테스트를 하지 않음. 응답 파싱은 고정 샘플로만 검증 | — |
| 실기기 | 새 애니메이션(3D 틸트·자이로 패럴랙스·컨페티 등)의 실제 체감·발열·FPS는 **미검증** | — |

---

## v1.2.0 기준 보고서 (이전)

## v1.2.0 추가 검증 (2026-11-28, 테마 엔진 v2 · 폰 전용 APK)
| 항목 | 결과 |
|---|---|
| .NET xUnit | **63 / 63 통과** (테마 로드·검증·확장 필드 보존·내장 테마 포함, 테마팩 왕복·악성 팩 거부 테스트 추가) |
| Android JVM 단위 테스트 | **11 / 11 통과** (v2 테마 36종 파싱 포함) |
| Android lint (tablet / phone release) | 오류 0 / 0 |
| Android ↔ .NET 상호운용 | **INTEROP OK** |
| APK | tablet `com.tray.controldeck` 1.2.0 (3) · phone `com.tray.controldeck.phone` 1.2.0-phone (3, 세로 고정) — 같은 서명 키 |
| 테마 렌더링 | Theme Lab에서 36종 모두 애니메이션 렌더링, JS 오류 0 (`evidence/theme-lab`); 태블릿·폰 화면 미리보기 JS 오류 0 (`evidence/ui-preview`) |
| 실기기 | 새 테마 애니메이션의 실제 기기 성능(FPS·발열)은 **미검증** |


## v1.1.0 추가 검증 (2026-11-28, HTML UI 개편)
- 시험 환경은 아래 v1.0.0과 동일한 Linux 컨테이너. **Windows PC·Android 실기기는 이번에도 없음.**

| 항목 | 결과 | 근거 |
|---|---|---|
| .NET xUnit (Core·서버·E2E) | **57 / 57 통과** | `scripts/build-all.sh` 실행 로그 |
| Android JVM 단위 테스트 / lint(release) | 10 / 10 통과 / 오류 0 | build-all.sh (`:app:testDebugUnitTest :app:lintRelease`) |
| Android ↔ .NET 상호운용 (HTML UI 전환 후) | **1 / 1 통과** — `INTEROP OK` (페어링→동기화(영상 자산)→센서→명령→RTT→재연결) | `scripts/interop-test.sh` |
| APK 서명·버전 | v1.0.0과 **같은 서명 키**(SHA-256 2bc15ad6…7abd), versionCode 2 / 1.1.0 → 덮어쓰기 업데이트 가능 | `apksigner verify --print-certs`, `aapt2 dump badging` |
| APK 내 HTML UI 포함 / R8 후 JS 브리지 유지 | `assets/ui/{index.html,app.css,app.js,icons.js}` 포함, `DeckBridge.call` 보존 | `unzip -l`, R8 mapping |
| Android HTML UI 렌더링 | Chromium(모의 데이터)에서 페어링·조작대(태블릿/폰)·오프라인·탭 피드백·설정 시트 렌더링, **JS 오류 0** | `evidence/ui-preview/*.png` |
| Windows HTML Studio 렌더링 | Chromium(모의 호스트)에서 13개 화면 + 기기 승인 창 + 라이트 테마 렌더링, **JS 오류 0** | `evidence/studio-preview/*.png`, `windows/ui-preview/shoot.js` |
| Studio publish 구성 | `ui/` 폴더·`WebView2Loader.dll`·`Microsoft.Web.WebView2.*.dll` 포함 확인 | `windows/out/app` 목록 |
| 실기기 설치 | **부분 증거**: 사용자가 보낸 실제 기기 스크린샷에서 v1.0.0 APK가 설치·실행되어 페어링 화면이 표시됨을 확인 (T003 일부). v1.1.0 실기기 실행은 미검증 | 사용자 제공 스크린샷 |
| WebView2 실제 동작(Windows) | **BLOCKED** — Windows 없음. 런타임이 없을 때의 클래식 화면 대체 경로는 코드로만 확인 | — |

> 모의 데이터(`android/ui-preview/mock-bridge.js`, `windows/ui-preview/mock-host.js`)는 **스크린샷용**이며 배포물에 포함되지 않습니다. 실제 앱/Studio는 엔진의 실제 데이터만 표시합니다.

---

## v1.0.0 기준 보고서

- 실행일: 2026-11-27 · 커밋: 이 보고서가 포함된 커밋 (브랜치 `ccr-02a02664-au3obe`)
- 시험 환경: Linux 클라우드 컨테이너 (Ubuntu 24.04, x64 4 vCPU, 15 GiB), .NET SDK 10.0.404 / 런타임 10.0.15, OpenJDK 21, Android SDK 36 / build-tools 36.0.0, Gradle 8.14.3, NSIS 3
- **실기기 없음**: Windows 11 PC, 갤럭시 탭 S6 Lite, 공유기/Wi‑Fi 환경이 없었고, KVM이 없어 Android 에뮬레이터도 실행 불가, Wine은 컨테이너에서 자체 비정상 종료.

## 판정 규칙 (명세 §23)
- **PASS(자동)**: 자동 테스트가 실제 코드 경로(실제 TLS/WSS, 실제 SQLite, 실제 파일 I/O)로 기대 결과를 확인. OS 조작이 필요한 경우 *기록용 테스트 더블*을 사용했으며 이는 "엔진 파이프라인"까지만 증명합니다.
- **PASS(상호운용)**: APK 안의 Kotlin 클라이언트 코드가 실제 .NET 엔진(DevHost)과 루프백 TLS로 통신해 확인.
- **BLOCKED**: 실기기/OS/외부 서비스가 없어 검증 불가. **PASS로 간주하지 않습니다.**
- **미검증**: 구현했지만 이번에 자동 테스트도 없음.
- 한 항목이 "자동 PASS + 실기기 BLOCKED"이면 **종합 판정은 BLOCKED**입니다 (실기기 기준 합격 조건 미확인).

## 요약
| 구분 | 수 |
|---|---|
| .NET xUnit (Core·서버·E2E) | **57 / 57 통과** (5회 연속 재실행 안정) — `logs/dotnet-tests.txt` |
| Android JVM 단위 테스트 | **10 / 10 통과** — `logs/TEST-com.tray.controldeck.ProtocolTest.xml` |
| Android ↔ .NET 상호운용 | **1 / 1 통과** (페어링→동기화(영상 자산 포함)→센서→명령→RTT→자동 재연결) — `logs/interop-android-vs-dotnet.txt` |
| Android lint (release) | 오류 0, 경고 28 (버전 업데이트 권고 등) — `logs/android-lint-release.xml` |
| Windows 빌드 | Engine / Studio(WPF) / SensorHelper / Platform: 컴파일·self-contained publish 성공 |
| 설치 파일 | NSIS 빌드 성공, 638개 파일 포함 확인(7z 목록) |
| 실기기 시험 | **0건 수행 (전부 BLOCKED)** |

## 발견·수정한 결함 (재현 → 수정 → 재검증)
| # | 증상 | 원인 | 수정 | 재검증 |
|---|---|---|---|---|
| 1 | 철회/인증 실패 시 태블릿이 오류 코드를 못 받고 끊김(부하 시 간헐) | 마지막 오류 프레임을 writer 루프와 동시에 송신 + 직후 `Abort()`가 TLS 버퍼를 폐기 | 종료 센티널을 우선순위 큐로 직렬화, close 핸드셰이크 대기 후 Abort | T008/T010 포함 전체 5회 연속 57/57 |
| 2 | 매크로 조건 `x gt 3`이 예외로 FAILED | 코드로 생성한 `JsonValue<int>`는 `GetValue<double>()` 불가 | 공통 `AsDouble()` 변환기 도입 (프로토콜·매크로·액션 인수 전부) | T043 PASS |
| 3 | `getDisplay()` (API 30) 호출 → **Android 10에서 크래시** | minSdk 29 위반 | DisplayManager 경유로 변경 | lint NewApi 오류 0 |
| 4 | Compose에서 `StateFlow.value` 직접 읽기 → 화면 갱신 누락 | lint StateFlowValueCalledInComposition | `collectAsState` 사용 | lint 오류 0 |
| 5 | SQLitePCLRaw 2.1.11 고위험 취약점 경고 (GHSA-2m69-gcr7-jv3q) | 구버전 네이티브 SQLite | Microsoft.Data.Sqlite 10.0.15 (SQLitePCLRaw 3.0.5) | 경고 0 |
| 6 | 대기 화면 '영상' 모드를 Studio에서 선택 불가 | UI 누락 | Studio 모드/영상 선택 추가, 태블릿 정적 대체 | 빌드 |
| 7 | NSIS 업데이트 백업 단계에서 상대 점프가 매크로를 건너뜀 | `IfFileExists ... +4` + 다중 명령 매크로 | `${If} ${FileExists}` 블록 | 빌드 |
| 8 | p99 기대값 오류(테스트 자체) | nearest-rank p99=10ms가 맞음 | 테스트 수정 (1% LOW=20fps vs 1000/p99=100fps 차이 명시) | PASS |

## T001–T095
| ID | 시험 | 자동 / 상호운용 증거 | 실기기 | 종합 |
|---|---|---|---|---|
| T001 | 깨끗한 Win11 설치 | 설치 파일 빌드·내용 검증 | 미수행 | **BLOCKED** |
| T002 | Android 10+ 설치 | APK 빌드, v2 서명 검증, minSdk 29/target 36, lint 0 | 미수행 | **BLOCKED** |
| T003 | 설치 파일 검증 | 파일명·크기·SHA256·버전·서명 상태 기록 (`dist/SHA256SUMS.txt`) | — | **PASS** |
| T004 | 첫 QR 페어링 | E2E `PairAndConnect`, 상호운용 pair() PASS | 미수행 | BLOCKED |
| T005 | 인터넷 차단 | 모든 시험이 외부 서비스 없이 루프백에서 동작 (설계상 외부 호출 없음) | 미수행 | BLOCKED |
| T006 | QR 만료 | `QrExpiryAndReuse`, `ReissueAndDeny` PASS | — | PASS(자동) |
| T007 | QR 재사용 | `QrExpiryAndReuse` PASS (2번째 claim → PAIRING_REUSED) | — | PASS(자동) |
| T008 | 비인증 LAN 요청 | `UnauthenticatedBlocked` PASS (manifest/revision/asset 401, WS AUTH_REQUIRED) | — | PASS(자동) |
| T009 | 가짜 서버 | `WrongPinRejected` PASS (pin 불일치 → TLS 거부) | — | PASS(자동) |
| T010 | 기기 철회 | `Revoke` PASS (DEVICE_REVOKED 수신, 재인증 실패) | — | PASS(자동) |
| T011 | Wi‑Fi 껐다 켜기 | 상호운용: stop/start 후 저장 인증으로 자동 재연결, 중복 실행 없음 | 미수행 | BLOCKED |
| T012 | PC IP 변경 | mDNS 응답 패킷 단위 테스트 PASS | NSD 미수행 | BLOCKED |
| T013 | 게스트 Wi‑Fi 격리 | 진단 화면 구현(TCP→TLS→인증 단계) | 미수행 | BLOCKED |
| T014 | 방화벽 차단 | 진단·방화벽 확인 기능 구현 | 미수행 | BLOCKED |
| T015 | 프로토콜 불일치 | `VersionMismatch` PASS | — | PASS(자동) |
| T016 | Studio 종료 | Engine/Studio 별도 프로세스 구조 | 미수행 | BLOCKED |
| T017 | 로그인 자동 시작 | HKCU Run 등록 구현 | 미수행 | BLOCKED |
| T018 | 페이지 추가 | `ProfileSyncAndAssets` PASS (새 페이지가 해시 검증된 revision에 포함), 상호운용 동기화 PASS | 화면 미확인 | BLOCKED |
| T019 | 페이지 삭제·복제 | Studio 로직 구현 (참조 정리, 타일 ID 재발급) | 미수행 | 미검증 |
| T020 | 페이지 순서 | order 필드 동기화, 태블릿 order 정렬 | 미수행 | 미검증 |
| T021 | 격자 크기 변경 | `DetectsOverlapAndBounds` PASS, 축소 시 타일 이동(삭제 없음) 구현 | 미수행 | BLOCKED |
| T022 | 드래그 배치 일치 | 공통 논리 좌표(row/col/span) | 미수행 | BLOCKED |
| T023 | Undo/Redo | 100단계 스냅샷 구현 | 미수행 | 미검증 |
| T024 | 100페이지/2,000타일 | 검증+직렬화+역직렬화 **35 ms**, JSON 524,744 B (`logs/T024-large-profile.txt`) | UI 성능 미측정 | BLOCKED |
| T025 | 동기화 중 중단 | 잘못된 draft 적용 거부·이전 유지 PASS, 변조 스냅샷 거부·이전 유지(Kotlin) PASS | 미수행 | BLOCKED |
| T026 | 손상 자산 | `assetCacheVerifiesHash` PASS, 서버 스냅샷 해시 검증 PASS | — | PASS(자동) |
| T027 | 디스크 부족 | 여유 공간 검사 → DISK_FULL NACK 구현 | — | 미검증 |
| T028 | 오프라인 조작 | 상호운용: 오프라인 invoke 즉시 실패·미적재 PASS; 재시작 후 UNKNOWN_OUTCOME·재실행 없음 PASS | — | PASS(자동) |
| T029 | 앱 실행 | `InvokeLaunch` 파이프라인 PASS (테스트 더블) | 실제 실행 미확인 | BLOCKED |
| T030 | 파일/폴더 열기 | 존재 확인·승인 경로만 실행 구현 | 미수행 | BLOCKED |
| T031 | URL 열기 | URL scheme 허용 목록 테스트 PASS | 미수행 | BLOCKED |
| T032 | 단축키 | `LockedBlocksInput`에서 CTRL+C 전달 PASS (더블) | 미수행 | BLOCKED |
| T033 | Unicode 텍스트 | KEYEVENTF_UNICODE 구현 | 미수행 | BLOCKED |
| T034 | 터치패드 | 서버 처리 구현 | 미수행 | BLOCKED |
| T035 | 슬라이더 | `SliderVolume` PASS (적용·readback·범위 고정·늦은 입력 폐기) | 실제 음량 미확인 | BLOCKED |
| T036 | 다이얼 | 슬라이더와 동일 경로 + step | 미수행 | BLOCKED |
| T037 | 조이스틱 | `JoystickAndRelease` PASS (방향키 hold → end 시 neutral) | 미수행 | BLOCKED |
| T038 | 롱프레스 | 제스처 분류 구현 (등록 시에만 대기) | 미수행 | BLOCKED |
| T039 | 더블탭 | 등록 타일만 지연 구현 | 미수행 | BLOCKED |
| T040 | 멀티터치 | 컨트롤별 독립 pointer 소비 구현 | 미수행 | BLOCKED |
| T041 | 스와이프 충돌 | 컨트롤 pointer 소비 / 이동 시 탭 취소 구현 | 미수행 | BLOCKED |
| T042 | 키 홀드 해제 실패 모의 | `JoystickAndRelease` PASS (watchdog 1 s, 연결 끊김 시 releaseAll) | — | PASS(자동) |
| T043 | 매크로 순서 | `Order` PASS | — | PASS(자동) |
| T044 | 실패 정책 | `FailurePolicies` PASS (STOP/CONTINUE/멱등만 재시도) | — | PASS(자동) |
| T045 | 매크로 취소 | `CancelAndTimeout` PASS (비가역 결과 목록 보고) | — | PASS(자동) |
| T046 | 중복 재전송 | `DuplicateRequest` PASS (1회 실행, 충돌 거절) | — | PASS(자동) |
| T047 | 충돌 직후 복구 | `CrashRecovery` PASS (UNKNOWN_OUTCOME, 재실행 0) | — | PASS(자동) |
| T048 | 잠금/UAC | 잠금 시 입력 거부 PASS(더블), UIPI 감지 구현 | 미수행 | BLOCKED |
| T049 | 앱별 음량 | Core Audio 세션 구현 | 미수행 | BLOCKED |
| T050 | 미설치 앱 | TARGET_NOT_FOUND 처리 구현 | 미수행 | BLOCKED |
| T051 | 로컬 PC 영상 | 기본/VLC 열기 구현 | 미수행 | BLOCKED |
| T052 | YouTube 열기 | 공식 URL 열기 (재생 주장 없음) | 미수행 | BLOCKED |
| T053 | Spotify/미디어 | GSMTC capability 검사 구현 | 미수행 | BLOCKED |
| T054 | 진행·제목 | GSMTC 타임라인 발행 구현 | 미수행 | BLOCKED |
| T055 | 태블릿 영상 | 상호운용: 실제 H.264/AAC MP4 자산 동기화·해시 일치 PASS | 재생 미확인 | BLOCKED |
| T056 | 오프라인 영상 | 로컬 캐시 파일 재생 구조 | 미수행 | BLOCKED |
| T057 | 미지원 코덱 | Media3 오류 → 안내·정적 대체 구현 | 미수행 | BLOCKED |
| T058 | 음악 시각화 | 무음 → null(그리지 않음) 구현 | 미수행 | BLOCKED |
| T059 | CPU·RAM | 상호운용: 실제 /proc CPU 값 수신(개발 호스트) | Windows PDH 미확인 | BLOCKED |
| T060 | NVIDIA GPU | NVML P/Invoke 구현 | 미수행 | BLOCKED |
| T061 | 보드·팬 | LHM + 도우미 구현, 미지원 이유 표시 | 미수행 | BLOCKED |
| T062 | NVMe/USB HDD | 드라이브·PhysicalDisk·LHM 저장장치 | 미수행 | BLOCKED |
| T063 | 네트워크 | 누적 카운터 차분·reset 감지 PASS(`CounterReset`) | 미수행 | BLOCKED |
| T064 | 게임 FPS | 1% LOW 정의 PASS(`FrameStatsLow`), PresentMon 2.4.1 플래그 존재 확인 | 미수행 | BLOCKED |
| T065 | 센서 미지원 | `HubIsolation`, `TelemetrySubscribe` PASS (null·UNSUPPORTED ≠ 0) | — | PASS(자동) |
| T066 | 센서 기록 | `HistoryAndCsv` PASS (min/max/avg, GAP 행) | — | PASS(자동) |
| T067 | 온도 경고 | `Alerts` PASS (지속·hysteresis·오류값 무시), `SensorThreshold` PASS | 실센서 미수행 | PASS(fixture) / 실센서 BLOCKED |
| T068 | 테마 4종 | 4종 정의·페이지별 적용 검증 PASS | 화면 미확인 | BLOCKED |
| T069 | GIF/영상 배경 | 화면 밖 release(VideoBudget) 구현 | 미수행 | BLOCKED |
| T070 | 60FPS | — | 미측정 | BLOCKED |
| T071 | 자동 앱 감지 | `AutomationPageSwitch` PASS (디바운스 후 전면 앱 재확인) | 미수행 | PASS(자동) / 실OS BLOCKED |
| T072 | 수동 우선 | `AutomationPageSwitch` PASS (고정 시 '수동 고정 중' 생략) | — | PASS(자동) |
| T073 | 자동화 반복 | `Rules` PASS (디바운스·쿨다운·검토 필요 규칙 미실행) | — | PASS(자동) |
| T074 | 빌드 완료 알림 | script.exited 트리거 구현 | — | 미검증 |
| T075 | 대기 화면 | 시계·센서·미디어·사진·영상 구현 | 미수행 | BLOCKED |
| T076 | 대기 복귀 터치 | 첫 제스처 전체 소비 구현 | 미수행 | BLOCKED |
| T077 | PC 종료 시 대기 | 오프라인 표시·마지막 값 유지 구현 | 미수행 | BLOCKED |
| T078 | 충전/발열/야간 | 배터리·열 상태·야간 밝기 정책 구현 | 미수행 | BLOCKED |
| T079 | 백업 복구 | `BackupRestore` PASS (인증 해시 제거 확인) | — | PASS(자동) |
| T080 | export/import | `RoundTrip` PASS (자산 복원, 스크립트·전원·규칙 비활성) | — | PASS(자동) |
| T081 | 악성 압축 | `MaliciousZip` ×5 PASS (경로 순회·절대경로·알 수 없는 항목·압축 폭탄) | — | PASS(자동) |
| T082 | PC 잠금 | 확인 후 실행 + 잠금 중 입력 차단 PASS(더블) | 미수행 | BLOCKED |
| T083 | 절전·복귀 | SetSuspendState(지연 실행)·재연결 구조 | 미수행 | BLOCKED |
| T084 | 종료/재부팅 | 확인·카운트다운·shutdown /a 취소 구현 | 미수행 | BLOCKED |
| T085 | WOL | 매직 패킷 형식 PASS(`wolMagicPacket`), 인증 재연결 확인 로직 | 미수행 | BLOCKED |
| T086 | 모니터 밝기·전원 | DDC/CI·WMI·SC_MONITORPOWER 구현 | 미수행 | BLOCKED |
| T087 | 24시간 | — | 미수행 | BLOCKED |
| T088 | 가로/세로·DPI | WPF PerMonitorV2, 태블릿 인셋 처리 | 미수행 | BLOCKED |
| T089 | 접근성·저모션 | TalkBack semantics, 저모션 옵션 구현 | 미수행 | BLOCKED |
| T090 | 업데이트·삭제 | NSIS 업데이트 백업·정리 구현 | 미수행 | BLOCKED |
| T091 | 로그 비밀 검사 | `LogsHaveNoSecrets`, `Redaction` PASS | — | PASS(자동) |
| T092 | 대량·비정상 메시지 | `MalformedMessages`, 64 KiB/깊이 제한 PASS | — | PASS(자동) |
| T093 | 외부 서비스 미로그인 | 로그인 우회 없음(설계) | 미수행 | BLOCKED |
| T094 | Wi‑Fi Direct | 미구현·미노출 (LAN만 제공) | — | BLOCKED (미구현) |
| T095 | 최종 E2E | 상호운용으로 설치 이후 단계 일부(페어링→동기화→명령→센서→재연결) 확인 | 미수행 | BLOCKED |

**자동 PASS 26건 (T003 포함; T067·T071은 fixture/자동 범위에 한정), 실기기 기준 미확인(BLOCKED/미검증) 69건.** 명세 §23에 따라 이 빌드는 "실기기 검증된 완성본"이라고 말할 수 없습니다. 실기기 검증은 `docs/README_KO.md` 절차와 이 표의 순서로 진행하세요.

## 다음 실기기 검증 체크리스트 (우선순위)
1. T001/T002 설치 → T004 페어링 → T029/T031/T032 기본 버튼 → T035 볼륨 슬라이더 → T059/T060 센서 → T055 영상 → T011/T012 재연결
2. T048/T082 잠금·UAC, T084 종료 취소, T085 WOL(S3/S4/S5 각각), T064 PresentMon 권한
3. T070 프레임(FrameMetrics), T087 24시간, T024 대형 프로필 UI 성능
