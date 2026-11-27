# 시험 기기 매트릭스

| 역할 | 기기 | OS | 네트워크 | 수행 |
|---|---|---|---|---|
| 빌드/자동 시험 | Linux 컨테이너 x64 (4 vCPU, 15 GiB) | Ubuntu 24.04 | 루프백 | ✔ (xUnit 57, JUnit 10, 상호운용 1) |
| Windows PC | Ryzen 5 7400F / RTX 5060 Ti 8GB / 32GB / MSI PRO B650M-P / 3440×1440 165Hz | Windows 11 | 유선/무선 LAN | ✘ 미수행 (기기 없음) |
| 태블릿 | Galaxy Tab S6 Lite | Android (실기기 버전 미확인) | Wi‑Fi | ✘ 미수행 (기기 없음, 에뮬레이터 불가: KVM 없음) |
| Wine 스모크 | wine-9.0 | — | — | ✘ BLOCKED (wineboot segfault) |
