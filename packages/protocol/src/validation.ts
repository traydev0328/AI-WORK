/**
 * Small dependency-free schema validator. Unknown fields are rejected so
 * clients cannot smuggle server-controlled values (e.g. actor_id).
 */
import { ApiError } from './errors';

export type Schema<T> = { parse(v: unknown, path?: string): T; optional?: boolean; describe(): unknown };

function fail(path: string, msg: string): never {
  throw new ApiError('VALIDATION_FAILED', `${path || 'body'}: ${msg}`, { path });
}

export const v = {
  string(opts: { min?: number; max?: number; pattern?: RegExp; trim?: boolean } = {}): Schema<string> {
    const max = opts.max ?? 10_000;
    return {
      parse(x, p = '') {
        if (typeof x !== 'string') fail(p, 'must be a string');
        const s = opts.trim ? x.trim() : x;
        if (s.length < (opts.min ?? 0)) fail(p, `must be at least ${opts.min} characters`);
        if (s.length > max) fail(p, `must be at most ${max} characters`);
        if (opts.pattern && !opts.pattern.test(s)) fail(p, 'has an invalid format');
        if (s.includes('\u0000')) fail(p, 'must not contain NUL');
        return s;
      },
      describe: () => ({ type: 'string', minLength: opts.min, maxLength: max, pattern: opts.pattern?.source }),
    };
  },
  int(opts: { min?: number; max?: number } = {}): Schema<number> {
    return {
      parse(x, p = '') {
        if (typeof x !== 'number' || !Number.isInteger(x)) fail(p, 'must be an integer');
        if (opts.min !== undefined && x < opts.min) fail(p, `must be >= ${opts.min}`);
        if (opts.max !== undefined && x > opts.max) fail(p, `must be <= ${opts.max}`);
        return x;
      },
      describe: () => ({ type: 'integer', minimum: opts.min, maximum: opts.max }),
    };
  },
  number(opts: { min?: number; max?: number } = {}): Schema<number> {
    return {
      parse(x, p = '') {
        if (typeof x !== 'number' || !Number.isFinite(x)) fail(p, 'must be a number');
        if (opts.min !== undefined && x < opts.min) fail(p, `must be >= ${opts.min}`);
        if (opts.max !== undefined && x > opts.max) fail(p, `must be <= ${opts.max}`);
        return x;
      },
      describe: () => ({ type: 'number', minimum: opts.min, maximum: opts.max }),
    };
  },
  bool(): Schema<boolean> {
    return { parse(x, p = '') { if (typeof x !== 'boolean') fail(p, 'must be a boolean'); return x; }, describe: () => ({ type: 'boolean' }) };
  },
  enum<T extends string>(values: readonly T[]): Schema<T> {
    return {
      parse(x, p = '') { if (typeof x !== 'string' || !values.includes(x as T)) fail(p, `must be one of ${values.join(', ')}`); return x as T; },
      describe: () => ({ type: 'string', enum: values }),
    };
  },
  array<T>(item: Schema<T>, opts: { min?: number; max?: number } = {}): Schema<T[]> {
    const max = opts.max ?? 500;
    return {
      parse(x, p = '') {
        if (!Array.isArray(x)) fail(p, 'must be an array');
        if (x.length < (opts.min ?? 0)) fail(p, `must have at least ${opts.min} items`);
        if (x.length > max) fail(p, `must have at most ${max} items`);
        return x.map((it, i) => item.parse(it, `${p}[${i}]`));
      },
      describe: () => ({ type: 'array', items: item.describe(), minItems: opts.min, maxItems: max }),
    };
  },
  record(opts: { maxKeys?: number; maxBytes?: number } = {}): Schema<Record<string, unknown>> {
    return {
      parse(x, p = '') {
        if (typeof x !== 'object' || x === null || Array.isArray(x)) fail(p, 'must be an object');
        if (Object.keys(x).length > (opts.maxKeys ?? 100)) fail(p, 'has too many keys');
        if (JSON.stringify(x).length > (opts.maxBytes ?? 32_768)) fail(p, 'is too large');
        return x as Record<string, unknown>;
      },
      describe: () => ({ type: 'object', additionalProperties: true }),
    };
  },
  optional<T>(s: Schema<T>): Schema<T | undefined> {
    return { parse: (x, p) => (x === undefined || x === null ? undefined : s.parse(x, p)), optional: true, describe: s.describe };
  },
  nullable<T>(s: Schema<T>): Schema<T | null> {
    return { parse: (x, p) => (x === null ? null : s.parse(x, p)), optional: false, describe: s.describe };
  },
  object<S extends Record<string, Schema<unknown>>>(shape: S, opts: { allowUnknown?: boolean } = {}): Schema<{ [K in keyof S]: ReturnType<S[K]['parse']> }> {
    return {
      parse(x, p = '') {
        if (typeof x !== 'object' || x === null || Array.isArray(x)) fail(p, 'must be an object');
        const out: Record<string, unknown> = {};
        for (const k of Object.keys(x)) {
          if (!(k in shape) && !opts.allowUnknown) fail(p ? `${p}.${k}` : k, 'is not an allowed field');
        }
        for (const [k, s] of Object.entries(shape)) {
          const val = (x as Record<string, unknown>)[k];
          if (val === undefined && !s.optional) fail(p ? `${p}.${k}` : k, 'is required');
          const parsed = s.parse(val, p ? `${p}.${k}` : k);
          if (parsed !== undefined) out[k] = parsed;
        }
        return out as { [K in keyof S]: ReturnType<S[K]['parse']> };
      },
      describe: () => ({
        type: 'object',
        additionalProperties: !!opts.allowUnknown,
        required: Object.entries(shape).filter(([, s]) => !s.optional).map(([k]) => k),
        properties: Object.fromEntries(Object.entries(shape).map(([k, s]) => [k, s.describe()])),
      }),
    };
  },
};

export const idPattern = /^[a-z]{2,5}_[0-9a-z_]{20,40}$/;
export const vId = () => v.string({ pattern: idPattern, max: 64 });
export const sha256Pattern = /^[0-9a-f]{64}$/;
export const commitPattern = /^[0-9a-f]{7,64}$/;

/** Canonical JSON (sorted keys) used for request hashes and approvals. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value as Record<string, unknown>).filter((k) => (value as Record<string, unknown>)[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
}

export async function sha256Hex(data: string | Uint8Array | ArrayBuffer): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data);
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
