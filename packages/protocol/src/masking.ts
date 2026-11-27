/**
 * Best-effort secret masking for logs, terminal output and error details.
 * Detection is never assumed to be complete (spec §9.3) — masking is a
 * defence-in-depth layer, secrets must not be printed in the first place.
 */
const PATTERNS: RegExp[] = [
  /AIW_(?:INV|KEY|AT|RT|REG|DEV|OWN|PAIR|TKT|MCP|OAC)_[A-Za-z0-9_-]{16,}/g,
  /gh[pousr]_[A-Za-z0-9]{30,}/g,
  /github_pat_[A-Za-z0-9_]{40,}/g,
  /sk-[A-Za-z0-9_-]{20,}/g,
  /xox[abprs]-[A-Za-z0-9-]{10,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /(?<=(?:password|passwd|secret|token|api[_-]?key)\s*[=:]\s*["']?)[^\s"']{6,}/gi,
  /(?<=Bearer\s)[A-Za-z0-9._~+/-]{16,}=*/g,
];

export function maskSecrets(text: string, extra: readonly string[] = []): { text: string; masked: number } {
  let masked = 0;
  let out = text;
  for (const s of extra) {
    if (s && s.length >= 6 && out.includes(s)) {
      masked += out.split(s).length - 1;
      out = out.split(s).join('«masked»');
    }
  }
  for (const re of PATTERNS) {
    out = out.replace(re, () => {
      masked++;
      return '«masked»';
    });
  }
  return { text: out, masked };
}
