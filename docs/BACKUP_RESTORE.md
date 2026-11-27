# BACKUP_RESTORE

## 백업 (`POST /v1/backups {project_id, kind}`)
1. 프로젝트 조정자의 테이블 35개를 행 단위로 직렬화하고 테이블별 SHA-256을 manifest에 기록(cut_seq = 그 시점 이벤트 seq).
2. 객체(파일·결과물) 청크 포함. 스냅샷 한도(48MB)를 넘는 객체는 `missing_items`에 해시와 함께 기록(PC Bridge/외부 보관 필요).
3. gzip → AES-256-GCM(`BACKUP_ENCRYPTION_KEY`, key id `backup-key-v1`) → 원본 객체 저장 + **독립 vault DO**(`vault:<projectId>`)에 사본 저장.
4. vault에서 다시 읽어 해시 비교 + 복호화·해제 후 payload 해시 비교 → `VERIFIED`/`FAILED`.
5. `POST /v1/backups/{id}/verify`로 언제든 원본·사본·복호화를 재검증.

manifest: snapshot_id, project_id, cut_seq, commit_sha(최근 제출), schema_version, tables{rows,sha256}, objects[{id,sha256,size,included}], payload_sha256, blob_sha256, encryption, key_ref, missing_items, restore_order.

## 타임머신 (`POST /v1/restores {snapshot_id, mode}`)
| 모드 | 동작 | 위험 |
|---|---|---|
| VIEW | 테이블별 행 수 + 지정 테이블 50행 읽기 전용 | 없음 |
| CLONE (기본 권장) | 새 프로젝트(PAUSED) 생성 → ID의 프로젝트 키 재작성 → import → 무결성 검사 | 원본 불변 |
| RESTORE | `confirm: "RESTORE <project_id>"` + 사전 백업(검증 실패 시 중단) → 현재 프로젝트에 import | 덮어쓰기 (에이전트는 R4 승인) |

import 시: 현재 tombstone 적용(삭제된 기억은 되살아나지 않음), 활성 lease는 REVOKED, 실행 중이던 job은 STOP_UNCONFIRMED, 모든 객체 해시 재검증, 파일→객체 참조·작업 의존성 고아·외래키 검사 → 보고서(`ok`). 자격 증명/세션은 CoreDO에 있으므로 프로젝트 복원으로 되살아나지 않습니다.

## 검증 결과 (로컬)
DATA-013/014/015/016 통과: 암호화 백업 VERIFIED, 독립 사본 확인, 삭제 기억 재유입 차단, CLONE 후 파일 내용·해시 일치·FK 0·원본 불변.

## RPO/RTO
측정된 값은 로컬 소형 프로젝트 기준 백업·CLONE 각 수백 ms 수준(테스트 로그 참조)이며 **운영 RPO/RTO는 미측정**입니다. 현재 자동 정기 백업은 예약(schedules)으로 구성할 수 있으나 기본값으로 켜져 있지 않습니다 — 운영 시 일일 백업 예약을 권장합니다(초기 보존 제안: 일일 7·주간 4). D1은 재생성 가능한 투영이라 필요 시 `wrangler d1 export`로 별도 보관합니다.

## 키 분실
`BACKUP_ENCRYPTION_KEY`를 잃으면 암호화 백업은 **복원 불가**입니다. 키를 오프라인 2곳에 보관하고 교체 시 key id를 올리세요(현재 단일 key id).
