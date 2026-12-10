// Bundles themes/builtin/*.json into one array (used by the Theme Lab and handy for forks).
// Usage: node themes/tools/bundle.mjs [outFile]   (default: themes/lab/builtin-themes.json)
// The Windows engine embeds the individual files directly and the Android build concatenates them itself (no Node needed).
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = path.join(root, 'builtin');
const out = process.argv[2] || path.join(root, 'lab', 'builtin-themes.json');
const ids = new Set(), all = [];
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
  const t = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(t.themeId || '')) throw new Error(`${f}: bad themeId`);
  if (ids.has(t.themeId)) throw new Error(`${f}: duplicate themeId ${t.themeId}`);
  ids.add(t.themeId); all.push(t);
}
fs.writeFileSync(out, JSON.stringify(all));
console.log(`bundled ${all.length} themes → ${path.relative(process.cwd(), out)}`);
