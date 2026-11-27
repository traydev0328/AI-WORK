import { createHash, createHmac, randomBytes, timingSafeEqual, createCipheriv, createDecipheriv } from 'node:crypto';
import { ApiError, isWireError, fromWire, toWire, isApiError, type WireError } from '@aiw/protocol';

export const nowIso = (ms = Date.now()) => new Date(ms).toISOString();

export function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}
export function hmac(key: string, data: string): string {
  return createHmac('sha256', key).update(data).digest('hex');
}
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
export function randomToken(prefix: string, bytes = 32): string {
  return prefix + randomBytes(bytes).toString('base64url');
}
export function randomCode(len = 8): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[b[i] % alphabet.length];
  return out;
}

/** AES-256-GCM authenticated encryption (random 96-bit nonce, 128-bit tag). */
export function encryptAesGcm(keyB64: string, plaintext: Uint8Array, keyId: string): Uint8Array {
  const key = Buffer.from(keyB64, 'base64');
  if (key.length !== 32) throw new ApiError('NOT_CONFIGURED', 'backup encryption key must be 32 bytes');
  const iv = randomBytes(12);
  const header = Buffer.from(JSON.stringify({ v: 1, alg: 'A256GCM', kid: keyId }));
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(header); // the whole header (version, algorithm, key id) is authenticated
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  const tag = c.getAuthTag();
  const len = Buffer.alloc(2);
  len.writeUInt16BE(header.length);
  return new Uint8Array(Buffer.concat([len, header, iv, tag, ct]));
}
export function decryptAesGcm(keyB64: string, blob: Uint8Array): { plaintext: Uint8Array; keyId: string } {
  const buf = Buffer.from(blob);
  const hl = buf.readUInt16BE(0);
  const headerBytes = buf.subarray(2, 2 + hl);
  let header: { v: number; alg: string; kid: string };
  try { header = JSON.parse(headerBytes.toString()); } catch { throw new ApiError('INTEGRITY_FAILED', 'ciphertext header corrupted'); }
  if (header.v !== 1 || header.alg !== 'A256GCM') throw new ApiError('INTEGRITY_FAILED', 'unsupported ciphertext header');
  const iv = buf.subarray(2 + hl, 14 + hl);
  const tag = buf.subarray(14 + hl, 30 + hl);
  const ct = buf.subarray(30 + hl);
  const d = createDecipheriv('aes-256-gcm', Buffer.from(keyB64, 'base64'), iv);
  d.setAAD(headerBytes);
  d.setAuthTag(tag);
  try {
    const pt = Buffer.concat([d.update(ct), d.final()]);
    return { plaintext: new Uint8Array(pt), keyId: header.kid };
  } catch {
    throw new ApiError('INTEGRITY_FAILED', 'ciphertext authentication failed');
  }
}

export async function gzip(data: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('gzip');
  const out = new Response(new Blob([data as unknown as ArrayBuffer]).stream().pipeThrough(cs));
  return new Uint8Array(await out.arrayBuffer());
}
/** Bounded gunzip: aborts beyond maxBytes (zip-bomb defence). */
export async function gunzip(data: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  const ds = new DecompressionStream('gzip');
  const reader = new Blob([data as unknown as ArrayBuffer]).stream().pipeThrough(ds).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new ApiError('INTEGRITY_FAILED', 'decompressed size exceeds limit');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.byteLength; }
  return out;
}

/** RPC wrapper: DO methods return Result so ApiErrors survive serialisation. */
export type Result<T> = { ok: true; value: T } | { ok: false; error: WireError };
export async function wrap<T>(fn: () => T | Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    if (isApiError(e)) return { ok: false, error: toWire(e as ApiError) };
    console.error('internal error', (e as Error)?.stack ?? e);
    return { ok: false, error: toWire(new ApiError('INTERNAL', 'internal error')) };
  }
}
export function unwrap<T>(r: Result<T>): T {
  if (r.ok) return r.value;
  throw isWireError(r.error) ? fromWire(r.error) : new ApiError('INTERNAL', 'internal error');
}

export function json(v: unknown): string { return JSON.stringify(v); }
export function parseJson<T>(s: string | null | undefined, fallback: T): T {
  if (s === null || s === undefined || s === '') return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
}

export function clampInt(v: unknown, min: number, max: number, dflt: number): number {
  const n = typeof v === 'string' ? Number.parseInt(v, 10) : typeof v === 'number' ? v : NaN;
  if (!Number.isFinite(n)) return dflt;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

/** Opaque, tamper-evident cursor (base64url JSON). Authorization is re-checked on use. */
export function encodeCursor(o: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(o)).toString('base64url');
}
export function decodeCursor<T>(c: string | null | undefined): T | null {
  if (!c) return null;
  try { return JSON.parse(Buffer.from(c, 'base64url').toString()) as T; } catch { throw new ApiError('BAD_REQUEST', 'invalid cursor'); }
}
