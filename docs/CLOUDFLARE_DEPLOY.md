# CLOUDFLARE_DEPLOY — 피클 AI용 배포 절차

> 이 문서의 명령은 **로컬(workerd)에서 실행·검증**되었고, 실제 Cloudflare 계정 배포는 **미검증**입니다. 운영 영향 명령(`--remote`, `deploy --env production`)은 사용자 승인 후에만 실행하세요.

## 0. FREE FIRST 사전 확인 (필수)
1. Cloudflare 대시보드에서 플랜이 **Workers Free**인지, 결제 수단 등록·플랜 업그레이드가 없는지 확인합니다.
2. 사용 바인딩: Workers, Static Assets, **SQLite 기반 Durable Objects**, D1, KV, Cron. R2·Queues는 `FEATURE_R2=off`, `FEATURE_QUEUES=off`이며 바인딩도 없습니다(과금 차단 조건 확인 전 활성화 금지).
3. 무료 한도(요청 수, DO 요청/저장, D1 읽기/쓰기/저장)를 공식 문서와 계정에서 다시 확인합니다 — https://developers.cloudflare.com/workers/platform/pricing/ , https://developers.cloudflare.com/durable-objects/platform/pricing/
4. Free 플랜은 요청당 CPU 10ms 제한이 있습니다. 설계상 무거운 KDF를 쓰지 않으며(소유자 키는 256비트 무작위 + HMAC), 백업/복원처럼 큰 작업은 프로젝트 크기에 따라 한도에 걸릴 수 있습니다 → staging에서 실측 후 보고하세요.

## 1. 도구 확인
```sh
node --version        # 22.12 이상
npm --version
npx wrangler --version   # package-lock 고정: 4.159.0
npx wrangler whoami
```

## 2. 리소스 생성 (staging 예시)
```sh
cd services/worker
npx wrangler d1 create aiw-staging-db          # 출력된 database_id를 wrangler.jsonc env.staging에 기입
npx wrangler kv namespace create CACHE --env staging   # id 기입
```
`wrangler.jsonc`의 `REPLACE_*` 자리표시자와 `PUBLIC_ORIGIN` / `ALLOWED_ORIGINS`(실제 staging URL)를 교체합니다. 운영(`env.production`)은 **다른** D1/KV를 사용합니다(INFRA-002).

## 3. 비밀값 (Worker Secrets — Git에 넣지 않음)
```sh
npx wrangler secret put TOKEN_PEPPER --env staging          # 32바이트 이상 무작위
npx wrangler secret put BOOTSTRAP_TOKEN --env staging       # 1회용 소유자 생성 토큰(생성 후 교체 권장)
npx wrangler secret put BACKUP_ENCRYPTION_KEY --env staging # base64 32바이트: openssl rand -base64 32
npx wrangler secret put GITHUB_WEBHOOK_SECRET --env staging # (GitHub 연결 시)
npx wrangler secret put GITHUB_APP_ID --env staging         # (선택)
npx wrangler secret put GITHUB_APP_PRIVATE_KEY --env staging   # (선택, PEM)
```
`BACKUP_ENCRYPTION_KEY`를 잃으면 암호화 백업은 복원할 수 없습니다. 오프라인 별도 보관하세요.

## 4. 빌드·마이그레이션·배포
```sh
npm ci && npm run typecheck && npm run test:unit && npm run build:web
cd services/worker
npx wrangler deploy --dry-run --outdir dist                  # 번들 검증
npx wrangler d1 migrations apply aiw-staging-db --env staging --remote   # ⚠ 대상 env 두 번 확인
npx wrangler deploy --env staging
```
DO 마이그레이션 태그 `v1`(`new_sqlite_classes: CoreDO, ProjectDO`)은 첫 배포에서 적용됩니다. 이후 스키마 변경은 DO 내부 `CORE_MIGRATIONS`/`PROJECT_MIGRATIONS` 배열에 **추가만** 합니다(expand→backfill→switch→contract).

## 5. staging 스모크 테스트
```sh
BASE=https://<staging>.workers.dev
curl -s $BASE/healthz
curl -s $BASE/v1/capabilities
curl -s $BASE/openapi.json | head -c 200
```
그리고 브라우저로 `$BASE` → 부트스트랩 → 로그인 → AI 초대/승인 → 메시지 → 작업 생성 → 권한 거부(다른 프로젝트 접근 404) → WebSocket 상태 배지 "실시간 연결" → CLI `aiw status` → MCP initialize. 통합 테스트 스위트를 원격에 돌리는 것은 **테스트 훅이 꺼져 있어(`ENABLE_TEST_HOOKS=0`) 일부(INFRA-006/007, IDENTITY-009) 불가**하므로 해당 항목은 로컬 증거를 사용합니다.

## 6. 롤백
`npx wrangler rollback --env staging` (이전 배포로). DO/D1 데이터는 롤백되지 않으므로, 스키마를 바꾸는 배포 전에는 프로젝트별 백업(`POST /v1/backups`)과 D1 export(`npx wrangler d1 export`)를 먼저 받습니다. 복원은 docs/BACKUP_RESTORE.md.

## 7. 운영 배포
사용자 승인 기록(커밋, config diff, migration, 백업, 롤백 계획, 예상 추가 비용 0원 목표, 미검증 목록)을 확인한 뒤 `--env production`으로 동일 절차를 반복합니다.
