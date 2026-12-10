# CHANGELOG

## 1.0.0 — 2026-11-27
최초 구현: Windows Engine(트레이)·Studio(WPF)·센서 도우미, Android Player APK, 공통 프로토콜 v1, NSIS 설치 프로그램.
수정한 결함 목록은 `evidence/TEST_REPORT.md` 참조.

## ADR (Architecture Decision Records)
- **ADR-001 크로스 플랫폼 Core**: 엔진 로직을 net10.0 Core로 분리하고 Windows 기능은 `IPlatform`으로 격리. 이유: Windows가 없는 환경에서도 실제 TLS/WSS·DB·동기화를 E2E 테스트하기 위해. Windows 기능은 Platform.Windows에만 존재.
- **ADR-002 NSIS 3 (Inno Setup 대신)**: Linux에서 재현 가능한 빌드. 기능(구성요소·방화벽·자동 시작·제거 정리·업데이트 백업) 동등.
- **ADR-003 Android 단일 모듈**: 명세 예시의 다중 모듈(core-protocol 등)을 패키지로 분리. 빌드 복잡도 감소, 경계는 패키지로 유지.
- **ADR-004 Room 대신 원자적 파일 캐시**: 태블릿은 PC 원본의 읽기 전용 캐시만 보유. 스냅샷 해시 검증 → 임시 파일 → rename 원자 전환, 이전 revision 보존. 필요한 트랜잭션 의미(전부 아니면 전무)를 충족.
- **ADR-005 규칙·매크로·경고를 프로필 문서에 포함**: 명세 표의 별도 테이블 대신 revision 스냅샷에 포함 → 적용·롤백·내보내기 일관성. 원장·실행 단계·감사·센서 기록·기기·자산은 별도 테이블.
- **ADR-006 NAudio 2.2.1 고정**: 최신 NAudio 3.x/22.x 계열은 API 확인이 불가하여 검증된 2.2.1 API 사용.
- **ADR-007 Android 툴체인 고정**: AGP 8.13.0, Kotlin 2.2.20, Compose BOM 2025.10.00, compile/target SDK 36, minSdk 29. AGP 9 계열(내장 Kotlin 등 구조 변화)은 위험으로 보류.
- **ADR-008 페어링 2경로**: QR(nonce 256bit) + 카메라 없는 수동 경로(단기 코드 50bit + SPKI 지문 26자 확인). IP만으로 인증하는 경로는 없음.
- **ADR-009 관리자 센서는 별도 프로세스**: 엔진 전체 관리자 실행 대신 읽기 전용 SensorHelper를 로그온 작업(최고 권한)으로 등록, 사용자 SID 전용 파이프.
- **ADR-010 Wi‑Fi Direct 미노출**: 실기기 호환 검증 불가 → 명세에 따라 노출하지 않음.
- **ADR-011 SQLite 보안 업데이트**: Microsoft.Data.Sqlite 10.0.0 → 10.0.15 (SQLitePCLRaw 3.0.5, GHSA-2m69-gcr7-jv3q 해소).
