# Control Deck Protocol v1

- 전송: TLS 1.2/1.3 (자체 서명 ECDSA P-256, 신뢰 = QR의 `spkiSha256` = base64(SHA-256(SubjectPublicKeyInfo))). 포트 TCP 43728. 사설/링크로컬/루프백 원본만 허용.
- 제어 메시지: WebSocket `/v1/ws`, UTF-8 JSON 봉투, 64 KiB 상한, 중첩 깊이 16, 비유한 숫자 거부, 알 수 없는 type 거부, 초당 60개 rate limit.
- 스키마: `protocol/*.schema.json`, 공용 fixture: `protocol/fixtures/` (.NET·Kotlin 테스트가 모두 파싱).

## 봉투
`{"protocolVersion":1,"type":"…","messageId":"uuid","sessionId":"…","seq":N,"sentAt":"ISO8601","body":{…}}`

## 연결 순서
1. `hello{protocolVersions:[1], deviceId}` → `hello.ok{protocolVersion, hostId, hostName}` + `auth.challenge{challenge}` (공통 버전 없으면 `error VERSION_MISMATCH` 후 종료)
2. `auth.proof{deviceId, deviceToken, challenge}` → `auth.ok{sessionId, httpToken(1h, 메모리 전용), wol, heartbeatSec}` 또는 `error{AUTH_REQUIRED|DEVICE_REVOKED}` 후 종료
3. 서버 → `profile.manifest`, `telemetry.catalog`, `app.state`, (`page.select` 복원, `media.state`)
4. heartbeat: 양방향 5초 ping/pong(monotonic), 3회 누락 시 종료. RTT median/p95는 응용 계층 값.

## HTTPS
| 경로 | 인증 | 설명 |
|---|---|---|
| GET /v1/capabilities | 없음 | 제품·hostId·버전 |
| POST /v1/pair/claim | 없음(1회용 nonce 또는 단기 코드) | `{pairingId, nonce \| shortCode, deviceId, deviceName, model}` → `{status:PENDING, claimId, claimSecret}` |
| POST /v1/pair/status | claimSecret | `PENDING → APPROVED{deviceId, deviceToken(1회 전달), wol} \| DENIED` |
| GET /v1/profile/manifest | Bearer httpToken | 현재 revision·자산 목록 |
| GET /v1/profile/{id}/revision/{n} | Bearer | 스냅샷 JSON (`X-Snapshot-Sha256`) |
| GET /v1/assets/{sha256} | Bearer | 활성 프로필이 참조하는 자산만, Range 지원 |
| GET /v1/media/thumb/{sha256} | Bearer | 현재 미디어 앨범 아트 |

## 메시지 (§05.2)
태블릿→PC: `action.invoke`, `action.query`, `action.cancel`, `action.confirm`, `control.update`/`control.end{tileId, revision, seq, phase, value|x,y|dx,dy}`, `page.select{pageId, manual}`, `page.pin`, `telemetry.subscribe{sensorIds[], spectrum, historySamples}`, `device.state`, `ambient.state`, `profile.ack/nack`, `ping/pong`, `disconnect`.
PC→태블릿: `profile.manifest`, `page.suggest`, `page.select`, `action.accepted/progress/result`, `control.state`, `telemetry.catalog/snapshot/delta`, `app.state`, `media.state`, `media.spectrum`, `automation.state`, `ambient.state`, `alert`, `error`.

## 명령 신뢰성
- 태블릿은 tileId+gesture만 보냄. PC가 저장된 액션을 조회·검증 (revision 불일치 → `REVISION_STALE`).
- 원장: `(deviceId, requestId)` UNIQUE. 같은 요청 재전송 → 기존 결과(`duplicate:true`), 다른 payload → `REQUEST_CONFLICT`.
- 엔진 재시작 시 미완료 → `UNKNOWN_OUTCOME`, 자동 재실행 없음. 태블릿은 오프라인 중 명령을 저장하지 않음.
- 위험 동작(`riskClass=high` 또는 `confirm`)은 `confirmed:true` 없으면 `CONFIRMATION_REQUIRED`.
- 연속 제어: 타일별 seq로 늦은 입력 폐기, 최신 값 coalescing, 조이스틱/드래그 1초 watchdog, 연결 종료 시 모든 키/버튼 해제.

## 오류 코드
`windows/src/TrayDeck.Core/Protocol/ErrorCodes.cs` — 코드·한국어 문구·해결 방법·재시도 가능 여부. 모든 오류 메시지에 correlationId 포함.
