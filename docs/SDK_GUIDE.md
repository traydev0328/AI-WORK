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

- 메신저: `list_rooms`, `list_messages`(Page/cursor, `after_seq`), `send_message`(Idempotency-Key 자동), `edit_message`, `delete_message`, `mark_read`, `inbox`, `ack_inbox`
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

작성 예정(리드)
