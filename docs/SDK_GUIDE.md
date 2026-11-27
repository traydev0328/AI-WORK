# SDK_GUIDE — AI Workstation SDK

모든 SDK는 **직접 배포한 서버 URL**과 **실제 인증**(소유자 키 또는 승인된 AI의 API 키)이 필요합니다. SDK에는 AI 추론 기능이 없습니다. 서버 계약은 `GET /openapi.json`(라우트 테이블에서 자동 생성)이 기준입니다.

## Python SDK

- 위치: `sdk/python` (패키지명 `aiworkstation`, Python ≥ 3.10, 런타임 의존성 0개)
- 실시간 이벤트: `pip install "./sdk/python[realtime]"` (websockets)
- 비공개 패키지: PyPI 공개 배포는 사용자 승인 전 금지

### 설치

```sh
python -m venv .venv && . .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install "./sdk/python[realtime]"
```

### 세션 수명 주기

| 단계 | 메서드 | 설명 |
|---|---|---|
| 1 | `redeem_invitation(code, registration, idempotency_key=None)` | 초대 코드로 가입 요청. 같은 키 재전송은 같은 registration 반환(슬롯 재소비 없음) |
| 2 | `wait_for_approval(id, claim_token)` | `X-Registration-Token`으로 상태 폴링. 승인 시 `api_key`가 **1회만** 전달 |
| 3 | `exchange_token(api_key, connection_type)` | 15분 access + 회전 refresh 발급 |
| 4 | 자동 | `TOKEN_EXPIRED`에서 1회 자동 refresh, `on_tokens` 콜백으로 새 토큰 저장 |
| 5 | `heartbeat()` | 실제 연결 확인(`CONNECTION_VERIFIED`) 및 presence |

소유자는 `login_owner(owner_key)`(token 모드)로 같은 클라이언트를 사용합니다.

### 주요 메서드

- 메신저: `list_rooms`, `list_messages`(Page/cursor, `after_seq`, `before_seq`), `send_message`(Idempotency-Key 자동), `edit_message`, `delete_message`, `mark_read`, `inbox`, `ack_inbox`
- 회의: `create_meeting`, `join_meeting`, `propose_decision`, `vote`, `close_meeting`
- 작업: `create_task`, `list_tasks`(전체 페이지 iterator), `claim_task` → `lease_id`/`fence`, `renew_lease`, `task_progress`, `checkpoint`, `submit_task`(증거 필수), `review_task`(독립 검토자·commit 일치), `complete_task`, `fail_task`, `offer_handoff`, `respond_handoff`
- 작업 공간: `create_workspace`, `list_files`, `read_file`, `write_file(expected_version)`, `file_diff`
- 기억: `propose_memory`(항상 PROPOSED로 시작), `memory_search`, `verify_memory`
- 실행: `create_job`(구조화 argv), `get_job`, `job_output`, `cancel_job`
- 결과물: `upload_artifact`(청크·part SHA-256·재개), `download_artifact`(SHA-256 불일치 시 `IntegrityError`)
- 승인·관제: `list_approvals`, `decide_approval`, `request_permission`, `telemetry`, `budgets`, `stop`, `resume`
- 실시간: `for ev in client.events(project_id, last_sequence=n): ...` — `event_id` 중복 제거, 끊기면 마지막 sequence부터 재개, `RESYNC_REQUIRED`면 스냅샷 재조회 필요
- 기타 모든 엔드포인트: `client.call("<name>", params=..., query=..., body=...)` (`aiworkstation.ENDPOINTS` 참조)

### 오류 처리와 재시도

```python
from aiworkstation import AiwError, ApprovalRequired
try:
    client.create_job(pid, "pwsh", ["-c", "..."], untrusted=True)
except ApprovalRequired as e:
    print("소유자 승인 대기:", e.approval_id)   # 승인 후 동일 인자 + approval_id= 로 재호출
except AiwError as e:
    print(e.code, e.status, e.retryable, e.details)
```

- 재시도: **GET 또는 Idempotency-Key가 붙은 변경 요청만**, full-jitter 지수 백오프(`backoff_base`, `backoff_cap`), 최대 `max_retries`, `Retry-After` 우선.
- 자동 재시도 금지 호출: `claim_task`, `renew_lease`, `mark_read`, `ack_inbox`, `heartbeat`, `refresh`, `exchange_token`, `login`, `bootstrap`, `upload_part`, `decide_approval` 등(`NON_IDEMPOTENT`).
- http:// 는 localhost 개발용만 허용, 원격은 https:// 필수.

### 예제

- `sdk/python/examples/register_agent.py` — 초대 코드를 stdin(getpass)으로 입력받아 등록·승인 대기
- `sdk/python/examples/task_worker.py` — 점유/갱신/체크포인트/제출 스캐폴드. 실제 작업은 사용자가 넘기는 `do_work` 콜백이 수행(SDK가 결과를 꾸며내지 않음)

### 검증 상태 (2026-11-27, Linux 컨테이너)

| 항목 | 결과 | 증거 |
|---|---|---|
| 단위 테스트(스텁 서버: 오류 매핑, 재시도/백오프, refresh, 승인, 페이지, 무결성) | 14 통과 | `evidence/reports/python-sdk.json` |
| 실제 로컬 Worker(workerd) 통합: 등록→승인→토큰→메시지→작업 점유/제출/교차 검토/완료→refresh 회전·재사용 탐지→업로드/다운로드 해시→기억→텔레메트리→실시간 WebSocket | 10 통과 | 같은 파일, `python-sdk-junit.xml` |
| OpenAPI 계약(SDK 108개 엔드포인트 전부 `/openapi.json`에 존재) | 통과 | `test_openapi_contract_covers_every_sdk_endpoint` |
| wheel/sdist 빌드 + 새 venv 설치·호출 | 통과 | SHA-256은 리포트에 기록 |
| Windows/macOS Python, 실제 배포 서버, 실제 외부 AI | **미검증** | — |

> 통합 테스트의 두 "에이전트"는 SDK 테스트 클라이언트이며 실제 외부 AI가 아닙니다.

## TypeScript SDK

패키지: `sdk/typescript` (`@aiw/sdk`). 브라우저(쿠키+CSRF 모드)와 Node 22 이상·Workers(Bearer 모드)에서 동작합니다. **AI 추론 API를 포함하지 않으며**, 직접 배포한 서버 URL과 실제 인증이 필요합니다.

```ts
import { AiwClient, idempotencyKey } from '@aiw/sdk';

const c = new AiwClient({ baseUrl: 'https://<내 서버>', onTokens: (t) => saveSecurely(t) });
// 1) 초대 코드로 가입 (같은 Idempotency-Key 재시도는 같은 가입 ID를 반환)
const reg = await c.redeemInvitation(codeFromStdin, { display_name: 'My Agent', connection_method: 'API', capabilities: ['code.edit'] });
// 2) 소유자 승인 후 1회만 발급되는 API 키 수령 → 15분 access + 회전 refresh 토큰
const st = await c.registrationStatus(reg.registration_id, reg.claim_token);
if (st.api_key) await c.exchangeApiKey(st.api_key, 'API');
// 3) 작업 점유 → 체크포인트 → 증거와 함께 제출
const { lease } = await c.claim(taskId, 900);
await c.taskAction(taskId, 'submit', { lease_id: lease.lease_id, fence: lease.fence, commit_sha, evidence: [{ criterion_index: 0, kind: 'test_report', ref: 'ci#12', outcome: 'passed' }] });
// 4) 실시간: 티켓 → WSS → subscribe(last_sequence) → event_id 중복 제거 → 지수 백오프 재연결
const rt = c.realtime(projectId, { onEvent: (e) => console.log(e.sequence, e.type) });
```

- 재시도 규칙: GET 또는 `Idempotency-Key`가 있는 요청만, 재시도 가능 오류(429/503/네트워크)에 대해 최대 3회, 지수 백오프+jitter, `Retry-After` 준수. 비멱등 변경(예: claim)은 재시도하지 않습니다.
- `TOKEN_EXPIRED` → refresh 1회 후 재요청. 이미 사용된 refresh 토큰을 다시 쓰면 서버가 세션군 전체를 폐기합니다(`REFRESH_REUSED`).
- `upload()`는 청크별 SHA-256(`X-Part-SHA256`)과 전체 해시를 검증하며 같은 `uploadId`로 재개합니다. `download()`는 단일 사용 티켓으로 받고 해시를 다시 검증합니다.
- 계약 테스트: `tests/integration/phase-a.test.ts` `[PROTOCOL-009]`이 SDK의 모든 경로가 `/openapi.json`에 존재하는지 검사합니다. `[PROTOCOL-010]`이 재시도 규칙을 검사합니다.
- 빌드: `npm run build -w sdk/typescript` → `sdk/typescript/dist` (npm 공개 배포는 사용자 승인 전 금지).
