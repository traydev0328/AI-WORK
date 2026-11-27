#!/usr/bin/env node
// Generates docs/LICENSES.md from installed npm packages (production dependency closure) and Cargo.lock crates.
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
const root = new URL('..', import.meta.url).pathname;
const seen = new Map();
function walk(dir) {
  if (!existsSync(dir)) return;
  for (const n of readdirSync(dir)) {
    if (n.startsWith('.')) continue;
    if (n.startsWith('@')) { walk(join(dir, n)); continue; }
    const pj = join(dir, n, 'package.json');
    if (!existsSync(pj)) continue;
    try { const p = JSON.parse(readFileSync(pj, 'utf8')); if (p.name && !seen.has(p.name)) seen.set(p.name, { v: p.version, l: typeof p.license === 'string' ? p.license : p.license?.type ?? (p.licenses?.[0]?.type ?? 'UNKNOWN') }); } catch { /* skip */ }
  }
}
walk(join(root, 'node_modules'));
const lock = existsSync(join(root, 'clients/Cargo.lock')) ? readFileSync(join(root, 'clients/Cargo.lock'), 'utf8') : '';
const crates = [...lock.matchAll(/name = "([^"]+)"\nversion = "([^"]+)"/g)].map((m) => `${m[1]} ${m[2]}`);
const byLic = {};
for (const [n, x] of seen) (byLic[x.l] ??= []).push(`${n}@${x.v}`);
let md = `# LICENSES\n\n생성: \`node scripts/licenses.mjs\` (${new Date().toISOString().slice(0, 10)}).\n\n- 프로젝트 자체: UNLICENSED (개인 소유, 비공개). 재배포 전 소유자 결정 필요.\n- 폰트: 시스템 폰트만 사용(번들 폰트 없음). 아이콘: 자체 제작 SVG. AI 제공업체 로고·상표 미사용(기하학적 에이전트 아이콘).\n- 3D 사무실: three.js로 런타임 생성한 기하 도형만 사용(외부 모델·텍스처 없음).\n- Android/Rust/Tauri 의존성 라이선스는 각 lockfile 기준이며 아래 crate 목록은 이름·버전만 표기합니다(라이선스 문자열 확인은 \`cargo license\` 권장 — 미실행).\n\n## npm 패키지 (node_modules 설치본, 라이선스별 개수)\n\n| License | Count | 예시 |\n|---|---|---|\n`;
for (const [l, arr] of Object.entries(byLic).sort((a, b) => b[1].length - a[1].length)) md += `| ${l} | ${arr.length} | ${arr.slice(0, 4).join(', ')}${arr.length > 4 ? ' …' : ''} |\n`;
md += `\n비허용 가능성 점검: ${Object.keys(byLic).filter((l) => /GPL|AGPL|SSPL|UNKNOWN/i.test(l)).join(', ') || '없음'} (UNKNOWN은 package.json에 license 필드가 없는 경우 — 개별 확인 필요)\n\n해설 (수동 확인, \`npm ls\`):\n- UNKNOWN 4개는 이 저장소 자체 워크스페이스 패키지(@aiw/*)입니다.\n- LGPL-3.0 \`@img/sharp-*\`(libvips)는 \`wrangler → miniflare\`의 **개발 도구 전용** 의존성이며 배포되는 Worker/웹 번들에 포함되지 않습니다.\n- MPL-2.0 \`lightningcss\`는 Vite 빌드 도구(개발 전용)입니다.\n- \`dompurify\`(MPL-2.0 OR Apache-2.0)는 Monaco 편집기 번들에 포함되며 Apache-2.0을 선택할 수 있습니다.\n- CC-BY-4.0 \`caniuse-lite\`는 빌드 시 브라우저 데이터(개발 전용)입니다.\n\n## Rust crates (clients/Cargo.lock, ${crates.length}개)\n\n${crates.join(', ')}\n`;
writeFileSync(join(root, 'docs/LICENSES.md'), md);
console.log('npm packages', seen.size, 'crates', crates.length, 'licenses', Object.keys(byLic).join(','));
