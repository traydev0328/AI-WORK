/**
 * Workspace virtual path normalisation (spec §9.1). Rejects absolute paths,
 * traversal, drive letters, UNC, NUL/control chars, Windows reserved names,
 * alternate data streams and trailing dots/spaces (Windows aliasing).
 * Symlink/junction escapes are enforced additionally on the PC Bridge,
 * which resolves real paths on disk.
 */
import { ApiError } from './errors';

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

export function normalizeWorkspacePath(input: string): string {
  if (typeof input !== 'string' || input.length === 0) throw new ApiError('PATH_REJECTED', 'path is required');
  if (input.length > 1024) throw new ApiError('PATH_REJECTED', 'path is too long');
  if (/[\u0000-\u001f\u007f]/.test(input)) throw new ApiError('PATH_REJECTED', 'path contains control characters');
  if (input.startsWith('/') || input.startsWith('\\') || /^[a-zA-Z]:/.test(input) || input.startsWith('~')) {
    throw new ApiError('PATH_REJECTED', 'absolute paths are not allowed');
  }
  const parts = input.replace(/\\/g, '/').split('/');
  const out: string[] = [];
  for (const raw of parts) {
    if (raw === '' || raw === '.') continue;
    if (raw === '..') throw new ApiError('PATH_REJECTED', 'path traversal is not allowed');
    if (raw.includes(':')) throw new ApiError('PATH_REJECTED', 'alternate data streams / drive specifiers are not allowed');
    if (/[<>"|?*]/.test(raw)) throw new ApiError('PATH_REJECTED', 'path contains reserved characters');
    if (/[. ]$/.test(raw)) throw new ApiError('PATH_REJECTED', 'path segments must not end with a dot or space');
    if (WINDOWS_RESERVED.test(raw)) throw new ApiError('PATH_REJECTED', 'reserved device name');
    if (raw.length > 255) throw new ApiError('PATH_REJECTED', 'path segment is too long');
    out.push(raw);
  }
  if (out.length === 0) throw new ApiError('PATH_REJECTED', 'path is empty');
  if (out.length > 64) throw new ApiError('PATH_REJECTED', 'path is too deep');
  return out.join('/');
}

/** Glob matching for allowed_paths (supports **, *, ?). */
export function globMatch(pattern: string, path: string): boolean {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        re += '.*';
        i++;
        if (pattern[i + 1] === '/') i++;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`).test(path);
}

const TEXT_EXT = /\.(txt|md|markdown|json|jsonc|ya?ml|toml|ini|cfg|conf|xml|html?|css|scss|less|js|mjs|cjs|jsx|ts|tsx|vue|svelte|py|rs|go|java|kt|kts|gradle|c|h|cc|cpp|hpp|cs|swift|rb|php|sh|bash|ps1|bat|cmd|sql|graphql|proto|env\.example|gitignore|dockerfile|makefile|lock|csv|tsv|svg|log|ndjson|jsonl)$/i;
export function isTextPath(path: string): boolean {
  const base = path.split('/').pop() ?? '';
  return TEXT_EXT.test(base) || /^(Dockerfile|Makefile|LICENSE|README|\.gitignore|\.editorconfig|\.nvmrc)$/i.test(base);
}

export function languageOf(path: string): string {
  const ext = (path.split('.').pop() ?? '').toLowerCase();
  const map: Record<string, string> = {
    ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', json: 'json', md: 'markdown',
    py: 'python', rs: 'rust', go: 'go', java: 'java', kt: 'kotlin', kts: 'kotlin', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', hpp: 'cpp', cs: 'csharp',
    html: 'html', htm: 'html', css: 'css', scss: 'scss', yaml: 'yaml', yml: 'yaml', toml: 'ini', sql: 'sql', sh: 'shell', ps1: 'powershell', xml: 'xml', svg: 'xml',
  };
  return map[ext] ?? 'plaintext';
}
