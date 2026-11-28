# 영어판(English Edition) 제작 지시서 — TRAY Control Deck v1.4.0

아래 코드 블록 전체를 작업을 맡을 AI(Claude Code, Codex 등)에게 전달하세요.
함께 줄 것: 풀소스 ZIP(`TRAY_Control_Deck_Source_v1.3.0.zip`) 또는 GitHub 브랜치, 그리고 이 문서.
서명 키(`signing/`)는 **릴리스 빌드를 맡길 때만** 별도로 안전하게 전달하세요. 코드 작업만 맡길 때는 줄 필요가 없습니다.

---

```
너는 TRAY Control Deck의 다국어(i18n) 담당 리드 개발자다. 목표는 v1.3.0의 모든 기능을 그대로 유지하면서
프로그램 전체를 영어로도 쓸 수 있게 만들고, 영어판 EXE·태블릿 APK·폰 APK를 빌드·검증해 제출하는 것이다.
가짜 번역(키 이름 그대로 노출, "TODO", 기계적 깨진 문장), 작동하지 않는 언어 전환, 검증하지 않은 "완료" 보고를 금지한다.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
[0. 프로젝트 파악 — 먼저 읽을 것]
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- docs/architecture.md, docs/BUILD_PROMPT_KO.md, docs/RELEASE_NOTES_KO.md(v1.3.0), themes/README.md, evidence/TEST_REPORT.md
- 빌드: scripts/build-all.sh (Linux에서 Windows 타깃 크로스 빌드: .NET 10 SDK, JDK 17+, Android SDK 36, NSIS 3)
- 구성
  · windows/src/TrayDeck.Core      엔진 핵심 (프로토콜, 오류코드 ErrorCodes.cs, 검증기 ProfileValidator.cs, 매크로/자동화, 날씨 등)
  · windows/src/TrayDeck.Engine    트레이 상주 엔진 (WinForms 트레이 메뉴·풍선 알림)
  · windows/src/TrayDeck.Platform.Windows / TrayDeck.SensorHelper
  · windows/src/TrayDeck.Studio    WPF 호스트 + HTML UI(ui/*.js, WebView2). 클래식 WPF 화면(Views/*.cs, MainWindow.xaml)은 WebView2가 없을 때의 대체 화면
  · android/app/src/main/assets/ui  태블릿·폰 HTML UI(app.js, app.css, icons.js) + java/… 네이티브(WebDeck.kt 등)
  · installer/setup.nsi            NSIS 설치 프로그램 (MUI2, 현재 Korean만)
  · themes/builtin/*.json          내장 테마 36종 (이름·설명·태그)
- 현재 한글 분량(공백 제외 글자 수, 주석 일부 포함):
  Studio HTML UI 9,517자 · 클래식 WPF 5,834자 · 엔진 5,239자 · 태블릿/폰 UI 1,216자 · Android 네이티브 873자 · 설치 프로그램 747자 · 테마 652자
  → 프로그램 합계 약 24,000자(문구 약 1,500~2,000개 추정). 문서 14,016자는 별도.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
[1. 설계 원칙 — 반드시 지킬 것]
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
1) 하나의 코드베이스, 하나의 기능 세트. 영어판을 위해 기능을 빼거나 따로 갈라진 코드(fork)를 만들지 않는다.
2) 문구는 코드에서 분리한 언어 파일로 관리한다: i18n/ko.json(원본), i18n/en.json(영어). 키는 의미 기반 점 표기
   (예: "studio.nav.home", "deck.offline.banner", "error.DEVICE_REVOKED.message").
   - 보간: "{name}" 형식, 복수형: {"one": "...", "other": "..."} (영어 단수/복수 구분 필수, 예: "1 tile" / "3 tiles").
   - 키가 없으면 ko로 폴백하고 개발 빌드에서는 콘솔 경고. 릴리스 빌드에서 키 누락은 테스트 실패.
3) 언어 결정 순서: 사용자가 고른 언어 > OS 언어(Windows UI 언어 / Android 시스템 로캘) > 영어(ko가 아니면 en).
   - Studio 설정과 태블릿·폰 설정에 "언어 / Language: 시스템 / 한국어 / English" 선택을 추가하고 즉시 반영(재시작 불필요가 이상적, 최소한 재시작 안내).
4) 영어판 빌드 = 같은 바이너리 구조 + 기본 언어를 영어로 고정한 빌드 상수(언어 선택 메뉴로 한국어 전환 가능).
   - 패키지 ID·서명 키·versionCode는 한국어판과 동일하게 유지한다(같은 앱이므로 서로 업데이트 설치됨). 별도 패키지 ID를 만들지 마라.
   - 산출물 이름: TRAY_Control_Deck_Setup_EN.exe / TRAY_Control_Deck_Tablet_EN.apk / TRAY_Control_Deck_Phone_EN.apk
   - 한국어 기본판도 같은 커밋에서 함께 빌드: TRAY_Control_Deck_Setup.exe / _Tablet.apk / _Phone.apk (언어 선택 기능 포함)
5) 날짜·시간·숫자 형식은 Intl API / CultureInfo로 언어에 맞게(현재 코드의 'ko-KR' 하드코딩 전부 교체). 요일·월 이름도 포함(달력 위젯, 시계, 대기 화면).
6) 레이아웃: 영어는 한국어보다 길어지는 경우가 많다. 버튼·칩·타일 라벨이 넘치지 않는지 확인하고, 말줄임·줄바꿈·최소폭을 조정한다.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
[2. 작업 범위 — 빠짐없이]
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
A. Studio HTML UI (windows/src/TrayDeck.Studio/ui: main.js, views.js, editor.js, themestudio.js, macroflow.js, core.js, index.html)
   - 모든 화면 13개 + 테마 스튜디오 + 매크로 플로우 편집기 + 모달/토스트/툴팁/placeholder/aria-label/title 속성/확인창 문구.
   - 액션 카탈로그 이름(ActionCatalog NameKo/Category)·트리거·단계 종류·효과 이름(KO 맵)·테마 칩 라벨 포함.
   - 공용 t() 함수를 core.js에 만들고 ui/i18n/ko.json·en.json을 로드(현재 CSP: connect-src 'none' → fetch 금지이므로 ES 모듈 import 또는 호스트(WebStudio.cs)에서 init 시 전달).
B. 클래식 WPF Studio (Views/*.cs, MainWindow.xaml(.cs)) — .resx 리소스(Strings.resx / Strings.en.resx) 또는 같은 JSON을 읽는 방식. 대체 화면이지만 영어판에서도 영어로 보여야 한다.
C. 엔진 (TrayDeck.Core/Engine/Platform/SensorHelper)
   - ErrorCodes.cs: MessageKo/HintKo 외에 MessageEn/HintEn 추가 → 메시지 선택 함수 Message(lang).
   - 태블릿/폰이 hello 메시지에 "locale"(예: "en-US")를 보내고, 엔진은 세션 언어로 오류·안내·알림 문구를 보낸다(프로토콜 버전 호환: 필드 없으면 ko).
   - Studio IPC 응답의 사용자 문구(검증 오류 ProfileValidator 메시지, 테마팩 오류, 백업/복구 결과, 날씨 상태 등)도 Studio 언어로.
   - 트레이 메뉴·풍선 알림·SensorHelper 메시지·감사 로그의 사용자 표시 문구(로그 코드 자체는 영문 코드 유지).
   - WeatherProvider.Describe(WMO 코드 설명)도 영어 제공, Open-Meteo 지오코딩 language 파라미터를 언어에 맞게.
D. 태블릿·폰 앱
   - assets/ui/app.js의 모든 문구(페어링, 오프라인, 설정 시트, 진단, 대화상자, 토스트, 위젯(타이머/메모/날씨/달력/슬라이드), 대기 화면, 그래픽 품질 등).
   - 네이티브(Kotlin) 문구: WebDeck.kt, Scanner.kt(QR 안내), 진단 결과, ErrorText 등 → strings.xml + values-en/strings.xml, WebView에는 ready 응답으로 언어 전달.
   - app_name: tablet "TRAY Control Deck", phone "TRAY Deck Phone"(이미 영어). 런처 이름은 그대로.
E. 설치 프로그램 (installer/setup.nsi)
   - MUI_LANGUAGE "English"와 "Korean"을 모두 넣고 LangString으로 모든 문구를 이중화. 시작 시 언어 선택(MUI_LANGDLL_DISPLAY) 또는 영어판 빌드는 English 기본.
   - 구성요소 설명, 오류 메시지, 완료 페이지, 방화벽/자동 시작 안내, 제거 화면 모두.
F. 내장 테마 36종 (themes/builtin/*.json)
   - 이름은 이미 영어(대문자)이므로 유지. description·tags는 영어 번역을 추가: "i18n": {"en": {"description": "...", "tags": [...]}} 형태(모르는 필드 보존 규칙 덕분에 엔진이 유지함).
   - Studio 테마 스튜디오·태블릿이 현재 언어의 설명/태그를 우선 표시.
   - themes/schema/theme.schema.json, themes/README.md(영문판 README_EN.md 추가)에 i18n 필드 문서화.
G. 문서
   - docs/README_EN.md(사용 설명서 영문), RELEASE_NOTES_EN.md(v1.4.0), 설치 폴더에 들어가는 문서도 영어판에는 영문 포함.
   - KNOWN_LIMITATIONS에 번역 품질/미검증 항목 정직하게 기재.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
[3. 번역 품질 기준]
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- 자연스러운 미국 영어, 소프트웨어 UI 관례(Title Case 버튼은 쓰지 말고 Sentence case, 예: "Apply to tablet").
- 용어집(glossary)을 i18n/GLOSSARY.md로 먼저 만들고 일관되게 사용: 조작대=deck, 타일=tile, 페이지=page, 매크로=macro, 자동화=automation,
  대기 화면=ambient screen, 페어링=pairing, 적용=apply, 초안=draft, 리비전=revision, 테마팩=theme pack, 위젯=widget, 엔진=engine, Studio=Studio.
- 보안·위험 안내(종료/재부팅/스크립트/기기 해제/백업 복구/방화벽)는 의미를 약하게 바꾸지 말 것. 예: "실행 전 확인" → "Confirm before running".
- 한국어 원문을 바꾸지 말 것(ko.json은 현재 문구를 그대로 추출). 오탈자를 발견하면 별도 목록으로 보고.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
[4. 검증 — 자동 테스트로 증명할 것]
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
1) 키 동일성: ko.json과 en.json의 키 집합이 같고, 보간 변수({name} 등)가 양쪽에서 일치하는지 검사하는 스크립트(scripts/i18n-check.*) + CI용 실패 조건.
2) 하드코딩 잔존 검사: 소스 코드(주석 제외)에서 화면 문구용 한글 리터럴이 남아 있으면 실패(허용 목록: 로그 코드, 테스트 픽스처, ko.json).
3) 영어 렌더링 검사: 기존 미리보기 하네스(android/ui-preview/shoot.js, windows/ui-preview/shoot.js, themes/lab)에 ?lang=en 시나리오를 추가해
   모든 주요 화면을 렌더링하고, **화면 DOM 텍스트에 한글(가-힣)이 0자**인지 자동 검사 + JS 오류 0 + 스크린샷을 evidence/i18n-preview/에 저장.
4) 기존 테스트 전부 통과: .NET xUnit(현재 65개+), Android JVM(12개+), lint 오류 0, scripts/interop-test.sh INTEROP OK.
   - 엔진 테스트 추가: locale=en 세션은 영어 오류 메시지를 받는다 / locale 없으면 한국어(하위 호환).
5) 레이아웃: 영어 화면 스크린샷에서 버튼·칩·타일 라벨 잘림/겹침이 없는지 확인(태블릿 1333×800, 폰 412×915, Studio 1520×900, 라이트/다크).
6) 설치 프로그램: makensis 빌드 성공, 영어판에서 English 페이지가 기본으로 나오는지(가능하면 7z로 포함 파일 확인).

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
[5. 빌드·제출물]
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- 버전: 1.4.0 (Android versionCode 5). scripts/build-all.sh가 한국어 기본판 3개 + 영어판 3개 + SHA256SUMS.txt를 모두 만들게 수정.
  (Android: buildConfigField DEFAULT_LANG 또는 flavor 차원 추가 — 단 applicationId는 바꾸지 말 것. EXE: 빌드 상수 또는 설치 시 기본 언어 레지스트리/설정값)
- 서명: 기존 릴리스 키(signing/keystore.properties, git에 넣지 말 것) 그대로. 키가 없으면 릴리스 서명을 생략하지 말고 "서명 키 필요"로 보고하고 멈출 것.
- 제출물:
  TRAY_Control_Deck_Setup.exe, TRAY_Control_Deck_Tablet.apk, TRAY_Control_Deck_Phone.apk (한국어 기본 + 언어 선택)
  TRAY_Control_Deck_Setup_EN.exe, TRAY_Control_Deck_Tablet_EN.apk, TRAY_Control_Deck_Phone_EN.apk (영어 기본 + 언어 선택)
  SHA256SUMS.txt, 풀소스 ZIP, evidence/i18n-preview 스크린샷, 갱신된 TEST_REPORT.md
- 커밋은 기능 단위로 나누고(추출 → 번역 → 엔진 → 앱 → 설치 → 테스트), 각 커밋에서 빌드가 깨지지 않게.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
[6. 금지 사항]
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- 기능 삭제·축소, 보안 검사(경로 순회·해시·크기·인증) 약화, 프로토콜 비호환 변경 금지(구버전 태블릿과 계속 연결돼야 함).
- 외부 번역 API·온라인 서비스 런타임 호출 금지(오프라인 동작 유지). 번역은 언어 파일에 정적으로 넣는다.
- 저작권 있는 캐릭터·상표 이름을 테마 번역에 넣지 말 것.
- 서명 키·토큰·비밀번호를 로그·커밋·보고서에 출력하지 말 것.
- 실행·테스트하지 않은 것을 "완료/검증됨"으로 보고하지 말 것.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
[7. 최종 보고 형식]
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
1) 번역 규모: ko/en 키 개수, 영역별(Studio/클래식/엔진/앱/설치/테마) 문구 수
2) 테스트 결과 표: i18n 키 검사, 한글 잔존 검사, 영어 렌더링(한글 0자·JS 오류 0), .NET, Android, lint, interop — 각각 PASS/FAIL과 로그 경로
3) 제출물 6개 파일 이름·크기·SHA-256, APK 패키지/versionCode/서명 인증서 SHA-256
4) 구현 완료 / 부분 구현 / 미구현 / 실기기 미검증 항목을 구분한 목록
5) 번역이 애매했던 문구와 선택한 표현 목록(검토용)
```
