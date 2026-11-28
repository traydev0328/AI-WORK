# TRAY Control Deck — 릴리스 노트

## v1.2.0 (2026-11-28) — 테마 엔진 v2 · 오리지널 테마 36종

- **폰 전용 APK 추가** (`TRAY_Control_Deck_Phone.apk`):
  - 패키지 `com.tray.controldeck.phone`, 앱 이름 "TRAY Deck Phone"이라 태블릿 앱과 **별도 앱으로 함께 설치**됩니다. 페어링도 따로 합니다.
  - 세로 고정입니다. 타일을 읽는 순서대로 3열(가로로 돌리면 5열)로 다시 배치하고, 넓은 타일은 한 줄을 다 씁니다. 페이지는 위아래로 스크롤됩니다.
  - 태블릿 APK(`TRAY_Control_Deck.apk`)는 그대로 `com.tray.controldeck`입니다. 기존 설치 위에 업데이트됩니다.
- **테마 36종**: 모두 오리지널 디자인이며 `themes/builtin/*.json` 파일 하나가 테마 하나입니다.
  - 예: WEB RUNNER, NEON CITY, DIGITAL RAIN, DEEP SPACE, NORTHERN AURORA, SAKURA, MOLTEN CORE, STORM BREAKER, HOLOGRAM, GOLD LUXE, DRAGON FIRE 등
- **애니메이션 엔진 themefx**(태블릿·Studio 공용):
  - 배경 효과 24종 (캔버스, 화면에 보이는 페이지만 실행, FPS·해상도 상한, 저전력·과열 시 감속)
  - 터치 효과 8종, 타일 재질 9종, 모양 5종, 대기 모션 6종, 오버레이 6종, 페이지 전환 8종
  - 타일 순차 등장, 배경의 터치 반응, 대기 화면에도 테마 효과 적용
- **.traytheme 테마팩**: 테마 여러 개와 이미지·영상을 묶은 ZIP. 가져오기·내보내기를 지원하고, 경로 순회·해시·크기·형식을 검증합니다 (엔진 IPC `theme.importPack` / `theme.exportPack`).
- **누구나 고칠 수 있게**:
  - JSON Schema와 Theme Lab(브라우저 미리보기)을 제공합니다.
  - 모르는 필드는 보존하고, 모르는 효과 이름은 경고 후 기본값으로 표시합니다.
  - 가이드: `themes/README.md`
- 새 기본 프로필의 페이지 테마를 MIDNIGHT GLASS / FUTURISTIC / NEON CITY / DIGITAL RAIN / GAMER PRO / STORM BREAKER로 바꿨습니다. 기존 프로필은 그대로입니다.
- 버전 차이 대비: 적용할 때 사용 중인 내장 테마의 최신 정의를 리비전에 함께 저장합니다. 그래서 구버전 태블릿도 새 테마를 표시할 수 있습니다.
- 다음 단계에서 할 일:
  - Studio 전용 테마 편집기(모든 항목 편집·실시간 효과 미리보기·테마팩 버튼)
  - 고화질 영상 테마팩
  - 현재는 Studio '테마' 화면에서 36종을 고르고 적용할 수 있습니다.

## v1.1.0 (2026-11-28) — HTML 디자인 전면 개편

### Android 앱 (TRAY_Control_Deck.apk, versionCode 2)
- 화면 전체를 **로컬 HTML/CSS/JS(WebView)** 로 다시 만들었습니다: 오로라 배경, 시작 애니메이션, 유리(glass) 카드, 그라디언트 버튼, 리플·눌림·성공/실패 피드백, 페이지 스와이프(러버밴드·테마별 전환), 타일 등장 애니메이션, 센서 카운트업·게이지·스파크라인, 미디어 비닐 회전·이퀄라이저, 대기 화면(번인 이동·야간 밝기).
- 페어링 화면 재디자인 (QR 스캔 / 수동 연결 / 진행 단계 표시), 세로 폰 화면에서 격자 자동 재배치.
- 엔진 통신(TLS 핀닝, 페어링, Keystore 암호화, 자동 재연결, WOL)은 기존 네이티브 코드를 그대로 사용합니다. WebView는 네트워크에 접근할 수 없습니다(CSP `connect-src 'none'` + 요청 가로채기).
- 영상은 WebView `<video>`로 재생 (Range 응답 지원). Media3·Coil·Material3 의존성 제거 → APK 약 6.0 MB → 3.3 MB.
- 같은 서명 키 + 더 높은 versionCode이므로 **v1.0.0 위에 그대로 업데이트 설치**됩니다 (페어링 정보 유지).

### Windows (TRAY_Control_Deck_Setup.exe)
- **Studio를 HTML(WebView2)로 전면 재디자인**: 애니메이션 내비게이션(슬라이딩 필), 시작/재연결 화면, 다크·라이트 테마 전환, 홈 대시보드(실시간 CPU/메모리/GPU 스파크라인·태블릿 세션·이벤트 타임라인), 실물 태블릿 프레임 위의 조작대 편집기(끌어서 이동·크기 조절·영역 선택·방향키 이동·충돌 미리보기 색상·빈 칸 클릭 추가·페이지 카드 미니맵·끌어서 페이지 순서 변경·아이콘 그리드), QR 카운트다운 링, 테마 실시간 미리보기, 대기 화면 미리보기, 센서 기록 차트 애니메이션, 모달/토스트/승인 창.
- 기능은 기존 13개 화면을 그대로 옮겼으며, 모든 동작은 기존 엔진 IPC를 그대로 호출합니다. WebView2 런타임이 없으면 **클래식 WPF 화면으로 자동 실행**(`--classic`으로 강제 가능).
- 설치 프로그램: 새 사이드/헤더 아트워크, 어두운 환영·완료 페이지, 완료 안내 문구, 제거 시 Studio 화면 캐시 정리.
- 엔진/프로토콜 변경 없음 (프로토콜 v1 유지, 앱 버전 표기만 1.1.0).

### 검증 범위 (자세한 내용: `evidence/TEST_REPORT.md`)
- 자동: .NET xUnit, Android JVM 단위 테스트, Android lint, Android↔.NET 상호운용, NSIS 빌드.
- 화면: 두 HTML UI를 Chromium에서 미리보기 모의 데이터로 렌더링 — JS 오류 0건 (`evidence/ui-preview`, `evidence/studio-preview`).
- 실기기: 사용자 기기에서 v1.0.0 APK 설치·실행(페어링 화면 표시)을 스크린샷으로 확인. v1.1.0 화면의 실기기 동작과 Windows 실행은 아직 미검증입니다.

## v1.0.0 (2026-11-27)
- 최초 릴리스: Windows 엔진(트레이)·Studio(WPF)·NSIS 설치, Android 플레이어(Compose), QR 페어링, 자동 재연결, 실제 센서·미디어·매크로·자동화·대기 화면·WOL·백업.
