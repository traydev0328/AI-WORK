/** Workspaces, versioned files, content-addressed objects, chunked uploads, artifacts, download tickets, Yjs documents. */
import * as Y from 'yjs';
import { ApiError, globMatch, isTextPath, languageOf, newProjectScopedId, normalizeWorkspacePath, v, vId, sha256Pattern, DATA_CLASSES, type DataClass } from '@aiw/protocol';
import type { AuthCtx } from '../env';
import { clampInt, decodeCursor, encodeCursor, gunzip, gzip, hmac, json, nowIso, parseJson, randomToken, sha256 } from '../lib/util';
import { actorOf, require, type Handler, type P } from './ctx';

const CHUNK = 512 * 1024;
const MAX_FILE = 8 * 1024 * 1024;
const MAX_TEXT_EDIT = 2 * 1024 * 1024;
const MAX_UPLOAD = 32 * 1024 * 1024;
const MAX_PART = 1024 * 1024;
const MAX_DOC_UPDATE = 256 * 1024;

// ───────────── objects ─────────────
export function storageUsed(p: P): number {
  const objects = p.sql.scalar<number>('SELECT COALESCE(SUM(stored_size),0) FROM objects') ?? 0;
  const pending = p.sql.scalar<number>("SELECT COALESCE(SUM(size),0) FROM uploads WHERE state='OPEN' AND expires_at > ?", Date.now()) ?? 0;
  return objects + pending;
}
function quota(p: P): number {
  return p.sql.scalar<number>('SELECT storage_quota_bytes FROM project LIMIT 1') ?? 1024 ** 3;
}
export function checkQuota(p: P, additional: number): void {
  const used = storageUsed(p);
  if (used + additional > quota(p)) { p.count('quota_blocked'); throw new ApiError('QUOTA_EXCEEDED', '프로젝트 저장 한도를 초과합니다. 기존 데이터는 보호되며 새 객체는 저장되지 않았습니다.', { used, quota: quota(p), requested: additional }); }
}

export async function putObject(p: P, bytes: Uint8Array, dataClass: DataClass, opts: { compressible?: boolean } = {}): Promise<{ object_id: string; sha256: string; size: number; deduplicated: boolean; stored_size: number; compression: string }> {
  const hash = sha256(bytes);
  const existing = p.sql.one<{ id: string; size: number; stored_size: number; compression: string }>('SELECT id, size, stored_size, compression FROM objects WHERE sha256=?', hash);
  if (existing) {
    p.sql.run('UPDATE objects SET refcount=refcount+1 WHERE id=?', existing.id);
    p.count('dedup_saved_bytes', existing.size);
    return { object_id: existing.id, sha256: hash, size: existing.size, deduplicated: true, stored_size: existing.stored_size, compression: existing.compression };
  }
  let stored = bytes;
  let compression = 'none';
  if (opts.compressible !== false && bytes.byteLength > 256) {
    const gz = await gzip(bytes);
    if (gz.byteLength < bytes.byteLength * 0.9) { stored = gz; compression = 'gzip'; p.count('compress_saved_bytes', bytes.byteLength - gz.byteLength); }
  }
  checkQuota(p, stored.byteLength);
  const id = newProjectScopedId('object', p.projectId);
  const chunks = Math.max(1, Math.ceil(stored.byteLength / CHUNK));
  try {
    p.sql.tx(() => {
      p.sql.run("INSERT INTO objects(id,sha256,size,stored_size,compression,chunks,data_class,refcount,state,created_at) VALUES(?,?,?,?,?,?,?,1,'VERIFIED',?)", id, hash, bytes.byteLength, stored.byteLength, compression, chunks, dataClass, nowIso());
      for (let i = 0; i < chunks; i++) p.sql.run('INSERT INTO object_chunks(object_id,idx,data) VALUES(?,?,?)', id, i, stored.subarray(i * CHUNK, (i + 1) * CHUNK));
    });
  } catch (e) {
    // concurrent insert of identical content → dedup
    const again = p.sql.one<{ id: string; size: number; stored_size: number; compression: string }>('SELECT id, size, stored_size, compression FROM objects WHERE sha256=?', hash);
    if (!again) throw e;
    p.sql.run('UPDATE objects SET refcount=refcount+1 WHERE id=?', again.id);
    return { object_id: again.id, sha256: hash, size: again.size, deduplicated: true, stored_size: again.stored_size, compression: again.compression };
  }
  return { object_id: id, sha256: hash, size: bytes.byteLength, deduplicated: false, stored_size: stored.byteLength, compression };
}

export async function getObject(p: P, id: string): Promise<{ bytes: Uint8Array; sha256: string; size: number }> {
  const o = p.sql.one<{ id: string; sha256: string; size: number; compression: string; chunks: number }>('SELECT * FROM objects WHERE id=?', id);
  if (!o) throw new ApiError('NOT_FOUND', 'object not found');
  const parts = p.sql.all<{ data: ArrayBuffer }>('SELECT data FROM object_chunks WHERE object_id=? ORDER BY idx', id);
  if (parts.length !== o.chunks) throw new ApiError('INTEGRITY_FAILED', 'object chunks missing');
  const total = parts.reduce((n, x) => n + x.data.byteLength, 0);
  const buf = new Uint8Array(total);
  let off = 0;
  for (const x of parts) { buf.set(new Uint8Array(x.data), off); off += x.data.byteLength; }
  const bytes = o.compression === 'gzip' ? await gunzip(buf, o.size + 1024) : buf;
  const h = sha256(bytes);
  if (h !== o.sha256) { p.count('integrity_failures'); throw new ApiError('INTEGRITY_FAILED', 'stored object hash mismatch', { expected: o.sha256, observed: h }); }
  return { bytes, sha256: h, size: o.size };
}

export function releaseObject(p: P, id: string | null): void {
  if (!id) return;
  p.sql.run('UPDATE objects SET refcount=MAX(0,refcount-1) WHERE id=?', id);
}
/** Garbage collection: reference count separate from deletion; only unreferenced objects are purged. */
export function gcObjects(p: P): number {
  const dead = p.sql.all<{ id: string }>("SELECT o.id FROM objects o WHERE o.refcount=0 AND NOT EXISTS (SELECT 1 FROM file_versions fv WHERE fv.object_id=o.id) AND NOT EXISTS (SELECT 1 FROM artifacts a WHERE a.object_id=o.id) AND NOT EXISTS (SELECT 1 FROM snapshots s WHERE s.object_id=o.id) LIMIT 100");
  for (const d of dead) p.sql.tx(() => { p.sql.run('DELETE FROM object_chunks WHERE object_id=?', d.id); p.sql.run('DELETE FROM objects WHERE id=?', d.id); });
  return dead.length;
}

// ───────────── line diff (LCS) ─────────────
export function lineDiff(a: string, b: string): { hunks: { op: ' ' | '+' | '-'; line: string; a?: number; b?: number }[]; added: number; removed: number; truncated: boolean } {
  const A = a.split('\n'), B = b.split('\n');
  if (A.length * B.length > 9_000_000) return { hunks: [], added: B.length, removed: A.length, truncated: true };
  const n = A.length, m = B.length;
  const dp = new Int32Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i * (m + 1) + j] = A[i] === B[j] ? dp[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(dp[(i + 1) * (m + 1) + j], dp[i * (m + 1) + j + 1]);
  const out: { op: ' ' | '+' | '-'; line: string; a?: number; b?: number }[] = [];
  let i = 0, j = 0, added = 0, removed = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { out.push({ op: ' ', line: A[i], a: i + 1, b: j + 1 }); i++; j++; }
    else if (dp[(i + 1) * (m + 1) + j] >= dp[i * (m + 1) + j + 1]) { out.push({ op: '-', line: A[i], a: i + 1 }); i++; removed++; }
    else { out.push({ op: '+', line: B[j], b: j + 1 }); j++; added++; }
  }
  while (i < n) { out.push({ op: '-', line: A[i], a: i + 1 }); i++; removed++; }
  while (j < m) { out.push({ op: '+', line: B[j], b: j + 1 }); j++; added++; }
  return { hunks: out, added, removed, truncated: false };
}

// ───────────── workspaces & files ─────────────
interface FileRow { id: string; workspace_id: string; path: string; version: number; object_id: string | null; sha256: string | null; size: number; is_text: number; state: string; updated_by: string; updated_at: string }
function fileView(f: FileRow) {
  return { id: f.id, path: f.path, version: f.version, sha256: f.sha256, size: f.size, is_text: !!f.is_text, language: languageOf(f.path), state: f.state, updated_by: f.updated_by, updated_at: f.updated_at, editable: !!f.is_text && f.size <= MAX_TEXT_EDIT };
}
function loadWorkspace(p: P, id: string) {
  const w = p.sql.one<{ id: string; task_id: string | null; state: string }>('SELECT * FROM workspaces WHERE id=?', id);
  if (!w) throw new ApiError('NOT_FOUND', 'workspace not found');
  return w;
}
function enforcePathScope(p: P, ctx: AuthCtx, ws: { task_id: string | null }, path: string): void {
  if (ctx.principal.kind === 'owner' || !ws.task_id) return;
  const t = p.sql.one<{ allowed_paths_json: string; assignee_id: string | null }>('SELECT allowed_paths_json, assignee_id FROM tasks WHERE id=?', ws.task_id);
  const allowed = parseJson<string[]>(t?.allowed_paths_json, []);
  if (allowed.length && !allowed.some((g) => globMatch(g, path))) {
    p.count('path_violations');
    throw new ApiError('PATH_REJECTED', '작업에 허용된 경로(allowed_paths) 밖의 파일입니다.', { path, allowed });
  }
}

async function writeFile(p: P, ctx: AuthCtx, wsId: string, path: string, bytes: Uint8Array, expectedVersion: number | null, op = 'write'): Promise<{ file: ReturnType<typeof fileView>; conflict?: Record<string, unknown> }> {
  if (bytes.byteLength > MAX_FILE) throw new ApiError('PAYLOAD_TOO_LARGE', `file exceeds ${MAX_FILE} bytes; use chunked uploads for large binaries`);
  const isText = isTextPath(path) && !bytes.includes(0);
  const cur = p.sql.one<FileRow>('SELECT * FROM files WHERE workspace_id=? AND path=?', wsId, path);
  const curVersion = cur && cur.state === 'ACTIVE' ? cur.version : null;
  if (curVersion !== expectedVersion && !(cur?.state === 'DELETED' && expectedVersion === null)) {
    if (isText || !cur) throw new ApiError('VERSION_CONFLICT', '파일이 다른 주체에 의해 변경되었습니다. 최신 버전을 불러와 병합하세요.', { current_version: curVersion, current_sha256: cur?.sha256 ?? null, path });
    // binary conflict: preserve both versions (no last-writer-wins)
    const dot = path.lastIndexOf('.');
    const conflictPath = `${dot > path.lastIndexOf('/') ? path.slice(0, dot) : path}.conflict-${ctx.principal.id.slice(-6)}-${Date.now()}${dot > path.lastIndexOf('/') ? path.slice(dot) : ''}`;
    const saved = await writeFile(p, ctx, wsId, conflictPath, bytes, null, 'conflict_copy');
    const cid = newProjectScopedId('file', p.projectId);
    p.sql.run('INSERT INTO sync_conflicts(id,resource_id,path,left_version,right_object_id,conflict_path,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?)', cid, cur.id, path, cur.version, saved.file.sha256 ?? '', conflictPath, ctx.principal.id, nowIso());
    p.emit('file.conflict', actorOf(ctx), { workspace_id: wsId, path, conflict_path: conflictPath, current_version: cur.version });
    return { file: fileView(cur), conflict: { id: cid, preserved: true, original_path: path, original_version: cur.version, conflict_path: conflictPath, conflict_file: saved.file } };
  }
  const obj = await putObject(p, bytes, 'SOURCE', { compressible: isText });
  const res = p.sql.tx(() => {
    const again = p.sql.one<FileRow>('SELECT * FROM files WHERE workspace_id=? AND path=?', wsId, path);
    if ((again?.state === 'ACTIVE' ? again.version : null) !== curVersion) { releaseObject(p, obj.object_id); throw new ApiError('VERSION_CONFLICT', 'concurrent write; retry with the latest version', { current_version: again?.version ?? null }); }
    const now = nowIso();
    let id: string;
    let version: number;
    if (again) {
      id = again.id;
      version = again.version + 1;
      p.sql.run("UPDATE files SET version=?, object_id=?, sha256=?, size=?, is_text=?, state='ACTIVE', updated_by=?, updated_at=? WHERE id=?", version, obj.object_id, obj.sha256, obj.size, isText ? 1 : 0, ctx.principal.id, now, id);
    } else {
      id = newProjectScopedId('file', p.projectId);
      version = 1;
      p.sql.run("INSERT INTO files(id,workspace_id,path,version,object_id,sha256,size,is_text,state,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?,'ACTIVE',?,?)", id, wsId, path, 1, obj.object_id, obj.sha256, obj.size, isText ? 1 : 0, ctx.principal.id, now);
    }
    p.sql.run('INSERT INTO file_versions(file_id,version,object_id,sha256,size,actor_id,op,created_at) VALUES(?,?,?,?,?,?,?,?)', id, version, obj.object_id, obj.sha256, obj.size, ctx.principal.id, op, now);
    const f = p.sql.one<FileRow>('SELECT * FROM files WHERE id=?', id)!;
    p.emit('file.saved', actorOf(ctx), { workspace_id: wsId, path, version, sha256: obj.sha256, size: obj.size, deduplicated: obj.deduplicated, op });
    return { file: fileView(f) };
  });
  return res;
}

function decodeContent(b: { content?: string; content_base64?: string }): Uint8Array {
  if (b.content !== undefined) return new TextEncoder().encode(b.content);
  if (b.content_base64 !== undefined) {
    try { return new Uint8Array(Buffer.from(b.content_base64, 'base64')); } catch { throw new ApiError('VALIDATION_FAILED', 'invalid base64'); }
  }
  throw new ApiError('VALIDATION_FAILED', 'content or content_base64 is required');
}

// ───────────── Yjs documents ─────────────
const docCache = new Map<string, { doc: Y.Doc; seq: number }>();
function loadDoc(p: P, id: string): { doc: Y.Doc; seq: number; row: Record<string, unknown> } {
  const row = p.sql.one<Record<string, unknown>>('SELECT * FROM documents WHERE id=?', id);
  if (!row) throw new ApiError('NOT_FOUND', 'document not found');
  const cached = docCache.get(id);
  if (cached && cached.seq === row.last_seq) return { ...cached, row };
  const doc = new Y.Doc();
  if (row.snapshot) Y.applyUpdate(doc, new Uint8Array(row.snapshot as ArrayBuffer));
  for (const u of p.sql.all<{ data: ArrayBuffer }>('SELECT data FROM document_updates WHERE document_id=? AND seq > ? ORDER BY seq', id, row.snapshot_seq as number)) Y.applyUpdate(doc, new Uint8Array(u.data));
  const entry = { doc, seq: row.last_seq as number };
  docCache.set(id, entry);
  return { ...entry, row };
}

export const fileHandlers: Record<string, Handler> = {
  'workspaces.create': (p, ctx, a) => {
    const b = v.object({ title: v.string({ min: 1, max: 120 }), task_id: v.optional(vId()), branch: v.optional(v.string({ max: 200 })), base_sha: v.optional(v.string({ max: 64 })), worker_id: v.optional(vId()) }).parse(a.body);
    if (b.task_id && !p.sql.one('SELECT id FROM tasks WHERE id=?', b.task_id)) throw new ApiError('NOT_FOUND', 'task not found');
    const id = newProjectScopedId('workspace', p.projectId);
    p.sql.run("INSERT INTO workspaces(id,title,task_id,agent_id,branch,base_sha,worker_id,state,created_by,created_at) VALUES(?,?,?,?,?,?,?,'ACTIVE',?,?)", id, b.title, b.task_id ?? null, ctx.principal.kind === 'agent' ? ctx.principal.id : null, b.branch ?? null, b.base_sha ?? null, b.worker_id ?? null, ctx.principal.id, nowIso());
    p.emit('workspace.created', actorOf(ctx), { workspace_id: id, title: b.title, task_id: b.task_id ?? null });
    return p.sql.one('SELECT * FROM workspaces WHERE id=?', id);
  },
  'workspaces.list': (p) => p.sql.all("SELECT w.*, (SELECT COUNT(*) FROM files f WHERE f.workspace_id=w.id AND f.state='ACTIVE') AS file_count, (SELECT COALESCE(SUM(size),0) FROM files f WHERE f.workspace_id=w.id AND f.state='ACTIVE') AS bytes FROM workspaces w WHERE state='ACTIVE' ORDER BY created_at"),
  'files.list': (p, ctx, a) => {
    if (a.query.path) return fileHandlers['files.get'](p, ctx, a);
    loadWorkspace(p, a.params.workspace_id);
    const limit = clampInt(a.query.limit, 1, 1000, 500);
    const c = decodeCursor<{ after: string }>(a.query.cursor);
    const prefix = a.query.prefix ? normalizeWorkspacePath(a.query.prefix) + '/' : '';
    const rows = p.sql.all<FileRow>("SELECT * FROM files WHERE workspace_id=? AND state='ACTIVE' AND path > ? AND path LIKE ? ORDER BY path LIMIT ?", a.params.workspace_id, c?.after ?? '', prefix.replace(/[%_]/g, '') + '%', limit + 1);
    const items = rows.slice(0, limit);
    return { items: items.map(fileView), next_cursor: rows.length > limit ? encodeCursor({ after: items[items.length - 1].path }) : null };
  },
  'files.get': async (p, _ctx, a) => {
    const ws = loadWorkspace(p, a.params.workspace_id);
    const path = normalizeWorkspacePath(a.query.path ?? '');
    const f = p.sql.one<FileRow>("SELECT * FROM files WHERE workspace_id=? AND path=? AND state='ACTIVE'", ws.id, path);
    if (!f) throw new ApiError('NOT_FOUND', 'file not found');
    let objectId = f.object_id;
    let version = f.version;
    if (a.query.version) {
      const fv = p.sql.one<{ object_id: string; version: number }>('SELECT object_id, version FROM file_versions WHERE file_id=? AND version=?', f.id, clampInt(a.query.version, 1, 1e9, 1));
      if (!fv) throw new ApiError('NOT_FOUND', 'version not found');
      objectId = fv.object_id; version = fv.version;
    }
    const meta = { ...fileView(f), version };
    if (!f.is_text || f.size > MAX_TEXT_EDIT) return { ...meta, content: null, note: 'binary or large file: download instead of opening in the editor' };
    const o = await getObject(p, objectId!);
    return { ...meta, content: new TextDecoder().decode(o.bytes) };
  },
  'files.put': async (p, ctx, a) => {
    const b = v.object({ path: v.string({ max: 1024 }), content: v.optional(v.string({ max: MAX_FILE })), content_base64: v.optional(v.string({ max: Math.ceil(MAX_FILE * 1.4) })), expected_version: v.nullable(v.int({ min: 1 })) }).parse(a.body);
    const ws = loadWorkspace(p, a.params.workspace_id);
    const path = normalizeWorkspacePath(b.path);
    enforcePathScope(p, ctx, ws, path);
    return writeFile(p, ctx, ws.id, path, decodeContent(b), b.expected_version);
  },
  'files.delete': (p, ctx, a) => {
    const b = v.object({ path: v.string({ max: 1024 }), expected_version: v.int({ min: 1 }) }).parse(a.body);
    const ws = loadWorkspace(p, a.params.workspace_id);
    const path = normalizeWorkspacePath(b.path);
    enforcePathScope(p, ctx, ws, path);
    return p.sql.tx(() => {
      const f = p.sql.one<FileRow>("SELECT * FROM files WHERE workspace_id=? AND path=? AND state='ACTIVE'", ws.id, path);
      if (!f) throw new ApiError('NOT_FOUND', 'file not found');
      if (f.version !== b.expected_version) throw new ApiError('VERSION_CONFLICT', 'file changed', { current_version: f.version });
      p.sql.run("UPDATE files SET state='DELETED', version=version+1, updated_by=?, updated_at=? WHERE id=?", ctx.principal.id, nowIso(), f.id);
      p.sql.run('INSERT INTO file_versions(file_id,version,object_id,sha256,size,actor_id,op,created_at) VALUES(?,?,?,?,?,?,?,?)', f.id, f.version + 1, f.object_id, f.sha256, f.size, ctx.principal.id, 'delete', nowIso());
      p.emit('file.deleted', actorOf(ctx), { workspace_id: ws.id, path, version: f.version + 1 });
      return { path, deleted: true, recoverable: true, version: f.version + 1 };
    });
  },
  'files.restore': async (p, ctx, a) => {
    const b = v.object({ path: v.string({ max: 1024 }), version: v.int({ min: 1 }) }).parse(a.body);
    const ws = loadWorkspace(p, a.params.workspace_id);
    const path = normalizeWorkspacePath(b.path);
    enforcePathScope(p, ctx, ws, path);
    const f = p.sql.one<FileRow>('SELECT * FROM files WHERE workspace_id=? AND path=?', ws.id, path);
    if (!f) throw new ApiError('NOT_FOUND', 'file not found');
    const fv = p.sql.one<{ object_id: string }>('SELECT object_id FROM file_versions WHERE file_id=? AND version=?', f.id, b.version);
    if (!fv) throw new ApiError('NOT_FOUND', 'version not found');
    const o = await getObject(p, fv.object_id);
    return writeFile(p, ctx, ws.id, path, o.bytes, f.state === 'ACTIVE' ? f.version : null, 'restore');
  },
  'files.rename': async (p, ctx, a) => {
    const b = v.object({ from: v.string({ max: 1024 }), to: v.string({ max: 1024 }), expected_version: v.int({ min: 1 }) }).parse(a.body);
    const ws = loadWorkspace(p, a.params.workspace_id);
    const from = normalizeWorkspacePath(b.from), to = normalizeWorkspacePath(b.to);
    enforcePathScope(p, ctx, ws, from); enforcePathScope(p, ctx, ws, to);
    const f = p.sql.one<FileRow>("SELECT * FROM files WHERE workspace_id=? AND path=? AND state='ACTIVE'", ws.id, from);
    if (!f) throw new ApiError('NOT_FOUND', 'file not found');
    if (f.version !== b.expected_version) throw new ApiError('VERSION_CONFLICT', 'file changed', { current_version: f.version });
    const o = await getObject(p, f.object_id!);
    const created = await writeFile(p, ctx, ws.id, to, o.bytes, null, 'rename');
    await fileHandlers['files.delete'](p, ctx, { ...a, body: { path: from, expected_version: f.version } });
    return created;
  },
  'files.history': (p, _ctx, a) => {
    const path = normalizeWorkspacePath(a.query.path ?? '');
    const f = p.sql.one<FileRow>('SELECT * FROM files WHERE workspace_id=? AND path=?', a.params.workspace_id, path);
    if (!f) throw new ApiError('NOT_FOUND', 'file not found');
    return p.sql.all('SELECT version, sha256, size, actor_id, op, created_at FROM file_versions WHERE file_id=? ORDER BY version DESC LIMIT 200', f.id);
  },
  'files.diff': async (p, _ctx, a) => {
    const path = normalizeWorkspacePath(a.query.path ?? '');
    const f = p.sql.one<FileRow>('SELECT * FROM files WHERE workspace_id=? AND path=?', a.params.workspace_id, path);
    if (!f) throw new ApiError('NOT_FOUND', 'file not found');
    const from = clampInt(a.query.from, 0, 1e9, Math.max(0, f.version - 1));
    const to = clampInt(a.query.to, 1, 1e9, f.version);
    const read = async (ver: number) => {
      if (ver === 0) return '';
      const fv = p.sql.one<{ object_id: string; op: string }>('SELECT object_id, op FROM file_versions WHERE file_id=? AND version=?', f.id, ver);
      if (!fv) throw new ApiError('NOT_FOUND', `version ${ver} not found`);
      if (fv.op === 'delete') return '';
      return new TextDecoder().decode((await getObject(p, fv.object_id)).bytes);
    };
    if (!f.is_text) return { path, from, to, binary: true, hunks: [] };
    return { path, from, to, ...lineDiff(await read(from), await read(to)) };
  },
  'files.search': async (p, _ctx, a) => {
    const q = v.string({ min: 1, max: 200 }).parse(a.query.q, 'q');
    const files = p.sql.all<FileRow>("SELECT * FROM files WHERE workspace_id=? AND state='ACTIVE' AND is_text=1 AND size <= ? ORDER BY path LIMIT 2000", a.params.workspace_id, 512 * 1024);
    const results: { path: string; line: number; text: string }[] = [];
    const nameHits = files.filter((f) => f.path.toLowerCase().includes(q.toLowerCase())).map((f) => f.path);
    for (const f of files) {
      if (results.length >= 200) break;
      const text = new TextDecoder().decode((await getObject(p, f.object_id!)).bytes);
      text.split('\n').forEach((line, i) => { if (results.length < 200 && line.includes(q)) results.push({ path: f.path, line: i + 1, text: line.slice(0, 300) }); });
    }
    return { query: q, file_matches: nameHits.slice(0, 100), matches: results, truncated: results.length >= 200 };
  },
  'files.conflicts': (p) => p.sql.all("SELECT * FROM sync_conflicts WHERE state='OPEN' ORDER BY created_at DESC"),
  'files.conflicts.resolve': (p, ctx, a) => {
    const b = v.object({ conflict_id: vId(), resolution: v.enum(['keep_both', 'resolved'] as const) }).parse(a.body);
    if (!p.sql.run("UPDATE sync_conflicts SET state='RESOLVED' WHERE id=? AND state='OPEN'", b.conflict_id)) throw new ApiError('NOT_FOUND', 'conflict not found');
    p.emit('file.conflict', actorOf(ctx), { conflict_id: b.conflict_id, resolved: b.resolution });
    return { id: b.conflict_id, state: 'RESOLVED' };
  },

  // ───────────── uploads / artifacts ─────────────
  'uploads.create': (p, ctx, a) => {
    const b = v.object({ name: v.string({ min: 1, max: 255 }), size: v.int({ min: 1, max: MAX_UPLOAD }), sha256: v.string({ pattern: sha256Pattern }), chunk_size: v.optional(v.int({ min: 64 * 1024, max: MAX_PART })), content_type: v.optional(v.string({ max: 120 })), data_class: v.optional(v.enum(DATA_CLASSES)) }).parse(a.body);
    if (b.data_class === 'SECRET') throw new ApiError('POLICY_BLOCKED', 'secrets must not be uploaded as objects');
    checkQuota(p, b.size);
    const id = newProjectScopedId('upload', p.projectId);
    const chunk = b.chunk_size ?? MAX_PART;
    p.sql.run("INSERT INTO uploads(id,name,size,sha256,content_type,chunk_size,parts_total,state,data_class,created_by,expires_at,created_at) VALUES(?,?,?,?,?,?,?,'OPEN',?,?,?,?)", id, b.name, b.size, b.sha256, b.content_type ?? null, chunk, Math.ceil(b.size / chunk), b.data_class ?? 'ARTIFACT', ctx.principal.id, Date.now() + 24 * 3600_000, nowIso());
    return { upload_id: id, chunk_size: chunk, parts_total: Math.ceil(b.size / chunk), expires_at: nowIso(Date.now() + 24 * 3600_000) };
  },
  'uploads.get': (p, ctx, a) => {
    const u = p.sql.one<Record<string, unknown>>('SELECT * FROM uploads WHERE id=?', a.params.upload_id);
    if (!u || (u.created_by !== ctx.principal.id && ctx.principal.kind !== 'owner')) throw new ApiError('NOT_FOUND', 'upload not found');
    const parts = p.sql.all<{ idx: number; size: number; sha256: string }>('SELECT idx, size, sha256 FROM upload_parts WHERE upload_id=? ORDER BY idx', a.params.upload_id);
    return { ...u, received_parts: parts.map((x) => x.idx), missing_parts: Array.from({ length: Number(u.parts_total) }, (_, i) => i).filter((i) => !parts.some((x) => x.idx === i)), resume_supported: true };
  },
  'uploads.part': (p, ctx, a) => {
    const u = p.sql.one<{ id: string; created_by: string; state: string; parts_total: number; chunk_size: number; size: number; expires_at: number }>('SELECT * FROM uploads WHERE id=?', a.params.upload_id);
    if (!u || u.created_by !== ctx.principal.id) throw new ApiError('NOT_FOUND', 'upload not found');
    if (u.state !== 'OPEN' || Date.now() > u.expires_at) throw new ApiError('INVALID_TRANSITION', `upload is ${u.state}`);
    const idx = clampInt(a.params.part, 0, u.parts_total - 1, -1);
    if (idx < 0 || String(idx) !== a.params.part) throw new ApiError('VALIDATION_FAILED', 'invalid part index');
    const bytes = new Uint8Array(a.raw ?? new ArrayBuffer(0));
    const expectedSize = idx === u.parts_total - 1 ? u.size - u.chunk_size * (u.parts_total - 1) : u.chunk_size;
    if (bytes.byteLength !== expectedSize) throw new ApiError('VALIDATION_FAILED', `part ${idx} must be ${expectedSize} bytes`);
    const h = sha256(bytes);
    const claimed = a.headers['x-part-sha256'];
    if (!claimed || claimed !== h) throw new ApiError('INTEGRITY_FAILED', 'part hash mismatch; re-send this part', { expected: claimed ?? null, observed: h });
    p.sql.run('INSERT INTO upload_parts(upload_id,idx,sha256,size,data) VALUES(?,?,?,?,?) ON CONFLICT(upload_id,idx) DO UPDATE SET sha256=excluded.sha256, size=excluded.size, data=excluded.data', u.id, idx, h, bytes.byteLength, bytes);
    return { upload_id: u.id, part: idx, sha256: h, received: p.sql.scalar<number>('SELECT COUNT(*) FROM upload_parts WHERE upload_id=?', u.id), parts_total: u.parts_total };
  },
  'uploads.complete': async (p, ctx, a) => {
    const b = v.object({ task_id: v.optional(vId()), job_id: v.optional(vId()), commit_sha: v.optional(v.string({ max: 64 })), platform: v.optional(v.string({ max: 40 })), format: v.optional(v.string({ max: 40 })) }).parse(a.body ?? {});
    const u = p.sql.one<{ id: string; created_by: string; state: string; parts_total: number; size: number; sha256: string; name: string; data_class: string }>('SELECT * FROM uploads WHERE id=?', a.params.upload_id);
    if (!u || u.created_by !== ctx.principal.id) throw new ApiError('NOT_FOUND', 'upload not found');
    if (u.state === 'VERIFIED') return p.sql.one('SELECT * FROM artifacts WHERE id=(SELECT artifact_id FROM uploads WHERE id=?)', u.id);
    if (u.state !== 'OPEN') throw new ApiError('INVALID_TRANSITION', `upload is ${u.state}`);
    const parts = p.sql.all<{ idx: number; data: ArrayBuffer }>('SELECT idx, data FROM upload_parts WHERE upload_id=? ORDER BY idx', u.id);
    if (parts.length !== u.parts_total) throw new ApiError('VALIDATION_FAILED', 'upload incomplete', { received: parts.length, parts_total: u.parts_total });
    const buf = new Uint8Array(u.size);
    let off = 0;
    for (const x of parts) { buf.set(new Uint8Array(x.data), off); off += x.data.byteLength; }
    const h = sha256(buf);
    if (off !== u.size || h !== u.sha256) {
      p.sql.run('UPDATE uploads SET failure=? WHERE id=?', `manifest mismatch: expected ${u.sha256} observed ${h}`, u.id);
      p.count('integrity_failures');
      throw new ApiError('INTEGRITY_FAILED', '전체 SHA-256이 manifest와 일치하지 않아 확정을 거절했습니다. 기존 객체는 변경되지 않았습니다.', { expected: u.sha256, observed: h, size: off });
    }
    const obj = await putObject(p, buf, u.data_class as DataClass, { compressible: /\.(txt|json|log|md|csv|xml|html|js|ts)$/i.test(u.name) });
    const artId = newProjectScopedId('artifact', p.projectId);
    const ext = (u.name.split('.').pop() ?? 'bin').toLowerCase();
    p.sql.tx(() => {
      p.sql.run("INSERT INTO artifacts(id,name,format,size,sha256,object_id,job_id,task_id,commit_sha,platform,signing_state,validation_state,data_class,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,'UNSIGNED','HASH_VERIFIED',?,?,?)", artId, u.name, b.format ?? ext, u.size, h, obj.object_id, b.job_id ?? null, b.task_id ?? null, b.commit_sha ?? null, b.platform ?? null, u.data_class, ctx.principal.id, nowIso());
      p.sql.run("UPDATE uploads SET state='VERIFIED', object_id=?, artifact_id=? WHERE id=?", obj.object_id, artId, u.id);
      p.sql.run('DELETE FROM upload_parts WHERE upload_id=?', u.id);
      p.emit('artifact.created', actorOf(ctx), { artifact_id: artId, name: u.name, size: u.size, sha256: h, deduplicated: obj.deduplicated });
      p.emit('upload.completed', actorOf(ctx), { upload_id: u.id, artifact_id: artId });
    });
    return { ...(p.sql.one<Record<string, unknown>>('SELECT * FROM artifacts WHERE id=?', artId) ?? {}), deduplicated: obj.deduplicated, stored_size: obj.stored_size, compression: obj.compression };
  },
  'artifacts.list': (p, _ctx, a) => {
    const limit = clampInt(a.query.limit, 1, 200, 100);
    return p.sql.all('SELECT * FROM artifacts ORDER BY created_at DESC LIMIT ?', limit);
  },
  'artifacts.get': (p, _ctx, a) => {
    const art = p.sql.one('SELECT * FROM artifacts WHERE id=?', a.params.artifact_id);
    if (!art) throw new ApiError('NOT_FOUND', 'artifact not found');
    return art;
  },
  'artifacts.ticket': (p, ctx, a) => {
    const art = p.sql.one<{ id: string }>('SELECT id FROM artifacts WHERE id=?', a.params.artifact_id);
    if (!art) throw new ApiError('NOT_FOUND', 'artifact not found');
    const key = p.projectId.slice(4);
    const ticket = randomToken(`AIW_DL_${key}_`, 24);
    const exp = Date.now() + 5 * 60_000;
    p.sql.run('INSERT INTO download_tickets(hash,artifact_id,principal_id,expires_at) VALUES(?,?,?,?)', hmac('dl', ticket), art.id, ctx.principal.id, exp);
    return { ticket, url: `/v1/downloads/${ticket}`, expires_at: nowIso(exp), single_use: true };
  },
  'artifacts.from_workspace': async (p, ctx, a) => {
    require(ctx, 'artifact.write');
    const b = v.object({ workspace_id: vId(), path: v.string({ max: 1024 }), name: v.optional(v.string({ max: 255 })) }).parse(a.body);
    const f = p.sql.one<FileRow>("SELECT * FROM files WHERE workspace_id=? AND path=? AND state='ACTIVE'", b.workspace_id, normalizeWorkspacePath(b.path));
    if (!f) throw new ApiError('NOT_FOUND', 'file not found');
    const o = await getObject(p, f.object_id!);
    const id = newProjectScopedId('artifact', p.projectId);
    p.sql.run('UPDATE objects SET refcount=refcount+1 WHERE id=?', f.object_id);
    p.sql.run("INSERT INTO artifacts(id,name,format,size,sha256,object_id,signing_state,validation_state,created_by,created_at) VALUES(?,?,?,?,?,?,'UNSIGNED','HASH_VERIFIED',?,?)", id, b.name ?? f.path.split('/').pop(), (f.path.split('.').pop() ?? 'bin').toLowerCase(), o.size, o.sha256, f.object_id, ctx.principal.id, nowIso());
    p.emit('artifact.created', actorOf(ctx), { artifact_id: id, name: b.name ?? f.path, size: o.size, sha256: o.sha256 });
    return p.sql.one('SELECT * FROM artifacts WHERE id=?', id);
  },

  // ───────────── CRDT documents ─────────────
  'documents.create': (p, ctx, a) => {
    const b = v.object({ title: v.string({ min: 1, max: 160 }), workspace_id: v.optional(vId()), path: v.optional(v.string({ max: 1024 })), initial_text: v.optional(v.string({ max: MAX_TEXT_EDIT })) }).parse(a.body);
    const path = b.path ? normalizeWorkspacePath(b.path) : null;
    if (b.workspace_id) loadWorkspace(p, b.workspace_id);
    const id = newProjectScopedId('document', p.projectId);
    const doc = new Y.Doc();
    if (b.initial_text) doc.getText('content').insert(0, b.initial_text);
    const snap = Y.encodeStateAsUpdate(doc);
    p.sql.run('INSERT INTO documents(id,title,workspace_id,path,snapshot,snapshot_seq,last_seq,created_by,created_at,updated_at) VALUES(?,?,?,?,?,0,0,?,?,?)', id, b.title, b.workspace_id ?? null, path, snap, ctx.principal.id, nowIso(), nowIso());
    return { id, title: b.title, workspace_id: b.workspace_id ?? null, path, last_seq: 0 };
  },
  'documents.list': (p) => p.sql.all('SELECT id, title, workspace_id, path, crdt_schema, last_seq, created_by, created_at, updated_at FROM documents ORDER BY updated_at DESC'),
  'documents.get': (p, _ctx, a) => {
    const { doc, seq, row } = loadDoc(p, a.params.document_id);
    return { id: row.id, title: row.title, workspace_id: row.workspace_id, path: row.path, crdt_schema: row.crdt_schema, last_seq: seq, state_base64: Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64'), text: doc.getText('content').toString() };
  },
  'documents.updates.since': (p, _ctx, a) => {
    const after = clampInt(a.query.after_seq, 0, 1e12, 0);
    const row = p.sql.one<{ snapshot_seq: number; last_seq: number }>('SELECT snapshot_seq, last_seq FROM documents WHERE id=?', a.params.document_id);
    if (!row) throw new ApiError('NOT_FOUND', 'document not found');
    if (after < row.snapshot_seq) return { resync_required: true, last_seq: row.last_seq };
    return { resync_required: false, last_seq: row.last_seq, updates: p.sql.all<{ seq: number; data: ArrayBuffer; actor_id: string }>('SELECT seq, data, actor_id FROM document_updates WHERE document_id=? AND seq > ? ORDER BY seq LIMIT 500', a.params.document_id, after).map((u) => ({ seq: u.seq, actor_id: u.actor_id, update_base64: Buffer.from(u.data).toString('base64') })) };
  },
  'documents.update': (p, ctx, a) => {
    const b = v.object({ update_base64: v.string({ min: 4, max: Math.ceil(MAX_DOC_UPDATE * 1.4) }), schema: v.optional(v.string({ max: 40 })) }).parse(a.body);
    const bytes = new Uint8Array(Buffer.from(b.update_base64, 'base64'));
    if (bytes.byteLength > MAX_DOC_UPDATE) throw new ApiError('PAYLOAD_TOO_LARGE', 'CRDT update too large');
    const { doc, row } = loadDoc(p, a.params.document_id);
    if (b.schema && b.schema !== row.crdt_schema) throw new ApiError('VALIDATION_FAILED', 'CRDT schema version mismatch');
    try { Y.applyUpdate(doc, bytes); } catch { throw new ApiError('VALIDATION_FAILED', 'invalid Yjs update'); }
    return p.sql.tx(() => {
      const seq = (row.last_seq as number) + 1;
      p.sql.run('INSERT INTO document_updates(document_id,seq,data,update_hash,actor_id,created_at) VALUES(?,?,?,?,?,?)', row.id as string, seq, bytes, sha256(bytes), ctx.principal.id, nowIso());
      p.sql.run('UPDATE documents SET last_seq=?, updated_at=? WHERE id=?', seq, nowIso(), row.id as string);
      docCache.set(row.id as string, { doc, seq });
      // compaction: snapshot + truncate log after verifying the snapshot reproduces the same text
      if (seq - (row.snapshot_seq as number) >= 200) {
        const snap = Y.encodeStateAsUpdate(doc);
        const check = new Y.Doc();
        Y.applyUpdate(check, snap);
        if (check.getText('content').toString() === doc.getText('content').toString()) {
          p.sql.run('UPDATE documents SET snapshot=?, snapshot_seq=? WHERE id=?', snap, seq, row.id as string);
          p.sql.run('DELETE FROM document_updates WHERE document_id=? AND seq <= ?', row.id as string, seq);
        }
      }
      p.emit('document.updated', actorOf(ctx), { document_id: row.id, seq, update_base64: b.update_base64, actor_id: ctx.principal.id });
      return { document_id: row.id, seq, text_length: doc.getText('content').length };
    });
  },
  'documents.checkpoint': async (p, ctx, a) => {
    const b = v.object({ expected_file_version: v.nullable(v.int({ min: 1 })) }).parse(a.body);
    const { doc, row, seq } = loadDoc(p, a.params.document_id);
    if (!row.workspace_id || !row.path) throw new ApiError('VALIDATION_FAILED', 'document is not linked to a workspace file');
    const res = await writeFile(p, ctx, row.workspace_id as string, row.path as string, new TextEncoder().encode(doc.getText('content').toString()), b.expected_file_version, 'crdt_checkpoint');
    return { ...res, document_seq: seq };
  },
};

export async function downloadByTicket(p: P, ticket: string): Promise<{ name: string; bytes: Uint8Array; sha256: string; format: string }> {
  const t = p.sql.one<{ hash: string; artifact_id: string; expires_at: number; used_at: number | null }>('SELECT * FROM download_tickets WHERE hash=?', hmac('dl', ticket));
  if (!t || t.used_at || Date.now() > t.expires_at) throw new ApiError('NOT_FOUND', 'download ticket invalid or expired');
  p.sql.run('UPDATE download_tickets SET used_at=? WHERE hash=?', Date.now(), t.hash);
  const art = p.sql.one<{ name: string; object_id: string; sha256: string; format: string }>('SELECT * FROM artifacts WHERE id=?', t.artifact_id)!;
  const o = await getObject(p, art.object_id);
  if (o.sha256 !== art.sha256) throw new ApiError('INTEGRITY_FAILED', 'artifact hash mismatch');
  return { name: art.name, bytes: o.bytes, sha256: o.sha256, format: art.format };
}
export { json as _json };
