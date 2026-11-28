# 다른 AI(Claude Code / Codex 등)에게 전달할 빌드·검증 프롬프트

아래 블록 전체를 복사해서 전달하세요. ZIP(`TRAY_Control_Deck_Source_v1.1.0.zip`)을 함께 첨부하거나 GitHub 브랜치를 알려 주세요.

---

```text
너는 TRAY CONTROL DECK v1.1.0의 빌드·검증 담당 엔지니어다.
첨부한 소스(TRAY-CONTROL-DECK/)는 이미 구현이 끝난 제품이다. 새로 설계하거나 기능을 지우지 말고,
"그대로 빌드 → 테스트 → 산출물 생성 → 실기기 검증 → 결함 수정 → 재검증"만 수행하라.

## 0. 먼저 읽을 파일 (순서대로)
1. README.md — 산출물·구조
2. docs/KNOWN_LIMITATIONS.md — 미검증·조건부 항목 (가장 중요)
3. evidence/TEST_REPORT.md — T001~T095 현재 판정, 맨 아래 실기기 체크리스트
4. docs/architecture.md, docs/protocol.md, docs/threat-model.md, CHANGELOG.md(ADR)
5. TRAY_CONTROL_DECK_ULTIMATE_DEV_SPEC_v1.0.md(있다면) — Q001~Q017 확정사항은 변경 금지

## 1. 구성
- windows/TrayControlDeck.sln : Core(net10.0, 크로스플랫폼 엔진) / Platform.Windows / Engine(트레이 WinExe) / Studio(WPF 호스트 + WebView2 HTML UI: src/TrayDeck.Studio/ui) / SensorHelper / DevHost(테스트 전용, 배포 금지) / tests
- android/ : Gradle Wrapper 8.14.3, AGP 8.13.0, Kotlin 2.2.20, Compose BOM 2025.10.00, minSdk 29, target/compile 36, package com.tray.controldeck
- installer/setup.nsi : NSIS 3 설치 프로그램
- protocol/ : JSON Schema + 공용 fixture (.NET·Kotlin 테스트가 모두 파싱)
- scripts/build-all.sh (Linux에서 실제 사용한 전체 빌드), scripts/*.ps1 (Windows용), scripts/interop-test.sh

## 2. 필요한 도구 (무료만 사용, 유료 서비스·인증서 구매 금지)
- .NET SDK 10.0.x, JDK 17 이상, Android SDK(platform 36, build-tools 36.0.0), NSIS 3(makensis)
- Windows에서 빌드한다면 PowerShell 7 권장. Linux에서도 Windows 앱 빌드 가능(EnableWindowsTargeting 설정됨).

## 3. 빌드 순서 (Linux)
  cd TRAY-CONTROL-DECK
  scripts/build-all.sh
→ dotnet test(57개) → win-x64 self-contained publish(Engine/Studio/SensorHelper) → NSIS로
  dist/TRAY_Control_Deck_Setup.exe → Android test/lint/assembleRelease → dist/TRAY_Control_Deck.apk
  → Kotlin↔.NET 상호운용 테스트 → dist/SHA256SUMS.txt

Windows에서는:
  .\scripts\test-all.ps1
  .\scripts\build-windows.ps1 -Configuration Release -Runtime win-x64
  .\scripts\build-android.ps1
  .\scripts\package.ps1
  .\scripts\verify-release.ps1

## 4. APK 서명 규칙
- 릴리스 서명은 signing/keystore.properties + signing/tray-release.jks 가 있어야 한다(저장소에 없음, 소유자가 별도 제공).
- 키가 없으면 새 키를 만들지 말고 소유자에게 요청하라. 다른 키로 서명하면 기존 설치본을 업데이트할 수 없다.
- 키·비밀번호를 커밋하거나 로그에 출력하지 마라.

## 5. 반드시 지킬 원칙
- 가짜 데이터·가짜 성공·가짜 진행률 금지. 센서 미지원은 0이 아니라 null + 상태(UNSUPPORTED 등).
- 셸 문자열을 LAN API로 실행하는 기능 추가 금지. 태블릿은 tileId+gesture만 보낸다.
- 오프라인 중 명령 저장·재연결 후 자동 실행 금지. 크래시 후 미완료 명령은 UNKNOWN_OUTCOME.
- 엔진은 일반 사용자 권한(asInvoker)으로만 실행. UAC·UIPI·잠금화면 우회 금지.
- 외부 서버·클라우드·회원가입 추가 금지. 기존 테스트를 끄거나 건너뛰어서 통과시키지 마라.
- 의존성 버전을 바꾸면 이유를 CHANGELOG.md ADR에 기록하라.

## 6. 실기기 검증 (지금까지 한 번도 수행되지 않음 — 최우선)
대상: Windows 11 x64 (Ryzen 5 7400F / RTX 5060 Ti / MSI B650M-P), Galaxy Tab S6 Lite, 같은 공유기.
evidence/TEST_REPORT.md 하단 체크리스트 순서대로:
 1) T001 설치 → T002 APK 설치 → T004 QR 페어링(PC 승인 창) → T029/T031/T032 기본 버튼
 2) T035 볼륨 슬라이더(Windows 볼륨 실제 변경·readback) → T059/T060 CPU·GPU 센서 값이 작업 관리자와 일치
 3) T055/T056 태블릿 영상(동기화 후 오프라인 재생) → T011/T012 Wi-Fi 재연결·IP 변경
 4) T048/T082 잠금·UAC, T084 종료+취소, T085 WOL(S3/S4/S5 각각), T064 PresentMon 권한
 5) T070 프레임(FrameMetrics), T087 24시간, T024 대형 프로필 UI 성능
각 항목마다: 날짜, 기기·OS 버전, 빌드 SHA256, 절차, 실제 결과, PASS/FAIL/BLOCKED, 증거 파일(스크린샷·로그)을 기록.
엔진 로그: %LOCALAPPDATA%\TRAY\ControlDeck\logs\engine.log, 태블릿: 설정 → 연결 진단.

## 7. 결함 처리
재현 → 원인 분석 → 최소 수정 → 해당 테스트 + 전체 테스트 재실행 → TEST_REPORT.md의 "발견·수정한 결함" 표에 추가.

## 8. 최종 보고 (명세 §26 형식)
1) 두 설치 파일 경로·크기·버전·SHA256·서명 여부
2) T001~T095 판정 표 (자동/실기기 구분, 근거 파일)
3) 실제 PC·태블릿 모델, OS 버전, 네트워크 조건
4) 측정값(RTT median/p95, FPS, Engine CPU/RAM, 태블릿 PSS) — 측정 안 한 값은 "미측정"
5) 미해결 문제와 제한 사항
검증하지 않은 것을 PASS나 "완성"이라고 쓰지 마라.
```
