/**
 * @file audit-export.spec.ts
 * @module audit
 *
 * Unit tests of the audit export encoding (ADR-026): RFC 4180 CSV escaping, CSV-injection
 * neutralisation, the row mapping (every hashed field, canonical JSON, NULL → empty) and the
 * range/file-name helpers.
 */
import { describe, expect, it } from 'vitest';
import type { StoredAuditRow } from './audit-chain.js';
import {
  AUDIT_EXPORT_COLUMNS,
  auditExportFileName,
  csvCell,
  csvLine,
  rangeDays,
  toAuditExportRecord,
} from './audit-export.js';

describe('csvCell / csvLine', () => {
  it('leaves plain values alone', () => {
    expect(csvCell('VISIT.CHECKED_IN')).toBe('VISIT.CHECKED_IN');
    expect(csvCell('')).toBe('');
  });

  it('quotes commas, quotes and line breaks, doubling inner quotes', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(csvCell('x\r\ny')).toBe('"x\r\ny"');
  });

  it('neutralises formula triggers with a leading apostrophe', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-2')).toBe("'-2");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('\tcmd')).toBe("'\tcmd");
  });

  it('ends a line with CRLF', () => {
    expect(csvLine(['a', 'b,c', ''])).toBe('a,"b,c",\r\n');
  });

  it('keeps non-Latin text as is (the BOM makes Excel read it as UTF-8)', () => {
    expect(csvCell('सुरेश')).toBe('सुरेश');
  });
});

describe('toAuditExportRecord', () => {
  const row: StoredAuditRow = {
    tenantId: '00000000-0000-0000-0000-000000000001',
    seq: 42n,
    at: new Date('2026-12-17T07:30:00.123Z'),
    requestId: 'req-1',
    actorType: 'USER',
    actorUserId: '00000000-0000-0000-0000-000000000002',
    actorName: 'Demo Security Admin',
    actorRole: 'SECURITY_ADMIN',
    siteId: null,
    gateId: null,
    ip: '127.0.0.1',
    userAgent: null,
    deviceId: null,
    category: 'WATCHLIST',
    action: 'WATCHLIST.ENTRY_ADDED',
    entity: 'WatchlistEntry',
    entityId: 'e1',
    entityLabel: 'Watchlist entry (BLOCK)',
    outcome: 'SUCCESS',
    reason: null,
    changes: [{ to: 'BLOCK', field: 'action', from: null }],
    meta: null,
    prevHash: null,
    hash: 'f'.repeat(64),
  };

  it('maps every column, JSON canonically and NULL as empty', () => {
    const r = toAuditExportRecord(row, () => '2026-12-17 13:00:00');
    expect(r.seq).toBe('42');
    expect(r.timeUtc).toBe('2026-12-17T07:30:00.123Z');
    expect(r.timeLocal).toBe('2026-12-17 13:00:00');
    // Canonical JSON: keys sorted, so the auditor can recompute the hash input.
    expect(r.changes).toBe('[{"field":"action","from":null,"to":"BLOCK"}]');
    expect(r.meta).toBe('');
    expect(r.prevHash).toBe('');
    expect(r.siteId).toBe('');
    for (const c of AUDIT_EXPORT_COLUMNS) expect(typeof r[c.key]).toBe('string');
  });

  it('has a unique header per column, covering the hash and prev_hash', () => {
    const headers = AUDIT_EXPORT_COLUMNS.map((c) => c.header);
    expect(new Set(headers).size).toBe(headers.length);
    expect(headers).toEqual(expect.arrayContaining(['seq', 'prev_hash', 'hash', 'tenant_id']));
  });
});

describe('range and file name', () => {
  it('counts calendar days inclusively', () => {
    expect(rangeDays('2026-12-17', '2026-12-17')).toBe(1);
    expect(rangeDays('2026-01-01', '2026-12-31')).toBe(365);
    expect(rangeDays('2026-12-18', '2026-12-17')).toBe(0);
  });

  it('names the download after the product and the range', () => {
    expect(auditExportFileName('2026-12-01', '2026-12-17', 'csv')).toBe(
      'vedra-visit-audit-2026-12-01-2026-12-17.csv',
    );
  });
});
