# ANDROID_BUILD — Android 관리자 앱 빌드 가이드

`apps/android` 는 Kotlin + Jetpack Compose(Material 3) + Room + OkHttp(WebSocket) + kotlinx.serialization 으로 만든 **네이티브 관리자 앱**입니다. 중앙 서버(`services/worker`)의 실제 `/v1` API와 실시간 WebSocket에만 연결되며, 가짜 데이터는 없습니다.

| 항목 | 값 |
|---|---|
| applicationId | `dev.tray.aiworkstation` (디버그: `dev.tray.aiworkstation.debug`) |
| minSdk / target / compile | 26 / 36 (Android 16) / 36 |
| 도구 | Gradle 8.14.3(wrapper), AGP 8.13.2, Kotlin 2.2.21, KSP 2.2.21-2.0.5, JDK 21 |
| 권한 | `INTERNET` 만 사용 (저장소·카메라·접근성·화면 캡처 권한 없음) |
| 산출물 | `app/build/outputs/apk/debug/app-debug.apk`, `app/build/outputs/apk/release/app-release-unsigned.apk` (또는 서명 시 `app-release.apk`) |

> 이 저장소에서 실제로 확인된 것: 단위 테스트 23개 통과, lint 오류 0, 디버그 APK·서명 안 된 릴리스 APK 빌드 성공 (`evidence/reports/android-build.txt`).
> **확인되지 않은 것: 실기기/에뮬레이터 설치·실행(RELEASE-005 BLOCKED), 정식 릴리스 서명(RELEASE-004 부분).**

## 1. 준비물 설치 (처음 한 번)

1. **JDK 21** 설치 후 확인: `java -version` → `21.x` 가 나와야 합니다.
2. **Android SDK 명령줄 도구** 설치 (Android Studio를 쓰면 자동 설치되므로 건너뛰어도 됩니다).
   - Linux/macOS:
     ```sh
     mkdir -p ~/android-sdk/cmdline-tools && cd ~/android-sdk
     curl -LO https://dl.google.com/android/repository/commandlinetools-linux-16111833_latest.zip
     unzip commandlinetools-linux-*_latest.zip -d cmdline-tools && mv cmdline-tools/cmdline-tools cmdline-tools/latest
     export ANDROID_HOME=~/android-sdk
     yes | cmdline-tools/latest/bin/sdkmanager --licenses
     cmdline-tools/latest/bin/sdkmanager "platform-tools" "platforms;android-36" "build-tools;36.0.0"
     ```
   - Windows 11: Android Studio 설치 → SDK Manager에서 Android 16(API 36), Build-Tools 36.0.0, Platform-Tools 선택. SDK 경로 예: `C:\Users\<사용자>\AppData\Local\Android\Sdk`.
3. `apps/android/local.properties` 파일을 만들고 SDK 경로를 적습니다 (이 파일은 Git에 올라가지 않습니다):
   ```properties
   sdk.dir=/home/<사용자>/android-sdk
   # Windows 예: sdk.dir=C\:\\Users\\<사용자>\\AppData\\Local\\Android\\Sdk
   ```

## 2. 빌드·테스트 명령

`apps/android` 폴더에서 실행합니다 (Windows는 `gradlew.bat`).

```sh
./gradlew --version                       # Gradle 8.14.3 / JVM 21 확인
./gradlew :app:testDebugUnitTest          # JVM 단위 테스트 (API 파싱, 토큰 갱신, 이벤트 중복 제거, 재연결 backoff, 토큰 암호화 저장)
./gradlew :app:lintDebug                  # lint (오류 시 빌드 실패)
./gradlew :app:assembleDebug              # 디버그 APK (디버그 키 서명 — 정식 릴리스 아님)
./gradlew :app:assembleRelease            # 릴리스 APK (서명 환경변수 없으면 UNSIGNED)
```

한 번에: 저장소 루트에서 `scripts/build-android.sh all` (해시·서명·badging 출력 포함).

첫 빌드는 의존성 다운로드로 수 분 걸립니다. `429 Too Many Requests` 가 나오면 Maven 저장소 일시 제한이므로 잠시 후 다시 실행하세요.

## 3. 릴리스 서명 (피클 AI 담당)

서명 키는 **저장소 밖**에 두고 **환경 변수로만** 전달합니다. 키·비밀번호를 소스, 로그, ZIP에 넣지 마세요.

```sh
# (최초 1회, 사용자 승인 하에) 키 생성 — 보관 위치는 저장소 밖
keytool -genkeypair -v -keystore ~/secure/aiw-release.jks -alias aiw -keyalg RSA -keysize 4096 -validity 10000

export AIW_KEYSTORE_PATH=~/secure/aiw-release.jks
export AIW_KEYSTORE_PASSWORD='***'   # 셸 히스토리에 남지 않도록 read -s 사용 권장
export AIW_KEY_ALIAS=aiw
export AIW_KEY_PASSWORD='***'
./gradlew :app:assembleRelease
$ANDROID_HOME/build-tools/36.0.0/apksigner verify --print-certs app/build/outputs/apk/release/app-release.apk
sha256sum app/build/outputs/apk/release/app-release.apk
```

- 서명 인증서 SHA-256, APK SHA-256, versionCode/versionName, applicationId, min/target SDK를 `RELEASE_MANIFEST.json` 에 기록합니다.
- **같은 키로 계속 서명해야 업데이트 설치가 됩니다.** 키가 바뀌면 기존 앱을 지워야 하므로 사용자 데이터 손실 위험을 사용자에게 먼저 보고합니다.
- 최종 파일명은 `AIWorkstationMobile.apk` 로 복사합니다. 디버그 APK를 정식 릴리스라고 표기하지 않습니다.

## 4. 실기기 설치 (Galaxy S23 Ultra / Android 16)

1. 휴대폰: 설정 → 휴대전화 정보 → 소프트웨어 정보 → 빌드번호 7회 탭 → 개발자 옵션 → USB 디버깅 켜기.
2. PC: `adb devices` 로 기기 확인 → `adb install -r AIWorkstationMobile.apk`.
3. 앱 실행 → 서버 주소(`https://...`) + 부트스트랩 때 받은 소유자 키(`AIW_OWN_...`) 입력.
4. 로컬 개발 서버 테스트(디버그 빌드만): 에뮬레이터는 `http://10.0.2.2:8787`, 실기기는 `adb reverse tcp:8787 tcp:8787` 후 `http://localhost:8787`. 릴리스 빌드는 HTTPS만 허용합니다.

실기기 점검 항목(RELEASE-005): 설치, 로그인, 실제 AI 메시지 수신, 회의 참석 표시, 작업 목록, 승인/거절, 다운로드 SHA-256 검증, 네트워크 끊김 후 재연결·LOCAL_DRAFT 전송, 화면 회전/뒤로가기, 다크/화이트, 저전력 모드.

## 5. 앱 구조와 보안 설계

- `data/api` — 표준 응답 envelope 파서, 오류 코드 → `ApiException`, 토큰 만료 시 1회 갱신(rotation) 후 재시도, 변경 요청마다 `Idempotency-Key`.
- `data/auth` — 토큰은 **Android Keystore AES-256-GCM** 키로 암호화해 저장(평문 저장·로그 없음). 소유자 키는 저장하지 않습니다. 갱신 토큰 재사용 탐지(401) 시 자동 로그아웃.
- `data/realtime` — `POST /v1/realtime/tickets` → `wss /v1/realtime?ticket=` → `subscribe(last_sequence)`, `event_id` 기반 중복 제거, `resync_required` 시 스냅샷 재조회, 지수 backoff+jitter 재연결, 화면이 보일 때만 연결(lifecycle-aware).
- `data/db` — Room 캐시(방·메시지·작업·오프라인 초안). 캐시 데이터에는 "최신이 아닐 수 있음" 표시. 로그아웃 시 캐시·다운로드 삭제.
- 백업 제외(`allowBackup=false`, data extraction rules), 디버그 빌드에서만 localhost/10.0.2.2 평문 허용.
- 화면: 하단 탭 홈·대화·개발·AI·설정, 상단 긴급 중지 버튼(`POST /v1/admin/stop`), 승인 결정 시 요청 해시 확인 + 소유자 키 재인증.

## 6. 문제 해결

| 증상 | 원인/조치 |
|---|---|
| `SDK location not found` | `local.properties` 의 `sdk.dir` 확인 |
| `Unsupported class file major version` | JDK 21 사용 확인 (`java -version`) |
| `status code 429` | Maven 일시 제한 — 잠시 후 재시도 |
| 로그인 시 `NETWORK` | 서버 주소/HTTPS 확인, 디버그에서 에뮬레이터는 10.0.2.2 사용 |
| `apksigner: DOES NOT VERIFY` (release) | 서명 환경변수 없이 빌드된 UNSIGNED APK — 3장 참고 |
