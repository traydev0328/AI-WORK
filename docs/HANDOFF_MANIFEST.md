# HANDOFF_MANIFEST

인계 패키지 `AI_WORKSTATION_SOURCE_AND_EVIDENCE.zip`은 `bash scripts/package-handoff.sh`로 생성합니다.
매니페스트는 손으로 쓰지 않고 **실제 커밋·파일·리포트에서 생성**되며, 명세 템플릿(`docs/spec/05_HANDOFF_MANIFEST_TEMPLATE.json`)의 모든 필드를 채웁니다.

## 패키지 생성 절차 (스크립트가 수행)
1. 추적 중인 작업 트리가 깨끗한지 확인(아니면 중단) → `source_commit = git rev-parse HEAD`
2. `git archive HEAD` → `SOURCE/` (커밋된 파일만: `.dev.vars`·node_modules·빌드 산출물 자동 제외). tar의 SHA-256을 `source_archive_sha256`에 기록
3. `evidence/` → `EVIDENCE/` (테스트 결과는 소스와 별도 경로, 명세 §17)
4. 미서명 테스트 빌드 → `TEST_BUILDS/` (APK, Windows EXE, Linux 바이너리, SDK 패키지). 없는 산출물은 `artifacts_not_included`에 이유와 함께 기록
5. 비밀값 스캔(토큰 접두사·개인키·GitHub/AWS 키 패턴, `.dev.vars`/`.jks`/`.keystore`/`.pem`/`.p12`/`.pfx`/`.env` 파일) — 발견 시 중단
6. `HANDOFF_MANIFEST.json`, `README_FIRST.md`, `SHA256SUMS.txt` 생성
7. ZIP 생성 + `.zip.sha256`
8. **독립 검증**: ZIP을 새 임시 폴더에 풀어 모든 파일의 SHA-256 재계산, 목록에 없는 파일 검사 → `evidence/reports/handoff-verify.json`

## HANDOFF_MANIFEST.json 필드
| 필드 | 내용 |
|---|---|
| `source_commit`, `source_branch`, `source_archive_sha256` | 패키징한 커밋과 `git archive` tar 해시 |
| `status`, `status_detail` | `DEVELOPMENT_COMPLETE_LOCAL_VERIFIED__EXTERNAL_VERIFICATION_PENDING` — 완성품이 아님을 명시 |
| `toolchains` | 패키징 환경의 node/npm/wrangler/rustc/cargo/java/python 실제 버전 + 고정 버전(.nvmrc, Gradle wrapper, WebView2) |
| `environment_variable_names` | Worker 비밀 **이름**(값 없음), vars, 바인딩 |
| `build_commands`, `deploy_commands` | 실제 스크립트 명령. 배포 명령은 Claude가 실행하지 않았음을 표기 |
| `migrations` | D1 SQL 파일과 DO 마이그레이션 태그 + 해시 |
| `artifacts` | 경로·크기·SHA-256·서명 상태(UNSIGNED/debug)·빌드 시각·`release_ready:false` |
| `test_reports` | `EVIDENCE/reports/*` 해시와 통과 여부 |
| `acceptance_summary` | 139건 상태별 개수(`scripts/acceptance.py` 결과) |
| `known_limitations` | KNOWN_LIMITATIONS.md의 미구현 표에서 추출 |
| `required_approvals` | 사용자/피클 승인이 필요한 작업 목록 |

## 수령 측 검증 (피클)
```bash
sha256sum -c AI_WORKSTATION_SOURCE_AND_EVIDENCE.zip.sha256
unzip AI_WORKSTATION_SOURCE_AND_EVIDENCE.zip && cd AI_WORKSTATION_SOURCE_AND_EVIDENCE
sha256sum -c SHA256SUMS.txt --quiet && echo "all files OK"
jq -r .source_commit HANDOFF_MANIFEST.json      # 저장소 커밋과 비교
```
Windows PowerShell: `Get-FileHash -Algorithm SHA256 <파일>` 결과를 SHA256SUMS.txt와 비교.

## 산출물 출처에 관한 주의
`TEST_BUILDS/`는 개발 세션 컨테이너에서 만든 **테스트 빌드**입니다. 빌드 시각(`built_at`)은 기록되지만 정확히 `source_commit`에서 빌드되었다는 보장은 없으므로, 릴리스 산출물은 반드시 `SOURCE/`에서 다시 빌드·서명하세요(RELEASE_CHECKLIST §D). `handoff-verify.json`은 그것을 생성한 실행이 만든 ZIP을 설명하며, ZIP 안에 들어 있는 사본은 직전 패키징 실행의 결과입니다.

## 피클 수정 루프
피클이 빌드 실패를 보고하면: 재현 → 수정 → 테스트 → 새 커밋 → `scripts/package-handoff.sh` 재실행 → 새 `source_commit`·ZIP 해시 전달. 임시 수정 파일을 운영 배포에 포함하지 않습니다.
