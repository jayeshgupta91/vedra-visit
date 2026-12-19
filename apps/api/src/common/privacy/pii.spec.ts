/**
 * @file pii.spec.ts
 * @module common/privacy
 *
 * Unit tests of the masking/hashing helpers: the formats the web app and the seed rely on.
 */
import { describe, expect, it } from 'vitest';
import { hashIdNumber, maskIdNumber, maskMobile, newQrToken, redactLogText } from './pii.js';

describe('pii helpers', () => {
  it('masks a mobile keeping 2+2 digits', () => {
    expect(maskMobile('9876543210')).toBe('98xxxxxx10');
    expect(maskMobile(null)).toBeNull();
    expect(maskMobile('123')).toBe('xxx');
  });

  it('masks an ID to its last 4 characters after normalising', () => {
    expect(maskIdNumber('1234 5678 9012')).toBe('XXXXXXXX9012');
    expect(maskIdNumber('abcde1234f')).toBe('XXXXXX234F');
  });

  it('hashes normalised IDs identically', () => {
    const key = 'a'.repeat(64);
    expect(hashIdNumber(key, 'abcde-1234 f')).toBe(hashIdNumber(key, 'ABCDE1234F'));
    expect(hashIdNumber(key, 'ABCDE1234F')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('creates 24-char base64url QR tokens that differ', () => {
    const a = newQrToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(newQrToken()).not.toBe(a);
  });
});

describe('redactLogText (SECURITY_PLAN A10)', () => {
  it('removes emails and mobile numbers, keeps ids, line numbers and status codes', () => {
    const id = '0193f1c2-7a3b-7c4d-8e5f-a1b2c3d4e5f6';
    const text =
      'Key (tenant_id, phone)=(' +
      id +
      ', 9876543210) already exists; ' +
      'email asha.rao@example.co.in, mobile +91 98200 11001, status 409 at file.js:123:45';
    const out = redactLogText(text);
    expect(out).not.toContain('9876543210');
    expect(out).not.toContain('98200');
    expect(out).not.toContain('asha.rao');
    expect(out).toContain(id);
    expect(out).toContain('[email]');
    expect(out).toContain('[number]');
    expect(out).toContain('status 409');
    expect(out).toContain('file.js:123:45');
  });
});
