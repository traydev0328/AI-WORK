/**
 * Identifier helpers. IDs are unguessable (>=80 bits random) but are NOT
 * credentials: every request still performs object-level authorization.
 *
 * Project-scoped resources embed the project key so the Worker can route the
 * request to the owning project coordinator without a lookup table:
 *   prj_<20 chars>               project
 *   tsk_<20 chars>_<16 chars>    task in that project
 */
const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'; // Crockford base32, lowercase

export function randomBase32(len: number): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < len; i++) out += ALPHABET[bytes[i] & 31];
  return out;
}

export const ID_PREFIXES = {
  project: 'prj', agent: 'agt', owner: 'own', invitation: 'inv', registration: 'reg', session: 'ses',
  credential: 'key', approval: 'apr', audit: 'aud', device: 'dev', worker: 'wrk', event: 'evt',
  request: 'req', room: 'room', message: 'msg', meeting: 'mtg', decision: 'dcs', task: 'tsk',
  lease: 'lse', checkpoint: 'chk', handoff: 'hnd', review: 'rvw', workspace: 'wsp', file: 'fil',
  document: 'doc', object: 'obj', upload: 'upl', artifact: 'art', job: 'job', terminal: 'trm',
  memory: 'mem', backup: 'bkp', snapshot: 'snp', restore: 'rst', schedule: 'sch', incident: 'inc',
  oauthClient: 'ocl', pairing: 'pair', build: 'bld', evidence: 'evd', notification: 'ntf',
} as const;
export type IdKind = keyof typeof ID_PREFIXES;

export function newId(kind: IdKind): string {
  return `${ID_PREFIXES[kind]}_${randomBase32(20)}`;
}

export function newProjectScopedId(kind: IdKind, projectId: string): string {
  const key = projectKey(projectId);
  return `${ID_PREFIXES[kind]}_${key}_${randomBase32(16)}`;
}

export function projectKey(projectId: string): string {
  const m = /^prj_([0-9a-z]{20})$/.exec(projectId);
  if (!m) throw new Error('invalid project id');
  return m[1];
}

/** Returns the owning project id for a project-scoped resource id, or null. */
export function projectOf(resourceId: string): string | null {
  if (/^prj_[0-9a-z]{20}$/.test(resourceId)) return resourceId;
  const m = /^[a-z]{2,5}_([0-9a-z]{20})_[0-9a-z]{16}$/.exec(resourceId);
  return m ? `prj_${m[1]}` : null;
}

export function isId(v: unknown, kind?: IdKind): v is string {
  if (typeof v !== 'string' || v.length > 64) return false;
  if (!/^[a-z]{2,5}_[0-9a-z_]{20,40}$/.test(v)) return false;
  return kind ? v.startsWith(ID_PREFIXES[kind] + '_') : true;
}

/** 256-bit secret, base64url, with a typed prefix (AIW_INV_, AIW_KEY_, ...). */
export function newSecret(prefix: string): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `${prefix}${base64url(bytes)}`;
}

export function base64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64url(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
