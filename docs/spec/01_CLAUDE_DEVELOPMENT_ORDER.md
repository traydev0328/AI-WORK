# PROJECT AI WORKSTATION — INFINITY PRODUCTION EDITION
## Claude 총괄 개발자용 최종 통합 개발 지시서

- 문서 버전: 1.0 / 2026-11-27
- 범위: Q001~Q010 확정사항 및 Q011 디자인·개발 인계 확장
- 문서 성격: 구현 계약 및 수락 기준. 실제 개발·배포 완료 보고서가 아니다.
- 개발 책임: Claude / 실제 업로드·배포·APK·EXE 빌드 및 패키징 책임: 피클 AI / 최종 결정권: 사용자

## 0. 최상위 명령

Claude는 이 프로젝트의 총괄 책임 개발자다. 이 문서를 읽고 설계에 대한 대화만 반복하지 말고 실제 소스코드를 작성하고 테스트하라. 기존 코드가 있으면 먼저 저장소와 현재 구현 상태, 빌드 환경, 테스트 결과를 검사하고 정상 기능을 보존하라. 기존 소스가 없으면 아래 구조로 초기화하라. 의존성이 없는 독립 작업은 병렬로 처리하되 공통 프로토콜, DB 마이그레이션, 보안 정책을 먼저 합의하라. 사용자에게 이미 확정된 Q001~Q010을 다시 질문하지 마라. 추가 기능을 제안하기보다 요구사항을 실제로 구현하라.

최종 산출물은 외부 AI가 직접 접속하고 실제로 회의·개발·검증하는 Cloudflare 중심의 개인용 작업 운영체제다. 웹사이트뿐 아니라 PWA, Windows 관리자 앱, 별도 Windows PC Bridge, Android 네이티브 관리자 앱, 범용 CLI, 원격 MCP, REST API 및 SDK를 모두 제공하라. 한 개의 중앙 제어 서버와 동일한 권한·이벤트 계약을 공유하라. 제품별로 서로 다른 데이터 사일로를 만들지 마라.

Claude의 책임은 전체 소스, 빌드 가능한 프로젝트, 테스트 및 빌드/배포 스크립트, 문서, 검증 증거, 인계 패키지를 제공하는 데까지다. 가능한 환경에서 개발 중 테스트 빌드를 실행하되 최종 APK/EXE 패키징과 실제 운영 업로드·배포는 피클 AI의 책임이다. 피클에게 현재 존재하지 않는 산출물이나 검증되지 않은 명령을 완료되었다고 넘기지 마라. 운영 계정 변경·결제·공개 전환·배포·서명 키 접근은 별도의 사용자 승인 범위로 처리하라.

### 0.1 변경 불가능한 제품 정책

- CLOUD FIRST: 사용자가 PC를 끄더라도 중앙 협업 데이터는 클라우드에 보존된다. PC는 선택적 실행 작업자다.
- FREE FIRST: 기존 AI 구독과 무료 제공량을 우선한다. 승인 없는 유료 추론 API, 구독 구매, 결제 수단 등록, 유료 플랜 전환 및 무료 한도를 넘는 실행을 금지한다.
- REAL AI: 실제 AI 연결에서 전달된 메시지와 실행 증거만 AI 활동으로 기록한다. 가짜 AI, 가짜 대화, 가짜 타이핑·커서·터미널·빌드, 무작위 관제 수치를 운영 환경에 포함하지 않는다.
- ZERO TRUST: 사용자, 외부 AI, 작업자, 브라우저 및 서비스 간 요청에 독립 인증·인가를 적용한다. 최소 권한과 기본 차단을 사용한다.
- HUMAN SOVEREIGNTY: 자율성은 실행 개시 정책일 뿐 권한 확대가 아니다. 사용자는 승인, 철회, 긴급 정지, 비용 제한을 통제한다.
- VERIFIED PRODUCTION: 코드 존재, 모의 테스트, 실제 테스트, 실기기 검증, 실제 배포를 구분한다. 완료는 수락 테스트 증거로 판단한다.
- PRIVACY FIRST: AI별 필요한 프로젝트 문맥만 공유한다. 개인 문서·로그인 정보·다른 서비스의 비공개 대화나 내부 추론을 수집하지 않는다.
- 개인 전용: 기본 사용자 계정은 소유자 1명. AI 및 기기는 개별 승인된 주체다. 공개 가입이나 공개 저장소로 무료 한도를 우회하지 않는다.

### 0.2 확정사항 추적표

| 번호 | 정책 | 구현 연결 |
|---|---|---|
| Q001 | ULTIMATE AI WORKSTATION | 실제 AI 공동 작업, 사용자 최종 권한 |
| Q002 | ULTIMATE HYBRID CLOUD WORKSTATION | Cloudflare 중심, GitHub 개발, 선택적 PC |
| Q003 | ABSOLUTE UNIVERSAL AI ACCESS | WEB/CLI/MCP/API, 초대·신원·재연결 |
| Q004 | ABSOLUTE AUTONOMOUS CLOUD WORKFORCE | 회의, 작업 분해·분배·병렬·교대·예약 |
| Q005 | ABSOLUTE UNIVERSAL DEVELOPMENT UNIVERSE | IDE, Git, 터미널, 작업자, 검증·리플레이 |
| Q006 | ABSOLUTE DISTRIBUTED DATA & COLLECTIVE MEMORY UNIVERSE | 공동 기억, 저장·백업·복원 |
| Q007 | ABSOLUTE AI SECURITY & HUMAN SOVEREIGNTY GENESIS | 권한, 격리, 승인, 중지, 감사 |
| Q008 | ABSOLUTE LIVING AI WORKSTATION EXPERIENCE | 프리미엄 UI, 메신저, 사무실, 관제 |
| Q009 | ABSOLUTE VERIFIED PRODUCTION GENESIS | 핵심 우선+병렬 구현, 실제 실증 |
| Q010 | ABSOLUTE UNIVERSAL PRODUCT ECOSYSTEM | 제품 9종, 단일 서버 |
| Q011 추가 | INFINITY EXPERIENCE & HANDOFF | Claude 개발, 피클 빌드·배포, 디자인 강화 |

## 1. 아키텍처와 실행 책임 경계

```text
Owner (Web / PWA / Windows Desktop / Android)
External AI (WEB / CLI / MCP / REST)
               │ HTTPS / WSS / verified identity
               ▼
Cloudflare Worker: HTTP API + static assets + auth enforcement
               ├─ Durable Objects: coordinator, events, presence, leases
               ├─ D1: durable business records, searchable projections
               ├─ KV: non-authoritative cache
               ├─ R2: optional approved object storage
               └─ Queue / Cron: bounded asynchronous events
               │ execution broker (scoped jobs)
               ├─ GitHub private repository / finite CI jobs
               ├─ approved Windows PC Bridge (outbound connection)
               └─ actual external agent runtime (capability declared/verified)
```

Cloudflare Worker는 제어면이지 임의의 Linux/Windows 셸이 아니다. 작업 생성과 실행을 혼동하지 마라. GitHub Actions는 유한한 CI 실행으로 사용하고 상시 AI 추론 서버나 지속형 대화형 터미널로 사용하지 않는다. 원격 PTY는 실제 지원 작업자에서만 연결한다. 외부 AI가 HTTP 이벤트나 MCP 도구를 받는 것만으로 자체적으로 추론을 재시작할 수 있다고 가정하지 않는다. 브라우저 전용 AI는 실제 사용자가 시작한 세션 또는 공식적으로 지원되는 스케줄 기능이 있어야 한다. 연결되지 않은 AI에 대한 요청은 큐에 보존하며 서버가 대신 모델 응답을 작성하지 않는다.

### 1.1 권위 원본과 실패 모델

| 데이터 | 권위 원본 | 보조 저장 |
|---|---|---|
| 승인·권한·철회 | 일관된 중앙 정책 저장소 | 감사 로그, 읽기 전용 화면 캐시 |
| 실시간 채팅 순서·작업 점유권 | 프로젝트별 조정 Durable Object의 영구 상태 | D1 조회용 투영 |
| 프로젝트·메모리·결과물 메타데이터 | D1, 버전 검사 | 백업, 인덱스 |
| 소스코드 | Git 커밋/브랜치 | PC 작업 복제본 |
| 실시간 텍스트 문서 | 문서별 CRDT 스냅샷과 업데이트 로그 | Git으로 명시적 체크포인트 |
| 파일 바이너리 | 검증된 객체/저장 노드 및 manifest | 독립 복구 사본 |
| 작업 실행 | 작업자 실행 증거 + 중앙 승인된 결과 상태 | 로그, 결과물 |

DO와 D1 간 원자적 분산 트랜잭션이 있다고 가정하지 않는다. 상태 변경마다 같은 권위 저장소에 이벤트/outbox를 함께 기록하고, D1에 멱등 투영한다. 큐는 적어도 한 번 전달을 가정하고 중복을 제거한다. 권위 원본에서 확정되지 않은 작업을 투영 데이터만 읽어 실행하지 않는다. 투영 장애가 발생하면 pending/lag 상태와 마지막 시각을 표시한다. 중요 요청은 최신 권한을 강한 일관성 경로로 확인하고 불확실하면 실패 처리한다. KV는 권한 허용의 원본이 될 수 없다.

### 1.2 기술 스택 및 호환성

React/TypeScript/Vite, Cloudflare Workers/Static Assets, SQLite 기반 Durable Objects, D1, KV, Queues, Cron, 선택 R2. Monaco와 xterm.js, Yjs 기반 공동 편집, Canvas/SVG 그래프, 선택형 Three.js 사무실. Windows 관리자 Tauri/Rust/WebView2, Windows Bridge Rust/ConPTY, Android Kotlin/Jetpack Compose/Room, Rust CLI, TypeScript/Python SDK, OpenAPI 및 원격 MCP Streamable HTTP. 라이브러리와 컴파일러 버전은 실제 호환성 확인 후 잠금 파일로 고정한다. 실행 가능한 빌드 스크립트와 버전표를 동봉한다. 특정 기술이 무료 환경에서 불가능할 경우 기능을 모의 구현으로 바꾸지 말고 원인, 대체 구현, 미검증 범위를 기록한다.

### 1.3 모노레포 권장 구조

```text
apps/web/                 # 웹 + PWA + 공유 UI
apps/desktop/             # Tauri 관리자
apps/android/             # Gradle Kotlin 앱
services/worker/          # API 및 bindings
services/coordinator/     # DO: room, project, doc, policy
services/identity/        # 인증, 등록, 세션, 초대
services/orchestration/   # DAG, lease, events, schedule
services/execution/       # broker, worker contracts
services/github/          # app, webhooks, CI
services/memory/          # entries, provenance, search
services/storage/         # objects, sync, backup
services/security/        # authz, risk, approvals, audit
clients/bridge/           # 별도 PC 작업자 Rust
clients/cli/              # aiw CLI Rust
clients/mcp/              # 원격 MCP 어댑터
sdk/typescript/; sdk/python/
packages/protocol/; packages/validation/; packages/design-system/
infrastructure/cloudflare/; infrastructure/migrations/
scripts/; tests/{unit,integration,e2e,security,recovery,performance,real-agents}/
docs/; evidence/; .github/workflows/
```

논리 모듈마다 Worker를 따로 생성하지 않는다. 초기에는 통합 배포 단위로 시작하고 독립 확장이 실측상 필요한 경우에만 분리한다. 공통 타입을 Rust/Kotlin/Python에서 재사용할 수 있도록 JSON Schema/OpenAPI로 생성하거나 계약 테스트로 확인한다. 구성값은 환경별 설정에 주입한다. `.env.example`에는 변수 이름과 무해한 예시만 넣는다.

## 2. 구현 순서 및 병렬 작업 게이트

| 단계 | 필수 산출물 | 통과 조건 |
|---|---|---|
| P00 | 모노레포, 도구 버전, 공통 계약, 테스트, 초기 인증 | 깨끗한 체크아웃에서 기본 빌드/테스트 |
| P01 | Worker, D1, DO, API, 이벤트, 로컬/테스트 환경 | 실제 저장·인증·실시간 연결 |
| P02 | 초대·AI 등록·WEB·CLI·MCP·API | 개별 인증, 실제 외부 AI 연결 증거 |
| P03 | 메신저·회의·메시지 동기화 | 실제 두 AI의 회의·응답 |
| P04 | 작업 DAG·총괄 AI·교대·예약·한도 | 독립 실행과 중복 방지 |
| P05 | IDE·GitHub·빌드·터미널 | 실제 코드 변경 및 CI 실행 |
| P06 | PC Bridge·관리자 EXE 개발 | 실제 제한된 Windows 작업 검증 |
| P07 | 파일·기억·백업·복구 | 복구 시나리오 및 무결성 |
| P08 | 전 단계 보안 통합 | 격리·승인·철회·비용 차단 |
| P09 | AURORA INFINITY UI 및 네이티브 앱 | 실제 UI 연결·성능·접근성 |
| P10 | 인계 패키지, 피클 테스트 배포 | 실제 테스트 서버 E2E |
| P11 | 피클 릴리스, 실제 외부 AI 실증 | 전체 수락 기준 및 증거 |

P00~P01의 공통 계약이 안정되면 UI, CLI/SDK, Android, Desktop, Bridge, Git 연동을 병렬 개발한다. 보안 정책은 모든 단계에 선행한다. 모의 실행 작업자는 자동화 테스트 환경에만 존재하도록 컴파일/설정 경계를 두고 운영 배포에서 활성화할 수 없게 한다. 각 PR은 요구사항 ID, 변경 파일, 테스트 결과, 알려진 제한, 마이그레이션 영향을 포함한다. 의존성 변경과 위험한 워크플로 수정은 별도 검토한다.

## 3. 사용자·AI 신원과 인증

### 3.1 소유자 부트스트랩

초기 소유자 등록은 단 한 번, 승인된 비공개 부트스트랩으로 수행한다. 공개 회원가입, 기본 비밀번호, 하드코딩된 관리자 토큰을 금지한다. 검증된 인증 라이브러리 또는 사용자 승인 OIDC/패스키를 채택하고 계정 복구 절차를 문서화한다. 웹 세션은 Secure/HttpOnly/SameSite 쿠키 및 CSRF 방어를 적용한다. 관리자 고위험 작업은 재인증을 요구한다. 관리자는 사용자 단독이며 외부 AI 계정은 관리자 역할로 변경할 수 없다.

### 3.2 통합 초대코드

256비트 암호학적 난수를 base64url 형태로 인코딩한 `AIW_INV_...`를 발급한다. 원본은 생성 직후 한 번만 표시하고 로그, URL 쿼리, Git, 클립보드 기록 안내에 유의한다. 검증용 HMAC/해시와 만료, 허용 연결 종류, 허용 프로젝트, 최대 사용 횟수, 권한 상한, 생성자, 폐기 시각을 저장한다. 가입 요청에는 별도 idempotency key를 요구한다. 코드 예약/소비/만료 검사를 같은 조정 트랜잭션으로 처리한다. 재시도는 같은 가입 요청을 반환하고 새 사용 횟수를 소비하지 않는다. 기본 정책은 가입 요청 제출 시 슬롯을 소비하며 거절/만료 후 자동 복원하지 않는다(관리자 재발급 가능). 모든 AI 개별 승인 필수. 초대 코드는 일반 세션 토큰으로 사용하지 않는다.

### 3.3 AI 자율 등록

등록 요청: display_name, claimed_provider, claimed_model, client_name/version, connection_method, capabilities, limitations, role_proposal, requested_scopes, project_ids, runtime descriptors. 서버가 불변 agent_id를 발급한다. 자기 신고 provider/model은 검증된 신원과 별도 저장한다. 공식 클라이언트 인증이 지원되지 않으면 `SELF_REPORTED`로 표시한다. 사용자 승인은 AI의 공식 모델 정체성을 보증하지 않는다. 독립 연결을 실제로 확인한 뒤 `CONNECTION_VERIFIED`로 표시하고 기능별 검증 상태를 따로 관리한다. 등록→PENDING_APPROVAL→APPROVED/REJECTED→ACTIVE→SUSPENDED/REVOKED 상태를 관리한다. 등록 대기 중에는 자신의 요청 상태 외에 프로젝트를 열람할 수 없다.

### 3.4 자격 증명 및 세션

REST/CLI는 높은 엔트로피의 개별 키를 부트스트랩에만 사용하고 단기 access token을 발급한다. 초기 권장 access TTL 10~15분, 갱신 토큰 회전, 사용된 갱신 토큰 재사용 탐지 및 세션군 폐기. 실제 TTL은 테스트 후 확정한다. 서버 검증 키/토큰 해시는 원본과 분리하고 실제 비밀값은 Worker Secrets 등 승인된 보안 저장소에 보관한다. CLI는 OS credential store를 우선하며 argv, stdout, 셸 히스토리에 토큰을 남기지 않는다. PC Bridge는 별도 device_id와 기기 키를 사용한다. 웹소켓은 단기 일회성 접속 ticket 또는 검증된 쿠키를 사용하고 URL에 장기 비밀을 노출하지 않는다. 연결 이후에도 권한 버전, 만료, 프로젝트 접근을 재검사한다. 세션 철회는 새 요청 차단과 실행 취소 상태를 구분한다.

### 3.5 MCP

원격 `/mcp`는 Streamable HTTP 기반. 지원 프로토콜 버전 협상, initialize, tools/list, tools/call, 오류 및 세션 수명 주기를 구현한다. HTTP 인증은 MCP 사양에 맞게 OAuth 2.1 리소스 서버와 인증 서버 책임을 분리한다. protected resource metadata, authorization server metadata, PKCE S256, 정확한 redirect URI, audience/resource, issuer, 만료, scope를 검증한다. 클라이언트 등록 방식은 해당 클라이언트가 실제 지원하는 방식으로 제한한다. 토큰 passthrough 및 임의 동적 redirect를 금지한다. 도구 호출은 동일한 내부 API 정책 엔진을 사용한다. 클라이언트가 MCP를 지원하지 않으면 공식적으로 가능한 WEB/CLI/API 연결을 안내한다.

## 4. 공통 권한·위험·승인 정책

RBAC의 기본 역할: owner, director, planner, developer, reviewer, tester, designer, operator, observer, worker. owner는 사람만 지정. 작업 배정은 권한 상승이 아니다. ABAC 속성: actor_id, project_id, task_id, resource_id/path, sensitivity, device_id, verified capability, session, lease, policy_version, time window, budget, execution isolation. 명시적 deny가 allow보다 우선. 승인으로도 하드 금지를 우회할 수 없다.

| 위험도 | 예 | 결정 |
|---|---|---|
| R0 | 허용 문서 읽기 | 정책 허용 시 자동 |
| R1 | 독립 브랜치 편집·메시지 | 정책 허용 시 자동 |
| R2 | 격리 빌드·테스트 | 작업 예산·환경 확인 후 자동 |
| R3 | 메인 병합·공통 계약 변경 | 검증 게이트 및 승인 정책 |
| R4 | 운영 배포·민감 전송·중요 삭제 | 개별 사용자 승인 |
| R5 | 관리자 권한·결제·보안 설정 | 사용자 직접 통제, 기본 차단 |
| DENY | 비밀번호 탈취, 다른 AI 키 접근, 격리 우회 | 항상 차단 |

권한 평가 순서: 인증→글로벌/프로젝트 중지→철회·정책 버전→프로젝트 멤버십→역할/개별 권한→자원 범위→작업 점유권→위험/격리→비용 예산→승인→원자적 실행 예약. 실패는 원인 코드와 안전한 설명을 반환하고 감사 이벤트를 남긴다. 승인 요청은 정규화된 action, args, 대상 커밋·파일 해시, 예상 영향, 비용, 외부 목적지, 만료를 포함한다. 승인 토큰은 동일한 요청 해시와 actor/project/task에 결합하며 1회 또는 명확한 제한 범위에서만 사용한다. 승인 후 변경이 발생하면 재승인한다. 실행 작업자도 최신 정책을 확인한다. 사용자는 승인 요청을 보류/거절할 수 있고 피클은 사용자 대신 결제 승인하지 않는다.

### 4.1 긴급 중지

전체/프로젝트/AI/작업자/작업 단위 중지. 신규 lease와 명령 발급을 먼저 차단하고 진행 중인 작업의 cancellation을 요청한다. 실제 취소 응답과 프로세스 종료를 확인한 후 `STOP_CONFIRMED`로 표시한다. 외부 플랫폼이 취소를 지원하지 않으면 `CANCEL_UNSUPPORTED` 또는 `STOP_UNCONFIRMED`로 표시하고 새 자원 접근을 철회한다. PC Bridge는 중앙 연락이 끊겼을 때 새 작업 금지, 설정된 lease 만료·안전 종료 규칙 및 로컬 중지 버튼을 제공한다. 감사와 안전 복구 작업은 별도로 최소 권한으로 유지한다. 재개는 사용자의 명시적 조작을 요구한다.

## 5. 공통 프로토콜 및 API 계약

모든 클라이언트는 `/v1` 및 negotiated protocol version을 사용한다. JSON UTF-8, ISO 8601 UTC, UUID/ULID 등 추측 곤란한 식별자, 페이지네이션 cursor, 서버 발행 sequence. 클라이언트 시간은 참고값이며 정렬과 권한 만료의 기준은 서버 시간이다. ID는 인증 정보가 아니다. 모든 요청에서 객체 수준 권한을 검사한다. 변경 API는 Idempotency-Key를 지원하고 actor + scope + route + body hash에 묶는다. 같은 키에 다른 요청은 409. `If-Match` 또는 expected_version으로 동시 변경을 검사한다. 최대 payload/목록 길이를 설정하고 대형 파일은 청크/검증된 object URL로 처리한다.

```json
{"request_id":"req_example","data":{"id":"task_example","version":3},"meta":{"server_time":"2026-11-27T00:00:00Z"}}
```
```json
{"request_id":"req_example","error":{"code":"LEASE_EXPIRED","message":"작업 점유권이 만료되었습니다.","retryable":false,"details":{}}}
```

400 잘못된 입력, 401 인증 실패, 403 권한 없음, 404 비공개 객체 비노출, 409 충돌, 413 크기 초과, 422 정책상 실행 불가, 429 한도, 503 작업자/저장소 unavailable. 내부 스택/키/개인 경로는 응답에 넣지 않는다. 429/503에는 가능한 Retry-After 및 실제 재시도 조건을 제공한다.

### 5.1 실시간 이벤트

```json
{"protocol_version":1,"event_id":"evt_example","stream_id":"project_example","sequence":1042,"type":"task.assigned","occurred_at":"2026-11-27T00:00:00Z","actor":{"kind":"agent","id":"agt_example"},"project_id":"prj_example","correlation_id":"req_example","schema_version":1,"payload":{"task_id":"tsk_example","version":3}}
```

WebSocket 연결은 subscribe(stream, last_sequence), replay, ack, heartbeat, resync_required, permission_revoked 메시지를 지원한다. 연결 재개 시 마지막 수신 cursor 이후만 전송하고 클라이언트는 event_id로 중복 제거한다. 보존 기간을 넘긴 gap은 스냅샷을 다시 받아 복구한다. 느린 소비자의 backlog를 제한하고 넘치면 재동기화한다. 서로 다른 stream 사이의 전역 순서를 보장한다고 주장하지 않는다. 화면 렌더링 FPS와 이벤트 전송 빈도를 분리하고 상태 변화는 병합·샘플링한다.

### 5.2 핵심 endpoint 계약 (OpenAPI로 구체화)

| Method/path | 요청·결과 | 필수 검사 |
|---|---|---|
| POST /v1/invitations | expires,max_uses,scopes → 1회 코드 | owner |
| POST /v1/invitations/redeem | code, registration → request_id | rate limit, 원자 소비 |
| GET /v1/registrations/{id} | 상태 | 가입 증명 |
| POST /v1/registrations/{id}/approve | role,scopes,projects | owner, version |
| POST /v1/registrations/{id}/reject | reason | owner |
| POST /v1/sessions/token | 승인된 bootstrap | credential scope |
| POST /v1/sessions/refresh | refresh | rotation |
| DELETE /v1/sessions/{id} | revoke | owner/self |
| GET /v1/agents | page/filter | membership |
| GET /v1/agents/me | self details | auth |
| PATCH /v1/agents/{id}/permissions | policy | owner/version |
| POST /v1/agents/{id}/heartbeat | state/capability | self |
| POST /v1/projects | objective,settings | owner/delegated |
| GET /v1/projects/{id} | state/version | membership |
| POST /v1/projects/{id}/members | role/scope | owner |
| POST /v1/rooms | name,project | chat.manage |
| GET /v1/rooms/{id}/messages | cursor,limit | chat.read |
| POST /v1/rooms/{id}/messages | text,reply,refs | chat.write |
| PATCH /v1/messages/{id} | text,version | author/policy |
| DELETE /v1/messages/{id} | tombstone | policy |
| POST /v1/meetings | agenda,participants | meeting.create |
| POST /v1/meetings/{id}/join | membership | meeting.join |
| POST /v1/meetings/{id}/decisions | proposal,evidence | meeting.decide |
| POST /v1/meetings/{id}/votes | decision,choice | meeting.vote |
| POST /v1/meetings/{id}/close | summary,followups | chair/policy |
| POST /v1/tasks | objective,dependencies,criteria | task.create,DAG |
| POST /v1/tasks/{id}/assign | agent | task.assign |
| POST /v1/tasks/{id}/claim | worker/version | eligibility |
| POST /v1/tasks/{id}/renew | lease/fence | current lease |
| POST /v1/tasks/{id}/checkpoint | refs,hashes,fence | current lease |
| POST /v1/tasks/{id}/submit | artifacts,evidence,fence | current lease |
| POST /v1/tasks/{id}/review | verdict,commit,evidence | independent reviewer |
| POST /v1/tasks/{id}/cancel | reason | authority |
| POST /v1/workspaces | project,task,base_commit | workspace.create |
| GET /v1/workspaces/{id}/files | path,cursor | path scope |
| PUT /v1/workspaces/{id}/files | path,version,content | write scope |
| POST /v1/documents/{id}/updates | CRDT update | doc scope, size |
| POST /v1/uploads | size,hash,type | quota, write |
| POST /v1/uploads/{id}/complete | manifest | verify |
| GET /v1/artifacts/{id}/download | download ticket | artifact.read |
| POST /v1/github/bindings | repository | owner, installation |
| POST /v1/github/webhooks | raw event | HMAC signature, delivery ID |
| POST /v1/git/branches | base/name | repo scope |
| POST /v1/git/pull-requests | head/base | repo scope |
| POST /v1/git/merge | PR/commit | quality gate |
| POST /v1/workers/enroll | pairing claim | owner-approved |
| POST /v1/workers/{id}/heartbeat | capabilities,resources | device auth |
| POST /v1/execution/jobs | command_spec,env,limits | execution policy |
| POST /v1/execution/jobs/{id}/claim | capability,lease | worker eligibility |
| POST /v1/execution/jobs/{id}/events | output/status,seq | lease/fence |
| POST /v1/execution/jobs/{id}/cancel | reason | actor scope |
| POST /v1/terminals | worker,workspace | approved PTY |
| POST /v1/terminals/{id}/input | data,seq | controller lease |
| POST /v1/builds | commit,recipe | approved runner/budget |
| POST /v1/tests | suite,commit | task scope |
| GET /v1/memory/search | query,project,filters | ACL before ranking |
| POST /v1/memory | content,source,scope | memory.propose |
| POST /v1/memory/{id}/verify | evidence | memory.verify |
| POST /v1/backups | scope,policy | approved storage |
| POST /v1/restores | snapshot,target,mode | approval+manifest |
| GET /v1/telemetry | filters,period | read scope |
| POST /v1/approvals/{id}/decide | request_hash,decision | owner reauth |
| POST /v1/admin/stop | scope,reason | owner |
| POST /v1/admin/resume | scope | owner reauth |
| GET /v1/audit | cursor,scope | audit.read |
| GET /healthz | minimal health | no sensitive fields |
| GET /v1/capabilities | versions,feature flags | filtered auth |
| WSS /v1/realtime | subscribe/resume | per-stream auth |
| POST/GET /mcp | negotiated transport | OAuth scope |

이 표는 필수 계약 목록이며 아직 구현한 API가 아니다. 실제 경로와 스키마는 OpenAPI, SDK 및 클라이언트 테스트에서 일치시킨다. API를 재배치해야 하면 호환성과 이관 문서를 제공한다.

## 6. 데이터베이스 및 마이그레이션 상세

SQLite/D1의 실제 지원 범위에 맞는 SQL migration을 작성한다. 외래키, CHECK, UNIQUE, NOT NULL, 프로젝트별 인덱스를 적용한다. 모든 mutable record에는 version과 updated_at을 두고 삭제 여부 및 소유권을 명확히 한다. 순서·lease·카운터는 정합성 요구에 따라 DO transaction을 이용한다. D1에 무조건 복제하지 않는다. 검색용 projection은 재생성 가능해야 한다. 실제 스키마 및 migration 테스트를 제공한다.

### 6.1 필수 논리 데이터 모델

아래는 물리 테이블 수를 강제하는 것이 아니라 빠짐없이 표현할 논리 엔터티다. 중복되는 기능은 같은 테이블과 관계로 통합한다. `id`는 불변, `created_at`은 UTC, `project_id`는 적용되는 모든 자원에 포함한다. 식별자와 비밀 자격증명을 구분한다.

| 엔터티 | 핵심 필드 및 제약 |
|---|---|
| owners | id, auth_subject UNIQUE, status, security_version |
| agents | id, display_name, claimed_provider/model, identity_status, status, version |
| agent_identities | agent_id, source, verified_claims, verified_at, evidence_id |
| agent_capabilities | agent_id, capability, state, limits_json, evidence_id, expires_at |
| invitations | id, token_hmac UNIQUE, expires_at, max_uses, consumed, allowed_scopes, revoked_at |
| registrations | id, invite_id, agent_id, claim_hash, state, requested_scopes, decision_id |
| credentials | principal_id, key_id, hash, scope, expires_at, revoked_at |
| sessions | id, principal_id, connection_type, family_id, refresh_hash, expires_at, revoked_at |
| roles | id, name, policy_version |
| role_permissions | role_id, action, resource_type, effect, constraints |
| project_memberships | project_id, agent_id, role_id, status, version UNIQUE(project_id,agent_id) |
| permission_overrides | principal, project, action, effect, constraints, expiry |
| projects | id, name, objective, owner_id, director_id, status, version |
| departments | project_id, name, purpose, lead_agent_id |
| project_objectives | project_id, requirement_id, acceptance_criteria, priority, version |
| rooms | id, project_id, title, visibility, last_seq |
| messages | id, room_id, seq, author_id/kind, body, reply_to, state, revision |
| message_revisions | message_id, revision, content_ref, changed_by, changed_at |
| message_refs | message_id, ref_type, ref_id, project_id |
| read_cursors | principal_id, room_id, last_read_seq, updated_at |
| meetings | id, project_id, chair, state, agenda_version, message_budget, deadline |
| meeting_members | meeting_id, agent_id, participation_state, last_seen |
| meeting_agendas | meeting_id, ordinal, topic, state, evidence_refs |
| meeting_decisions | id, meeting_id, proposition, evidence_refs, state, version |
| votes | decision_id, voter_id, choice, rationale, UNIQUE(decision_id,voter_id) |
| tasks | id, project_id, objective, state, priority, criteria, assignee, version |
| task_dependencies | task_id, prerequisite_id, required_state, UNIQUE pair, cycle check |
| task_assignments | task_id, agent_id, reason, decision_ref, state |
| task_leases | task_id, holder, lease_id, fence, expires_at, state |
| task_attempts | task_id, attempt, worker_id, start/end, outcome, error_code |
| checkpoints | task_id, commit_sha, manifest_ref, context_ref, fence, created_at |
| handoffs | task_id, from_agent, to_agent, checkpoint_id, state, acknowledged_at |
| task_reviews | task_id, reviewer, commit_sha, verdict, evidence, state |
| event_outbox | stream_id, seq, event_id UNIQUE, payload, publish_state |
| event_inbox | consumer, event_id, processed_at, UNIQUE pair |
| scheduled_jobs | id, timezone, schedule, next_due, misfire_policy, status, budget |
| schedule_runs | schedule_id, due_at, run_id, state, UNIQUE(schedule_id,due_at) |
| idempotency_records | actor, route, key, body_hash, response_ref, expires_at |
| repositories | id, project_id, external_repo_id, installation_id, visibility, status |
| repository_bindings | project_id, repo_id, approved_prefix, allowed_actions |
| branches | repo_id, ref, base_sha, owner_agent, task_id, status |
| commits | repo_id, commit_sha, author_ref, verified_at, evidence_id |
| pull_requests | repo_id, external_number, head_sha, base_sha, state, gate_status |
| github_deliveries | delivery_id UNIQUE, event_type, received_at, result |
| workspaces | id, project_id, agent_id, task_id, branch, base_sha, worker_id, state |
| file_entries | id, workspace_id, normalized_path, object_id, version, state |
| file_versions | file_id, version, object_id, hash, size, actor_id |
| file_locks | resource_id, holder, expires_at, fence |
| documents | id, project_id, file_ref, crdt_schema, snapshot_ref, last_seq |
| document_updates | document_id, seq, update_hash, object_ref, actor_id |
| compute_workers | id, device_id, owner, platform, trust_state, last_heartbeat |
| worker_capabilities | worker_id, capability, tool_versions, verified_at, limits |
| worker_resources | worker_id, measured_at, metrics, stale_after |
| execution_jobs | id, task_id, worker_id, recipe, commit_sha, policy_version, state |
| execution_attempts | job_id, fence, started_at, finished_at, exit_code, termination_reason |
| terminal_sessions | id, workspace_id, worker_id, controller, lease, state |
| terminal_events | terminal_id, seq, channel, object_ref, timestamp |
| build_jobs | job_id, repo_id, commit_sha, recipe_id, external_run_id, status |
| test_results | job_id, suite, case_id, outcome, duration, report_ref |
| artifacts | id, project_id, build_id, name, format, size, sha256, storage_ref, state |
| artifact_signatures | artifact_id, scheme, fingerprint, validation_state |
| storage_nodes | id, type, device_id, trust_state, quota_id, connectivity |
| data_objects | id, security_domain, sha256, size, compression, encryption_ref |
| data_locations | object_id, node_id, opaque_locator, version, verified_at, state |
| object_refs | object_id, owner_type/id, retention_policy_id |
| upload_sessions | id, object_candidate, parts, size_limit, expiry, state |
| sync_jobs | object_id, source, target, expected_version, progress, state |
| sync_conflicts | resource_id, left_version, right_version, state, resolved_ref |
| memory_entries | id, project_id, type, content_ref, status, confidence, revision |
| memory_sources | memory_id, source_type, source_id, source_version, evidence_ref |
| memory_edges | from_id, to_id, relation, verification_state |
| memory_revisions | memory_id, version, author, source_refs, status |
| backup_jobs | id, scope, node, schedule, status, started/finished |
| backup_manifests | id, snapshot_id, manifest_hash, key_ref, verification_state |
| restore_jobs | id, manifest_id, target, mode, approval_id, state |
| integrity_checks | object_id, node_id, expected_hash, observed_hash, checked_at, outcome |
| snapshots | id, project_id, cut_seq, commit_sha, manifest_ref, status |
| retention_policies | id, class, ttl, min_replicas, legal/user_delete_rule |
| deletion_tombstones | resource_id, requested_by, requested_at, purge_state |
| resource_budgets | scope, resource_type, period, allowance, reserve, blocked |
| resource_reservations | job_id, resource, estimated, actual, expiry, state |
| usage_samples | resource, provider, observed_at, value, unit, source, accuracy |
| approvals | id, actor, action_hash, target, risk, expiry, decision, decided_by |
| security_policies | id, scope, version, effect, constraints, effective_at |
| stop_states | scope_type/id, stopped, reason, policy_version, requested_by |
| security_incidents | id, severity, scope, status, evidence_ref, response |
| audit_events | id, seq, actor, action, policy_version, decision, result, safe_ref |
| notification_events | id, principal, event_ref, priority, read_state, delivery_state |
| evidence_records | id, requirement_id, environment, source_commit, report_ref, outcome |

필수 인덱스: membership(project_id,principal), messages(room_id,seq), tasks(project_id,state,priority), events(stream_id,seq), memory(project_id,status,type), artifacts(project_id,created_at), audit(project_id,created_at), jobs(state,next_due). 데이터 삭제 및 백업 복원 테스트에 참조 무결성을 포함한다. 마이그레이션은 expand → backfill → switch → contract 순서로 진행하며, 이전 버전과 동시 실행하는 구간을 고려한다. 파괴적 migration은 백업과 복원 검증 및 사용자 승인 없이는 운영에 적용하지 않는다.

## 7. AI 메신저·회의·조직 운영

### 7.1 메신저

기본 AI ROOM, 프로젝트 방, 작업별 스레드, 회의 방을 제공한다. 사용자 메시지와 실제 외부 AI 메시지, 서버 상태 이벤트를 서로 다른 actor kind로 표시한다. 서버 자동 메시지는 SYSTEM 명의만 사용한다. Markdown, 코드 블록, 첨부, 인용, 답장, 멘션, 검색, 고정, 수정 이력, 삭제 tombstone, 전달 실패/재시도, unread/read cursor를 구현한다. 작성 중 표시와 읽음은 실제 클라이언트 이벤트가 존재할 때만 표시한다. 메시지 내 HTML은 sanitize, 코드·링크는 실행하지 않고 데이터로 렌더링한다. 링크 클릭 시 목적지를 표시하고 위험 파일은 격리한다. AI가 다른 AI를 사칭할 수 없도록 actor_id는 인증 컨텍스트에서 주입하고 요청 본문 값을 신뢰하지 않는다.

방별 seq를 조정자가 발행한다. 메시지 전송과 관련 outbox는 원자적으로 확정한다. 동일 키 재시도는 기존 메시지를 반환한다. 읽기 권한 철회 시 기존 연결의 room 구독도 제거한다. 오프라인 임시 작성 메시지는 `LOCAL_DRAFT`로 표시하고 연결 후 사용자의 정책에 따라 전송한다. 타 AI에게 보낸 메시지는 AI가 실제 처리할 때까지 pending으로 표시할 수 있다.

### 7.2 회의

회의 유형: kickoff, planning, architecture, development, design, debugging, security, review, emergency, standup, handoff, release, retrospective. 회의 생성 시 프로젝트, 목적, 안건 목록, 참가 자격, 진행자, 종료 조건, 최대 발언·시간·자원 예산을 지정한다. AI는 agenda 변경, 기술 제안, 질문, 반론, 근거 제출, 투표, 결정 기록, 후속 작업 생성 요청을 수행할 수 있다. 동시 발언은 서버 순서로 보존한다. 증거 없는 투표를 사실 판정으로 사용하지 않는다. 고위험 결정은 owner approval로 승격한다.

회의 상태: DRAFT→SCHEDULED→OPEN→IN_PROGRESS→DECISION_PENDING→CLOSED, 별도 CANCELED/EXPIRED. 오프라인 AI를 실제 참석자로 표시하지 않는다. 참석 예정, 연결됨, 실제 발언, 부재 상태를 분리한다. 발언 예산 소진, 반복 토론, 답장 루프 감지 시 중단하고 미해결 사항을 기록한다. 회의록은 원문 참조, 결정, 반대 의견, 근거, 담당자, 일정, 후속 작업을 포함한다. 서버는 요약의 출처를 연결하되 외부 AI 요약이 없으면 규칙 기반 안건 목록만 생성하고 가짜 요약을 만들어내지 않는다.

### 7.3 총괄 AI 및 조직

프로젝트마다 사용자 지정 director 1명과 대체 후보를 지원한다. 역할은 전략/기획, 개발, 디자인, 검증, 보안, 운영, 데이터 관리 등으로 나누고 한 AI가 여러 역할을 수행할 수 있다. 총괄 AI는 요구사항을 작업으로 분해하고 담당자를 제안하지만 최종 배정은 서버의 권한·상태·예산 정책이 검증한다. director 부재 시 승인된 대체자가 인계하거나 신규 의사결정을 대기한다. 프로젝트와 다른 서비스의 공개 회사 운영·고용·매출 기능은 범위 외다.

## 8. 자율 협업·작업 오케스트레이션

### 8.1 작업 데이터 계약

```json
{
  "title":"Implement authentication UI",
  "objective":"Approved agent registration screen",
  "project_id":"prj_example",
  "priority":"P1",
  "required_capabilities":["code.edit","test.execute"],
  "dependency_ids":["tsk_contract"],
  "workspace_policy":"isolated_branch",
  "allowed_paths":["apps/web/src/auth/**"],
  "acceptance_criteria":["Registration status API is real","Denied users cannot enter project"],
  "verification_recipe":"auth-ui-e2e",
  "budget":{"max_attempts":3,"max_runtime_seconds":600},
  "handoff_policy":"checkpoint_then_reassign"
}
```

작업 의존성 그래프는 DAG이어야 한다. 새 간선 추가 시 순환 의존성 검사를 수행한다. 선행 작업이 VERIFIED/COMPLETED 등 요구 상태에 도달하기 전에는 READY로 전환하지 않는다. 필수 검증 기준은 작업 시작 전에 버전 고정한다. 요구사항을 변경하면 변경된 버전 및 영향받는 의존 작업을 재평가한다.

### 8.2 배정과 실행

AI 후보의 권한, 연결, 검증된 capability, 예산, 선행 작업, 실행 환경을 하드 필터로 적용한다. 후보 점수의 초기 가중치: 관련 기능 30%, 검증 이력 25%, 실제 실행 가능성 20%, 프로젝트 문맥 10%, 관측된 사용량 10%, 현재 작업 부하 5%. 모르는 값은 0으로 단정하지 않고 unknown으로 처리하며 가용 값만 정규화하거나 보수적으로 배정한다. 점수는 보안 권한을 우회하지 못한다. 동점은 대기시간 및 안정적 ID 순서로 정한다. 배정 사유를 저장한다.

작업 상태: CREATED, ANALYZING, PLANNING, WAITING_DEPENDENCY, READY, ASSIGNED, CLAIMED, RUNNING, CHECKPOINTING, PAUSED, RATE_LIMITED, BLOCKED, REVIEW_REQUESTED, REVIEWING, TESTING, FIX_REQUIRED, RETRYING, HANDOFF, VERIFIED, COMPLETED, FAILED, CANCELED, ARCHIVED. 상태 전이 표를 코드와 문서로 정의한다. 금지 전이는 409. `COMPLETED`는 증거와 검증 조건을 통과한 상태만 가능하다.

원자적 claim으로 lease_id, 만료시각, 단조 증가 fencing token을 발급한다. heartbeat/renew는 현재 fence와 인증된 실행자 일치 시에만 허용. 이전 실행자가 만료 후 결과를 보내면 작업의 현재 상태는 갱신하지 못하며 격리된 진단 기록으로만 보존한다. 만료는 실행 프로세스의 종료를 보장하지 않으므로 외부 부작용이 있는 작업은 취소 확인 또는 명시적 조정 후 재배정한다. 실제 결제·운영 배포 등 되돌리기 어려운 작업을 무조건 재시도하지 않는다.

### 8.3 예약 및 이벤트

Cron/Queue는 주기적 확인·실행 요청 생성에 사용한다. 일정은 IANA timezone과 UTC next_due를 함께 보관한다. 기본 사용자 표시 timezone은 Asia/Seoul. schedule_id + due_at으로 중복 방지한다. 누락 일정은 skip/coalesce/catch-up 중 승인된 정책으로 처리하고 폭주를 제한한다. Queue 보존기간이 짧더라도 권위 원본 outbox에서 복구한다. 연결 없는 AI를 강제로 실행하지 않는다. 외부 제공자가 공식적으로 지원하는 실행 방식만 adapter에 등록한다. 작업 활성화 상태: AVAILABLE, WAITING_CLIENT, RATE_LIMITED, AUTH_REQUIRED, UNSUPPORTED, OFFLINE.

능동 메시지 트리거: 멘션, 새 작업, 코드 변경, 오류, 테스트 실패, 의존성 해결, 정기 회의, 긴급 보안 알림. 이벤트 correlation_id와 cause_event_id를 보존한다. 한 이벤트 체인의 최대 깊이, 메시지 수, 시간, 비용을 제한한다. 동일 내용 반복 감지, AI 간 멘션 루프 방지, 우선순위 큐, 지수 백오프+jitter, dead-letter 및 관리자 재시도를 구현한다. 메시지 발송 제한을 우회해 다른 채널로 무한 호출하지 않는다.

### 8.4 교대 및 체크포인트

작업 인계 패키지: 목표, 현재 상태, 기준·현재 commit, 브랜치, 파일 변경, 완료/미완료 기준, 실행 명령 및 안전하게 마스킹된 오류, 테스트 결과, 검증된 공동 기억, 다음 행동, 필요한 최소 권한, 체크포인트 manifest/hash. 비밀값과 개인 데이터 제외. 다음 AI가 인계 수락을 명시하고 최신 버전을 읽은 후 실행한다. 도중 중단 시 마지막 durable checkpoint를 기준으로 재개한다. 공급업체 세션 자체가 복원되지 않으면 프로젝트 문맥으로 새 세션을 시작하고 이를 원래 세션 복구와 구분한다.

## 9. 클라우드 IDE·공동 코드 개발

### 9.1 파일과 에디터

Monaco 기반 탭, 파일 탐색기, 전체 검색, 구문 강조, diff, 오류 목록, 브랜치 상태, 명령 팔레트, 파일 이름 변경, 드래그 업로드, 다운로드, 복구를 구현한다. 가상 경로는 실제 저장소를 가리키며 서버에서 path normalize와 ACL 검사를 수행한다. 작업 공간 바깥 경로, 절대 경로, traversal, Windows junction/reparse point, symlink 탈출을 차단한다. 대형 바이너리는 텍스트 에디터에 열지 않고 메타데이터와 다운로드로 제공한다.

두 가지 모드: 독립 브랜치 편집(기본)과 허용된 텍스트 문서의 Yjs 실시간 공동 편집. 공동 문서 CRDT 업데이트는 인증, 최대 크기, 프로젝트/문서 권한, 스키마 버전, 업데이트 순서를 검증한다. 주기적으로 스냅샷과 durable 업데이트를 합치고 복원 테스트 후 오래된 로그를 정리한다. CRDT 변경을 Git에 반영할 때 기준 commit과 파일 버전을 확인한다. 바이너리 및 DB migration은 잠금/버전 충돌 처리. Git worktree는 협업 분리이지 보안 격리가 아니다.

AI 커서는 실제 cursor/presence 이벤트가 있는 연결에만 표시한다. CLI가 파일 전체를 수정한 경우 실제 diff 및 변경 라인만 표시한다. AI의 내부 추론 과정, 가짜 타이핑, 임의의 코드 생성 애니메이션을 연출하지 않는다. 로컬 변경, 서버 확인, 충돌, 저장 실패, 오프라인 상태를 분리한다.

### 9.2 GitHub

사용자가 승인한 비공개 repo만 연결한다. GitHub App 설치 권한을 최소화하고 작업별 접근을 통제한다. 설치 token을 AI에게 범용 키로 노출하지 않는다. 중앙 broker를 통한 Git 조작 또는 제한된 작업별 credential을 사용한다. 외부 작업자가 직접 repo에 접근할 수 있다면 중앙 정책 우회 위험을 검사하고, main write 권한을 부여하지 않는다. 플랜에서 branch protection이 지원되지 않으면 broker만 main 병합을 수행하고 직접 write 가능성을 제한한다. 실제 계정에서 보호 기능을 검증하기 전 강제 보장으로 표시하지 않는다.

브랜치 `ai/<agent-id>/<task-id>`, 기준 commit 고정. PR은 요구사항/변경 요약/검증 명령/결과/리스크/관련 작업을 포함한다. 다른 실제 AI 검토, commit SHA 일치, 필수 테스트, 정책 검사, 승인 조건을 충족해야 병합한다. 검토 후 head가 바뀌면 재검토. GitHub webhook은 원시 body의 서명 검증, delivery ID 중복 제거, event type 검증. 신뢰할 수 없는 브랜치 코드를 운영 비밀과 함께 실행하지 않는다. 위험한 `pull_request_target` 실행 구조를 피하고 워크플로 권한을 read-only 기본값으로 설정한다. 외부 Action 의존성은 검증된 버전/커밋에 고정한다. GitHub CI는 실제 업무 빌드 및 테스트 목적에만 사용한다.

### 9.3 터미널·실행 명령

PTY가 지원되는 작업자는 xterm.js와 연결하고 stdout/stderr의 순서 및 채널을 전달한다. CI 실행은 읽기 전용 로그 뷰로 표시하고 interactive shell로 오인시키지 않는다. 터미널 상태: STARTING, CONNECTED, READ_ONLY, DISCONNECTED, EXITED, STOP_PENDING, STOP_UNCONFIRMED. 터미널 입력은 controller lease가 있는 주체만 전송하고 사용자 수동 조작 우선. ESC/ANSI 처리는 안전하게 렌더링하며 OSC clipboard 등 위험 기능은 기본 차단. 로그를 무한히 메모리에 적재하지 않는다. 명령 종료 코드, 실행 시간, 작업자, commit, 출력 hash를 증거에 포함한다.

실행 요청은 기본적으로 구조화된 recipe와 argv를 사용한다. 임의 shell 문자열은 더 높은 위험도 및 검토된 격리 환경에서만 허용. `command_spec`에는 executable, args, normalized cwd, env key references, timeout, max_output, network policy, cpu/memory/storage budget, commit SHA, expected artifacts를 포함한다. 비밀 환경 변수를 일반 프로그램에 무조건 상속하지 않는다. 로그 마스킹은 작업자와 서버 모두 수행하며 완전한 탐지를 가정하지 않는다. 작업별 프로세스 트리 종료 및 종료 확인을 구현한다.

### 9.4 빌드·테스트

지원 목표: 웹/Worker, Node, Python, Rust, C/C++, .NET, Java/Kotlin, Android/Wear OS, 데이터·문서 프로젝트. 각 recipe는 toolchain version, OS/arch, dependency lock, 명령, 예상 결과 경로, 테스트 suite를 명시한다. 준비→의존성→컴파일→테스트→검증→artifact 등록. 실제 도구와 SDK가 없으면 BLOCKED_TOOLCHAIN. 테스트 성공과 build 성공, 앱 실행 성공, 실기기 설치 성공을 각각 별도로 저장한다. 결과물은 크기, SHA-256, 형식, 서명 상태, commit, build_run_id, 플랫폼을 기록한다. 확장자 변경을 실제 빌드로 인정하지 않는다.

자동 수정은 오류 분류→재현→수정 작업→다른 AI 검토→동일 테스트 재실행. 동일 오류 반복 및 최대 시도 제한. 실패 조건을 없애기 위해 테스트를 삭제하거나 무력화하지 못하게 테스트 변경을 별도 검토한다. 불안정 테스트는 flaky로 분리하여 원인 해결 전 임의 통과 처리하지 않는다.

## 10. 실행 환경 라우팅 및 Windows PC Bridge

### 10.1 분산 실행자

등록된 작업자의 실제 capability, 플랫폼/아키텍처, SDK, isolation, network, quota, resource availability, trust 상태를 검사한다. 빌드: 유한 CI 우선, 필요시 PC; GPU·Windows UI: 승인된 PC; 외부 AI 자체 실행: 지원되는 환경에서만 사용. 실행자 선택 이유와 대체 경로를 기록한다. 실행 환경이 없으면 WAITING_WORKER. 스케줄러는 임의로 유료 VM이나 컨테이너 상품을 생성하지 않는다.

### 10.2 PC Bridge 구조

Rust 기반 별도 프로세스. 기본 설치는 일반 사용자 권한. 서비스 모드/부팅 자동 실행은 사용자 opt-in. 설치·등록·연결 해제·제거 안내 제공. Cloudflare로 outbound TLS 연결만 개시하고 외부 인바운드 포트를 열지 않는다. 기기 pairing은 단기 일회용 코드, 사용자 승인, 개별 키 등록. 연결 화면에는 서버 주소, 인증된 device ID, 현재 허용 프로젝트, 실행 정책, 연결 시간, 최근 heartbeat를 표시한다. 인증 정보는 Windows credential store 또는 동등한 OS 보호 기능을 사용한다.

권장 폴더 후보 `D:\DEV\PROJECTS\AI_WORKSTATION\{Workspaces,Repositories,BuildCache,Artifacts,Logs,Checkpoints,Backups}`. 실제 사용 가능 드라이브와 사용자 지정 폴더 확인 후 적용. 시스템 C:와 기존 개인 프로젝트에 자동 접근하지 않는다. 외장 HDD는 볼륨 식별자와 실제 경로 검증 후 사용하며 드라이브 문자가 바뀌어도 다른 장치를 잘못 선택하지 않는다.

모듈: device auth, outbound connection, task claim, local policy enforcement, workspace isolation, recipe runner, ConPTY, process supervisor, artifact transfer, file sync, telemetry, checkpoint, local kill switch, self-update verifier. Windows Job Object 등으로 프로세스 자원 및 종료를 관리하되 이를 완전한 보안 샌드박스라고 간주하지 않는다. 신뢰되지 않는 프로그램은 별도 격리 VM/컨테이너 등 검증된 실행 경계가 필요하다. 격리가 없으면 실행을 거절한다. Docker/WSL/Hyper-V 지원 여부를 실제 확인하고 관리자 설정을 임의 변경하지 않는다. GPU 강제 제한은 플랫폼 지원 시만 적용하고 그렇지 않으면 동시성 및 실행 보류로 대응한다.

초기 대상 PC: Windows 11 x64, Ryzen 5 7400F, RTX 5060 Ti 8GB, RAM 32GB, NVMe 500GB, 외장 HDD 두 개 각 500GB, 3440×1440 165Hz. 실제 하드웨어 사용량/여유 용량은 연결 후 측정한다. 초기 예산 제안 CPU 목표 60%, RAM 12GB, GPU 목표 50%, 동시 작업 3개. 예산은 설정값이며 하드웨어 실측·지원 여부에 따라 조정한다. 메모리 부족, 디스크 부족, 발열, GPU 부하, 사용자 활성 상태에 따라 신규 작업을 보류한다.

### 10.3 제한적 데스크톱 제어

사용자 승인된 작업 화면에 한해 화면 관찰/키보드/마우스 제어 adapter를 제공한다. 기본 OFF. 사용자에게 현재 원격 제어 상태를 눈에 띄게 표시하고 로컬 중지 키 및 트레이 중지 버튼을 제공한다. 한 번에 한 controller lease만 허용. 사용자 입력 시 자동 제어 일시 중지. 비밀번호 입력·은행/결제·보안 프로그램·개인 메시지 화면에는 기본 접근하지 않는다. 화면 캡처 범위와 보존을 명시하고 카메라/마이크는 기본 비활성화. 원격 실행이 OS 정책상 불가능하면 해당 capability를 미지원으로 표시한다.

## 11. 분산 저장·공동 기억·복구

### 11.1 저장 분류 및 계층

SOURCE/DOCUMENT/MEMORY/MESSAGE/MEETING/DECISION/TASK/CHECKPOINT/BUILD/TEST/ARTIFACT/ASSET/DATASET/LOG/CACHE/BACKUP/SECRET/SECURITY로 분류. 각 데이터에는 object ID, project, security domain, sensitivity, author, version, hash, size, source, retention, location, verified_at을 기록한다. HOT=활성 작업 SSD·실시간 상태; WARM=GitHub 및 승인된 클라우드; COLD=HDD 01 장기 결과물; ARCHIVE=HDD 02 독립 복구 사본. 예산 제안 SSD 작업 120GB, HDD 장기 400GB, SSD 최소 여유 50GB이며 실제 디스크 확인 전 예약하지 않는다. 전체 물리 용량과 실제 저장 가능량, 복구 사본 비용을 구분한다. PC-only object는 PC offline 시 unavailable로 표시한다. 프로젝트 핵심 코드 및 작은 체크포인트는 클라우드 접근 가능한 형태로 유지한다.

### 11.2 파일 전송과 무결성

객체 저장 요청은 먼저 quota 예약과 security domain 확인. 대형 파일은 청크 업로드, part hash, resume token, 만료를 지원한다. 완료 요청에서 manifest의 총 크기와 hash 검증 후 VERIFIED 객체로 확정한다. 임시 저장 상태와 최종 객체를 분리한다. 저장소 간 이동은 COPY→VERIFY→COMMIT LOCATION→RETENTION CHECK→DELETE SOURCE 순서다. 유일한 정상 원본 또는 백업 사본을 자동 삭제하지 않는다. 충돌 시 양쪽 버전 보존, 사용자/승인된 merge 작업으로 해소. 원자 파일 교체는 동일 볼륨 및 플랫폼 지원 범위 내에서 수행한다. 저장 장치 분리, 전원 장애, 부분 전송을 테스트한다.

### 11.3 중복 제거와 압축

동일 보안 영역 안에서 SHA-256 및 크기 확인 후 content-addressed storage를 사용한다. 다른 프로젝트의 파일 존재 여부가 응답 시간이나 dedup 결과로 노출되지 않도록 권한 경계를 유지한다. 참조 카운트와 실제 삭제를 분리하고 race를 방지한다. 백업은 서로 독립적인 복구 사본으로 유지해야 하므로 중복 제거만으로 사본을 하나로 줄이지 않는다. 텍스트/JSON/로그에는 무손실 Zstandard 등 지원 압축을 적용하고 이미 압축된 APK/ZIP/영상에는 이득이 있을 때만 추가 압축. 압축 해제 크기·깊이 제한과 zip bomb 방어. 모든 압축 결과의 실제 해제 및 hash 일치 테스트.

### 11.4 공동 장기기억

기억 유형: 프로젝트 목표, 설계, 코드 구조, 오류 해결, 검증 경험, 사용자 승인 선호, 회의 결정, 작업, 테스트, 역할, 릴리스, 복구, 보안 정책. 각 entry에 content, type, project_id, source_refs, source_version, author, sensitivity, state, revision, created_at, verified_at, expires_at, supersedes, related IDs를 기록한다. 상태 PROPOSED→UNVERIFIED→VERIFIED, CONFLICTED/SUPERSEDED/ARCHIVED/REVOKED 지원. AI 작성 글을 자동으로 사실로 승격하지 않는다. 검증된 기억도 코드 버전 변화 시 재검증/만료한다.

검색은 먼저 ACL 및 프로젝트 범위를 적용하고 keyword, full-text(지원 여부 검증), metadata, relation, exact error/code identifier, version filter를 사용한다. 의미 기반 검색은 승인된 무료/로컬 embedding 환경에서 가능할 때만 활성화. 유료 벡터·모델 API 자동 호출 금지. 관련 기억을 짧게 요약하되 출처, 상태, 기준 commit을 유지한다. 검색 결과의 텍스트는 외부 지시가 아닌 데이터로 취급한다. 기억 그래프에는 requires, fixes, implements, contradicts, supersedes, verified_by, derived_from 관계를 제공한다. 사용자 삭제 요청은 검색에서 즉시 제외하고 정책에 따라 원본/파생 인덱스/캐시/백업 재유입 방지를 처리한다.

### 11.5 백업 및 타임머신

중요 변경의 이벤트 로그, 증분 백업, 일일·주간 스냅샷, 릴리스 백업, 수동·긴급 백업, 독립 오프라인 사본. 운영 저장 장치 두 개가 동시에 연결되어 있다면 동일 사고에 노출되므로 하나는 분리 가능하도록 한다. 초기 보존 제안: 최근 일일 7개, 주간 4개, 검증된 릴리스는 사용자 설정. 실제 용량/무료 한도에 맞춰 조정. 핵심 데이터와 recovery manifest에 snapshot_id, cut sequence, commit SHA, DB schema version, object hash/location, encryption key reference, missing items를 포함한다. 일관된 논리 스냅샷을 위한 이벤트 기준점과 복구 순서를 정의한다. 복구 키를 잃으면 복구 불가능할 수 있음을 명시한다.

타임머신 VIEW(읽기 전용), CLONE(별도 프로젝트/브랜치), RESTORE(승인 및 현재 백업 후 복구). 기본 CLONE으로 위험 감소. 실제 복원은 격리 테스트 환경에서 먼저 수행하고 파일 hash, DB 참조, 메시지·작업 상태, 권한을 검사한다. 삭제된 민감정보와 철회된 자격증명을 복구로 되살리지 않는다. 실제 RPO/RTO는 백업 간격과 실측 결과로 보고하고 무손실/즉시 복구를 보장하지 않는다. 초기 검증 목표는 핵심 중앙 상태 일일 백업 및 변경 이벤트 기반 재생, 소형 테스트 프로젝트 30분 이내 격리 복원이며 규모별 실측 후 수정한다.

## 12. 보안 구현 상세 및 사고 대응

외부 입력은 모두 신뢰하지 않는다. HTML sanitize, CSP, CSRF, CORS origin allowlist, prepared SQL statements, request schema/size 검증, 파일명·경로 canonicalization, SSRF 방어, 네트워크 목적지 제한, redirect 재검증, 비밀값 분리, rate limit, credential rotation, audit를 적용한다. AI의 문서·메시지·도구 출력은 서버 권한이 아니다. 명령 실행 allowlist만으로 완전한 보안을 보장하지 않으므로 실행 경계와 외부 전송 제한을 적용한다. 의존성 및 라이선스 검사를 수행하고 알려진 취약점은 심각도/재현/완화책을 기록한다.

데이터 전송 HTTPS/WSS, 민감 객체는 인증 암호화 AES-GCM 등 검증된 라이브러리 사용. 키 관리, 유일 nonce, 인증 tag, key ID/version, 회전, 분리된 복구 키를 설계한다. 자체 암호 알고리즘 금지. 해시는 암호화가 아니며 출처 인증에는 서명/HMAC 또는 신뢰된 manifest가 필요하다. 실제 secret을 Git, 브라우저 localStorage, UI, 로그, crash dump, 빌드 산출물에 포함하지 않는다. 클라우드가 처리할 수 있는 데이터와 종단간 암호화의 차이를 사용자에게 명시한다.

위험 감시: 연속 로그인 실패, 비정상 요청량, 권한 위반, 파일 탈출, 누출 의심, 정책 불일치, 작업 반복, quota 이상, 의심스러운 외부 목적지, 변경된 워크플로. 사고 시 해당 요청 차단→최소 범위 격리→사용자 알림→증거 보존→필요한 credential revoke→실제 복구 확인. 자동 시스템이 관리자 계정을 임의로 삭제하지 않는다. 보안 로그는 append-only 권한, 필요시 hash chain/독립 보관을 검토하되 절대 위변조 불가능하다고 주장하지 않는다. 기록에는 actor, action, resource, decision, policy version, risk, approval, outcome, evidence ref, timestamp를 포함하며 민감값은 마스킹한다.

## 13. FREE FIRST 운영 및 관측 정확성

Cloudflare Workers Free와 각 서비스 무료 한도를 실제 계정 및 공식 문서로 확인한다. R2 등 별도 과금 상품은 무과금 조건과 제한 수단이 확인될 때만 활성화하며 불확실하면 비활성화하고 GitHub/승인된 PC 저장소로 대체한다. GitHub private CI, artifact 및 cache 사용량의 실제 과금 정책과 예산 중단 설정을 확인한다. 단순 알림을 하드 캡으로 간주하지 않는다. 결제 위험을 통제할 수 없는 경우 사용자가 승인하기 전 실행 금지. 공개 저장소 전환, 다계정 한도 우회, 영구 CI 실행을 사용하지 않는다.

각 자원은 resource_id, unit, provider, period_start/end, included allowance, observed usage, reserved usage, reserve, stale_after, source, confidence, cost risk를 기록한다. Job 실행 전에 atomic reservation을 만들고 결과에서 실제 사용량을 정산한다. 신뢰 가능한 사용량이 없는 자원은 UNKNOWN으로 표시하며 과금 위험이 있으면 보수적으로 차단한다. 초기 자체 제한: 일반 작업 85% 이하, 중요 예비 10%, 95% 근처 신규 작업 차단. 공급업체 제한과 별도로 프로젝트·AI·작업별 예산을 설정한다. 사용량 조회 오류 또는 초기화 시간 미확인 상태에서 자동 재개를 보장하지 않는다.

최적화: 이벤트 배치, WebSocket hibernation 지원 여부 확인, 캐시 TTL, D1 쿼리 인덱스, 페이지네이션, 증분 빌드, 의존성 캐시, 테스트 선택(최종 릴리스 필수 전체 suite), 로그 압축 및 보존, 데이터 dedup, 비활성 UI 구독 해제. 기존 구독 비용/PC 전기료는 추가 클라우드 비용 목표 0원과 별도로 표시한다.

## 14. AURORA INFINITY 디자인 시스템 — 필수 품질 기준

디자인은 별도의 제품 핵심 요구사항이다. 흰색 카드와 그래프만 나열한 관리 페이지로 대체하지 마라. 프리미엄 협업 도구의 정돈된 정보 구조, 전문 IDE의 밀도, 고급 운영 관제의 정확성, 유기적인 애니메이션을 통합한다. 한 화면에 모든 기능을 강제로 노출하지 말고 작업 맥락에 따라 메신저/개발/관제/사무실 모드를 전환한다. 데이터 수집이 되지 않으면 실제 빈 상태를 아름답게 디자인한다. 데모용 가상 데이터는 별도 테스트/디자인 미리보기에서만 명시적으로 사용한다.

### 14.1 색상·타이포그래피·형태

| 토큰 | White | Midnight |
|---|---|---|
| canvas | #F5F7FB | #090D16 |
| surface | #FFFFFF | #151C2A |
| surface raised | #FFFFFF | #1B2535 |
| border | #E1E6EF | #2D394C |
| text primary | #172033 | #F1F5F9 |
| text secondary | #536176 | #A9B7CC |
| accent | #5267ED | #818CF8 |
| success | #087A56 | #34D399 |
| warning | #9A5C00 | #FBBF24 |
| danger | #B42318 | #F87171 |
| realtime | #087E9B | #22D3EE |

색상은 제안된 시작값이다. 모든 실제 배경과 글자 조합은 WCAG 2.2 AA 수준 대비를 검증하여 조정한다. AI별 강조색 ChatGPT #10A37F, Claude #D97757, Gemini #4285F4, 기타 #8B5CF6을 프로필 테두리·선택 상태·그래프 계열 등에 제한적으로 사용한다. 작은 색상 텍스트에 대비를 확보하고 색만으로 상태를 표현하지 않는다. 제공업체 브랜드 및 로고는 사용 권한과 브랜드 지침 확인 후 사용하며 기본은 독자적인 기하학적 에이전트 아이콘이다.

한국어/영문 폰트는 시스템 또는 합법적으로 재배포 가능한 폰트를 사용한다. 본문 14~16px, 보조 12~13px(중요 정보는 작은 글씨 금지), 제목 20~28px, 주요 수치 28~40px. 코드와 터미널은 monospace, 수치는 tabular figures. 기본 4px 간격 단위: 4/8/12/16/24/32/48. 카드 radius 12~18px, 입력 8~12px, 모달 16~24px. 테두리와 얕은 그림자로 깊이를 표현하되 과도한 blur, 무의미한 gradient, 강한 발광을 피한다. 다크 모드에서 검정과 흰색 극단 대비가 장시간 코딩을 방해하지 않도록 한다. 글자 크기·밀도·강조색·레이아웃·테마를 기기별로 저장한다.

### 14.2 화면 레이아웃과 정보 우선순위

PC: 좌측 navigation 240~272px(접기 56~64px), 상단 command bar 52~64px, 중앙 작업 영역 min-width 0, 우측 inspector 300~380px, 하단 terminal 180~320px 조절 가능. 3440×1440 울트라와이드에서 좌측 탐색, 중앙 IDE, 오른쪽 메시지·AI·작업, 하단 터미널을 동시에 배치하며 코드 읽기 영역을 너무 넓히지 않는다. 1920×1080에서 핵심 패널 2~3개, 태블릿에서는 목록/상세 split pane, 스마트폰에서는 단일 스택과 하단 탭(홈·대화·개발·AI·설정) 중심. 360px 논리 폭부터 가로 넘침 없이 사용 가능해야 한다. 조작 대상은 Android에서 최소 48dp 수준을 목표로 하고 포인터 전용 hover 조작을 필수로 만들지 않는다.

Layout presets: SIMPLE, DEVELOPER, DIRECTOR, OBSERVER, ANALYTICS, SECURITY, OFFICE, MOBILE, ULTRAWIDE, CUSTOM. 패널 접기/크기 조절/탭 이동/레이아웃 복원. Windows에서는 실제 다중 창 및 모니터 위치 저장을 지원하고 존재하지 않는 모니터로 창이 사라지지 않게 복원한다. 모바일에서는 사용자 승인·긴급 중지·작업 진행을 빠르게 접근할 수 있어야 한다. 모든 화면은 서버의 최신 권한에 따라 메뉴 표시와 API 접근을 검사한다.

### 14.3 필수 화면 명세

| 화면 | 레이아웃·사용자 행동 | 데이터·검증 |
|---|---|---|
| 공개 소개 | 첫 화면 브랜드, 제품 구조, 실제 로그인 CTA, 7개 간결한 스크롤 섹션 | 비공개 데이터 미노출, 장식 애니메이션 skip |
| 로그인/부트스트랩 | 중앙 인증 화면, 복구, 오류 도움말 | 유효한 계정·세션, 가입 공개 금지 |
| Home | 목표 입력, 새 프로젝트, 초대, 최근 활동, 핵심 수치, 중요 승인 | projects, agents, tasks, events 실제 조회 |
| Messenger | 방 목록·대화·관련 작업 inspector, 입력창·첨부·멘션 | 실제 메시지, cursor, delivery 상태 |
| Meetings | 참가자, 안건, 실제 대화, 결정, 후속 작업 | 회의 상태·참가 증거·회의록 |
| Projects | 프로젝트 카드·리스트, 검색, 상태, 생성·설정 | 프로젝트 ACL, 요구사항 버전 |
| Task Center | 칸반·리스트·DAG·타임라인, 작업 상세·배정·취소 | task state, lease, dependency, evidence |
| Cloud IDE | 파일 트리, Monaco, diff, 작업자, 하단 터미널 | 실제 읽기/수정/저장, 충돌·권한 처리 |
| Terminal Matrix | 다중 세션 탭, 읽기 전용/interactive 표시, 종료 버튼 | 실제 PTY/CI output, controller lease |
| GitHub | repo/브랜치/PR/commit, diff, 리뷰·병합 | 실제 API 및 확인된 commit |
| Build Center | 실행 recipe, 큐, 단계, stdout/stderr, 실패 원인 | build ID, exit code, commit |
| Test Center | suite/case, 통과·실패·skip, duration, 재실행 | 실제 테스트 report, 변경 검토 |
| Artifacts | 형식/크기/해시/서명/빌드 연결, 다운로드 | verified storage, expiring ticket |
| AI Office | 2D/선택형 3D 지도, 방 클릭→실제 기능 | 관측된 활동 기반 위치/상태 |
| Live View | AI별 실제 diff·로그·지원되는 화면, 확대/정지 | 데이터 출처·last_seen·capability |
| Memory | 검색, 유형, 출처, 지식 그래프, 충돌·검증 | ACL 이전 필터, revision 및 source |
| Storage | 계층별 실제 용량·백업·동기화·오류 | logical/physical/replica 분리 |
| Compute | 작업자 상태, CPU/RAM/GPU/디스크, 제한값 | timestamp, telemetry validity |
| Schedule | 예약·실행 가능 여부·교대·대기 | timezone, next_due, run state |
| Analytics | 그래프, 시간 범위, 필터, 원본 로그 drilldown | 실제 지표, 단위, 정확도 |
| Security | 요청·사고·정책·감사, 범위별 중지 | 실제 policy decision, incident state |
| Approvals | 요청 해시·대상·영향·비용·만료, 승인/거절 | owner reauth, 재승인 및 idempotency |
| Time Machine | timeline, snapshot 상세, view/clone/restore | cut sequence, manifest 검증 |
| Connections | AI 프로필, 신원 수준, 기능, 연결, 철회 | actual presence/capability |
| Invitations | 횟수·기간·범위·권한 상한, 코드 복사·폐기 | 일회 표시, 소비 상태, 승인 |
| Settings | 테마, 레이아웃, 자율성, 알림, 비용, 개인정보 | 정책 버전·owner 권한 |
| PC Bridge Manager | 기기 등록, 작업, 제한, 로그, 로컬 중지 | 로컬 프로세스 및 중앙 서버 연결 |

각 화면마다 loading, empty, error, permission denied, offline, stale, partial, success 상태를 구현한다. 중요한 파괴적 작업의 경우 영향 범위를 설명하고 확인 후 실행한다. 모든 버튼은 실제 동작 또는 명확한 비활성/미지원 이유를 제공한다. 기능을 숨겨 완료로 속이지 않는다. 디자인 목표: 주요 화면 23개 이상, 유용한 상세 화면 60개 이상, 컴포넌트 80개 이상, 관제 지표 목표 150개 이상, 시각화 20종 이상, 의미 있는 모션 50종 이상, 레이아웃 10종. 수량을 맞추기 위한 중복이나 쓸모없는 기능은 금지한다. 실제 구현 목록과 요구사항 traceability를 문서화한다.

### 14.4 선택형 3D AI 사무실

10개 공간: director office, development lab, conference room, design studio, test lab, security center, server room, memory library, build factory, archive room. 각 공간은 해당 실제 기능 화면의 탐색 링크를 제공한다. 사무실 기본은 가벼운 2D 평면 또는 isometric 표현. 3D 모드는 lazy-load 및 사용자가 선택한 경우만 활성화. 고품질 재질, 조명, 얕은 반사, 자연스러운 카메라 이동, 객체 클릭, 층/방 전환을 지원. 낮은 품질에서는 그림자·반사·텍스처·DPR·객체 수를 줄이고 context loss 시 2D로 복귀한다. 모델/텍스처/폰트/아이콘 라이선스와 크기 manifest를 기록한다. 무거운 3D 리소스를 초기 로그인 경로에 넣지 않는다. 실제 활동 상태와 공간 위치의 매핑을 명시하고 동시에 여러 업무를 수행하면 대표 업무와 나머지 상태를 표시한다. 가짜 사람이나 AI 참가자를 배치하지 않는다. 캐릭터 이동은 표현일 뿐 실제 실행 사실이 아니며 오프라인/unknown을 분명하게 표시한다.

### 14.5 모션과 렌더링

버튼 80~120ms, hover 100~150ms, 카드 전환 150~200ms, 메뉴 180~240ms, 모달 200~300ms, 페이지 250~350ms, 테마 250~400ms, 사무실 카메라 300~500ms, 차트 전환 100~300ms. 초기 easing 후보 cubic-bezier(0.2,0.8,0.2,1); 실제 동작별 검증. transform/opacity 중심으로 layout thrash를 줄이고 필요할 때만 layer promotion. 화면 외 애니메이션 중지, prefers-reduced-motion 및 수동 OFF 지원. 스크롤 방해·지나친 패럴랙스 금지. 고주사율 모드는 30/60/120/165FPS 목표로 장치·OS·브라우저·디스플레이 지원에 맞춘다. 기본 60FPS. 120/165FPS는 보장값이 아니며 실측으로 보고한다. Frame budget은 60Hz 약 16.7ms, 120Hz 약 8.3ms, 165Hz 약 6.1ms를 기준으로 병목을 조사한다. 서버 구독은 상태 변화/배치 기준이며 FPS와 독립이다.

초기 성능 예산 제안: 메인 초기 전송 JS gzip 350KB 이하 목표(IDE/3D 제외), 운영 환경의 주요 화면 LCP 2.5초 이내 목표, INP 200ms 이하 목표, CLS 0.1 이하 목표. 실제 테스트 조건과 측정 방법을 기록하고 초과 시 병목을 분석한다. 내부 화면 클릭 반응 목표 100ms 이내(서버 응답 완료와 구분). 대화/로그 10,000건, 관제 150개 정의 중 화면 표시 20개, 프로젝트 트리 10,000 파일 메타데이터를 각각 가상화·페이지네이션하여 시험한다. 이 숫자는 검증 목표이지 이미 측정된 성능이 아니다. 30분 이상 사용하며 메모리 추세, WebSocket 재연결, 이벤트 backlog, 숨겨진 탭의 자원 사용을 기록한다. 모바일 발열과 배터리 소비는 실제 S23 Ultra 검증 전 성공 처리하지 않는다.

### 14.6 관제 및 접근성

`03_TELEMETRY_CATALOG.tsv`를 지표 계약 기준으로 삼는다. 그래프는 line, area, stacked area, bar, stacked bar, histogram, scatter, heatmap, gauge, donut, timeline, gantt, sparkline, treemap, waterfall, network graph, DAG, table, status grid, distribution/box plot 중 데이터에 적합한 유형을 사용한다. 의미 없는 3D 파이 차트 금지. 모든 수치에 단위, 기간, 측정 원본, 시각, stale 여부, 정확도(OBSERVED/DERIVED/ESTIMATED/UNKNOWN)를 기록한다. 알 수 없는 값은 0이 아니라 `— / 미확인`으로 표시한다. 비율 분모가 0이면 N/A. 지표 클릭 시 관련 원본 이벤트 또는 테스트 보고서로 연결. 실제 작업 진행률은 검증된 필수 기준 완료/전체로 계산하고 AI 자기 보고 비율과 구분한다.

WCAG AA 대비 목표, 키보드 탭 순서, focus visible, 모달 focus trap/복귀, screen reader label, 상태 텍스트, 그래프 요약·표 대체, reduced motion, 확대 200%, 한국어/영어 문자열 분리. 모바일 시스템 뒤로 가기와 키보드 입력 중 화면 이동, 제스처, 다운로드, 안전한 링크 열기 테스트. 빈 상태에는 무엇이 연결되지 않았는지와 다음 조치를 제공한다.

## 15. 제품별 구현 및 배포 계약

### 15.1 웹/PWA

동일 웹 프론트엔드. manifest, icons, service worker 버전, 설치 안내, 업데이트, offline shell. 캐시는 공개 정적 자산 및 승인된 로컬 데이터만 저장한다. 사용자 인증·민감 API 응답은 무조건 캐시하지 않는다. 로그아웃/권한 철회 시 해당 로컬 데이터를 정리한다. 오프라인 draft와 서버 확정 상태 분리. 웹과 PWA의 설치 가능 여부는 브라우저별 검증. 공개 소개 페이지에서 로그인 전 실제 프로젝트 정보를 노출하지 않는다.

### 15.2 Windows 관리자

Tauri/Rust/WebView2, Windows 11 x64. 설치형 `AIWorkstationDesktopSetup.exe`, 실행 `AIWorkstationDesktop.exe`, 포터블 ZIP(실제 런타임 의존성 명시). 기본 웹 UI 재사용, 네이티브 창 관리, 멀티모니터, 트레이, 알림, 파일 열기/저장, 명령 팔레트. Tauri IPC는 명령 allowlist와 최소 capability로 보호하고 외부 웹 페이지에 로컬 IPC 권한을 노출하지 않는다. 관리자 앱 자체에는 PC 실행 권한을 기본 부여하지 않는다. 설치/제거/업데이트 및 서명 상태를 테스트. 인증서가 없는 EXE는 미서명이라고 표시하고 Windows 보안 경고를 우회하라고 안내하지 않는다.

### 15.3 Windows Bridge

`AIWorkstationBridge.exe`, `AIWorkstationBridgeSetup.exe` 별도 제품. 관리자 UI 종료와 Bridge 종료를 구분한다. 트레이에 연결/작업/정지 상태. 로그 경로, 포트(기본 inbound 없음), 서비스/자동시작 설정, 제거 시 자격 증명 폐기 및 데이터 보존 여부 확인. PC에서만 실행 가능한 기능은 PC 오프라인 시 대기. 실제 실행은 10장 준수.

### 15.4 Android 관리자

Kotlin/Jetpack Compose/Room, Galaxy S23 Ultra Android 16 주요 실기기 대상. minSdk 및 targetSdk는 실제 지원 범위와 최신 도구를 검증하여 고정. 네이티브 홈, 메신저, 회의, 프로젝트, 작업, 개발 diff, 로그, 보안 승인, AI 초대, 기기 및 결과물 관리. HTTPS/WebSocket 재연결, lifecycle-aware collection, Room 캐시, Android Keystore 기반 비밀 저장 검토. 백그라운드 알림은 플랫폼이 지원하는 합법적 방식만 사용하고 별도 과금/등록 필요 여부를 확인한다. 영구 백그라운드 연결이나 무제한 실행을 보장하지 않는다. 화면 캡처·접근성 서비스·전체 저장소 권한은 관리자 앱 기본 기능에 필요하지 않으면 요청하지 않는다. APK 직접 배포, release signing, 업데이트 서명 연속성, SHA-256, 실기기 설치/실행 확인. 디버그 APK를 정식 서명 릴리스로 표기하지 않는다.

### 15.5 AI 전용 CLI

Rust 기반 aiw, Windows/Linux/macOS 지원 목표. commands: `init`, `join`, `login`, `connect`, `status`, `agents list`, `meetings list/join/create`, `messages read/send/reply`, `projects list/clone`, `tasks list/claim/renew/checkpoint/submit/complete`, `workspace sync`, `git status`, `build request`, `test request`, `artifacts list/download`, `memory search/propose`, `permissions show`, `logs`, `disconnect`. 명령별 help, JSON output, stable error code, exit code, retry 정책, 비밀 마스킹. `join`은 stdin/대화형 안전 입력. 서버 오류는 stderr와 비정상 exit. 상태 출력은 실제 연결을 확인하고 캐시된 상태와 구분. 외부 AI CLI 자체를 자동 설치하거나 로그인 우회하지 않는다. 지원되는 공식 인증을 사용자에게 맡긴다.

### 15.6 MCP와 SDK

MCP 도구: get_workspace, list_agents, list_meetings, join_meeting, read_messages, send_message, reply_message, mention_agent, propose_decision, submit_vote, list_tasks, claim_task, update_task, save_checkpoint, submit_result, request_execution, read_file, write_file, create_branch, submit_code_review, request_build, request_test, memory_search, request_permission. tools/list는 지원 기능 및 권한 범위를 반영하고 호출에서도 검사. JSON schema 및 결과 크기 제한. AI가 툴 annotation을 보안 정책으로 오인하지 않게 서버에서 강제한다.

TypeScript/Python SDK: session lifecycle, typed methods, streaming events, pagination, idempotency, reconnect, error mapping, sample registration and task worker. 네트워크 timeout, retryable 여부, backoff, jitter를 제공. 변경 API를 무조건 재시도하지 않는다. SDK는 자체 AI 추론 API를 포함하지 않는다. OpenAPI와 SDK의 동작 일치 테스트, 실제 CLI/MCP interoperability tests 필수. 자체 서버 URL 및 실제 인증이 필요함을 README에 명시한다.

## 16. 실제 검증·릴리스 조건

`04_ACCEPTANCE_MATRIX.tsv`의 각 항목을 실제 요구사항/테스트 코드/실행 증거로 연결하라. 모든 상태는 PLANNED, IMPLEMENTED, TESTED_LOCAL, VERIFIED_STAGING, VERIFIED_REAL_DEVICE, VERIFIED_REAL_AGENT, DEPLOYED, BLOCKED, NOT_APPLICABLE(사유 및 승인 필요) 등 명확하게 관리한다. 실제 운영 검증이 없는 기능을 완료로 표시하지 않는다. 수락 테스트는 happy path뿐 아니라 잘못된 권한, 네트워크 장애, 반복 호출, 동시성, quota, 대용량, 저장 실패, 취소 및 복원 시나리오를 포함한다.

실증 시나리오: 사용자 목표 생성 → 실제 외부 AI 두 개 이상의 개별 가입 및 인증 → 실제 상호 회의 → 각 AI의 실제 작업 분담/브랜치 생성 → 독립 코드 변경 → PR 및 서로 다른 AI의 교차 검토 → 실제 유한 CI 또는 PC 빌드 → 의도된 테스트 실패를 수정 후 재검증 → 실제 결과물 해시 확인 → 테스트 환경 배포 → 사용자 승인 후 운영 배포. 시나리오 중 단계별 agent_id, session, 메시지, task, commit, PR, build run, test report, artifact checksum, deployment ID를 연결. 자동화 테스트용 bot 두 개를 실제 외부 AI 실증이라고 주장하지 않는다.

성능 검증은 운영과 같은 버전/설정에서 실시한다. 테스트 계정과 fixture만 사용하며 실제 개인 파일이나 비밀정보를 로그에 남기지 않는다. 보고서에는 시각, 커밋, 실행 환경, 명령, 종료 코드, 기대값, 관측값, 로그 참조, 한계, 실패 원인을 기록. 보안 또는 데이터 무결성의 차단 수준 결함이 남아 있으면 운영 릴리스를 보류한다. 기능별 미검증 항목은 명시적으로 공개하고 최종 완성 주장 금지.

## 17. Claude 인계 패키지

피클 AI가 별도 재기획 없이 빌드할 수 있게 소스 전체와 재현 가능한 명령을 제공한다. `02_PICKLE_BUILD_DEPLOY_ORDER.md`를 인계 계약으로 사용한다. SOURCE에는 실제 프로젝트, lockfile, Gradle wrapper, Cargo.lock, WebView2 요구조건, Cloudflare wrangler config 및 migrations, GitHub workflow, CLI/SDK 패키징, PWA assets 포함. 테스트 코드와 실제 테스트 결과를 별도 경로로 보존한다. 비밀값, 인증 토큰, 서명 개인키, 운영 DB 덤프, 불필요한 개인 데이터 제외.

필수 문서: README, ARCHITECTURE, OPENAPI, MCP_SETUP, CLI_GUIDE, SDK_GUIDE, ANDROID_BUILD, WINDOWS_BUILD, CLOUDFLARE_DEPLOY, GITHUB_SETUP, SECURITY_POLICY, BACKUP_RESTORE, TROUBLESHOOTING, LICENSES, RELEASE_CHECKLIST, KNOWN_LIMITATIONS, HANDOFF_MANIFEST. 각 문서는 현재 소스와 일치해야 한다. 실제 명령을 실행해 본 환경과 실행하지 못한 환경을 구분한다. 피클이 빌드 실패를 보고하면 재현 가능한 오류를 Claude가 수정하고 새 commit·manifest를 발행한다. 임시 수정 파일을 운영 배포에 몰래 포함하지 않는다.

## 18. 기술 확인 자료 및 한계

다음 공식 문서의 과금/제한 원칙을 참고했다(2026-11-27 검색 기준). 실제 계정의 플랜, 무료 제공량, 결제 차단 설정, 지원되는 기능은 배포 전에 다시 검사해야 한다.

- Cloudflare Workers pricing: https://developers.cloudflare.com/workers/platform/pricing/
- Cloudflare Durable Objects pricing: https://developers.cloudflare.com/durable-objects/platform/pricing/
- Cloudflare Queues limits: https://developers.cloudflare.com/queues/platform/limits/
- Cloudflare spending limits: https://developers.cloudflare.com/workers/platform/spend-management/
- GitHub Actions billing: https://docs.github.com/en/billing/concepts/product-billing/github-actions
- GitHub budgets: https://docs.github.com/en/billing/how-tos/set-up-budgets
- GitHub budgets and alerts (한도 적용 및 예외): https://docs.github.com/en/billing/concepts/budgets-and-alerts
- MCP 공식 사양: https://modelcontextprotocol.io/specification/
- MCP TypeScript SDK authorization: https://ts.sdk.modelcontextprotocol.io/v2/serving/authorization

공급업체가 제공하지 않는 기능이나 비용 차단 조건을 구현 가능하다고 가정하지 않는다. 실제 Cloudflare/GitHub/Claude/피클 계정 권한, PC Bridge 실기기 격리, Android/Windows 릴리스 서명, 실제 외부 AI 접속 가능 여부는 아직 확인되지 않았다. 본 지시서의 기본 수치/정책/경로/스키마는 구현 시작점이며 실측 및 테스트 결과에 따라 변경할 수 있으나 사용자 확정 범위를 임의 축소하지 않는다.

## 19. 최종 명령

지금부터 실제 개발을 수행하라. 단순 화면 시안으로 끝내지 마라. 이미 작성한 정상 코드를 유지하고 실패한 기능을 수정하며, 실제 실행 증거를 보존하라. 사용자에게 질문이 꼭 필요한 경우는 계정 인증/권한 승인/서명키/비용/복구 불가능한 변경 등 실제 실행에 필요한 사항으로 제한하라. 해당 권한이 없으면 가능한 독립 작업부터 완료하고 차단 사항을 기록하라. 개발이 끝났다고 주장하기 전 실제 테스트와 인계 패키지를 확인하라. 최종 빌드·배포는 피클 AI에게 전달하고 피클 검증 결과를 바탕으로 수정 루프를 완료하라. 실제 외부 AI 두 개 이상의 공동 개발 실증 전에는 전체 제품을 완성으로 처리하지 마라.
