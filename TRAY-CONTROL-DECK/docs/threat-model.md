# 위협 모델 (명세 §18.1 대응)

| 위협 | 방어 (구현 위치) | 시험 |
|---|---|---|
| 동일 Wi‑Fi 비인가 장치 | TLS + SPKI pin(`PinnedTrustManager`), 기기 토큰(서버는 HMAC-SHA256 해시만 저장, `HostIdentity.CredentialHash`), 1회용 QR nonce | T004, T008 |
| 가짜 mDNS 서버 | 검색 결과는 주소 후보일 뿐, pin·hostId 불일치 시 거부 | T009 |
| QR 재사용·무차별 시도 | 120초 만료, 원자적 1회 소비, 재발급 시 이전 폐기, IP별 10회/분 + 전역 rate limit, PC 승인 필수, 단기 코드는 50bit + 120초 + 1회 | T006, T007 |
| 중복·재생 명령 | requestId 원장 UNIQUE, revision 확인, 위험 작업 재실행 금지, 오프라인 명령 미적재 | T046, T047, T028 |
| 임의 명령 실행 | LAN API에 셸 엔드포인트 없음, PC에 등록된 tileId만, 스크립트는 구조화 argv·작업폴더·timeout, URL scheme 허용 목록, OS 핵심 프로세스 종료 금지 | T092 |
| 악성 프로필 | zip-slip/절대경로/심볼릭/알 수 없는 항목/압축률·크기·개수 제한, 체크섬, 스크립트·전원·절대경로·규칙 비활성화, SVG 스크립트/외부참조 거부 | T081, T080 |
| 과부하·느린 클라이언트 | 64 KiB 메시지, 초당 60 메시지, 세션 4개, 고우선 큐 512(초과 시 종료), 텔레메트리 큐 64(drop-oldest), 요청 헤더 15초 | T092 |
| 자격증명 유출 | DPAPI(CurrentUser+entropy)로 TLS 키·HMAC 키 보호, Android Keystore AES-GCM으로 토큰 보호, 로그 마스킹, 백업에서 인증 해시·OBS 비밀번호 제거, httpToken 메모리 전용 | T091, T079 |
| 잠금 화면·권한 상승 | 엔진 asInvoker, 잠금/보안 데스크톱에서 입력 거부, UIPI 감지 후 명확한 실패, UAC 우회 없음, 센서 도우미는 읽기 전용 파이프 | T048, T082 |
| 기기 분실 | PC에서 즉시 철회: 해시 삭제 + 세션 종료 + DEVICE_REVOKED | T010 |
| 공용 인터넷 노출 | 사설/링크로컬/루프백 원본만 허용(미들웨어), 방화벽 규칙은 개인 프로필·로컬 서브넷, UPnP 없음 | (설계) |

잔여 위험: 같은 LAN의 공격자가 WOL 매직 패킷을 보낼 수 있음(WOL 특성). 상호 TLS는 사용하지 않으며 인증은 토큰 기반. 서명되지 않은 Windows 설치 파일.
