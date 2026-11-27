/** Backups (encrypted snapshot + independent vault replica), verification, Time Machine VIEW / CLONE / RESTORE. */
import { ApiError, canonicalJson, newProjectScopedId, v, vId } from '@aiw/protocol';
import type { AuthCtx } from '../env';
import { decryptAesGcm, encryptAesGcm, gunzip, gzip, json, nowIso, parseJson, sha256 } from '../lib/util';
import { actorOf, type Handler, type P } from './ctx';
import { getObject, putObject } from './files';
import { PROJECT_MIGRATIONS } from './schema';

const SNAPSHOT_TABLES = ['rooms', 'messages', 'message_revisions', 'read_cursors', 'meetings', 'meeting_members', 'meeting_agendas', 'meeting_decisions', 'votes', 'tasks', 'task_dependencies', 'task_leases', 'task_attempts', 'checkpoints', 'handoffs', 'task_reviews', 'workspaces', 'files', 'file_versions', 'sync_conflicts', 'objects', 'artifacts', 'documents', 'document_updates', 'jobs', 'job_output', 'test_results', 'terminals', 'terminal_events', 'memory_entries', 'memory_edges', 'memory_revisions', 'deletion_tombstones', 'schedules', 'schedule_runs'];
const MAX_SNAPSHOT_BYTES = 48 * 1024 * 1024;

function encodeRow(r: Record<string, unknown>): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(r)) o[k] = val instanceof ArrayBuffer ? { $b64: Buffer.from(val).toString('base64') } : val;
  return o;
}
function decodeVal(val: unknown): string | number | null | Uint8Array {
  if (val && typeof val === 'object' && '$b64' in (val as Record<string, unknown>)) return new Uint8Array(Buffer.from((val as { $b64: string }).$b64, 'base64'));
  return val as string | number | null;
}

export async function buildSnapshot(p: P, kind: string, createdBy: string) {
  const cut = Number(p.sql.scalar('SELECT COALESCE(MAX(seq),0) FROM events'));
  const tables: Record<string, Record<string, unknown>[]> = {};
  const tableManifest: Record<string, { rows: number; sha256: string }> = {};
  let approx = 0;
  const missing: { type: string; id: string; reason: string }[] = [];
  for (const t of SNAPSHOT_TABLES) {
    const rows = p.sql.all<Record<string, unknown>>(`SELECT * FROM ${t}`).map(encodeRow);
    tables[t] = rows;
    const s = canonicalJson(rows);
    approx += s.length;
    tableManifest[t] = { rows: rows.length, sha256: sha256(s) };
  }
  const objects: Record<string, string[]> = {};
  const objectManifest: { id: string; sha256: string; size: number; included: boolean }[] = [];
  for (const o of p.sql.all<{ id: string; sha256: string; size: number; stored_size: number }>("SELECT id, sha256, size, stored_size FROM objects WHERE data_class != 'BACKUP'")) {
    if (approx + o.stored_size * 1.4 > MAX_SNAPSHOT_BYTES) { missing.push({ type: 'object', id: o.id, reason: 'snapshot size limit — copy via PC Bridge / external backup' }); objectManifest.push({ id: o.id, sha256: o.sha256, size: o.size, included: false }); continue; }
    objects[o.id] = p.sql.all<{ data: ArrayBuffer }>('SELECT data FROM object_chunks WHERE object_id=? ORDER BY idx', o.id).map((c) => Buffer.from(c.data).toString('base64'));
    approx += o.stored_size * 1.4;
    objectManifest.push({ id: o.id, sha256: o.sha256, size: o.size, included: true });
  }
  const payload = { format: 'aiw-snapshot-v1', project_id: p.projectId, schema_version: PROJECT_MIGRATIONS.length, cut_seq: cut, created_at: nowIso(), tables, objects };
  const raw = new TextEncoder().encode(JSON.stringify(payload));
  const gz = await gzip(raw);
  const key = p.env.BACKUP_ENCRYPTION_KEY;
  const keyRef = key ? 'backup-key-v1' : null;
  const blob = key ? encryptAesGcm(key, gz, keyRef!) : gz;
  const latestCommit = p.sql.one<{ submitted_commit: string }>('SELECT submitted_commit FROM tasks WHERE submitted_commit IS NOT NULL ORDER BY updated_at DESC LIMIT 1')?.submitted_commit ?? null;
  const manifest = { snapshot_kind: kind, project_id: p.projectId, cut_seq: cut, commit_sha: latestCommit, schema_version: PROJECT_MIGRATIONS.length, tables: tableManifest, objects: objectManifest, payload_sha256: sha256(raw), blob_sha256: sha256(blob), encryption: key ? 'AES-256-GCM' : 'none', key_ref: keyRef, missing_items: missing, created_by: createdBy, created_at: nowIso(), restore_order: ['schema', 'rooms', 'tasks', 'objects', 'files', 'memory', 'tombstones', 'verify'] };
  return { manifest, blob };
}

export async function decodeSnapshot(env: { BACKUP_ENCRYPTION_KEY?: string }, blob: Uint8Array, encryption: string) {
  let gz = blob;
  if (encryption === 'AES-256-GCM') {
    if (!env.BACKUP_ENCRYPTION_KEY) throw new ApiError('NOT_CONFIGURED', 'backup key not available: encrypted snapshot cannot be restored (recovery key lost ⇒ unrecoverable)');
    gz = decryptAesGcm(env.BACKUP_ENCRYPTION_KEY, blob).plaintext;
  }
  const raw = await gunzip(gz, 256 * 1024 * 1024);
  return { raw, payload: JSON.parse(new TextDecoder().decode(raw)) as { format: string; project_id: string; schema_version: number; cut_seq: number; tables: Record<string, Record<string, unknown>[]>; objects: Record<string, string[]> } };
}

/** Import a snapshot payload into this (fresh or wiped) coordinator. Applies tombstones so deleted data cannot be revived. */
export async function importPayload(p: P, payloadText: string, tombstones: { resource_type: string; resource_id: string }[]) {
  const payload = JSON.parse(payloadText) as { tables: Record<string, Record<string, unknown>[]>; objects: Record<string, string[]>; schema_version: number };
  if (payload.schema_version > PROJECT_MIGRATIONS.length) throw new ApiError('UNSUPPORTED', 'snapshot schema is newer than this server');
  const dead = new Set(tombstones.filter((t) => t.resource_type === 'memory').map((t) => t.resource_id));
  const report: Record<string, { expected: number; restored: number; excluded: number }> = {};
  p.sql.tx(() => {
    // backup objects (snapshots of this project) are preserved across an in-place restore
    p.sql.run("DELETE FROM object_chunks WHERE object_id IN (SELECT id FROM objects WHERE data_class != 'BACKUP')");
    p.sql.run('PRAGMA defer_foreign_keys = ON');
    for (const t of [...SNAPSHOT_TABLES].reverse()) p.sql.run(t === 'objects' ? "DELETE FROM objects WHERE data_class != 'BACKUP'" : `DELETE FROM ${t}`);
    if (p.sql.one("SELECT name FROM sqlite_master WHERE name='memory_fts'")) p.sql.run('DELETE FROM memory_fts');
    for (const t of SNAPSHOT_TABLES) {
      const rows = payload.tables[t] ?? [];
      let restored = 0, excluded = 0;
      for (const r of rows) {
        if ((t === 'memory_entries' && dead.has(r.id as string)) || ((t === 'memory_revisions') && dead.has(r.memory_id as string)) || (t === 'memory_edges' && (dead.has(r.from_id as string) || dead.has(r.to_id as string)))) { excluded++; continue; }
        if (t === 'objects' && r.data_class === 'BACKUP') { excluded++; continue; }
        if (t === 'task_leases' && r.state === 'ACTIVE') r.state = 'REVOKED'; // never resurrect live leases
        if (t === 'jobs' && ['CLAIMED', 'RUNNING', 'CANCEL_REQUESTED'].includes(r.state as string)) { r.state = 'STOP_UNCONFIRMED'; r.state_reason = 'restored from snapshot: process state unknown'; }
        const cols = Object.keys(r);
        p.sql.run(`INSERT OR REPLACE INTO ${t}(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`, ...cols.map((c) => decodeVal(r[c])));
        restored++;
      }
      report[t] = { expected: rows.length, restored, excluded };
    }
    for (const t of tombstones) p.sql.run('INSERT OR REPLACE INTO deletion_tombstones(resource_type,resource_id,requested_by,requested_at,purge_state) VALUES(?,?,?,?,?)', t.resource_type, t.resource_id, 'restore', nowIso(), 'APPLIED_ON_RESTORE');
    for (const [oid, chunks] of Object.entries(payload.objects)) chunks.forEach((c, i) => p.sql.run('INSERT OR REPLACE INTO object_chunks(object_id,idx,data) VALUES(?,?,?)', oid, i, new Uint8Array(Buffer.from(c, 'base64'))));
    if (p.sql.one("SELECT name FROM sqlite_master WHERE name='memory_fts'")) for (const m of p.sql.all<{ id: string; title: string; content: string }>("SELECT id, title, content FROM memory_entries WHERE state != 'REVOKED'")) p.sql.run('INSERT INTO memory_fts(id,title,content) VALUES(?,?,?)', m.id, m.title, m.content);
  });
  // integrity: every included object must decompress and hash correctly; files must reference existing objects
  let verified = 0;
  const mismatches: string[] = [];
  for (const oid of Object.keys(payload.objects)) {
    try { await getObject(p, oid); verified++; } catch { mismatches.push(oid); }
  }
  const danglingFiles = p.sql.all<{ path: string }>("SELECT path FROM files f WHERE state='ACTIVE' AND object_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM objects o WHERE o.id=f.object_id)").map((x) => x.path);
  const orphanDeps = p.sql.scalar<number>('SELECT COUNT(*) FROM task_dependencies d WHERE NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id=d.prerequisite_id) OR NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id=d.task_id)');
  const fk = p.sql.all('PRAGMA foreign_key_check');
  return { tables: report, objects_verified: verified, object_hash_failures: mismatches, dangling_files: danglingFiles, orphan_dependencies: orphanDeps, foreign_key_violations: fk.length, tombstoned_excluded: Object.values(report).reduce((n, r) => n + r.excluded, 0), ok: mismatches.length === 0 && danglingFiles.length === 0 && orphanDeps === 0 && fk.length === 0 };
}

export const backupHandlers: Record<string, Handler> = {
  'backups.create': async (p, ctx, a) => {
    const b = v.object({ kind: v.optional(v.enum(['manual', 'daily', 'weekly', 'release', 'emergency'] as const)), label: v.optional(v.string({ max: 120 })) }).parse(a.body ?? {});
    const kind = b.kind ?? 'manual';
    const { manifest, blob } = await buildSnapshot(p, kind, ctx.principal.id);
    const obj = await putObject(p, blob, 'BACKUP', { compressible: false });
    const id = newProjectScopedId('snapshot', p.projectId);
    const manifestHash = sha256(canonicalJson(manifest));
    // independent replica in a separate Durable Object (separate storage); deduplication never collapses copies
    const vault = p.env.PROJECT.get(p.env.PROJECT.idFromName(`vault:${p.projectId}`));
    const stored = await vault.vaultPut(id, blob, manifestHash);
    const back = await vault.vaultGet(id);
    const vaultOk = !!back && sha256(back.bytes) === manifest.blob_sha256;
    // decrypt + decompress verification (proves the snapshot is restorable with the current key)
    let decodeOk = false;
    try { const d = await decodeSnapshot(p.env, blob, manifest.encryption); decodeOk = sha256(d.raw) === manifest.payload_sha256; } catch { decodeOk = false; }
    const verification = vaultOk && decodeOk ? 'VERIFIED' : 'FAILED';
    p.sql.run("INSERT INTO snapshots(id,kind,cut_seq,schema_version,manifest_json,manifest_hash,object_id,vault_ref,encryption,key_ref,status,verification_state,created_by,created_at,size) VALUES(?,?,?,?,?,?,?,?,?,?,'COMPLETED',?,?,?,?)",
      id, kind, manifest.cut_seq, manifest.schema_version, json({ ...manifest, label: b.label ?? null }), manifestHash, obj.object_id, stored.ref, manifest.encryption, manifest.key_ref, verification, ctx.principal.id, nowIso(), blob.byteLength);
    p.emit('backup.completed', actorOf(ctx), { snapshot_id: id, kind, verification_state: verification, size: blob.byteLength, cut_seq: manifest.cut_seq });
    p.count(verification === 'VERIFIED' ? 'backups_ok' : 'backups_failed');
    return { snapshot_id: id, manifest_hash: manifestHash, verification_state: verification, vault_copy_verified: vaultOk, decrypt_verified: decodeOk, size: blob.byteLength, manifest };
  },
  'backups.list': (p) => p.sql.all<Record<string, unknown>>('SELECT id, kind, cut_seq, schema_version, manifest_hash, encryption, key_ref, status, verification_state, created_by, created_at, size, manifest_json FROM snapshots ORDER BY created_at DESC LIMIT 200').map((s) => {
    const m = parseJson<{ missing_items?: unknown[]; tables?: Record<string, { rows: number }>; label?: string; commit_sha?: string }>(s.manifest_json as string, {});
    return { ...s, manifest_json: undefined, label: m.label ?? null, commit_sha: m.commit_sha ?? null, missing_items: m.missing_items?.length ?? 0, rows: Object.fromEntries(Object.entries(m.tables ?? {}).map(([k, x]) => [k, x.rows])) };
  }),
  'backups.get': (p, _ctx, a) => {
    const s = p.sql.one<Record<string, unknown>>('SELECT * FROM snapshots WHERE id=?', a.params.snapshot_id);
    if (!s) throw new ApiError('NOT_FOUND', 'snapshot not found');
    return { ...s, manifest: parseJson(s.manifest_json as string, {}), manifest_json: undefined };
  },
  'backups.verify': async (p, _ctx, a) => {
    const s = p.sql.one<{ id: string; object_id: string; manifest_json: string; encryption: string }>('SELECT * FROM snapshots WHERE id=?', a.params.snapshot_id);
    if (!s) throw new ApiError('NOT_FOUND', 'snapshot not found');
    const m = parseJson<{ blob_sha256: string; payload_sha256: string }>(s.manifest_json, null as never);
    const primary = await getObject(p, s.object_id).then((o) => sha256(o.bytes) === m.blob_sha256).catch(() => false);
    const vault = await p.env.PROJECT.get(p.env.PROJECT.idFromName(`vault:${p.projectId}`)).vaultGet(s.id);
    const replica = !!vault && sha256(vault.bytes) === m.blob_sha256;
    let decrypt = false;
    try { const o = await getObject(p, s.object_id); const d = await decodeSnapshot(p.env, o.bytes, s.encryption); decrypt = sha256(d.raw) === m.payload_sha256; } catch { decrypt = false; }
    const state = primary && replica && decrypt ? 'VERIFIED' : 'FAILED';
    p.sql.run('UPDATE snapshots SET verification_state=? WHERE id=?', state, s.id);
    if (state === 'FAILED') p.count('integrity_failures');
    return { snapshot_id: s.id, primary_copy: primary, independent_replica: replica, decrypt_and_hash: decrypt, verification_state: state, checked_at: nowIso() };
  },
  'restores.create': async (p, ctx, a) => {
    const b = v.object({ snapshot_id: vId(), mode: v.enum(['VIEW', 'CLONE', 'RESTORE'] as const), confirm: v.optional(v.string({ max: 200 })), table: v.optional(v.string({ max: 40 })), limit: v.optional(v.int({ min: 1, max: 200 })) }).parse(a.body);
    const s = p.sql.one<{ id: string; object_id: string; manifest_json: string; encryption: string; cut_seq: number }>('SELECT * FROM snapshots WHERE id=?', b.snapshot_id);
    if (!s) throw new ApiError('NOT_FOUND', 'snapshot not found');
    const m = parseJson<{ blob_sha256: string; payload_sha256: string }>(s.manifest_json, null as never);
    let blob = await getObject(p, s.object_id).then((o) => o.bytes).catch(() => null);
    let source = 'primary';
    if (!blob || sha256(blob) !== m.blob_sha256) {
      const vault = await p.env.PROJECT.get(p.env.PROJECT.idFromName(`vault:${p.projectId}`)).vaultGet(s.id);
      if (!vault || sha256(vault.bytes) !== m.blob_sha256) throw new ApiError('INTEGRITY_FAILED', 'no intact copy of this snapshot is available');
      blob = vault.bytes; source = 'independent_replica';
    }
    const { raw, payload } = await decodeSnapshot(p.env, blob, s.encryption);
    if (sha256(raw) !== m.payload_sha256) throw new ApiError('INTEGRITY_FAILED', 'snapshot payload hash mismatch');
    const id = newProjectScopedId('restore', p.projectId);
    const tombstones = p.sql.all<{ resource_type: string; resource_id: string }>('SELECT resource_type, resource_id FROM deletion_tombstones');
    if (b.mode === 'VIEW') {
      const dead = new Set(tombstones.map((t) => t.resource_id));
      const table = b.table && Object.hasOwn(payload.tables, b.table) ? b.table : null;
      const view = { snapshot_id: s.id, cut_seq: payload.cut_seq, read_only: true, source_copy: source, tables: Object.fromEntries(Object.entries(payload.tables).map(([k, rows]) => [k, rows.length])), rows: table ? payload.tables[table].filter((r) => !dead.has(r.id as string)).slice(0, b.limit ?? 50).map((r) => Object.fromEntries(Object.entries(r).map(([k, x]) => [k, x && typeof x === 'object' ? '[binary]' : x]))) : null };
      p.sql.run("INSERT INTO restores(id,snapshot_id,mode,state,report_json,created_by,created_at,finished_at) VALUES(?,?,'VIEW','COMPLETED',?,?,?,?)", id, s.id, json({ tables: view.tables }), ctx.principal.id, nowIso(), nowIso());
      return view;
    }
    if (ctx.principal.kind !== 'owner' && !ctx.approval_id) throw new ApiError('APPROVAL_REQUIRED', 'restore requires owner approval');
    if (b.mode === 'CLONE') {
      // rewrite project-scoped ids to the new project's key (ids route by embedded project key)
      const proj = p.sql.one<{ name: string; objective: string }>('SELECT name, objective FROM project LIMIT 1')!;
      const created = (await p.core().cloneProject(ctx, { name: `${proj.name} (복제 ${nowIso().slice(0, 16)})`, objective: proj.objective, cloned_from: p.projectId })) as import('../lib/util').Result<{ id: string }>;
      if (!created.ok) throw new ApiError(created.error.code, created.error.message);
      const target = created.value.id;
      const srcKey = p.projectId.slice(4), dstKey = target.slice(4);
      const text = JSON.stringify(payload).split(`_${srcKey}_`).join(`_${dstKey}_`).split(`prj_${srcKey}`).join(`prj_${dstKey}`);
      const remap = tombstones.map((t) => ({ ...t, resource_id: t.resource_id.split(`_${srcKey}_`).join(`_${dstKey}_`) }));
      const report = await p.env.PROJECT.get(p.env.PROJECT.idFromName(target)).importSnapshot(text, remap);
      p.sql.run("INSERT INTO restores(id,snapshot_id,mode,target_project_id,approval_id,state,report_json,created_by,created_at,finished_at) VALUES(?,?,'CLONE',?,?,?,?,?,?,?)", id, s.id, target, ctx.approval_id, report.ok ? 'COMPLETED' : 'COMPLETED_WITH_ERRORS', json(report), ctx.principal.id, nowIso(), nowIso());
      p.emit('restore.completed', actorOf(ctx), { restore_id: id, mode: 'CLONE', target_project_id: target, ok: report.ok });
      p.count('restores_ok');
      return { restore_id: id, mode: 'CLONE', target_project_id: target, source_project_unchanged: true, source_copy: source, report };
    }
    // RESTORE in place: explicit confirmation + automatic pre-restore backup
    if (b.confirm !== `RESTORE ${p.projectId}`) throw new ApiError('VALIDATION_FAILED', `confirm must equal "RESTORE ${p.projectId}"`);
    const pre = await backupHandlers['backups.create'](p, ctx, { ...a, body: { kind: 'emergency', label: `pre-restore ${s.id}` } }) as { snapshot_id: string; verification_state: string };
    if (pre.verification_state !== 'VERIFIED') throw new ApiError('INTEGRITY_FAILED', 'pre-restore backup could not be verified; restore aborted');
    const report = await importPayload(p, JSON.stringify(payload), tombstones);
    p.sql.run("INSERT INTO restores(id,snapshot_id,mode,approval_id,state,report_json,created_by,created_at,finished_at) VALUES(?,?,'RESTORE',?,?,?,?,?,?)", id, s.id, ctx.approval_id, report.ok ? 'COMPLETED' : 'COMPLETED_WITH_ERRORS', json({ ...report, pre_restore_snapshot: pre.snapshot_id }), ctx.principal.id, nowIso(), nowIso());
    p.emit('restore.completed', actorOf(ctx), { restore_id: id, mode: 'RESTORE', ok: report.ok, pre_restore_snapshot: pre.snapshot_id });
    return { restore_id: id, mode: 'RESTORE', pre_restore_snapshot: pre.snapshot_id, report };
  },
  'restores.list': (p) => p.sql.all('SELECT * FROM restores ORDER BY created_at DESC LIMIT 100').map((r) => ({ ...r, report: parseJson(r.report_json as string, null), report_json: undefined })),
};

export type { AuthCtx };
