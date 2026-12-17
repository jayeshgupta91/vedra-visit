/**
 * @file audit-diff.spec.ts
 * @module audit
 *
 * Tests the audit `changes` builder and the redaction safety net: personal data becomes
 * "[changed]", secrets "[redacted]", no value ever leaks (SYSTEM_DESIGN §11.4, CLAUDE.md rule 5).
 */
import { describe, expect, it } from 'vitest';
import { diff, redactSecrets } from './audit-diff.js';

describe('diff', () => {
  it('lists changed fields in order with from/to values', () => {
    const before = { name: 'Gate 1', isActive: true, code: 'G1', updatedAt: new Date(1) };
    const after = { name: 'Main Gate', isActive: false, code: 'G1', updatedAt: new Date(2) };
    expect(diff(before, after)).toEqual([
      { field: 'isActive', from: true, to: false },
      { field: 'name', from: 'Gate 1', to: 'Main Gate' },
    ]);
  });

  it('masks personal data as [changed] and keeps null visible', () => {
    const changes = diff(
      { name: 'Asha', phone: null, email: 'a@x.test' },
      { name: 'Asha R', phone: '+911234567890', email: 'a@x.test' },
      { redact: ['name', 'phone', 'email'] },
    );
    expect(changes).toEqual([
      { field: 'name', from: '[changed]', to: '[changed]' },
      { field: 'phone', from: null, to: '[changed]' },
    ]);
    expect(JSON.stringify(changes)).not.toMatch(/Asha|1234567890/);
  });

  it('always masks secret fields, even when not listed', () => {
    const changes = diff({ pinHash: '$argon2id$old' }, { pinHash: '$argon2id$new' });
    expect(changes).toEqual([{ field: 'pinHash', from: '[redacted]', to: '[redacted]' }]);
  });

  it('handles create and delete', () => {
    expect(diff(null, { code: 'HQ' })).toEqual([{ field: 'code', from: null, to: 'HQ' }]);
    expect(diff({ code: 'HQ' }, null)).toEqual([{ field: 'code', from: 'HQ', to: null }]);
  });

  it('compares dates, arrays and JSON by value', () => {
    const a = { at: new Date(5), ids: ['x', 'y'], def: { b: 1, a: 2 } };
    const b = { at: new Date(5), ids: ['x', 'y'], def: { a: 2, b: 1 } };
    expect(diff(a, b)).toEqual([]);
  });

  it('honours extra ignore and secret fields', () => {
    expect(
      diff({ x: 1, apiCode: 'a' }, { x: 2, apiCode: 'b' }, { ignore: ['x'], secret: ['apiCode'] }),
    ).toEqual([{ field: 'apiCode', from: '[redacted]', to: '[redacted]' }]);
  });
});

describe('redactSecrets', () => {
  it('masks secret-looking keys at any depth', () => {
    expect(
      redactSecrets({ method: 'PIN', nested: { refreshToken: 'abc', list: [{ password: 'p' }] } }),
    ).toEqual({
      method: 'PIN',
      nested: { refreshToken: '[redacted]', list: [{ password: '[redacted]' }] },
    });
  });

  it('masks diff entries by field name', () => {
    expect(redactSecrets([{ field: 'passwordHash', from: 'h1', to: 'h2' }])).toEqual([
      { field: 'passwordHash', from: '[redacted]', to: '[redacted]' },
    ]);
  });

  it('leaves ordinary values alone and normalises types', () => {
    expect(redactSecrets({ seq: 3n, at: new Date(0), ok: true })).toEqual({
      seq: '3',
      at: '1970-01-01T00:00:00.000Z',
      ok: true,
    });
  });
});
