/**
 * @file retention.spec.ts
 * @module maintenance
 *
 * Unit tests of the retention and archive helpers (ROADMAP Step 6, ADR-034): cut-offs, the
 * "longest period wins" rule for shared photos, overstay timing, the archive path CHECK
 * rules, the signature, and the segment verifier that refuses to archive a broken chain.
 */
import { describe, expect, it } from 'vitest';
import { computeAuditHash, hashRecordFromRow, type StoredAuditRow } from '../audit/audit-chain.js';
import {
  ArchiveSegmentVerifier,
  archiveKey,
  archiveRelativePath,
  cutoff,
  isOverstaying,
  manifestText,
  minutesOver,
  photoRetentionDays,
  signManifest,
} from './retention.js';

const NOW = new Date('2026-12-18T05:00:00Z');

describe('cut-offs', () => {
  it('subtracts whole days', () => {
    expect(cutoff(NOW, 90).toISOString()).toBe('2026-09-19T05:00:00.000Z');
    expect(cutoff(NOW, 0).getTime()).toBe(NOW.getTime());
  });

  it('keeps a photo shared by several types for the longest period', () => {
    const byType = new Map([
      ['guest', 30],
      ['vendor', 180],
    ]);
    expect(photoRetentionDays(['guest', 'vendor'], byType, 90)).toBe(180);
    expect(photoRetentionDays(['guest'], byType, 90)).toBe(30);
    expect(photoRetentionDays(['unknown'], byType, 90)).toBe(90);
    expect(photoRetentionDays([], byType, 90)).toBe(90);
  });
});

describe('overstay', () => {
  it('counts only after expected time + grace', () => {
    const expected = new Date('2026-12-18T04:50:00Z');
    expect(isOverstaying(expected, 15, NOW)).toBe(false);
    expect(isOverstaying(expected, 10, NOW)).toBe(false);
    expect(isOverstaying(expected, 5, NOW)).toBe(true);
    expect(minutesOver(expected, NOW)).toBe(10);
    expect(minutesOver(new Date('2026-12-18T06:00:00Z'), NOW)).toBe(0);
  });
});

describe('archive manifest', () => {
  it('builds a relative, zero-padded path that passes the DB CHECK', () => {
    const p = archiveRelativePath('0193a0b1-0000-7000-8000-000000000001', 1n, 2500n);
    expect(p).toBe('0193a0b1-0000-7000-8000-000000000001/audit-000000000001-000000002500.jsonl.gz');
    expect(p).not.toMatch(/^(\/|[A-Za-z]:|\\)/);
    expect(p).not.toContain('..');
  });

  it('signs the manifest with the explicit key or an HKDF key, deterministically', () => {
    const m = { tenantId: 't', fromSeq: 1n, toSeq: 10n, rowCount: 10, lastHash: 'a'.repeat(64), fileSha256: 'b'.repeat(64) };
    expect(manifestText(m)).toBe(`entrygate.audit-archive.v1|t|1|10|10|${'a'.repeat(64)}|${'b'.repeat(64)}`);
    const derived = archiveKey('', 'c'.repeat(64));
    const explicit = archiveKey('d'.repeat(64), 'c'.repeat(64));
    expect(derived).toHaveLength(32);
    expect(explicit.equals(Buffer.from('d'.repeat(64), 'hex'))).toBe(true);
    const sig = signManifest(m, derived);
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    expect(signManifest(m, derived)).toBe(sig);
    expect(signManifest({ ...m, toSeq: 11n }, derived)).not.toBe(sig);
    expect(signManifest(m, explicit)).not.toBe(sig);
  });
});

/** Builds a valid chain of n rows starting at seq `from` after `prev`. */
function chain(from: bigint, n: number, prev: string | null): StoredAuditRow[] {
  const rows: StoredAuditRow[] = [];
  let prevHash = prev;
  for (let i = 0; i < n; i += 1) {
    const base = {
      tenantId: '0193a0b1-0000-7000-8000-000000000001',
      at: new Date(NOW.getTime() + i * 1000),
      seq: from + BigInt(i),
      requestId: null,
      actorType: 'SYSTEM',
      actorUserId: null,
      actorName: 'job',
      actorRole: null,
      siteId: null,
      gateId: null,
      ip: null,
      userAgent: null,
      deviceId: null,
      category: 'SYSTEM',
      action: 'SYSTEM.JOB_REQUESTED',
      entity: 'ScheduledTask',
      entityId: `t${i}`,
      entityLabel: null,
      outcome: 'SUCCESS',
      reason: null,
      changes: null,
      meta: null,
      prevHash,
      hash: '',
    } as StoredAuditRow;
    const hash = computeAuditHash(prevHash, hashRecordFromRow(base));
    rows.push({ ...base, hash });
    prevHash = hash;
  }
  return rows;
}

describe('ArchiveSegmentVerifier', () => {
  it('accepts an intact segment linked to the previous archive', () => {
    const first = chain(1n, 3, null);
    const rest = chain(4n, 3, first.at(-1)?.hash ?? null);
    const v = new ArchiveSegmentVerifier(4n, first.at(-1)?.hash ?? null);
    for (const r of rest) expect(v.push(r)).toBe(true);
    expect(v.brokenAt).toBeNull();
    expect(v.expectedNext).toBe(7n);
    expect(v.lastHash).toBe(rest.at(-1)?.hash);
  });

  it('refuses a changed row, a gap or a wrong link', () => {
    const rows = chain(1n, 4, null);
    const tampered = rows.map((r, i) => (i === 2 ? { ...r, entityLabel: 'changed' } : r));
    const v1 = new ArchiveSegmentVerifier(1n, null);
    tampered.forEach((r) => v1.push(r));
    expect(v1.brokenAt).toBe(3n);

    const v2 = new ArchiveSegmentVerifier(1n, null);
    [rows[0], rows[2]].forEach((r) => r && v2.push(r));
    expect(v2.brokenAt).toBe(2n);

    const v3 = new ArchiveSegmentVerifier(1n, 'f'.repeat(64));
    expect(v3.push(rows[0] as StoredAuditRow)).toBe(false);
  });
});
