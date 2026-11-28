# 아키텍처

```
Windows (로그인 세션, 일반 권한)                                   Android 태블릿
┌──────────────────────┐  named pipe (현재 사용자 SID ACL)  ┌──────────────────────────┐
│ TrayControlDeck      │ ─────────────────────────────────▶ │ TrayControlDeck.Engine    │
│ .Studio (HTML/WebView2) │ ◀──── JSON-lines 이벤트 push ───── │ (WinForms 트레이 + Core)  │
└──────────────────────┘                                     │  Kestrel HTTPS/WSS :43728 │ ◀═ TLS 1.2/1.3, SPKI pin ═▶ TRAY_Control_Deck.apk
                                                             │  SQLite · 자산 sha256     │                              (WebView HTML UI, OkHttp)
  (선택) TrayControlDeck.SensorHelper (관리자, 읽기 전용) ──▶ │  LHM 센서 pipe            │
                                                             └───────────────────────────┘
```

## 모듈 (windows/src)
| 프로젝트 | TFM | 역할 |
|---|---|---|
| TrayDeck.Core | net10.0 (크로스 플랫폼) | 프로토콜·모델·검증, SQLite 저장소, 페어링/인증/TLS 식별자, Kestrel 서버(WSS+HTTPS), 명령 원장, 액션 디스패처, 매크로 엔진, 규칙·경고 엔진, 센서 허브·기록, 백업/.traydeck, mDNS, IPC, EngineHost |
| TrayDeck.Platform.Windows | net10.0-windows10.0.19041 | IPlatform 구현: SendInput, Core Audio(NAudio), WASAPI 스펙트럼, GSMTC, DDC/CI·WMI, 전원, 셸, 앱 카탈로그, DPAPI, PDH/네트워크/프로세스/NVML/LHM/PresentMon 센서, DNS-SD |
| TrayDeck.Engine | WinExe | 단일 인스턴스, WER 재시작 등록, 트레이, 페어링 승인 대화상자, Windows 전용 IPC 메서드(자동 시작·방화벽·도우미) |
| TrayDeck.Studio | WPF 호스트 + WebView2 HTML UI (`ui/`), WebView2 없으면 클래식 WPF 화면 | 13개 화면(홈·편집·라이브러리·센서·미디어·매크로·자동화·테마·대기·연결·데이터·진단·설정), undo/redo, 자동 저장, 적용 |
| TrayDeck.SensorHelper | WinExe(관리자) | LHM 읽기 전용 스냅샷을 사용자 SID 전용 파이프로 제공 (명령 수신 없음) |
| TrayDeck.DevHost | net10.0 | **테스트 전용** 헤드리스 호스트 (Linux /proc 실측 센서, OS 조작은 모두 CAPABILITY_UNSUPPORTED). 배포되지 않음 |

## Android (android/app, package com.tray.controldeck)
`protocol/` 모델·봉투·오류문구·백오프·RTT·WOL · `net/` PinnedTrustManager, DeckClient(상태 머신·동기화·명령·텔레메트리) · `data/` Keystore SecretBox, 원자적 프로필 캐시, sha256 자산 캐시 · `web/` WebView 호스트(AssetServer: 로컬 자산·sha256 미디어 Range 응답, DeckBridge: JS↔네이티브 브리지), QR 스캐너(CameraX+ZXing) · `assets/ui/` HTML/CSS/JS 플레이어 화면(조작대·페어링·대기 화면·설정·진단).

### v1.1 UI 구조 (HTML)
- **Android**: `MainActivity`가 WebView 하나를 띄우고 `https://appassets.androidplatform.net/ui/index.html`만 로드합니다. 네트워크 요청은 CSP(`connect-src 'none'`)와 요청 가로채기로 차단되며, 엔진 통신(TLS 핀닝, 페어링, Keystore)은 전부 네이티브 코드가 담당합니다. JS는 `TrayNative.call(method, json)`으로 명령을 보내고 `window.deck.emit(type, payload)`로 상태를 받습니다.
- **Windows Studio**: `WebStudioWindow`(WPF)가 WebView2로 `https://studio.traydeck.local/`(설치 폴더 `ui/` 가상 호스트)를 띄웁니다. 페이지는 `chrome.webview.postMessage({id, op, args})`로 호스트에 요청하고, 호스트는 기존 Engine IPC(현재 사용자 named pipe)에 그대로 전달합니다. 자산 이미지/영상은 `https://asset.traydeck.local/{sha256}`(64자리 해시 검증, 읽기 전용, Range 지원)으로만 제공됩니다. 다른 주소로의 탐색·새 창·다운로드·권한 요청은 모두 차단됩니다.

## 데이터 흐름
1. Studio 편집 → `profile.saveDraft`(800 ms debounce) → `profile.apply` → 검증 → SQLite 트랜잭션으로 revision N 커밋 → manifest 브로드캐스트
2. 태블릿: manifest 비교 → `GET /v1/profile/{id}/revision/{n}` (SHA-256 확인) → 누락 자산 `GET /v1/assets/{sha}` (임시 파일·해시 확인) → 여유 공간 확인 → 원자 전환 → `profile.ack`
3. 탭 → `action.invoke{requestId, profileId, revision, tileId, gesture}` → 원장 UNIQUE(device, requestId) → `action.accepted` → 실제 OS 호출 → `action.result`
4. 센서: provider별 주기 수집 → ring buffer(15분) + 선택 센서 SQLite 기록 → 구독 중인 태블릿에만 `telemetry.delta`(저우선순위·bounded 큐)
