/**
 * @file features/audit/auditExportModel.spec.ts
 * @module web/features/audit
 *
 * Unit tests of the audit export dialog logic: default range, range validation (the server limit
 * of 366 days) and the request built from the dialog and the viewer's filters.
 */
import { describe, expect, it } from 'vitest';
import {
  buildExportRequest,
  defaultExportValues,
  rangeDays,
  validateExportRange,
} from './auditExportModel';

describe('defaultExportValues', () => {
  it('uses the viewer range when there is one', () => {
    expect(
      defaultExportValues({ from: '2026-12-01', to: '2026-12-10' }, '2026-12-17', '2026-11-17'),
    ).toEqual({ from: '2026-12-01', to: '2026-12-10', format: 'xlsx' });
  });

  it('falls back to the last 30 days', () => {
    expect(defaultExportValues({}, '2026-12-17', '2026-11-17')).toEqual({
      from: '2026-11-17',
      to: '2026-12-17',
      format: 'xlsx',
    });
  });

  it('fills only the missing side', () => {
    expect(defaultExportValues({ from: '2026-12-05' }, '2026-12-17', '2026-11-17')).toMatchObject({
      from: '2026-12-05',
      to: '2026-12-17',
    });
  });
});

describe('range validation', () => {
  it('counts days inclusively', () => {
    expect(rangeDays('2026-12-01', '2026-12-01')).toBe(1);
    expect(rangeDays('2026-12-01', '2026-12-31')).toBe(31);
    expect(rangeDays('', '2026-12-31')).toBe(0);
  });

  it('accepts one year and refuses more, or a reversed range', () => {
    expect(validateExportRange('2026-01-01', '2026-12-17')).toBeNull();
    expect(validateExportRange('2025-12-16', '2026-12-17')).toBe('error.INVALID_RANGE');
    expect(validateExportRange('2026-12-17', '2026-12-01')).toBe('auditExport.err.range');
    expect(validateExportRange('', '')).toBe('auditExport.err.range');
  });
});

describe('buildExportRequest', () => {
  it('carries the range, format and the non-empty filters', () => {
    const r = buildExportRequest(
      { from: '2026-12-01', to: '2026-12-17', format: 'csv' },
      { category: 'VISIT', q: 'Imran', action: '' },
    );
    expect(r).toEqual({
      ok: true,
      data: { from: '2026-12-01', to: '2026-12-17', format: 'csv', category: 'VISIT', q: 'Imran' },
    });
  });

  it('returns the problem for a bad range', () => {
    const r = buildExportRequest({ from: '2026-12-17', to: '2026-12-01', format: 'xlsx' }, {});
    expect(r).toEqual({ ok: false, error: 'auditExport.err.range' });
  });
});
