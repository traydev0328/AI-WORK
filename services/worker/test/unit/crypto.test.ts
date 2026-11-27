import { describe, expect, it } from 'vitest';
import { decryptAesGcm, encryptAesGcm, gunzip, gzip, sha256 } from '../../src/lib/util';
import { pkcs1ToPkcs8 } from '../../src/github';
import { lineDiff } from '../../src/project/files';

const KEY = Buffer.from('unit-test-backup-key-32-bytes-!!').toString('base64');

describe('[SECURITY-010] AES-256-GCM authenticated encryption', () => {
  it('round-trips and detects tampering of ciphertext / tag / header', () => {
    const pt = new TextEncoder().encode('snapshot payload 🔒');
    const blob = encryptAesGcm(KEY, pt, 'backup-key-v1');
    expect(new TextDecoder().decode(decryptAesGcm(KEY, blob).plaintext)).toBe('snapshot payload 🔒');
    for (const idx of [blob.length - 1, blob.length - 20, 10]) {
      const t = new Uint8Array(blob);
      t[idx] ^= 0x01;
      expect(() => decryptAesGcm(KEY, t)).toThrow();
    }
    const other = Buffer.from('another-key-of-exactly-32-bytes!').toString('base64');
    expect(() => decryptAesGcm(other, blob)).toThrow(/authentication failed/);
  });
  it('uses a unique nonce per encryption', () => {
    const pt = new Uint8Array([1, 2, 3]);
    const a = encryptAesGcm(KEY, pt, 'k'), b = encryptAesGcm(KEY, pt, 'k');
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
  });
});

describe('[DATA-005] compression', () => {
  it('gzip round-trip preserves SHA-256 and the bounded inflater stops zip bombs', async () => {
    const data = new TextEncoder().encode('A'.repeat(2_000_000));
    const gz = await gzip(data);
    expect(gz.byteLength).toBeLessThan(10_000);
    const back = await gunzip(gz, data.byteLength);
    expect(sha256(back)).toBe(sha256(data));
    await expect(gunzip(gz, 1000)).rejects.toThrow(/exceeds limit/);
  });
});

describe('GitHub App key handling', () => {
  it('wraps PKCS#1 into a PKCS#8 DER structure', () => {
    const fake = new Uint8Array(300).fill(7);
    const p8 = pkcs1ToPkcs8(fake);
    expect(p8[0]).toBe(0x30);
    expect(Buffer.from(p8).includes(Buffer.from([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01]))).toBe(true);
    expect(Buffer.from(p8.subarray(p8.length - 300)).equals(Buffer.from(fake))).toBe(true);
  });
});

describe('line diff', () => {
  it('computes added/removed lines', () => {
    const d = lineDiff('a\nb\nc', 'a\nB\nc\nd');
    expect(d.added).toBe(2);
    expect(d.removed).toBe(1);
    expect(d.hunks.map((h) => h.op)).toEqual([' ', '-', '+', ' ', '+']);
  });
});
