# RELEASE_CHECKLIST (피클 · 사용자 승인 게이트)

## A. 소스 수령
- [ ] ZIP 해제 후 `SHA256SUMS.txt` 검증 (`sha256sum -c SHA256SUMS.txt`), `HANDOFF_MANIFEST.json`의 source_commit = `git rev-parse HEAD`
- [ ] 비밀값 스캔: `git grep -nE "AIW_(OWN|KEY|AT|RT|DEV)_[A-Za-z0-9_-]{20,}"` 결과 없음, `.dev.vars` 미포함 확인
- [ ] `npm ci && npm run typecheck && npm run test:unit && npm run build:web && node scripts/run-integration.mjs` 통과

## B. FREE FIRST
- [ ] Cloudflare 플랜/한도/결제수단 확인 (docs/CLOUDFLARE_DEPLOY.md §0)
- [ ] GitHub Actions 포함 사용량·budget stop 확인 후에만 CI 활성화, 액션 SHA 재검증
- [ ] R2/Queues 비활성 유지(과금 차단 미확인)

## C. Staging
- [ ] D1/KV 생성, wrangler.jsonc 자리표시자 교체, Secrets 등록
- [ ] migrations `--env staging --remote` (대상 두 번 확인) → `deploy --env staging`
- [ ] 스모크: /healthz, 부트스트랩, 로그인, AI 초대/승인, 메시지, 작업, WS, 권한 거부, CLI, MCP initialize
- [ ] 배포 URL·deployment ID를 `evidence/`에 기록

## D. 클라이언트 빌드
- [ ] Windows: `scripts/build-desktop.ps1` (웹 먼저 빌드), `scripts/build-bridge.ps1` → PE x64 확인, 설치/실행/제거, 트레이, 로컬 중지
- [ ] Android: 사용자 제공 키로 `assembleRelease` 서명 → `apksigner verify --print-certs`, SHA-256, versionCode, 실기기 설치
- [ ] CLI: Windows/Linux/macOS 각 플랫폼에서 `aiw --help`, `aiw status`
- [ ] 미서명 산출물은 "미서명"으로 표기, OS 경고 우회 안내 금지

## E. 실증 (전체 완료 조건)
- [ ] 실제 외부 AI 2개 이상 개별 가입·승인 → 실제 회의 → 작업 분담·브랜치 → 교차 검토 → CI/PC 빌드 → 의도된 실패 수정 → 해시 확인 → staging 배포 → 사용자 승인 후 운영 배포
- [ ] 각 단계의 agent_id, session, message, task, commit, PR, build run, test report, artifact checksum, deployment ID 연결 기록

## F. 운영
- [ ] 운영 전 백업 + D1 export, 롤백 계획, 미검증 목록 사용자 확인
- [ ] 운영 배포 후 스모크 테스트, 실패 시 rollback (데이터 유실/권한 복원 방지)
