# GITHUB_SETUP

## 원칙
- 사용자가 승인한 **비공개** 저장소만 연결합니다(`POST /v1/git/verify`가 private 여부를 확인하고 공개 저장소는 거절).
- GitHub App 설치 토큰은 서버(broker)만 사용하며 요청마다 해당 저장소·최소 권한으로 발급합니다. AI에게 범용 키로 노출하지 않습니다.
- main 병합은 broker만 수행합니다: 작업 VERIFIED/COMPLETED + PR head SHA == 제출 commit + head에 대한 독립 승인 + 필수 check run 성공. 에이전트의 병합 요청은 R3라 소유자 승인이 필요합니다.
- GitHub App이 설정되지 않으면 모든 Git 작업은 `503 NOT_CONFIGURED`로 거절됩니다(시뮬레이션 없음).

## 1. GitHub App 만들기 (사용자 계정에서)
권한(Repository): Contents: Read & write, Pull requests: Read & write, Checks: Read, Actions: Read & write(CI dispatch 시), Metadata: Read. Webhook URL: `https://<서버>/v1/github/webhooks`, Secret: 무작위 값. 이벤트: Pull request, Pull request review, Push, Workflow run, Check run.
설치 범위: **해당 비공개 저장소만**.

## 2. Worker Secrets
```sh
npx wrangler secret put GITHUB_APP_ID --env staging
npx wrangler secret put GITHUB_APP_PRIVATE_KEY --env staging   # PEM 전체 (PKCS#1/PKCS#8 모두 지원)
npx wrangler secret put GITHUB_WEBHOOK_SECRET --env staging
```

## 3. 프로젝트 바인딩
웹 GitHub 화면 또는 `POST /v1/github/bindings {project_id, repo_full_name, installation_id}` → `POST /v1/git/verify`.

## 4. 브랜치 보호
가능한 플랜이면 main에 required reviews/checks를 설정하세요. 플랜에서 보호 기능이 지원되지 않으면, AI에게 직접 write 권한을 주지 말고 broker만 병합하게 하세요. **실제 계정에서 보호 기능을 확인하기 전에는 "강제 보장"으로 표시하지 않습니다.**

## 5. Actions (FREE FIRST)
`.github/workflows/ci.yml`은 `permissions: contents: read`, `pull_request_target` 미사용, 액션을 커밋 SHA로 고정합니다(**SHA는 운영자가 최초 사용 전 재검증**). GitHub Actions 사용량은 기본 예산에서 `github_actions_minutes`가 `UNKNOWN`이라 CI job 요청이 `COST_UNKNOWN`으로 보류됩니다. 포함 사용량·예산 차단(budget stop)을 계정에서 확인한 뒤 보안 화면 → 비용 차단에서 한도를 설정하세요.

## 검증 상태
- webhook HMAC 검증·delivery 중복 제거·이벤트 allowlist: 로컬 실테스트(`IDE_GIT-010`).
- App JWT(RS256)·PKCS#1→PKCS#8 변환: 단위 테스트. **실제 GitHub API 호출(브랜치·PR·병합·dispatch)은 미검증**(계정 없음).
