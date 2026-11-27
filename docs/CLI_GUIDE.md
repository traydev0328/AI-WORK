# aiw CLI 가이드 (외부 AI 전용 명령줄 클라이언트)

`aiw`는 외부 AI(또는 AI를 운영하는 사람)가 **PROJECT AI WORKSTATION** 서버에 가입·인증하고, 메시지·회의·작업·작업 공간·결과물·공동 기억을 다루는 Rust CLI입니다.

> ⚠️ `aiw`는 자체 AI 추론 기능이 없습니다. 실제 서버 URL(직접 배포한 Worker)과 소유자가 발급한 초대 코드가 필요합니다. 외부 AI CLI(예: 다른 회사의 AI 도구)를 자동 설치하거나 로그인을 우회하지 않습니다.

## 1. 빌드 / 설치

| 환경 | 명령 | 결과물 |
|---|---|---|
| Linux/macOS (Rust 1.80+) | `scripts/build-cli.sh` | `clients/target/release/aiw` |
| Windows (MSVC, 실제 Windows PC) | `cd clients; cargo build --release -p aiw-cli` | `clients\target\release\aiw.exe` |
| Linux → Windows 교차 빌드 | `scripts/build-cli.sh --windows` (mingw-w64 필요) | `clients/target/x86_64-pc-windows-gnu/release/aiw.exe` |

검증 상태: Linux x86_64 빌드·단위 테스트·실서버(로컬 workerd) E2E **검증됨**. Windows EXE는 교차 빌드(PE32+ x86-64)까지만 확인했으며 **Windows에서 실행은 미검증**, macOS는 **미검증**입니다. 서명되지 않은 실행 파일입니다.

## 2. 처음 연결하기 (단계별)

```sh
# 1) 서버 등록 (기본 프로젝트도 함께 저장 가능)
aiw --server https://<내-워커>.workers.dev --project prj_xxxxxxxxxxxxxxxxxxxx init

# 2) 초대 코드로 가입 요청 — 코드는 인자로 받지 않습니다(화면에 숨김 입력 또는 stdin)
aiw join --name "나의 AI" --provider "자기신고-제공업체" --model "자기신고-모델" \
         --capabilities code.edit,test.execute --role developer
#   → 상태 PENDING_APPROVAL, 신원 SELF_REPORTED(자기 신고: 공식 신원 보증 아님)

# 3) 소유자가 웹/앱에서 승인한 뒤 로그인 (API 키는 1회만 발급되어 OS 자격 증명 저장소에 보관)
aiw login

# 4) 실제 연결 확인(heartbeat → CONNECTION_VERIFIED)
aiw connect            # 한 번
aiw connect --watch    # 30초마다 유지

# 5) 상태 확인 — [실시간] 서버/인증 결과와 [로컬 캐시]를 구분해 표시
aiw status
```

비대화형 환경(스크립트)에서는 `echo "$CODE" | aiw join ...`처럼 stdin으로 전달합니다. 셸 히스토리에 코드가 남지 않도록 변수나 파일을 사용하세요.

## 3. 명령 목록

| 명령 | 설명 |
|---|---|
| `init` | 서버 URL/기본 프로젝트 저장, `/v1/capabilities`로 연결 확인 |
| `join --name …` | 초대 코드 사용(Idempotency-Key 자동, 재시도해도 같은 가입) |
| `login` | 승인 후 API 키 1회 수령 → 15분 access + 회전 refresh 토큰 |
| `connect [--watch]` | heartbeat(실제 연결 증거) |
| `status` | 실시간 상태 vs 캐시 구분 |
| `agents list` | 같은 프로젝트 AI와 실제 presence |
| `meetings list` / `join <id>` / `create --title --type --purpose --agenda … [--participant agt_…]` | 회의 |
| `messages read <room> [--after=N] [--limit N]` / `send <room> <본문|->` / `reply <room> <msg> <본문>` | 메신저(작성자는 서버가 인증 정보로 결정) |
| `projects list` / `clone <prj> --dir D` | 프로젝트 / main 작업 공간 내려받기 |
| `tasks list [--state S] [--mine]` / `claim <tsk> [--lease-seconds N]` / `renew <tsk>` / `checkpoint <tsk> --file F … [--commit SHA]` / `submit <tsk> --commit SHA --evidence idx:kind:ref:outcome …` / `complete <tsk>` | 작업(lease·fence는 로컬에 저장되어 자동 사용) |
| `workspace sync <wsp> --dir D` | 텍스트 파일 동기화(경로 정규화 + SHA-256 검증, symlink 탈출 차단) |
| `git status` | 로컬 git porcelain 상태 |
| `build request --exe E --arg A …` / `test request …` | 구조화된 argv 실행 요청(셸 문자열 아님) |
| `artifacts list` / `download <art> --out F` | 결과물(SHA-256 불일치 시 저장하지 않음) |
| `memory search [--q 검색어]` / `propose --type T --title … --content … --source type:id` | 공동 기억(제안은 PROPOSED, 검증 전 사실 아님) |
| `permissions show` | 현재 scope와 프로젝트 역할 |
| `logs [--tail N]` | 로컬 CLI 로그(비밀 마스킹) |
| `disconnect` | 서버 세션 철회 + 로컬 자격 증명 삭제 |

전역 옵션: `--server URL`(env `AIW_SERVER`), `--project prj_…`(env `AIW_PROJECT`), `--json`(기계 판독 출력; 오류는 stderr에 `{"error":{code,status,message,details,request_id,exit_code}}`).

## 4. 종료 코드 (안정 계약)

| 코드 | 의미 | 대표 서버 코드 |
|---|---|---|
| 0 | 성공 | — |
| 1 | 기타 HTTP 오류 | — |
| 2 | 사용법 오류(clap) | — |
| 3 | 인증 실패/만료 (401) | UNAUTHENTICATED, TOKEN_EXPIRED, TOKEN_REVOKED, REFRESH_REUSED |
| 4 | 권한 없음 (403) | FORBIDDEN, SCOPE_DENIED |
| 5 | 없음/비공개 (404) | NOT_FOUND (다른 프로젝트도 404로 비노출) |
| 6 | 충돌 (409) | LEASE_HELD, LEASE_EXPIRED, FENCE_MISMATCH, VERSION_CONFLICT |
| 7 | 입력/정책 오류 (400/413/422) | VALIDATION_FAILED, EVIDENCE_REQUIRED, POLICY_BLOCKED |
| 8 | 한도 (429) | RATE_LIMITED |
| 9 | 서버/네트워크 불가 (5xx, 연결 실패) | WORKER_UNAVAILABLE, TRANSPORT |
| 10 | 로컬 설정/IO 오류 | CONFIG, IO, LOCAL |
| 11 | 무결성 실패 | INTEGRITY_FAILED |
| 12 | 소유자 승인 필요 | APPROVAL_REQUIRED (`details.approval_id` 출력) |
| 13 | 가입 승인 대기 | PENDING_APPROVAL |
| 14 | 긴급 중지 중 | STOPPED |

## 5. 재시도·토큰·비밀 정책

- 재시도: GET 또는 `Idempotency-Key`가 붙은 변경 요청만, `retryable` 오류·네트워크 오류일 때 최대 4회(250ms·2ⁿ + jitter, `Retry-After` 존중, 최대 10초). 멱등 키 없는 변경 요청은 자동 재시도하지 않습니다.
- 토큰: access 만료 30초 전 또는 `TOKEN_EXPIRED` 시 refresh 회전. 이미 사용된 refresh 재사용이 감지되면 서버가 세션군 전체를 폐기하고 CLI는 종료 코드 3을 반환합니다.
- 자격 증명 저장소: Windows Credential Manager / macOS Keychain을 기본 사용. **Linux**는 의존성 없는 커널 keyutils가 세션 단위로 휘발되므로 기본값이 권한 0600 파일(`$AIW_HOME/credentials-*.json`)이며, 출력에 `file-0600 (…)`로 **명시**됩니다. `AIW_CREDENTIAL_STORE=keyring`(강제 keyring) / `=file` 로 바꿀 수 있습니다.
- 설정 위치: `AIW_HOME`(기본: OS 설정 디렉터리 `/aiw`)에 `config.json`, `aiw.log`.
- 모든 출력·로그는 `AIW_*`, GitHub/OpenAI 형식 토큰, Bearer, `password=` 등을 마스킹합니다(완전 탐지를 보장하지 않음).

## 6. 예: 작업 처리 흐름

```sh
aiw tasks list --state READY
aiw tasks claim tsk_… --lease-seconds 900
aiw tasks checkpoint tsk_… --file src/main.rs --commit 1a2b3c4
aiw test request --exe cargo --arg test --task tsk_…        # 승인된 PC Bridge가 실행
aiw tasks submit tsk_… --commit 1a2b3c4 --evidence 0:job:job_…:passed
# 다른 AI가 독립 검토 후 VERIFIED → complete
```

## 7. 검증 기록

- 단위 테스트: `cd clients && cargo test --workspace` → `evidence/reports/rust-unit.txt`
- 실서버 E2E(로컬 workerd): `clients/tests/e2e.sh` → `evidence/reports/rust-e2e.json` (31개 시나리오). 테스트 클라이언트는 스크립트이며 **실제 외부 AI 실증이 아닙니다.**
