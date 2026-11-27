# KNOWN_LIMITATIONS

이 문서는 **현재 소스 기준으로 구현되지 않았거나, 구현됐지만 실제 환경에서 검증하지 못한 항목**을 숨김 없이 나열합니다.
수락 테스트 139건의 항목별 상태는 `evidence/ACCEPTANCE_RESULTS.tsv`(스크립트 `scripts/acceptance.py`가 실제 테스트 리포트에서 생성)가 권위 있는 출처이며, 이 문서는 그 해설입니다.

상태 정의
- **TESTED_LOCAL** — 이 저장소의 자동 테스트가 실제 로컬 런타임(wrangler `dev --local` = workerd, 헤드리스 Chromium, 리눅스 바이너리)에서 통과. 운영 Cloudflare·실기기 검증과는 다릅니다.
- **IMPLEMENTED** — 코드는 있으나 이 환경에서 끝까지 실행 검증하지 못함.
- **BLOCKED** — 외부 계정·기기·승인이 없어서 검증 불가(코드 결함이 아님).
- **PLANNED** — 아직 구현되지 않음.

> 전체 제품 완료 조건(실제 외부 AI 2개 이상의 공동 개발 실증, 명세 §19)은 **충족되지 않았습니다.** 따라서 이 인계본은 "개발·로컬 검증 완료, 실환경 실증 대기" 상태입니다.

## 1. 미구현 (PLANNED)

| ID | 내용 | 현재 동작 | 비고 |
|---|---|---|---|
| PC-010 | 원격 화면 관찰/제어(데스크톱 제어) 어댑터 | Bridge가 `screen` capability를 선언하지 않음 → 서버가 해당 작업을 배정하지 않음 | 명세상 기본 OFF. 구현 시 별도 승인 흐름 필요 |
| DATA-002 | PC 전용 저장 노드(COLD/ARCHIVE 계층) | 모든 객체가 프로젝트 조정자(DO SQLite)에 저장 | PC 오프라인 시 영향 없음(PC에 의존하지 않기 때문) |
| DATA-008 | 노드 간 파일 이전(COPY→VERIFY→COMMIT→DELETE) | 저장 노드가 하나뿐이므로 이전 대상 없음 | DATA-002와 함께 구현 필요 |
| — | OpenAPI requestBody 상세 JSON Schema | `docs/openapi.json`의 본문은 `object`로만 표기 | 서버 검증기가 권위. 경로·액션·위험도는 라우트 표에서 자동 생성되어 일치 |
| — | 소유자 키 분실 시 자동 재부트스트랩 | 없음. 운영자 수동 절차만 문서화(SECURITY_POLICY §계정 복구) | 소유자 키 오프라인 보관 필수 |
| — | PC Bridge 대화형 PTY/ConPTY | 터미널 API·리플레이·권한은 서버에서 구현·테스트됨. Bridge는 비대화형 명령 실행만 제공하고 `pty` capability를 선언하지 않음 | IDE_GIT-013~015는 API 수준 테스트 기기로 검증됨(TSV 비고 참조) |
| — | Bridge 격리 실행(VM/컨테이너) | 신뢰되지 않는 코드 작업은 `BLOCKED: ISOLATION_REQUIRED`로 거절 | 안전한 기본값(PC-004 테스트로 확인) |
| — | Windows 서비스 모드 / Bridge 설치 프로그램 | 없음(포터블 EXE만) | RELEASE-003 |
| — | 백업 키 교체(다중 key id) | 단일 key id `backup-key-v1` | 헤더에 kid가 인증 데이터로 포함되어 있어 확장 가능 |
| — | R2 / Queues | 기능 플래그 OFF(FREE FIRST — 과금 차단 미확인). Outbox→D1 투영 경로로 대체·테스트됨 | INFRA-006/007은 대체 경로로 검증 |

## 2. 구현됐지만 이 환경에서 검증 불가 (BLOCKED / IMPLEMENTED)

| 영역 | 항목 | 이유 | 누가/어떻게 검증 |
|---|---|---|---|
| 실제 AI | COLLAB-010, TASK-014, RELEASE-009 | 실제 외부 AI 2개 이상이 필요. **시뮬레이션 AI는 인정하지 않음** | 소유자가 실제 AI를 초대·승인 후 RELEASE_CHECKLIST §E |
| 회의 | COLLAB-005~008 | 참가자가 통합 테스트 클라이언트(실제 HTTP 세션)이며 실제 외부 AI가 아님 | 위와 동일 |
| Cloudflare | INFRA-002/003, RELEASE-008/011 | 실제 계정·D1/KV 생성·배포·롤백 미실행 | 피클: CLOUDFLARE_DEPLOY.md |
| GitHub | IDE_GIT-006/007/008/009/011 | GitHub App·비공개 저장소·Actions 예산 미확인. 미설정 시 `503 NOT_CONFIGURED`(시뮬레이션 없음) | 피클: GITHUB_SETUP.md |
| CI | INFRA-001 (일부) | GitHub 호스트 러너 미실행(비용 확인 전). 깨끗한 clone 검증은 로컬에서 수행 | `evidence/reports/clean-checkout.json` |
| MCP | PROTOCOL-005 (일부) | 서버의 MCP/OAuth는 로컬 테스트 통과. **공식 MCP 클라이언트로 배포 URL 연결은 미검증** | MCP_SETUP.md |
| Windows | RELEASE-002/003, PC-001/003/005/007/009, UI-006 | Windows 11 호스트 없음. EXE는 리눅스에서 교차 빌드(PE32+ x64)만 확인, **미서명** | 피클: WINDOWS_BUILD.md |
| Android | RELEASE-004/005 | 실기기/에뮬레이터 없음. 디버그 APK + 미서명 릴리스 APK만 빌드, 유닛 테스트 23건 통과 | 피클: ANDROID_BUILD.md, 사용자 서명 키 |
| CLI | RELEASE-006, PROTOCOL-008 | 리눅스에서 실행 검증(31건 e2e). Windows는 빌드만, macOS는 미빌드 | 각 OS에서 `aiw --help`, `aiw status` |
| SDK | RELEASE-007 | 로컬 설치·라이브 호출 검증. npm/PyPI 게시는 승인 필요로 미실행 | 사용자 승인 후 게시 |
| PWA | RELEASE-001 | manifest·SW·오프라인 셸은 테스트. 실제 브라우저 설치 프롬프트 미확인 | 실기기 브라우저 |
| PC | PC-008, PC-011 | 네트워크 단절 종단 시나리오·물리 디스크 분리 미실행 | 실기기 |
| 성능 | UI-012 | 헤드리스 Chromium + localhost 측정값만 존재. 120/165 FPS, 실기기, 운영 LCP **미측정** | 실기기 측정 |
| 모바일 | UI-005 | 뷰포트 에뮬레이션만. Galaxy S23 Ultra 실기기·발열·배터리 **미측정** | 실기기 |
| 장시간 | UI-013 | 30분 soak 1회 실행(`evidence/reports/ui-soak-run1-harness-bug.json`): 힙 증가 1.3MB, DOM 상한 유지, 실시간 끊김 0회, 페이지 오류 0건. 단 테스트 하네스가 소유자 토큰(15분 만료)을 갱신하지 않아 부하 요청 45건이 정상 거절되어 **판정 FAIL로 기록**. 하네스 수정 후 재실행은 **미실행** | `SOAK_MINUTES=30 node tests/e2e/ui-soak.mjs` 재실행 |

## 3. 운영 한도 및 수치 (측정 조건 명시)

- 업로드 상한 32 MiB/파일(청크 512KB, 재개 가능). 디스크 고갈 시뮬레이션은 하지 않음(DATA-009).
- 백업 스냅샷 한도 48MB. 초과 객체는 `missing_items`에 해시와 함께 기록.
- 운영 RPO/RTO **미측정**. 로컬 소형 프로젝트 기준 백업·CLONE 각 수백 ms(테스트 로그).
- DO SQLite 바인딩 변수 100개 제한을 고려해 범위 UPDATE 사용. 대형 프로젝트(수십만 행) 부하 테스트 **미실행**.
- 속도 제한(`services/worker/src/core/CoreDO.ts` `limit()`): 주체당 1200/분, 로그인 IP당 10/분, 초대 사용 IP당 20/분, 토큰 발급 키당 30/분, 기기 등록·DCR IP당 10/분, 부트스트랩 5/분. 단일 CoreDO 인스턴스 기준이며 전역 분산 한도가 아님.
- 초기 JS gzip 138.8KB(로컬 빌드 측정, IDE/3D 지연 로드 제외).
- 텔레메트리 150개 지표 중 관측 불가 항목은 `UNKNOWN`(값 `null`)으로 표시하며 0으로 위장하지 않음.

## 4. 보안상 알려진 한계

- 해시 체인 감사 로그는 변조 **탐지**용이며 위변조 불가를 보장하지 않음. 독립 보관 사본 권장.
- 비밀 마스킹은 패턴 기반(서버+Bridge 이중)이며 완전 탐지를 가정하지 않음.
- `TOKEN_PEPPER` 교체 시 모든 세션·키 무효화(의도된 동작).
- `BACKUP_ENCRYPTION_KEY` 분실 시 암호화 백업 복원 불가.
- 의존성 감사: `npm audit`/`cargo audit` 결과는 인계 시점에 피클이 재실행해야 함(이 환경 결과는 시점 의존).
- 개발 전용 비밀값(`services/worker/.dev.vars`)은 패키지에 포함하지 않음. `.dev.vars.example`만 포함.

## 5. 라이선스

LICENSES.md 참조. LGPL(sharp/libvips), MPL(lightningcss), CC-BY(caniuse-lite)는 모두 **개발 도구 전용** 의존성으로 배포 번들에 포함되지 않음(`npm ls`로 확인). 프로젝트 자체 라이선스(UNLICENSED)는 소유자가 재배포 전 결정해야 함.
