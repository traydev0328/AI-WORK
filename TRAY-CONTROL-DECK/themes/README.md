# TRAY Control Deck 테마 (format v2)

테마는 **JSON 파일 하나**입니다. 코드를 몰라도 색·효과·애니메이션을 바꿀 수 있고, 새 효과를 코드로 추가할 수도 있습니다.

```
themes/
  builtin/NN-<id>.json   내장 테마 (36종). 파일을 추가/수정하면 PC 엔진·Studio·태블릿 앱 빌드에 자동 포함
  runtime/themefx.js     애니메이션 엔진 (배경 효과 · 터치 효과 · 테마 적용) — 태블릿과 Studio가 같은 파일 사용
  runtime/themefx.css    타일 재질 · 모양 · 대기 모션 · 오버레이 스타일
  schema/theme.schema.json  편집기 자동완성용 JSON Schema
  lab/index.html         Theme Lab: 모든 테마를 실제 엔진으로 미리보기, JSON을 끌어다 놓아 바로 테스트
  tools/bundle.mjs       builtin/*.json → lab/builtin-themes.json
```

## 1분 만에 테마 만들기
1. `builtin/00-classic.json`을 복사해 `builtin/40-my-theme.json`으로 저장
2. `themeId`(영문·숫자·`._-`, 고유), `name`, 색을 바꿉니다
3. 미리보기: `node themes/tools/bundle.mjs` 후 아무 정적 서버로 `themes/` 폴더를 열고 `/lab/` 접속 (예: `npx serve themes`)
4. PC 엔진 테스트(`dotnet test`)가 **모든 내장 테마를 검증**합니다 — 오류가 있으면 실패합니다

Studio에서 만든 테마는 `.traytheme` 파일로 내보내 공유할 수 있습니다 (아래).

## 필드

| 영역 | 필드 | 값 |
|---|---|---|
| 기본 | `themeId`, `name`, `author`, `description`, `tags[]` | |
| `tokens` | `background surface surfaceAlt text textDim accent accent2 accent3 success warning danger` | `#RRGGBB` / `#RRGGBBAA` (accent2/3 생략 시 자동 생성) |
| | `radius` 0–48 · `spacing` 0–32 · `shadow` 0–5 · `fontScale` 0.6–2 | |
| | `glow` `rgb` `outline` `light` | true/false (rgb = 무지개 테두리 회전) |
| | `font` | `system` `rounded` `mono` `condensed` `serif` `display` (기기에 있는 글꼴만 사용, 다운로드 없음) |
| | `labelCase` | `none` `upper` |
| `motion` | `pageTransition` | `slide` `fade` `spring` `flip` `parallax` `zoom` `cube` `glitch` |
| | `press` (터치 효과) | `scale` `ripple` `burst` `shockwave` `glitch` `web` `spark` `pixel` |
| | `idle` (대기 모션) | `none` `float` `breathe` `shimmer` `scan` `pulse` |
| | `durationMs` 0–1200 · `pressScale` 0.8–1 · `stagger` | 타일 순차 등장 |
| `fx` | `background` (배경 효과) | `none aurora stars warp particles web grid matrix rain snow sakura embers bubbles waves hex circuit nebula lightning plasma bokeh fireflies sunset glitch topo` |
| | `intensity` 0–1 · `speed` 0–4 · `colors[]` (최대 8, 비우면 accent 사용) | |
| | `overlay` | `none` `scanlines` `vignette` `noise` `crt` `halftone` |
| | `assetHash` · `assetDim` | 효과 아래에 깔리는 이미지/GIF/영상 (테마팩에 포함) |
| | `interactive` | 배경 터치 반응 (파동 + 불꽃) |
| `tile` | `surface` (재질) | `solid glass gradient outline neon holo metal paper comic` |
| | `shape` | `rounded` `pill` `cut` `sharp` `blob` |
| | `iconStyle` | `tint` `glow` `duotone` `mono` |
| | `border` 0–6 · `blur` 0–40 | |

**모르는 필드는 지워지지 않고 그대로 보존**됩니다. 포크에서 새 기능을 넣어도 기존 앱이 테마를 깨뜨리지 않습니다. 기본 엔진이 모르는 효과 이름은 경고만 표시하고, 화면에는 기본값으로 나옵니다.

## 새 배경 효과 추가 (코드)
`runtime/themefx.js`의 `FX` 객체에 항목을 추가합니다.
```js
myfx: {
  init(s) { /* s.w, s.h(px), s.dpr, s.c(색 배열), s.i(강도), s.sp(속도) */ },
  frame(s, dt, t) { /* s.ctx(2D 캔버스)에 그리기. dt=초, t=누적 시간 */ },
},
```
그다음 이름을 아래 세 곳에 추가합니다.
- `BACKGROUNDS` 배열 (`runtime/themefx.js`)
- `FxBackgrounds` (`windows/src/TrayDeck.Core/Model/ProfileValidator.cs`)
- `schema/theme.schema.json`

**성능 규칙**
- 화면 면적에 비례해 개수를 정합니다 (`count()` 사용).
- 반복해서 그리는 빛나는 점은 `glow()` 스프라이트를 씁니다.
- 프레임당 그라디언트를 수백 개 만들지 않습니다.
- 갤럭시 탭 S6 Lite급 기기에서 45fps를 목표로 합니다.

## `.traytheme` 테마팩
ZIP 파일입니다.
```
pack.json          {"format":"traytheme","formatVersion":1,"name":"…","author":"…","license":"CC-BY-4.0"}
themes/<id>.json   테마 1~64개
assets/<sha256>.<png|jpg|webp|gif|svg|mp4|webm|mov|mkv>   파일명 = 내용의 SHA-256 (가져올 때 검증)
preview.png        (선택) 카드 이미지
LICENSE.txt, README.md (선택)
```
가져오기 시 아래 경우는 **아무것도 저장하지 않고 거부**합니다.
- 경로 순회
- 심볼릭 링크
- 실행 파일 등 허용되지 않은 항목
- 압축 폭탄 / 크기 초과
- 해시 불일치
- 잘못된 색·범위

팩 하나의 최대 크기는 3 GiB, 영상 하나는 1 GiB입니다.

## 저작권 규칙 (중요)
공식 저장소와 팩에는 **직접 만든 것이거나 사용이 허락된 것만** 넣습니다.

- 영화·게임·만화 캐릭터의 이름, 로고, 그림, 영상은 넣을 수 없습니다. 예: 스파이더맨 등 마블/DC, 포켓몬, 애니메이션 캐릭터.
- 분위기만 비슷한 오리지널 디자인은 괜찮습니다. 내장 `WEB RUNNER` 테마가 그 예입니다.
- 개인적으로 쓰는 이미지·영상은 각자 PC에서 테마에 넣어 쓰면 됩니다. 그런 테마는 공개 배포하지 마세요.
