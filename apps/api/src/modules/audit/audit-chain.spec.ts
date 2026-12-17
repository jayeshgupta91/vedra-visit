/**
 * @file audit-chain.spec.ts
 * @module audit
 *
 * Unit tests of the audit hash chain (SYSTEM_DESIGN §11.3): hashes are deterministic and
 * linked, and ChainVerifier detects every kind of tampering on in-memory copies of rows (the
 * database refuses UPDATE/DELETE, so tampered rows can't be produced through the app).
 */
import { describe, expect, it } from 'vitest';
import {
  ChainVerifier,
  type StoredAuditRow,
  computeAuditHash,
  hashRecordFromRow,
} from './audit-chain.js';

const TENANT = '0193f5d2-7c1a-7b3e-9f00-000000000002';

/** Builds a valid chain of `n` rows the way AuditService would. */
function buildChain(n: number): StoredAuditRow[] {
  const rows: StoredAuditRow[] = [];
  let prevHash: string | null = null;
  for (let i = 1; i <= n; i++) {
    const row: StoredAuditRow = {
      tenantId: TENANT,
      seq: BigInt(i),
      at: new Date(Date.UTC(2026, 11, 17, 10, 0, i, 123)),
      requestId: `req-${i}`,
      actorType: 'USER',
      actorUserId: '0193f5d2-7c1a-7b3e-9f00-000000000009',
      actorName: 'Demo Admin',
      actorRole: 'ADMIN',
      siteId: null,
      gateId: null,
      ip: '127.0.0.1',
      userAgent: 'vitest',
      deviceId: null,
      category: 'AUTH',
      action: 'AUTH.LOGGED_IN',
      entity: 'User',
      entityId: 'u1',
      entityLabel: 'User (ADMIN)',
      outcome: 'SUCCESS',
      reason: null,
      changes: null,
      meta: { method: 'PASSWORD', n: i },
      prevHash,
      hash: '',
    };
    row.hash = computeAuditHash(prevHash, hashRecordFromRow(row));
    rows.push(row);
    prevHash = row.hash;
  }
  return rows;
}

/** Row at index `i`; throws instead of using a non-null assertion. */
function at(rows: StoredAuditRow[], i: number): StoredAuditRow {
  const row = rows[i];
  if (!row) throw new Error(`no row ${i}`);
  return row;
}

function verify(rows: StoredAuditRow[], anchor: { seq: bigint; hash: string } | null = null) {
  const verifier = new ChainVerifier(anchor);
  for (const row of rows) if (!verifier.push(row)) break;
  const last = rows.at(-1);
  return verifier.result(last ? last.seq : 0n);
}

describe('computeAuditHash', () => {
  it('is 64 lowercase hex chars and deterministic', () => {
    const row = at(buildChain(1), 0);
    expect(row.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(computeAuditHash(null, hashRecordFromRow(row))).toBe(row.hash);
  });

  it('depends on the previous hash', () => {
    const record = hashRecordFromRow(at(buildChain(1), 0));
    expect(computeAuditHash('0'.repeat(64), record)).not.toBe(computeAuditHash(null, record));
  });

  it('is independent of the key order of JSON columns (jsonb round trip)', () => {
    const row = at(buildChain(1), 0);
    const reordered = { ...row, meta: { n: 1, method: 'PASSWORD' } };
    expect(computeAuditHash(null, hashRecordFromRow(reordered))).toBe(row.hash);
  });
});

describe('ChainVerifier', () => {
  it('accepts an intact chain and reports the head', () => {
    const rows = buildChain(5);
    expect(verify(rows)).toEqual({
      status: 'OK',
      uptoSeq: 5n,
      hash: at(rows, 4).hash,
      brokenAtSeq: null,
    });
  });

  it('accepts an empty chain', () => {
    expect(verify([])).toEqual({ status: 'OK', uptoSeq: 0n, hash: null, brokenAtSeq: null });
  });

  it('detects a changed field', () => {
    const rows = buildChain(5);
    rows[2] = { ...at(rows, 2), actorName: 'Someone Else' };
    expect(verify(rows)).toMatchObject({ status: 'BROKEN', brokenAtSeq: 3n, uptoSeq: 2n });
  });

  it('detects a changed JSON value', () => {
    const rows = buildChain(4);
    rows[1] = { ...at(rows, 1), meta: { method: 'PIN', n: 2 } };
    expect(verify(rows)).toMatchObject({ status: 'BROKEN', brokenAtSeq: 2n });
  });

  it('detects a changed timestamp at seq 1', () => {
    const rows = buildChain(3);
    rows[0] = { ...at(rows, 0), at: new Date(at(rows, 0).at.getTime() + 1) };
    expect(verify(rows)).toMatchObject({
      status: 'BROKEN',
      brokenAtSeq: 1n,
      uptoSeq: 0n,
      hash: null,
    });
  });

  it('detects a deleted row (gap) at the missing seq', () => {
    const rows = buildChain(5);
    rows.splice(2, 1);
    expect(verify(rows)).toMatchObject({ status: 'BROKEN', brokenAtSeq: 3n });
  });

  it('detects a re-linked row whose own hash was recomputed', () => {
    const rows = buildChain(4);
    const forged = { ...at(rows, 2), actorName: 'Forger' };
    forged.hash = computeAuditHash(forged.prevHash, hashRecordFromRow(forged));
    rows[2] = forged;
    // Row 3 now verifies on its own, but row 4's prev_hash no longer matches it.
    expect(verify(rows)).toMatchObject({ status: 'BROKEN', brokenAtSeq: 4n });
  });

  it('detects a fully recomputed history through the anchor checkpoint', () => {
    const original = buildChain(4);
    const anchor = { seq: 3n, hash: at(original, 2).hash };
    // An attacker rebuilds the whole chain with a change in row 2 and all hashes recomputed.
    const rebuilt: StoredAuditRow[] = [];
    let prev: string | null = null;
    for (const row of original) {
      const copy: StoredAuditRow = { ...row, prevHash: prev };
      if (copy.seq === 2n) copy.actorName = 'Forger';
      copy.hash = computeAuditHash(prev, hashRecordFromRow(copy));
      rebuilt.push(copy);
      prev = copy.hash;
    }
    expect(verify(rebuilt)).toMatchObject({ status: 'OK' });
    expect(verify(rebuilt, anchor)).toMatchObject({ status: 'BROKEN', brokenAtSeq: 3n });
  });

  it('detects a truncated tail through the anchor checkpoint', () => {
    const rows = buildChain(5);
    const anchor = { seq: 5n, hash: at(rows, 4).hash };
    expect(verify(rows.slice(0, 3), anchor)).toMatchObject({
      status: 'BROKEN',
      brokenAtSeq: 4n,
    });
  });

  it('detects a duplicated seq', () => {
    const rows = buildChain(3);
    rows.splice(1, 0, at(rows, 0));
    expect(verify(rows)).toMatchObject({ status: 'BROKEN', brokenAtSeq: 2n });
  });
});
