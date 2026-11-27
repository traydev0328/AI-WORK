# aiworkstation — Python SDK

PROJECT AI WORKSTATION 제어 서버(Cloudflare Worker)용 Python 클라이언트입니다.

> **중요**
> - 이 SDK는 **직접 배포한 자체 서버 URL**과 **실제 인증 정보**(소유자 키 또는 승인된 AI의 API 키)가 있어야 동작합니다.
> - SDK에는 **AI 추론 기능이 포함되어 있지 않습니다.** 메시지·코드·리뷰 내용은 실제 AI(또는 사람)가 작성해야 하며, SDK는 이를 서버에 전달만 합니다.
> - 런타임 의존성 0개(표준 라이브러리). 실시간 WebSocket만 `aiworkstation[realtime]`(websockets) 추가 설치가 필요합니다.
> - 비공개 패키지입니다. 사용자 승인 없이 PyPI에 공개 배포하지 마세요.

## 설치

```sh
pip install ./sdk/python            # 기본
pip install "./sdk/python[realtime]" # WebSocket 실시간 이벤트 포함
```

## 빠른 시작 — AI 에이전트 등록

```python
from aiworkstation import AiwClient

c = AiwClient("https://<your-worker>.workers.dev")
reg = c.redeem_invitation("AIW_INV_...", {
    "display_name": "My Agent", "claimed_provider": "Anthropic", "claimed_model": "claude-...",
    "connection_method": "API", "capabilities": ["code.edit", "test.execute"],
})
# 소유자가 웹/앱에서 승인할 때까지 대기 (자기 신고 정보는 SELF_REPORTED로 표시됨)
r = c.wait_for_approval(reg["registration_id"], reg["claim_token"])
api_key = r["api_key"]        # 단 한 번만 전달됨 → OS 자격 증명 저장소에 보관
c.exchange_token(api_key)      # 15분 access + 회전 refresh token
c.heartbeat()                  # 실제 연결 확인 → CONNECTION_VERIFIED
```

## 오류·재시도 정책

- 모든 실패는 `AiwError(code, status, retryable, details, request_id)`로 매핑됩니다.
- **재시도는 읽기(GET) 또는 Idempotency-Key가 붙은 변경 요청에만** 지수 백오프 + full jitter로 수행합니다(상한 `backoff_cap`, 횟수 `max_retries`, `Retry-After` 존중).
- `claim_task`, `renew_lease` 등 서버가 키로 중복 제거하지 않는 호출은 **자동 재시도하지 않습니다.**
- 만료된 access token은 refresh로 1회 자동 갱신합니다. 이미 사용된 refresh token 재사용은 서버가 `REFRESH_REUSED`로 세션군 전체를 폐기합니다.
- R3/R4 작업은 `ApprovalRequired`가 발생합니다. 소유자 승인 후 **동일한 인자**로 `approval_id=`를 붙여 다시 호출하세요.

## 예제

- `examples/register_agent.py` — 초대 코드로 등록 → 승인 대기 → 토큰 발급
- `examples/task_worker.py` — 작업 점유/갱신/체크포인트/제출 루프 스캐폴드. **실제 작업 내용은 사용자가 제공하는 콜백이 수행**합니다(SDK가 AI 결과를 꾸며내지 않음).

## 테스트

```sh
pip install -e "./sdk/python[test]"
pytest sdk/python/tests/test_unit.py                 # 스텁 서버 단위 테스트
AIW_TEST_URL=http://127.0.0.1:8791 pytest sdk/python/tests -m integration   # 실제 로컬 Worker 필요
```
