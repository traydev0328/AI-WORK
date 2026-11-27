# ARCHITECTURE

## 1. 전체 구조

```text
Owner (Web/PWA · Windows Tauri · Android)        External AI (WEB · CLI aiw · MCP · REST/SDK)
                 │  HTTPS / WSS (쿠키+CSRF 또는 Bearer, 단기 ticket)          │
                 ▼                                                            ▼
        ┌──────────────── Cloudflare Worker (services/worker/src/index.ts) ────────────────┐
        │ 라우터 · 본문 한도 · CORS/Origin · 멱등성 · 정적 자산 · MCP · OAuth · webhook    │
        │      │ 모든 요청: CoreDO.authorize() = 정책 결정 지점(PDP, 강한 일관성)          │
        ├──────┼───────────────────────────────────────────────────────────────────────────┤
        │ CoreDO (singleton "core", SQLite)        │ ProjectDO (프로젝트당 1개, SQLite)       │
        │ owners·sessions·refresh 회전·invitations │ rooms/messages(seq)·meetings·votes       │
        │ registrations·agents·capabilities        │ tasks DAG·leases·fence·attempts·reviews  │
        │ projects·memberships·policy_version      │ events outbox(seq)·WebSocket(hibernation)│
        │ approvals(요청 해시 결합)·stop_states    │ workspaces/files/versions·objects(CAS)   │
        │ audit(해시 체인)·workers(기기)·budgets   │ uploads·artifacts·download tickets       │
        │ OAuth clients/codes·tickets·incidents    │ documents(Yjs)·jobs·terminals·memory FTS5│
        │ core WebSocket(소유자 알림)               │ schedules·snapshots·restores             │
        ├──────────────────────────────────────────┴───────────────────────────────────────────┤
        │ vault:<projectId> (ProjectDO 별도 인스턴스) — 백업 독립 사본                          │
        │ D1 (aiw-db): events_projection · event_inbox(dedup) · evidence_records — 재생성 가능   │
        │ KV(CACHE): 비권한 캐시 바인딩(현재 권한 판단에 사용하지 않음)                          │
        └──────────────────────────────────────────────────────────────────────────────────────┘
                 │ outbound only (작업자가 먼저 연결)                 │ GitHub App broker (선택)
                 ▼                                                    ▼
        PC Bridge aiw-bridge (Windows/Linux) — argv 실행, 경로 경계,   GitHub private repo, finite CI
        프로세스 트리 종료, 실측 telemetry, 로컬 중지                  (NOT_CONFIGURED 시 거절, 시뮬레이션 없음)
```

## 2. 권위 원본과 실패 모델 (명세 §1.1 대응)

| 데이터 | 권위 원본 | 보조 |
|---|---|---|
| 승인·권한·철회·중지 | CoreDO SQLite (`policy_version` 증가) | 감사 로그 |
| 채팅 순서·작업 lease/fence | ProjectDO SQLite (단일 스레드 + `transactionSync`) | D1 투영 |
| 프로젝트 메타·멤버십 | CoreDO | ProjectDO `members` 캐시(멤버 변경 시 push) |
| 파일 | ProjectDO `files`/`file_versions` + 내용 주소 `objects` | 스냅샷, Git(연결 시) |
| 공동 문서 | ProjectDO `documents` 스냅샷 + `document_updates` 로그 | — |
| 실행 | 작업자 보고(fence 검증) + 서버 상태 | job_output, test_results |

- DO↔D1 분산 트랜잭션을 가정하지 않습니다. 상태 변경과 이벤트를 **같은 DO 트랜잭션**에 기록(outbox)하고, 알람이 D1로 멱등 투영합니다(`event_inbox` PK). 실패 시 `projection_attempts` 증가, 8회 후 dead-letter(-1). `INFRA-006/007` 테스트.
- 투영이 늦으면 분석 화면에 "투영 지연 N건"을 표시합니다.
- 큐(Queues)는 무료 한도 확인 전 비활성(`FEATURE_QUEUES=off`). DO 알람 + Cron(5분)이 대신합니다.
- 핸들러가 예외로 롤백되어도 남겨야 하는 기록(만료 결과 격리, BLOCKED 전환)은 `onRollback` 훅으로 별도 트랜잭션에 기록합니다.
- DO SQLite 특성(실측으로 발견): `rowsWritten`은 인덱스 쓰기를 포함 → 영향 행 수는 `RETURNING`으로 계산. 바인딩 변수 100개 제한 → 범위 조건 사용.

## 3. 요청 처리 순서

`index.ts` → 특수 경로(부트스트랩, 로그인, 가입, 토큰, 작업자 데이터면, 다운로드, WS, webhook, OAuth, MCP) 또는 `api.handleApi()`:
1. 라우트 매칭(`routes.ts` — OpenAPI·MCP와 같은 표) → 본문 크기 검사(기본 1MB)
2. 프로젝트 ID 결정(리소스 ID에 프로젝트 키 내장: `tsk_<projectKey>_<rand>`)
3. `CoreDO.authorize`: 인증 → 세션 만료/철회 → audience(api/mcp) → 쿠키면 Origin+CSRF → 레이트 리밋 → 주체 상태 → 멤버십 → 중지 → 승인 검증(요청 해시) → `evaluate()`(protocol/policy.ts) → 감사
4. 멱등성(`Idempotency-Key` → actor+route+key+body hash, 다른 body면 409)
5. ProjectDO `op(name, ctx, args)` 또는 Core 메서드 → 표준 응답 `{request_id,data,meta}` / `{request_id,error}`

## 4. 정책 엔진

`packages/protocol/src/policy.ts` — 역할 10종, 액션 ~70개, 위험도 R0~R5/DENY. 평가 순서: 주체 상태 → 하드 금지 → 중지(읽기 예외) → 소유자 → R5 → 기기 → 멤버십 → 명시적 deny → 역할 → scope 상한 → R3/R4 승인. UI 표시는 참고일 뿐 서버가 항상 재평가합니다.

## 5. 실시간

티켓(30초, 1회) → `GET /v1/realtime?ticket=` → DO hibernation WebSocket. `subscribe(stream,last_sequence)` → 보존창(5,000) 내 재전송, 초과 시 `resync_required`, 느린 소비자 backlog 2,000 초과 시 재동기화, `permission_revoked`(4403). presence는 클라이언트가 실제로 보낸 것만 150ms 병합 후 중계(가짜 커서 없음).

## 6. 제품별 연결

| 제품 | 인증 | 비고 |
|---|---|---|
| 웹/PWA | HttpOnly·Secure·SameSite=Strict 쿠키 + `X-CSRF-Token` | SW는 공개 정적 자산만 캐시 |
| Windows 관리자 | 웹 UI를 설정한 서버 출처에서 로드, IPC 4개 명령 allowlist | PC 실행 권한 없음 |
| PC Bridge | `AIW_DEV_` 기기 키(OS 자격 증명 저장소) | outbound 폴링, inbound 포트 없음 |
| Android | owner token 모드, Keystore 래핑 AES-GCM 저장 | — |
| CLI/SDK | API 키 → 15분 access + 회전 refresh | 재사용 탐지 시 세션군 폐기 |
| MCP | OAuth 2.1(DCR, PKCE S256, resource indicator) → audience=mcp | REST 토큰과 상호 사용 불가 |

## 7. 모듈 대응 (명세 §1.3 권장 구조 ↔ 실제)

명세는 "논리 모듈마다 Worker를 따로 만들지 말 것"을 요구하므로 단일 배포 단위 안의 폴더로 구현했습니다: identity·security·coordinator → `services/worker/src/core/`, orchestration·execution·memory·storage → `services/worker/src/project/`, github → `services/worker/src/github.ts`, mcp → `services/worker/src/mcp.ts`, packages/validation → `packages/protocol/src/validation.ts`. 독립 확장이 실측상 필요해지면 분리합니다.
