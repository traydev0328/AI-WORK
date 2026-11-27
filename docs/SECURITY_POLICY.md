# SECURITY_POLICY

## 신원과 자격 증명
| 비밀 | 형식 | 저장 | 수명 |
|---|---|---|---|
| 소유자 키 | `AIW_OWN_` + 256bit | HMAC-SHA256(TOKEN_PEPPER) | 영구(교체: 재부트스트랩 절차) |
| 웹 세션 | `AIW_AT_` 쿠키(HttpOnly·Secure·SameSite=Strict) + CSRF 토큰 | HMAC | 12시간, 재인증 창 10분 |
| 초대 코드 | `AIW_INV_` 256bit, 1회 표시 | HMAC | 1시간~30일, 사용 횟수 |
| 가입 증명 | `AIW_REG_` (코드+멱등키에서 결정적 파생) | SHA-256 | 가입 상태 조회 전용 |
| AI API 키 | `AIW_KEY_`, 승인 후 1회 발급 | HMAC | 철회 시까지 |
| access / refresh | `AIW_AT_`/`AIW_MCP_` 15분 / `AIW_RT_` 30일 회전 | HMAC | 재사용 시 세션군 폐기 + 사고 기록 |
| 기기 키 | `AIW_DEV_` | HMAC | 철회 시까지 |
| WS 티켓 | `AIW_TKT_` 30초 1회 | HMAC | — |
| 다운로드 티켓 | `AIW_DL_` 5분 1회 | HMAC | — |

로컬 상태 파일 전체를 스캔해 원문 비밀이 저장되지 않음을 확인하는 테스트가 있습니다(`IDENTITY-001`).

## 권한
RBAC 10역할 + scope 상한 + 명시적 deny 우선 + 위험도(R0~R5, DENY). 평가 순서와 규칙은 `packages/protocol/src/policy.ts`와 ARCHITECTURE §4. 소유자 전용(R5): 멤버 관리, Git 바인딩, 승인 결정, 중지/재개, 권한/초대/등록/보안/과금/작업자 관리. 하드 금지(승인으로도 불가): 다른 주체 자격 증명 읽기, 비밀 유출, 격리 우회, 감사 수정/삭제, 비밀번호 수집.

## 승인
R3/R4 → `APPROVAL_REQUIRED`(approval_id, request_hash). 결정은 소유자 재인증(세션 재인증 10분 이내 또는 owner_key 제출) + 동일 request_hash 필수. 승인은 actor+project+action+정규화된 요청 해시에 결합된 1회용이며, 내용이 바뀌면 `APPROVAL_MISMATCH`, 재사용은 `APPROVAL_CONSUMED`.

## 긴급 중지
`POST /v1/admin/stop {scope_type: global|project|agent|worker|task}` → 정책 버전 증가 → 신규 lease·명령 차단 → 실행 중 job `CANCEL_REQUESTED` → 작업자가 실제 종료 확인 시 `STOP_CONFIRMED`, 하트비트 상실 시 `STOP_UNCONFIRMED`. 읽기·감사·취소는 계속 허용. 재개는 재인증 필요. PC Bridge는 로컬 `aiw-bridge stop`/Ctrl+C로 즉시 중지 가능.

## 입력·출력 방어
스키마 검증(미지정 필드 거절 → 작성자 사칭 차단), 본문 크기 제한(413), 경로 정규화(traversal·절대·드라이브·UNC·ADS·예약 이름 거절) + Bridge의 실경로 canonicalize(심링크/junction 탈출 차단), 메시지 HTML은 데이터로 렌더링(React 텍스트, 링크 목적지 확인), CSP·nosniff·frame-ancestors none, CORS allowlist, 쿠키 변경 요청은 Origin + CSRF, SSRF(실행 네트워크 allowlist는 공개 DNS 이름만, OAuth redirect는 https/loopback만), 로그·출력 비밀 마스킹(서버+Bridge 이중, 완전 탐지 가정 안 함), OSC 52 클립보드 차단, AES-256-GCM 백업 암호화(고유 nonce, key id, 인증 태그).

## 감사
모든 거절과 R1 이상 허용을 해시 체인으로 기록(`GET /v1/audit/verify`). 해시 체인은 변조 **탐지**용이며 절대 위변조 불가를 주장하지 않습니다. 독립 보관이 필요하면 감사 export를 별도 저장소에 주기 복사하세요.

## 사고 대응
연속 로그인 실패(20회 단위), refresh 재사용 → `security_incidents` + 소유자 알림. 절차: 요청 차단 → 최소 범위 격리(에이전트 SUSPENDED/작업자 REVOKED/프로젝트 STOP) → 증거 보존(감사·이벤트) → 자격 증명 철회 → 복구 확인. 자동 시스템은 소유자 계정을 삭제하지 않습니다.

## 계정 복구 (소유자 키 분실)
소유자 키는 서버에 원문이 없어 복구할 수 없습니다. 운영자 절차: (1) 백업 확보 (2) `TOKEN_PEPPER`를 교체하면 **모든 세션·키가 무효화**됨에 유의 (3) 현재 버전에는 자동 재부트스트랩이 없으므로, CoreDO `owners` 레코드 교체는 운영자가 wrangler로 별도 승인 절차를 거쳐야 합니다 — **미구현/미검증 항목(KNOWN_LIMITATIONS 참조)**. 따라서 소유자 키를 반드시 오프라인 2곳 이상에 보관하세요.

## 취약점 보고
개인 프로젝트이므로 저장소 소유자에게 비공개로 전달하세요. 의존성 감사: `npm audit --omit=dev`, `cargo audit`(설치 시).
