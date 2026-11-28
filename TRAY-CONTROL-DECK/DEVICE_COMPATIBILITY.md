# 기기 호환성

| 대상 | 상태 | 근거 |
|---|---|---|
| Windows 11 x64 (Ryzen 5 7400F / RTX 5060 Ti / B650M-P) | **미검증 (빌드 대상)** | net10.0-windows10.0.19041 x64 self-contained, 실행 시험 없음 |
| Windows 10 1903+ x64 | 미검증 | DNS-SD API는 1903+ (없으면 내장 mDNS 응답기로 대체) |
| Windows ARM64, macOS | 범위 밖 | — |
| Galaxy Tab S6 Lite (SM-P610/P613/P615/P619/P620/P625 등) | **미검증** | minSdk 29 충족(출시 Android 10). 해상도 2000×1200 기준 레이아웃·5×3 격자 설계. 실제 API·패널·SoC는 런타임에서 읽어 설정 화면에 표시 |
| Android 10~16 태블릿 | 미검증 | targetSdk 36 |
| Android 폰 | 미검증 | 레이아웃은 깨지지 않도록 비율 기반이나 제품 중심은 태블릿 가로 |
| NVIDIA GPU (NVML) | 미검증 | 드라이버의 nvml.dll 사용 |
| AMD/Intel GPU | 부분 | Windows GPU Engine 카운터(3D/Copy/Video) + LHM |
| 외장 모니터 밝기 | 조건부 | DDC/CI 지원 모니터 |
