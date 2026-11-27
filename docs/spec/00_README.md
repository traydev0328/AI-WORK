# PROJECT AI WORKSTATION — INFINITY 개발 지시서 패키지

Q001~Q011 확정사항 통합. 이 파일들은 소스코드나 APK/EXE가 아니라 구현 및 배포를 위한 개발 지시서다.

## 전달 방법

1. Claude에게 01번 문서와 03~05번 파일, 02번 인계 계약을 함께 전달한다. ZIP 전체를 전달해도 된다.
2. Claude에게 실제 소스 및 테스트 결과를 생성하고 인계 manifest를 채우라고 지시한다.
3. 피클 AI에게 Claude의 실제 소스/증거 패키지와 02~05번 파일을 전달한다.
4. 피클이 사용자 승인 범위에서 빌드, 업로드, 배포 및 검증을 수행한다.

## 파일

- 01_CLAUDE_DEVELOPMENT_ORDER.md — 전체 개발·디자인·기술·보안 계약
- 02_PICKLE_BUILD_DEPLOY_ORDER.md — 빌드, 배포, 실기기 검증 및 인계
- 03_TELEMETRY_CATALOG.tsv — 150개 관제 지표 초안(실제 관측 데이터 아님)
- 04_ACCEPTANCE_MATRIX.tsv — 세부 수락 테스트 목록(전부 PLANNED)
- 05_HANDOFF_MANIFEST_TEMPLATE.json — 소스/빌드/배포 인계 기록 템플릿

## 제한

실제 계정 접근, 배포, 외부 AI 공동 작업 및 Windows/Android 실행은 아직 검증하지 않았다. 기술 후보, 용량, 성능 수치는 설계 목표다. 무료 자원은 계정별 실제 제공량과 과금 조건을 확인한 뒤 사용한다.
