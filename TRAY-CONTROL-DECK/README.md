# TRAY CONTROL DECK

Windows 11 PC ↔ Android 태블릿 스트림덱 + 실시간 PC 모니터링. 외부 서버·회원가입 없이 같은 LAN에서 TLS로 직접 연결합니다.

| 산출물 | 경로 | 크기 | SHA-256 |
|---|---|---|---|
| Windows 설치 프로그램 | `dist/TRAY_Control_Deck_Setup.exe` | 65,617,087 B | `b224e731d7731b96b2d991b180da5c419859997e8e4f4536d678ec5b351aaa45` |
| Android APK | `dist/TRAY_Control_Deck.apk` | 6,018,423 B | `b2e512f55a49a1c9b8c7637c7f3d0119752ce87152f6779b963285e60743b861` |

- Windows EXE: **코드 서명 없음** (SmartScreen 경고 가능). APK: 개발자 릴리스 키(RSA-4096) v2 서명, 인증서 SHA-256 `2bc15ad6…ce7abd`.
- **실기기(Windows PC·태블릿) 검증은 아직 수행되지 않았습니다.** → [`evidence/TEST_REPORT.md`](evidence/TEST_REPORT.md), [`docs/KNOWN_LIMITATIONS.md`](docs/KNOWN_LIMITATIONS.md)

## 문서
- 사용 설명서: [`docs/README_KO.md`](docs/README_KO.md) (설치 → QR 페어링 → 페이지 만들기 → 영상 → 자동 시작/WOL → 문제 해결)
- 구조: [`docs/architecture.md`](docs/architecture.md) · 프로토콜: [`docs/protocol.md`](docs/protocol.md) · 위협 모델: [`docs/threat-model.md`](docs/threat-model.md)
- 결정 기록(ADR)·변경: [`CHANGELOG.md`](CHANGELOG.md) · 릴리스 노트: [`RELEASE_NOTES.md`](RELEASE_NOTES.md) · 호환성: [`DEVICE_COMPATIBILITY.md`](DEVICE_COMPATIBILITY.md)
- 라이선스: [`LICENSES/THIRD_PARTY_NOTICES.md`](LICENSES/THIRD_PARTY_NOTICES.md)

## 저장소 구조
```
windows/   TrayControlDeck.sln — Core(크로스플랫폼 엔진) · Platform.Windows · Engine(트레이) · Studio(WPF) · SensorHelper · DevHost(테스트 전용) · tests
android/   Gradle Wrapper 8.14.3, app (Kotlin/Compose, com.tray.controldeck)
protocol/  JSON Schema + 공용 fixture (.NET·Kotlin 양쪽 테스트가 파싱)
installer/ setup.nsi (NSIS 3)
scripts/   build-all.sh (실제 사용한 빌드), interop-test.sh, *.ps1 (Windows용 빌드 계약)
evidence/  TEST_REPORT.md, capability-report.json, device-matrix.md, logs/
third_party/presentmon/  PresentMon 2.4.1 (MIT) + 출처
```

## 빌드
```bash
scripts/build-all.sh          # 테스트 → win-x64 publish → NSIS → Android test/lint/assembleRelease → 상호운용 → SHA256SUMS
```
APK 릴리스 서명에는 `signing/keystore.properties` + `signing/tray-release.jks`가 필요합니다 (저장소에 포함하지 않음). 키를 잃으면 같은 앱으로 업데이트할 수 없으니 안전하게 보관하세요.
