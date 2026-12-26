/**
 * @file features/admin7/savedReportModel.spec.ts
 * @module web/features/admin7
 *
 * Unit tests of the saved-report conversion: quick ranges are stored as "last N days" so they stay
 * current, hand-picked ranges as two dates, and both come back as page state with their filters.
 * The search text is never stored.
 */
import { SavedReportDefinitionSchema } from '@entrygate/shared';
import { describe, expect, it } from 'vitest';
import { daysAgoIso } from '@/lib/format';
import { definitionFromView, viewFromDefinition } from './savedReportModel';

describe('definitionFromView', () => {
  it('stores a quick range as last N days', () => {
    const d = definitionFromView({ range: '30', from: '2026-11-19', to: '2026-12-18' });
    expect(d.range).toEqual({ lastDays: 30 });
    expect(d.report).toBe('SUMMARY');
  });
  it('stores a custom range as dates', () => {
    const d = definitionFromView({ range: 'custom', from: '2026-12-01', to: '2026-12-10' });
    expect(d.range).toEqual({ from: '2026-12-01', to: '2026-12-10' });
  });
});

describe('viewFromDefinition', () => {
  it('maps last 7 / 30 / 90 days back to the quick range keys', () => {
    for (const n of [7, 30, 90]) {
      const v = viewFromDefinition(
        { report: 'SUMMARY', range: { lastDays: n }, filters: {}, columns: [], groupBy: null },
        '2026-12-18',
      );
      expect(v.range).toBe(String(n));
      expect(v.to).toBe('2026-12-18');
    }
  });
  it('treats another N as a custom range and keeps absolute dates', () => {
    const odd = viewFromDefinition(
      { report: 'SUMMARY', range: { lastDays: 14 }, filters: {}, columns: [], groupBy: null },
      '2026-12-18',
    );
    expect(odd.range).toBe('custom');
    const abs = viewFromDefinition(
      {
        report: 'SUMMARY',
        range: { from: '2026-01-01', to: '2026-01-31' },
        filters: {},
        columns: [],
        groupBy: null,
      },
      '2026-12-18',
    );
    expect(abs).toEqual({ range: 'custom', from: '2026-01-01', to: '2026-01-31' });
  });
});

describe('saved filters', () => {
  const view = {
    range: '7',
    from: daysAgoIso(6),
    to: '2026-12-18',
    siteId: '00000000-0000-4000-8000-0000000000b1',
    visitorTypeCode: 'VENDOR',
    hostEmployeeId: '00000000-0000-4000-8000-000000000301',
    department: 'Human Resources',
    status: 'CHECKED_IN',
  } as const;

  it('are stored in the contract shape and come back as the same view', () => {
    const d = definitionFromView({ ...view });
    expect(SavedReportDefinitionSchema.parse(d).filters).toEqual({
      siteIds: [view.siteId],
      visitorTypeCodes: ['VENDOR'],
      hostEmployeeId: view.hostEmployeeId,
      department: 'Human Resources',
      status: 'CHECKED_IN',
    });
    expect(viewFromDefinition(d, '2026-12-18')).toEqual(view);
  });

  it('never include the search text', () => {
    const d = definitionFromView({ ...view, q: 'Ravi' } as Parameters<
      typeof definitionFromView
    >[0]);
    expect(d.filters).not.toHaveProperty('q');
    expect(JSON.stringify(d)).not.toContain('Ravi');
  });

  it('are empty for a report saved before there were filters', () => {
    const old = viewFromDefinition(
      SavedReportDefinitionSchema.parse({
        report: 'SUMMARY',
        range: { from: '2026-01-01', to: '2026-01-31' },
      }),
      '2026-12-18',
    );
    expect(Object.keys(old).sort()).toEqual(['from', 'range', 'to']);
  });

  it('skip a stored value the page cannot use', () => {
    const v = viewFromDefinition(
      {
        report: 'SUMMARY',
        range: { lastDays: 30 },
        filters: { status: 'REJECTED', q: 'Ravi' },
        columns: [],
        groupBy: null,
      },
      '2026-12-18',
    );
    expect(v).not.toHaveProperty('status');
    expect(v).not.toHaveProperty('q');
  });
});
