# v1.3.0 릴리스 업로드 지시 프롬프트 (다른 AI에게 전달용)

아래 블록 전체를 복사해서 업로드를 맡을 AI에게 전달하세요. 함께 넘길 파일:
- `TRAY_Control_Deck_Setup.exe`, `TRAY_Control_Deck_Tablet.apk`, `TRAY_Control_Deck_Phone.apk`, `SHA256SUMS.txt`, `SHA256SUMS-packs.txt`
- (선택) `packs/` 폴더의 공식 영상 테마팩 `*.traytheme` 8개와 `*-preview.jpg`
- `docs/RELEASE_NOTES_KO.md` (v1.3.0 절)

---

```
너는 TRAY Control Deck v1.3.0 릴리스 담당자다. 이미 빌드·서명·검증된 파일을 GitHub Release와 공식 홈페이지에 올리는 일만 한다.
코드를 다시 빌드하거나 바이너리를 수정·재압축·재서명하지 마라. 파일은 첨부된 그대로 올린다.

[대상]
- 본체 저장소: https://github.com/traydev0328/tray-control-deck  (Releases)
- 홈페이지 저장소: https://github.com/traydev0328/tray-control-deck-website  (Cloudflare Pages 배포: https://tray-control-deck.pages.dev/)

[0. 업로드 전 무결성 확인 — 하나라도 다르면 중단하고 보고]
아래 SHA-256과 첨부 파일이 정확히 일치하는지 확인한다 (Windows: Get-FileHash -Algorithm SHA256, Linux/macOS: sha256sum).
  TRAY_Control_Deck_Setup.exe  (66,040,442 bytes)
    SHA-256: fa60552bd6366dcabb4a59c4b8c465ba5dacfac6388a4e32f7907ced5bc44708
  TRAY_Control_Deck_Tablet.apk  (3,338,570 bytes)
    SHA-256: e620cb39a2f8f300e7553c2542820d252a2703ae8a3192aaf53b6952e35c713f
  TRAY_Control_Deck_Phone.apk  (3,338,578 bytes)
    SHA-256: 6eb62747b2457754b0d4fe60e0664e489214f580a550b3e3e2f8d91e10f4d138
  (선택) 공식 영상 테마팩:
    tray-aurora-borealis.traytheme  (2,838,953 bytes)  8a7d2bbdf788b71e9cb293158051469dda0b7a6accf9d8f519ad06fe3aa1df50
    tray-digital-rain.traytheme  (30,539,229 bytes)  5981006bdfcb4d6d292dbc64ad2e4eea809663438ca7c7d3ba0f90f9b60439ca
    tray-dragon-ember.traytheme  (2,802,892 bytes)  e104d315111cb99705622a4716f95e01d92c3a8dec18005e1cea8cea1ef3bf12
    tray-hyperdrive.traytheme  (13,851,365 bytes)  ac283b7f834b66ae1fc5f6f6fcb0b19eabd01459b00a7f3fffcf8cd1fdc7d53e
    tray-neon-skyline.traytheme  (9,199,110 bytes)  f802e34a09dce8055ca8db54bf139905b1df05f5d34511a8fa9d9b5cf9f6ad20
    tray-plasma-dream.traytheme  (13,951,094 bytes)  6331fcdf16415e09ca72e77097f29040bd522fc98ce035b657f9222774930f17
    tray-storm-front.traytheme  (10,016,407 bytes)  6456546a489281973e78d3d3841424bd33bdd4e9d96043c8b1c24013a47e88ac
    tray-web-night.traytheme  (6,841,698 bytes)  045a15c3d11b06a05cf38b3c92e625d3cb3378c09b71a99af75b2f3e1384f009
APK 2개는 같은 서명 인증서여야 한다 (apksigner verify --print-certs → SHA-256 digest
2bc15ad6a551c0952a7e5116a8d65524327ce0854dd9ee6b433514be34ce7abd). 패키지/버전:
- TRAY_Control_Deck_Tablet.apk: com.tray.controldeck, versionName 1.3.0, versionCode 4
- TRAY_Control_Deck_Phone.apk: com.tray.controldeck.phone, versionName 1.3.0-phone, versionCode 4

[1. GitHub Release 만들기]
- 저장소: traydev0328/tray-control-deck, 태그: v1.3.0 (대상 브랜치는 저장소 기본 브랜치), 제목: "TRAY Control Deck v1.3.0 — 테마 스튜디오 · 위젯 · 극강 애니메이션"
- 본문: 첨부 RELEASE_NOTES_KO.md의 "v1.3.0" 절을 그대로 붙이고, 맨 아래에 SHA256 표와 "설치: Windows는 Setup.exe, 태블릿은 Tablet.apk, 폰은 Phone.apk" 3줄을 추가한다.
- 자산(asset) 업로드 이름은 정확히 아래와 같아야 한다 (홈페이지 링크가 이 이름을 가리킴):
  TRAY_Control_Deck_Setup.exe / TRAY_Control_Deck_Tablet.apk / TRAY_Control_Deck_Phone.apk / SHA256SUMS.txt
- (선택) 공식 영상 테마팩 *.traytheme 8개도 같은 릴리스 자산으로 올린다 (이름 그대로). 라이선스 CC BY 4.0, 제작 TRAY.
- 서명되지 않은 개인 빌드이므로 Windows SmartScreen 경고가 뜰 수 있다는 문장을 본문에 남긴다. "인증서로 서명됨" 같은 표현은 쓰지 않는다.

[2. 홈페이지 갱신 — traydev0328/tray-control-deck-website]
작업 전에 저장소 구조(빌드 도구, 페이지 파일 위치, /en/ 영문 미러)를 먼저 읽고, 기존 디자인·구조를 유지한 채 최소 변경만 한다.
- 홈(/)과 다운로드(/download): "v1.2.0 릴리스 바이너리 업로드 대기 중" 문구와 "업로드 대기" 버튼을 v1.3.0 실제 다운로드 버튼으로 바꾼다.
  링크는 https://github.com/traydev0328/tray-control-deck/releases/download/v1.3.0/<파일명> 형식 (3개 파일 각각).
  각 버튼 옆에 파일 크기와 SHA-256(앞 12자리 + 전체 복사 버튼 또는 전체 표시)을 넣는다.
- 다운로드 페이지의 "해시 확인" 절: v1.3.0 SHA256 3개를 넣고, v1.1.0 값은 "이전 버전" 아래로 옮긴다.
- 태블릿 APK 이름이 TRAY_Control_Deck_Tablet.apk로 바뀌었음을 한 줄로 안내한다 (패키지가 같아 기존 앱 위에 업데이트됨, 페어링 유지).
- 폰 앱은 별도 앱(com.tray.controldeck.phone, "TRAY Deck Phone")이라 태블릿 앱과 함께 설치되고 페어링을 따로 한다는 점을 안내한다.
- 변경 기록(/changelog): 맨 위에 v1.2.0과 v1.3.0 항목을 추가한다 (RELEASE_NOTES_KO.md 내용 요약, 날짜 2026-11-28). 기존 항목은 지우지 않는다.
- 홈의 버전 표기가 섞여 있으면(v1.1.0/v1.2.0) v1.3.0으로 통일한다. "36종 테마", "영상 테마팩 8종(선택 다운로드)" 문구를 기능 절에 반영한다.
- /en/ 영문 페이지에도 같은 변경을 영어로 반영한다.
- 홈페이지에 다른 회사의 캐릭터·로고·상표 이미지를 넣지 않는다 (테마는 모두 오리지널).

[3. 확인 후 보고]
- 배포된 https://tray-control-deck.pages.dev/ 와 /download, /changelog, /en/ 을 열어 3개 버튼이 실제 파일을 내려받는지(HTTP 200, 크기 일치) 확인한다.
- 다운로드한 파일의 SHA-256을 다시 계산해 위 표와 일치하는지 확인한다.
- 보고 형식: Release URL, 업로드된 자산 목록(이름·크기·SHA-256), 홈페이지 커밋 해시와 배포 URL, 확인 결과(PASS/FAIL과 근거), 하지 못한 일과 이유.

[금지]
- 바이너리 재빌드·수정·재압축 금지. 해시가 다르면 업로드하지 말고 중단·보고.
- 저장소의 비밀(토큰·서명 키·keystore)을 만지거나 출력하지 말 것. 서명 키는 이 작업에 필요 없다.
- 기존 릴리스(v1.0.0~v1.2.0)를 삭제하거나 덮어쓰지 말 것.
- 사실이 아닌 문구(예: "Microsoft 인증", "100% 안전", 확인하지 않은 성능 수치)를 쓰지 말 것.
```
