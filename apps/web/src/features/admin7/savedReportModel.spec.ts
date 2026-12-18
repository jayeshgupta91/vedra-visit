/**
 * @file features/admin7/savedReportModel.spec.ts
 * @module web/features/admin7
 *
 * Unit tests of the saved-report conversion: quick ranges are stored as "last N days" so they stay
 * current, hand-picked ranges as two dates, and both come back as page state.
 */
import { describe, expect, it } from 'vitest';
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
