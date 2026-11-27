# LICENSES

생성: `node scripts/licenses.mjs` (2026-11-27).

- 프로젝트 자체: UNLICENSED (개인 소유, 비공개). 재배포 전 소유자 결정 필요.
- 폰트: 시스템 폰트만 사용(번들 폰트 없음). 아이콘: 자체 제작 SVG. AI 제공업체 로고·상표 미사용(기하학적 에이전트 아이콘).
- 3D 사무실: three.js로 런타임 생성한 기하 도형만 사용(외부 모델·텍스처 없음).
- Android/Rust/Tauri 의존성 라이선스는 각 lockfile 기준이며 아래 crate 목록은 이름·버전만 표기합니다(라이선스 문자열 확인은 `cargo license` 권장 — 미실행).

## npm 패키지 (node_modules 설치본, 라이선스별 개수)

| License | Count | 예시 |
|---|---|---|
| MIT | 122 | @babel/code-frame@7.29.7, @babel/compat-data@7.29.7, @babel/core@7.29.13, @babel/generator@7.29.15 … |
| Apache-2.0 | 10 | @cloudflare/workerd-linux-64@1.20261109.1, @dimforge/rapier3d-compat@0.12.0, @img/sharp-linux-x64@0.35.5, @img/sharp-linuxmusl-x64@0.35.5 … |
| ISC | 6 | electron-to-chromium@1.5.495, lru-cache@5.1.1, picocolors@1.1.1, semver@6.3.2 … |
| UNKNOWN | 4 | @aiw/protocol@0.1.0, @aiw/sdk@0.1.0, @aiw/web@0.1.0, @aiw/worker@0.1.0 |
| MIT OR Apache-2.0 | 4 | @cloudflare/kv-asset-handler@0.5.0, @cloudflare/unenv-preset@2.16.2, @cloudflare/workers-types@5.20261109.1, wrangler@4.159.0 |
| LGPL-3.0-or-later | 2 | @img/sharp-libvips-linux-x64@1.3.4, @img/sharp-libvips-linuxmusl-x64@1.3.4 |
| BSD-3-Clause | 2 | @webgpu/types@0.1.74, source-map-js@1.2.4 |
| MPL-2.0 | 2 | lightningcss@1.33.0, lightningcss-linux-x64-gnu@1.33.0 |
| Apache-2.0 AND LGPL-3.0-or-later AND MIT | 1 | @img/sharp-wasm32@0.35.5 |
| CC0-1.0 | 1 | @speed-highlight/core@1.2.24 |
| CC-BY-4.0 | 1 | caniuse-lite@1.0.30001828 |
| (MPL-2.0 OR Apache-2.0) | 1 | dompurify@3.2.7 |
| 0BSD | 1 | tslib@2.9.1 |

비허용 가능성 점검: UNKNOWN, LGPL-3.0-or-later, Apache-2.0 AND LGPL-3.0-or-later AND MIT (UNKNOWN은 package.json에 license 필드가 없는 경우 — 개별 확인 필요)

해설 (수동 확인, `npm ls`):
- UNKNOWN 4개는 이 저장소 자체 워크스페이스 패키지(@aiw/*)입니다.
- LGPL-3.0 `@img/sharp-*`(libvips)는 `wrangler → miniflare`의 **개발 도구 전용** 의존성이며 배포되는 Worker/웹 번들에 포함되지 않습니다.
- MPL-2.0 `lightningcss`는 Vite 빌드 도구(개발 전용)입니다.
- `dompurify`(MPL-2.0 OR Apache-2.0)는 Monaco 편집기 번들에 포함되며 Apache-2.0을 선택할 수 있습니다.
- CC-BY-4.0 `caniuse-lite`는 빌드 시 브라우저 데이터(개발 전용)입니다.

## Rust crates (clients/Cargo.lock, 180개)

adler2 2.0.1, aho-corasick 1.1.5, aiw-bridge 0.1.0, aiw-cli 0.1.0, aiw-client 0.1.0, anstream 1.0.0, anstyle 1.0.14, anstyle-parse 1.0.0, anstyle-query 1.1.5, anstyle-wincon 3.0.11, anyhow 1.0.105, base64 0.22.1, bitflags 2.13.2, block-buffer 0.10.4, block2 0.6.2, byteorder 1.5.0, cc 1.11.3, cfg-if 1.0.5, cfg_aliases 0.2.2, clap 4.6.10, clap_builder 4.6.10, clap_derive 4.6.9, clap_lex 1.1.2, colorchoice 1.0.5, core-foundation 0.9.4, core-foundation 0.10.1, core-foundation-sys 0.8.7, cpufeatures 0.2.17, crc32fast 1.5.6, crypto-common 0.1.7, ctrlc 3.5.3, digest 0.10.7, dirs 5.0.1, dirs-sys 0.4.1, dispatch2 0.3.1, displaydoc 0.2.7, errno 0.3.15, fastrand 2.5.0, find-msvc-tools 0.1.15, flate2 1.1.11, form_urlencoded 1.2.3, generic-array 0.14.7, getrandom 0.2.17, getrandom 0.4.3, heck 0.5.0, hex 0.4.3, icu_collections 2.4.0, icu_locale_core 2.4.0, icu_normalizer 2.4.0, icu_normalizer_data 2.4.0, icu_properties 2.4.0, icu_properties_data 2.4.0, icu_provider 2.4.0, idna 1.1.0, idna_adapter 1.2.2, is_terminal_polyfill 1.70.2, itoa 1.0.19, keyring 3.6.3, libc 0.2.191, libredox 0.1.25, linux-keyutils 0.2.5, linux-raw-sys 0.12.1, litemap 0.8.3, log 0.4.35, memchr 2.8.3, miniz_oxide 0.9.1, nix 0.32.0, ntapi 0.4.3, objc2 0.6.5, objc2-encode 4.1.0, once_cell 1.21.4, once_cell_polyfill 1.70.2, option-ext 0.2.0, percent-encoding 2.3.2, potential_utf 0.1.6, ppv-lite86 0.2.21, proc-macro2 1.0.107, quote 1.0.47, r-efi 6.0.0, rand 0.8.8, rand_chacha 0.3.1, rand_core 0.6.4, redox_users 0.4.6, regex 1.13.2, regex-automata 0.4.19, regex-syntax 0.8.12, ring 0.17.14, rpassword 7.5.5, rtoolbox 0.0.6, rustix 1.1.6, rustls 0.23.46, rustls-pki-types 1.16.0, rustls-webpki 0.103.17, security-framework 2.11.1, security-framework 3.7.0, security-framework-sys 2.17.0, serde 1.0.229, serde_core 1.0.229, serde_derive 1.0.229, serde_json 1.0.154, sha2 0.10.9, shlex 2.0.1, simd-adler32 0.3.10, smallvec 1.16.6, stable_deref_trait 1.2.1, strsim 0.11.1, subtle 2.6.1, syn 2.0.119, syn 3.0.10, synstructure 0.14.0, sysinfo 0.32.1, tempfile 3.27.0, thiserror 1.0.69, thiserror-impl 1.0.69, tinystr 0.8.5, typenum 1.20.1, unicode-ident 1.0.27, untrusted 0.9.0, ureq 2.12.1, url 2.5.9, utf8_iter 1.1.0, utf8parse 0.2.2, utf_types 1.0.0, version_check 0.9.5, wasi 0.11.1+wasi-snapshot-preview1, webpki-roots 0.26.11, webpki-roots 1.0.12, winapi 0.3.9, winapi-i686-pc-windows-gnu 0.4.0, winapi-x86_64-pc-windows-gnu 0.4.0, windows 0.57.0, windows-core 0.57.0, windows-implement 0.57.0, windows-interface 0.57.0, windows-link 0.2.1, windows-result 0.1.2, windows-sys 0.48.0, windows-sys 0.52.0, windows-sys 0.59.0, windows-sys 0.60.2, windows-sys 0.61.2, windows-targets 0.48.5, windows-targets 0.52.6, windows-targets 0.53.5, windows_aarch64_gnullvm 0.48.5, windows_aarch64_gnullvm 0.52.6, windows_aarch64_gnullvm 0.53.1, windows_aarch64_msvc 0.48.5, windows_aarch64_msvc 0.52.6, windows_aarch64_msvc 0.53.1, windows_i686_gnu 0.48.5, windows_i686_gnu 0.52.6, windows_i686_gnu 0.53.1, windows_i686_gnullvm 0.52.6, windows_i686_gnullvm 0.53.1, windows_i686_msvc 0.48.5, windows_i686_msvc 0.52.6, windows_i686_msvc 0.53.1, windows_x86_64_gnu 0.48.5, windows_x86_64_gnu 0.52.6, windows_x86_64_gnu 0.53.1, windows_x86_64_gnullvm 0.48.5, windows_x86_64_gnullvm 0.52.6, windows_x86_64_gnullvm 0.53.1, windows_x86_64_msvc 0.48.5, windows_x86_64_msvc 0.52.6, windows_x86_64_msvc 0.53.1, writeable 0.6.4, yoke 0.8.4, yoke-derive 0.8.4, zerocopy 0.8.66, zerocopy-derive 0.8.66, zerofrom 0.1.8, zerofrom-derive 0.1.8, zeroize 1.9.2, zerotrie 0.2.5, zerovec 0.11.9, zerovec-derive 0.11.7, zlib-rs 0.6.9, zmij 1.0.23
