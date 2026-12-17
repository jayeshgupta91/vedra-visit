/**
 * @file features/admin/import/importModel.spec.ts
 * @module web/features/admin/import
 *
 * Unit tests of the employee import preview model: the template, file rejection (empty, missing
 * columns, too many rows, too big), row and error mapping from a dry-run result, the errors-only
 * filter and when the Import button may be enabled.
 */
import { describe, expect, it } from 'vitest';
import {
  EMPLOYEE_IMPORT_COLUMNS,
  EMPLOYEE_IMPORT_MAX_PIN_ROWS,
  EMPLOYEE_IMPORT_MAX_ROWS,
  parseCsv,
  type EmployeeImportResult,
} from '@entrygate/shared';
import {
  MAX_IMPORT_FILE_BYTES,
  buildTemplateCsv,
  filterPreview,
  importableCount,
  parseImportFile,
  toPreviewRows,
} from './importModel';

describe('template', () => {
  it('has the contract columns and two example rows that parse back', () => {
    const { headers, rows } = parseCsv(buildTemplateCsv(), EMPLOYEE_IMPORT_COLUMNS);
    expect(headers).toEqual([...EMPLOYEE_IMPORT_COLUMNS]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ code: 'E101', name: 'Anita Desai', siteCode: 'HQ' });
    // Empty cells are omitted, not sent as "".
    expect(rows[0]).not.toHaveProperty('pin');
    expect(rows[1]).toHaveProperty('pin');
  });
});

describe('parseImportFile', () => {
  const header = 'code,name,siteCode\r\n';

  it('accepts a valid file and normalises header case', () => {
    const r = parseImportFile('Code,NAME,sitecode,Department\nE1,Asha,HQ,Sales\n');
    expect(r).toEqual({
      ok: true,
      rows: [{ code: 'E1', name: 'Asha', siteCode: 'HQ', department: 'Sales' }],
    });
  });

  it('rejects an empty file and a header with no rows', () => {
    expect(parseImportFile('')).toEqual({ ok: false, reason: 'EMPTY' });
    expect(parseImportFile('  \n\n')).toEqual({ ok: false, reason: 'EMPTY' });
    expect(parseImportFile(header)).toEqual({ ok: false, reason: 'EMPTY' });
  });

  it('rejects a file without the required columns', () => {
    const r = parseImportFile('code,department\nE1,Sales\n');
    expect(r).toEqual({ ok: false, reason: 'MISSING_COLUMNS', missing: ['name', 'siteCode'] });
  });

  it('rejects more than the maximum number of rows', () => {
    const body = Array.from({ length: EMPLOYEE_IMPORT_MAX_ROWS + 1 }, (_, i) => `E${i},N${i},HQ`);
    const r = parseImportFile(`${header}${body.join('\n')}`);
    expect(r).toEqual({ ok: false, reason: 'TOO_MANY', count: EMPLOYEE_IMPORT_MAX_ROWS + 1 });
    const ok = parseImportFile(`${header}${body.slice(0, EMPLOYEE_IMPORT_MAX_ROWS).join('\n')}`);
    expect(ok.ok).toBe(true);
  });

  it('rejects more rows with a PIN than the per-file cap allows', () => {
    const body = Array.from(
      { length: EMPLOYEE_IMPORT_MAX_PIN_ROWS + 1 },
      (_, i) => `E${i},N${i},HQ,4827`,
    );
    expect(parseImportFile(`code,name,siteCode,pin\n${body.join('\n')}`)).toEqual({
      ok: false,
      reason: 'TOO_MANY_PINS',
      count: EMPLOYEE_IMPORT_MAX_PIN_ROWS + 1,
      max: EMPLOYEE_IMPORT_MAX_PIN_ROWS,
    });
    expect(
      parseImportFile(
        `code,name,siteCode,pin\n${body.slice(0, EMPLOYEE_IMPORT_MAX_PIN_ROWS).join('\n')}`,
      ).ok,
    ).toBe(true);
  });

  it('rejects a file over the size limit before parsing', () => {
    expect(parseImportFile(`${header}E1,A,HQ`, MAX_IMPORT_FILE_BYTES + 1)).toEqual({
      ok: false,
      reason: 'TOO_BIG',
    });
  });
});

const result = (rows: EmployeeImportResult['rows']): EmployeeImportResult => ({
  dryRun: true,
  applied: false,
  counts: {
    create: rows.filter((r) => r.status === 'create').length,
    update: rows.filter((r) => r.status === 'update').length,
    error: rows.filter((r) => r.status === 'error').length,
    pinLogins: 1,
  },
  rows,
});

describe('preview rows', () => {
  const sent: Record<string, string>[] = [
    { code: 'E101', name: 'Anita Desai', siteCode: 'HQ', pin: '4827' },
    { code: 'E102', name: 'Rohan Verma', siteCode: 'HQ2' },
    { code: 'E001', name: 'Asha Rao', siteCode: 'HQ' },
  ];
  const dry = result([
    { row: 1, code: 'E101', status: 'create', errors: [] },
    {
      row: 2,
      code: 'E102',
      status: 'error',
      errors: [{ field: 'siteCode', message: 'Unknown site HQ2' }],
    },
    { row: 3, code: 'E001', status: 'update', errors: [] },
  ]);

  it('joins the API result with the names from the file and keeps the errors', () => {
    const rows = toPreviewRows(dry, sent);
    expect(rows.map((r) => [r.row, r.code, r.name, r.status])).toEqual([
      [1, 'E101', 'Anita Desai', 'create'],
      [2, 'E102', 'Rohan Verma', 'error'],
      [3, 'E001', 'Asha Rao', 'update'],
    ]);
    expect(rows[1]?.errors).toEqual([{ field: 'siteCode', message: 'Unknown site HQ2' }]);
    expect(new Set(rows.map((r) => r.id)).size).toBe(3);
  });

  it('never copies a PIN into the preview', () => {
    expect(JSON.stringify(toPreviewRows(dry, sent))).not.toContain('4827');
  });

  it('tolerates a result row without a matching input row', () => {
    expect(toPreviewRows(dry, [])[0]?.name).toBe('');
  });

  it('"errors only" keeps just the failing rows', () => {
    const rows = toPreviewRows(dry, sent);
    expect(filterPreview(rows, true).map((r) => r.code)).toEqual(['E102']);
    expect(filterPreview(rows, false)).toHaveLength(3);
  });
});

describe('importableCount', () => {
  it('is the number to write when there are no errors', () => {
    expect(
      importableCount(
        result([
          { row: 1, code: 'A', status: 'create', errors: [] },
          { row: 2, code: 'B', status: 'update', errors: [] },
        ]),
      ),
    ).toBe(2);
  });
  it('is 0 while any row has an error, with no result, or when nothing would change', () => {
    expect(
      importableCount(
        result([
          { row: 1, code: 'A', status: 'create', errors: [] },
          { row: 2, code: 'B', status: 'error', errors: [{ field: 'code', message: 'x' }] },
        ]),
      ),
    ).toBe(0);
    expect(importableCount(null)).toBe(0);
    expect(importableCount(result([]))).toBe(0);
  });
});
