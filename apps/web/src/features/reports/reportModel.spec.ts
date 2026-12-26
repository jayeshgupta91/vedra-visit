/**
 * @file features/reports/reportModel.spec.ts
 * @module web/features/reports
 *
 * Unit tests of the Reports filters: they round-trip through the URL, the search text never gets
 * into it, unusable values from a link are dropped, and the same query goes to every endpoint.
 */
import { describe, expect, it } from 'vitest';
import { daysAgoIso, todayIso } from '@/lib/format';
import {
  dateProblem,
  readReportParams,
  toReportQuery,
  withoutFilters,
  writeReportParams,
  type ReportView,
} from './reportModel';

const HOST = '00000000-0000-4000-8000-000000000301';
const SITE = '00000000-0000-4000-8000-0000000000b1';

const full: ReportView = {
  range: 'custom',
  from: '2026-12-01',
  to: '2026-12-10',
  siteId: SITE,
  visitorTypeCode: 'VENDOR',
  hostEmployeeId: HOST,
  department: 'Human Resources',
  status: 'CHECKED_OUT',
};

describe('report URL state', () => {
  it('leaves the URL empty for the default view', () => {
    const state = readReportParams(new URLSearchParams());
    expect(state).toEqual({
      view: { range: '30', from: daysAgoIso(29), to: todayIso() },
      page: 1,
      pageSize: 25,
    });
    expect(writeReportParams(state).toString()).toBe('');
  });

  it('round-trips dates, filters, page and page size', () => {
    const state = { view: full, page: 3, pageSize: 50 };
    expect(readReportParams(writeReportParams(state))).toEqual(state);
  });

  it('stores a quick range by name, so a shared link stays current', () => {
    const params = writeReportParams({
      view: { range: '7', from: daysAgoIso(6), to: todayIso() },
      page: 1,
      pageSize: 25,
    });
    expect(params.toString()).toBe('range=7');
    expect(readReportParams(params).view.from).toBe(daysAgoIso(6));
  });

  it('has no place for the search text', () => {
    const params = writeReportParams({
      view: { ...full, q: 'Ravi 9876543210' } as ReportView,
      page: 1,
      pageSize: 25,
    });
    expect(params.toString()).not.toContain('Ravi');
    expect(params.toString()).not.toContain('9876543210');
    expect(readReportParams(new URLSearchParams('q=Ravi')).view).not.toHaveProperty('q');
  });

  it('drops values the API would refuse', () => {
    const state = readReportParams(
      new URLSearchParams('site=abc&host=1&status=REJECTED&page=-2&size=7&range=400'),
    );
    expect(state).toEqual({
      view: { range: '30', from: daysAgoIso(29), to: todayIso() },
      page: 1,
      pageSize: 25,
    });
  });
});

describe('toReportQuery', () => {
  it('sends the dates, the filters and the trimmed search', () => {
    expect(toReportQuery(full, '  asha ')).toEqual({
      from: '2026-12-01',
      to: '2026-12-10',
      q: 'asha',
      siteId: SITE,
      visitorTypeCode: 'VENDOR',
      hostEmployeeId: HOST,
      department: 'Human Resources',
      status: 'CHECKED_OUT',
    });
  });
  it('leaves out an empty search and cleared filters', () => {
    expect(toReportQuery(withoutFilters(full), ' ')).toEqual({
      from: '2026-12-01',
      to: '2026-12-10',
    });
  });
});

describe('dateProblem', () => {
  const view = (from: string, to: string): ReportView => ({ range: 'custom', from, to });
  it('accepts up to 366 days', () => {
    expect(dateProblem(view('2026-01-01', '2026-01-01'))).toBeNull();
    expect(dateProblem(view('2025-12-27', '2026-12-27'))).toBeNull();
  });
  it('names what is wrong', () => {
    expect(dateProblem(view('', '2026-01-01'))).toBe('invalid');
    expect(dateProblem(view('2026-01-02', '2026-01-01'))).toBe('invalid');
    expect(dateProblem(view('2025-01-01', '2026-12-01'))).toBe('tooLong');
  });
});
