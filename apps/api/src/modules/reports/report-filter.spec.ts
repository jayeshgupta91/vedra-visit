/**
 * @file report-filter.spec.ts
 * @module reports
 *
 * Unit tests of the shared report condition: tenant and sites are always in it, user text is only
 * ever a bound parameter with its wildcards escaped, a part of a mobile number is searched only
 * for callers who see full numbers, and the audit gets filter names without values.
 */
import type { ReportQuery } from '@entrygate/shared';
import { describe, expect, it } from 'vitest';
import {
  type ReportScope,
  containsPattern,
  mobileMatch,
  reportAccessKey,
  reportFilterNames,
  reportWhere,
} from './report-filter.js';

const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const scope: ReportScope = {
  tenantId: id(1),
  siteIds: [id(2)],
  fullMobiles: false,
  start: new Date('2026-12-01T00:00:00Z'),
  end: new Date('2026-12-02T00:00:00Z'),
};
const all: ReportQuery = {
  q: "O'Hara",
  siteId: id(3),
  visitorTypeCode: 'GUEST',
  hostEmployeeId: id(4),
  department: 'Sales',
  status: 'CHECKED_OUT',
};

describe('reportWhere', () => {
  it('always limits to the tenant, the period and the caller’s sites', () => {
    const where = reportWhere({}, scope);
    expect(where.sql).toContain('v.tenant_id = ?');
    expect(where.values).toEqual([scope.tenantId, scope.start, scope.end, scope.siteIds]);
    expect(reportWhere({}, { ...scope, siteIds: null }).sql).not.toContain('site_id');
  });

  it('keeps the caller’s sites next to a chosen site', () => {
    const where = reportWhere({ siteId: id(3) }, scope);
    expect(where.sql).toContain('v.site_id = ANY(');
    expect(where.sql).toContain('v.site_id = ?::uuid');
  });

  it('binds every value', () => {
    const where = reportWhere(all, scope);
    for (const text of ["O'Hara", 'GUEST', 'Sales', 'CHECKED_OUT', id(3), id(4)]) {
      expect(where.sql).not.toContain(text);
    }
    expect(where.values).toEqual(expect.arrayContaining(["%O'Hara%", 'GUEST', 'Sales', id(4)]));
  });
});

describe('search text', () => {
  it('takes wildcards literally', () => {
    expect(containsPattern('50%_a\\b')).toBe('%50\\%\\_a\\\\b%');
  });

  it('matches a part of a mobile only for callers who see full numbers', () => {
    expect(mobileMatch('98765', false)).toBeNull();
    expect(mobileMatch('987654321', false)).toBeNull();
    expect(mobileMatch('98765', true)).toEqual({ part: '98765' });
    expect(mobileMatch('98765 432', true)).toEqual({ part: '98765432' });
    for (const full of [true, false]) {
      expect(mobileMatch('9876543210', full)).toEqual({ exact: '9876543210' });
      expect(mobileMatch('+91 98765-43210', full)).toEqual({ exact: '9876543210' });
      expect(mobileMatch('Ravi', full)).toBeNull();
      expect(mobileMatch('%', full)).toBeNull();
    }
  });
});

describe('audit', () => {
  it('names the filters without their values', () => {
    expect(reportFilterNames(all)).toEqual([
      'siteId',
      'visitorTypeCode',
      'hostEmployeeId',
      'department',
      'status',
      'q',
    ]);
    expect(reportFilterNames({ from: '2026-12-01', q: '' })).toEqual([]);
  });

  it('treats another search text as the same report, another filter value as a new one', () => {
    expect(reportAccessKey({ q: 'a' })).toBe(reportAccessKey({ q: 'ab' }));
    expect(reportAccessKey({ q: 'a' })).not.toBe(reportAccessKey({}));
    expect(reportAccessKey({ department: 'A' })).not.toBe(reportAccessKey({ department: 'B' }));
    expect(reportAccessKey(all)).not.toContain('Hara');
  });
});
