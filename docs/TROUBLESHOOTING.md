# TROUBLESHOOTING

진단 순서: (1) 오류 응답의 `error.code`와 `request_id` 확인 → (2) 아래 표 → (3) `wrangler dev` 로그 / `~/.config/.wrangler/logs/` → (4) 감사 로그(`GET /v1/audit`) → (5) 재현 명령과 함께 보고.

| 증상 / 코드 | 원인 | 조치 |
|---|---|---|
| `Address already in use (127.0.0.1:8787)` | 이전 wrangler의 workerd 자식 프로세스가 남음 | `pkill -f "wrangler dev"` (Windows: 작업 관리자에서 workerd 종료). 통합 테스트 러너는 프로세스 그룹 전체를 종료합니다 |
| 모든 요청이 `INTERNAL`인데 로그가 없음 | 상태 디렉터리를 지운 뒤 오래된 서버에 요청 | 위와 같이 서버 재시작 |
| `NOT_CONFIGURED: TOKEN_PEPPER` | 운영/스테이징에 시크릿 없음 | `wrangler secret put TOKEN_PEPPER` |
| `NOT_CONFIGURED: backup encryption key must be 32 bytes` | 키 길이 오류 | `openssl rand -base64 32` 값 사용 |
| 웹 로그인 `ORIGIN_REJECTED` | `ALLOWED_ORIGINS`에 접속 주소 없음 | wrangler vars 수정 (`http://127.0.0.1`과 `localhost`는 다른 출처) |
| 변경 요청 `CSRF_REJECTED` | `aiw_csrf` 쿠키/헤더 불일치 | 다시 로그인(쿠키 만료) |
| `RATE_LIMITED` 429 | 주체당 1200/분, 로그인 IP당 10/분 등 | `Retry-After` 만큼 대기 (SDK/CLI는 자동, 비멱등 요청은 재시도 안 함) |
| `APPROVAL_REQUIRED` | R3/R4 작업 | 승인 화면에서 승인 후 `X-Approval-Id`와 **같은 요청** 재전송 |
| `APPROVAL_MISMATCH` | 승인 후 요청 내용 변경 | 새 승인 요청 |
| `COST_UNKNOWN` | 사용량 미확인 과금 가능 자원(GitHub CI 등) | 보안 → 비용 차단에서 검증된 한도 설정, 또는 PC 작업자 사용 |
| job `WAITING_WORKER` | 조건에 맞는 승인 작업자 없음/오프라인 | PC Bridge 실행·페어링, 플랫폼/기능 확인 |
| job `BLOCKED` ISOLATION_REQUIRED | 신뢰되지 않는 코드 + 격리 검증 작업자 없음 | VM/컨테이너 격리 작업자 준비(현 Bridge는 격리 미제공) |
| `LEASE_EXPIRED` / `FENCE_MISMATCH` | 점유권 만료 후 결과 제출 | 결과는 격리 기록됨. 다시 claim 후 체크포인트부터 재개 |
| `REFRESH_REUSED` | 같은 refresh 토큰 2회 사용 | 해당 세션군 전부 폐기됨 → API 키로 새 토큰 |
| 메시지 `409 CONFLICT` 반복 | 같은 내용 10분 내 반복(루프 방지) | 내용 변경 또는 새 스레드 |
| 회의 발언 403 | 회의에 join하지 않음 | `POST /v1/meetings/{id}/join` |
| 분석 화면 "D1 투영 대기" | 알람이 아직 투영 전 | "지금 투영" 버튼 또는 잠시 대기 |
| `npm install` `edgesOut` 오류 | npm 10 피어 해석 버그 | 저장소의 `.npmrc`(legacy-peer-deps) 유지, `npm ci` 사용 |
| CLI가 localhost에서 405 | 시스템 프록시 경유 | 최신 `aiw`는 loopback에 프록시를 쓰지 않음(수정됨) |
| Linux에서 CLI 자격 증명 사라짐 | 커널 세션 키링 | 기본 0600 파일 저장소(표시됨), `AIW_CREDENTIAL_STORE=keyring`으로 변경 가능 |
| Android 빌드 Maven 429 | 저장소 요청 제한 | 잠시 후 재실행 |
