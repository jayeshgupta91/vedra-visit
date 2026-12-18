/**
 * @file audit/canonical-json.spec.ts
 * @module shared/audit
 *
 * Canonical JSON must be byte-stable: the audit hash chain (SYSTEM_DESIGN §11.3) depends on
 * the same logical record always serialising to the same text, including after a round trip
 * through Postgres jsonb (which re-orders keys).
 */
import { describe, expect, it } from 'vitest';
import {
  type AuditHashRecord,
  auditHashInput,
  canonicalJson,
  toJsonValue,
  toStoredText,
} from './canonical-json.js';

describe('canonicalJson', () => {
  it('sorts keys at every depth and drops whitespace', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: 'x' } })).toBe(
      '{"a":{"c":"x","d":[3,{"y":2,"z":1}]},"b":1}',
    );
  });

  it('is independent of insertion order', () => {
    const one = { action: 'AUTH.LOGGED_IN', tenantId: 't', meta: { method: 'PIN', n: 1 } };
    const two = { meta: { n: 1, method: 'PIN' }, tenantId: 't', action: 'AUTH.LOGGED_IN' };
    expect(canonicalJson(one)).toBe(canonicalJson(two));
  });

  it('survives a jsonb-style round trip (parse + key re-order)', () => {
    const value = { zeta: [1, 2.5, 'a'], alpha: { long_key: true, k: null } };
    const roundTripped = JSON.parse(JSON.stringify({ alpha: value.alpha, zeta: value.zeta }));
    expect(canonicalJson(roundTripped)).toBe(canonicalJson(value));
  });

  it('normalises Dates, bigints, undefined and -0', () => {
    const at = new Date('2026-12-17T10:00:00.123Z');
    expect(canonicalJson({ at, seq: 42n, gone: undefined, z: -0, list: [undefined] })).toBe(
      '{"at":"2026-12-17T10:00:00.123Z","list":[null],"seq":"42","z":0}',
    );
  });

  it('escapes strings like JSON', () => {
    expect(canonicalJson({ s: 'quote " and \n newline' })).toBe(
      '{"s":"quote \\" and \\n newline"}',
    );
  });

  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a function', () => 1],
    ['a class instance', new Map()],
    ['an invalid date', new Date('nope')],
  ])('rejects %s', (_name, value) => {
    expect(() => canonicalJson({ value })).toThrow(TypeError);
  });

  // Review #7: lone surrogates and NUL either changed on the way into Postgres (false BROKEN
  // chain) or made the jsonb insert fail. They are replaced before hashing now.
  it('replaces lone surrogates and NUL in values and keys with U+FFFD', () => {
    expect(canonicalJson({ a: 'x\ud800y', b: 'x\udc00', c: 'a\u0000b', ['k\ud83d']: 1 })).toBe(
      '{"a":"x\uFFFDy","b":"x\uFFFD","c":"a\uFFFDb","k\uFFFD":1}',
    );
    // The result is well-formed and NUL-free, so Postgres stores it byte for byte.
    const out = canonicalJson({ s: '\udfff\ud800\u0000' });
    expect(out).toBe('{"s":"\uFFFD\uFFFD\uFFFD"}');
    expect(out.includes('\\u0000')).toBe(false);
  });

  it('keeps well-formed text, including surrogate pairs, unchanged (existing hashes stay valid)', () => {
    const text = 'Ünïcødé 🚪 नमस्ते \uFFFD "q" \n';
    expect(toStoredText(text)).toBe(text);
    expect(canonicalJson({ text })).toBe(JSON.stringify({ text }));
  });

  it('is stable after the stored value is read back (idempotent)', () => {
    const once = toJsonValue({ s: 'a\ud800\u0000' });
    expect(canonicalJson(JSON.parse(canonicalJson(once)))).toBe(canonicalJson(once));
  });

  it('toJsonValue produces what canonicalJson serialises', () => {
    const input = { b: new Date(0), a: 1n };
    expect(toJsonValue(input)).toEqual({ b: '1970-01-01T00:00:00.000Z', a: '1' });
  });
});

describe('auditHashInput', () => {
  const record: AuditHashRecord = {
    tenantId: '0193f5d2-7c1a-7b3e-9f00-000000000002',
    seq: '1',
    at: '2026-12-17T10:00:00.000Z',
    requestId: 'r1',
    actorType: 'USER',
    actorUserId: null,
    actorName: null,
    actorRole: null,
    siteId: null,
    gateId: null,
    ip: null,
    userAgent: null,
    deviceId: null,
    category: 'AUTH',
    action: 'AUTH.LOGGED_IN',
    entity: null,
    entityId: null,
    entityLabel: null,
    outcome: 'SUCCESS',
    reason: null,
    changes: null,
    meta: { method: 'PASSWORD' },
  };

  it('starts with the previous hash and keeps null fields', () => {
    const prev = 'a'.repeat(64);
    const text = auditHashInput(prev, record);
    expect(text.startsWith(`${prev}{`)).toBe(true);
    expect(text).toContain('"actorUserId":null');
  });

  it('has no prefix for the first record of a tenant', () => {
    expect(auditHashInput(null, record).startsWith('{"action":"AUTH.LOGGED_IN"')).toBe(true);
  });
});
