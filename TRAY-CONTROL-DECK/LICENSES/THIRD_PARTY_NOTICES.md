# TRAY Control Deck — 제3자 구성요소 고지 (Third-Party Notices)

TRAY Control Deck 1.0.0은 다음 오픈소스 구성요소를 포함하거나 사용합니다. 각 구성요소는 해당 라이선스를 따릅니다.
설치를 계속하면 아래 구성요소의 라이선스 조건을 확인한 것으로 간주합니다. (TRAY Control Deck 자체 코드는 사용자 개인 프로젝트로 배포됩니다.)

## Windows (설치 프로그램에 포함)

| 구성요소 | 버전 | 라이선스 | 용도 |
|---|---|---|---|
| .NET Runtime / ASP.NET Core / Windows Desktop (WPF, WinForms) | 10.0.15 | MIT | 실행 런타임(자체 포함), Kestrel HTTPS/WSS 서버, UI |
| Microsoft.Web.WebView2 SDK (WebView2Loader 포함) | 1.0.4191.47 | BSD-3-Clause 형식 (아래 전문) | HTML Studio 화면 호스트. WebView2 런타임 자체는 Windows에 포함된 것을 사용하며 배포하지 않음 |
| Microsoft.Data.Sqlite / SQLitePCLRaw / SQLite | 10.0.15 / 3.0.x / 3.x | MIT / Apache-2.0 / Public Domain | 로컬 데이터베이스 |
| NAudio.Core / NAudio.Wasapi | 2.2.1 | MIT | Core Audio 볼륨·세션, WASAPI loopback 시각화 |
| LibreHardwareMonitorLib (+ HidSharp, DiskInfoToolkit, RAMSPDToolkit) | 0.9.6 | MPL-2.0 (HidSharp: Apache-2.0) | CPU/보드/팬/저장장치 센서 (소스: https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) |
| System.Management / PerformanceCounter / ProtectedData | 10.0.15 | MIT | WMI, 성능 카운터, DPAPI |
| QRCoder | 1.6.0 | MIT | 페어링 QR 코드 생성 |
| Intel PresentMon | 2.4.1 | MIT (Copyright (C) 2017-2024 Intel Corporation) | 게임 프레임 측정 (선택 구성요소, tools\PresentMon.exe) |

MPL-2.0 구성요소(LibreHardwareMonitorLib)는 수정 없이 바이너리로 사용하며, 소스 코드는 위 저장소에서 받을 수 있습니다.
NVIDIA NVML(nvml.dll)은 포함하지 않으며, 설치된 NVIDIA 드라이버의 파일을 실행 시 호출합니다.

## 외부 데이터 (선택 기능)

| 서비스 | 라이선스 | 용도 |
|---|---|---|
| Open-Meteo 날씨·지오코딩 API (https://open-meteo.com) | 데이터 CC BY 4.0, 비상업 무료 사용 | 사용자가 Studio 설정에서 날씨를 켠 경우에만 PC 엔진이 15분마다 현재 날씨를 요청합니다. 좌표는 0.01° 단위로 반올림해 보냅니다. 출처 표기: "Weather data by Open-Meteo.com" |

## 공식 영상 테마팩

`themes/tools/make-video-packs.cjs`로 TRAY themefx 엔진에서 직접 생성한 오리지널 영상입니다. CC BY 4.0 (저작자: TRAY)으로 배포하며, 각 팩의 LICENSE.txt에 같은 내용이 들어 있습니다.

## Android APK (TRAY_Control_Deck.apk)

| 구성요소 | 라이선스 |
|---|---|
| Kotlin stdlib, kotlinx.coroutines, kotlinx.serialization | Apache-2.0 |
| AndroidX (Core, Activity, Lifecycle, Compose UI/Foundation, CameraX, WebKit/WebView 사용) | Apache-2.0 |
| OkHttp / Okio | Apache-2.0 |
| ZXing core | Apache-2.0 |

## MIT License (PresentMon, NAudio, QRCoder, .NET 등 MIT 구성요소 공통 문구)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

Apache-2.0 전문: https://www.apache.org/licenses/LICENSE-2.0 · MPL-2.0 전문: https://www.mozilla.org/MPL/2.0/


## Microsoft WebView2 SDK License

```
Copyright (C) Microsoft Corporation. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

   * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
   * The name of Microsoft Corporation, or the names of its contributors 
may not be used to endorse or promote products derived from this
software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```
