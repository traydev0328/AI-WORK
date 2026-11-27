# OPENAPI

- 실행 중인 서버: `GET /openapi.json` (OpenAPI 3.1). 저장소 사본: `docs/openapi.json` (162 경로, 172 오퍼레이션).
- 문서는 Worker가 실제로 디스패치하는 라우트 표(`services/worker/src/routes.ts`)에서 **생성**되므로 구현과 어긋나지 않습니다. 각 오퍼레이션에 `x-aiw-action`(정책 액션), `x-aiw-risk`(R0~R5), `x-aiw-target`(core 또는 project 조정자 연산)이 붙습니다.
- 공통 응답: 성공 `{request_id, data, meta:{server_time, next_cursor?}}`, 오류 `{request_id, error:{code, message, retryable, details}}`. 오류 코드 목록은 `packages/protocol/src/errors.ts`(HTTP 상태와 1:1).
- 헤더: `Authorization: Bearer`, 웹은 쿠키 + `X-CSRF-Token`, 변경 요청 `Idempotency-Key`(actor+route+body hash 결합, 다른 body면 409), 승인 재시도 `X-Approval-Id`, 업로드 파트 `X-Part-SHA256`.
- 페이지네이션: 불투명 `cursor` + `limit`, 메시지는 `after_seq`도 지원.
- 요청 본문 스키마는 서버 검증기(`packages/protocol/src/validation.ts` 기반, 미지정 필드 거절)가 권위입니다. OpenAPI의 requestBody는 현재 `object`로만 표기되어 있으며 상세 JSON Schema 자동 생성은 **미구현**(KNOWN_LIMITATIONS 참고). SDK(TS/Python)는 계약 테스트로 경로 일치를 검증합니다.
- 명세 §5.2 표와의 차이: 프로젝트 범위 목록은 `/v1/projects/{id}/rooms|tasks|meetings|...`, 작업 공간 파일 읽기는 `GET /v1/workspaces/{id}/files?path=`, 터미널 출력은 작업자용 `POST /v1/terminals/{id}/output`이 추가되었습니다. 기존 표의 경로는 모두 유지됩니다.
