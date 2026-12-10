# TRAY Control Deck 1.0.0 릴리스 노트

## 산출물
- `dist/TRAY_Control_Deck_Setup.exe` — Windows 10/11 x64 설치 프로그램 (자체 포함 .NET 10.0.15, 코드 서명 없음)
- `dist/TRAY_Control_Deck.apk` — Android 10+ (API 29~36), package `com.tray.controldeck`, versionCode 1, 개발자 릴리스 키(RSA 4096, APK v2) 서명
- `dist/SHA256SUMS.txt`

## 주요 기능
- 무선 직접 연결(LAN, 외부 서버 없음), QR 1회 페어링 + 자동 재연결(0.5→30초 백오프, 네트워크 복구 즉시 재시도, mDNS 재탐색), 카메라 없는 수동 페어링
- 6개 기본 페이지(MAIN/SYSTEM/MEDIA/DEV/GAMING/POWER), 페이지 추가·삭제·복제·순서·격자 1~12, 좌우 스와이프(슬라이드/페이드/스프링/패럴랙스/플립)
- 52종 액션(앱·URL·파일·단축키·텍스트·마우스·오디오·미디어·OBS·스크립트·매크로·디스플레이·전원·WOL), 매크로 엔진, 결정론적 자동화
- 실측 센서(PDH·네트워크·프로세스·NVML·LHM·PresentMon) + 기록·CSV·경고
- 이미지/GIF/SVG/영상 타일, 태블릿 오프라인 영상 재생(Media3), PC 미디어 제어(GSMTC), 음악 시각화(동의 시)
- 4종 테마 + 사용자 테마, 대기 화면(시계/센서/미디어/사진/영상), 야간·저전력·과열 대응
- 로컬 백업·복구, `.traydeck` 내보내기/가져오기

## 검증 상태
자동 테스트·상호운용 테스트는 통과했으나 **실기기 검증은 수행되지 않았습니다.** `evidence/TEST_REPORT.md`, `docs/KNOWN_LIMITATIONS.md`를 먼저 읽어 주세요.
