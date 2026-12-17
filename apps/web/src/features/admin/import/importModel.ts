/**
 * @file features/admin/import/importModel.ts
 * @module web/features/admin/import
 *
 * Pure logic behind the employee CSV import (ADR-027), unit tested without a DOM:
 *   - the downloadable template (the contract's columns and two example rows);
 *   - reading a chosen file's text with the shared `parseCsv` and rejecting what cannot be sent
 *     (an empty file, missing required columns, more than `EMPLOYEE_IMPORT_MAX_ROWS` rows);
 *   - turning the API's dry-run result into preview rows (row number, code, name from the file,
 *     status, field errors) and the "errors only" filter;
 *   - deciding whether the Import button may be enabled (no errors, something to do).
 * PINs from the file are never copied into preview rows: only the API request carries them.
 */
import {
  EMPLOYEE_IMPORT_COLUMNS,
  EMPLOYEE_IMPORT_MAX_PIN_ROWS,
  EMPLOYEE_IMPORT_MAX_ROWS,
  parseCsv,
  type EmployeeImportResult,
  type EmployeeImportRowResult,
} from '@entrygate/shared';

/** A file larger than this is refused before parsing (2000 rows are far below 1 MB). */
export const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024;

/** Columns that must be present in the header (the others are optional). */
export const REQUIRED_IMPORT_COLUMNS = ['code', 'name', 'siteCode'] as const;

/** Create only, or create and update existing employees. */
export type ImportMode = 'create' | 'upsert';

/** The CSV template: header plus two example rows (example PINs are throw-away values). */
export function buildTemplateCsv(): string {
  const rows: string[][] = [
    [...EMPLOYEE_IMPORT_COLUMNS],
    ['E101', 'Anita Desai', 'Finance', '9811000101', 'anita.desai@example.com', 'HQ', 'E001', ''],
    ['E102', 'Rohan Verma', 'Engineering', '9811000102', '', 'HQ', 'E002', '4827'],
  ];
  return `${rows.map((r) => r.join(',')).join('\r\n')}\r\n`;
}

/** Why a file cannot be previewed. */
export type ImportFileProblem =
  | { reason: 'TOO_BIG' }
  | { reason: 'EMPTY' }
  | { reason: 'MISSING_COLUMNS'; missing: string[] }
  | { reason: 'TOO_MANY'; count: number }
  | { reason: 'TOO_MANY_PINS'; count: number; max: number };

/** Result of reading a file. */
export type ParsedImport =
  { ok: true; rows: Record<string, string>[] } | ({ ok: false } & ImportFileProblem);

/**
 * Parses CSV text for the import.
 *
 * @param text - The file contents.
 * @param byteSize - The file size, when known (checked against {@link MAX_IMPORT_FILE_BYTES}).
 */
export function parseImportFile(text: string, byteSize?: number): ParsedImport {
  if (byteSize !== undefined && byteSize > MAX_IMPORT_FILE_BYTES) {
    return { ok: false, reason: 'TOO_BIG' };
  }
  const { headers, rows } = parseCsv(text, EMPLOYEE_IMPORT_COLUMNS);
  if (headers.length === 0 || rows.length === 0) return { ok: false, reason: 'EMPTY' };
  const known = new Set(headers.map((h) => h.toLowerCase()));
  const missing = REQUIRED_IMPORT_COLUMNS.filter((c) => !known.has(c.toLowerCase()));
  if (missing.length > 0) return { ok: false, reason: 'MISSING_COLUMNS', missing };
  if (rows.length > EMPLOYEE_IMPORT_MAX_ROWS) {
    return { ok: false, reason: 'TOO_MANY', count: rows.length };
  }
  // Each PIN is one slow hash on the server, so the number of PIN rows is capped per file.
  const pinRows = rows.filter((r) => r.pin !== undefined).length;
  if (pinRows > EMPLOYEE_IMPORT_MAX_PIN_ROWS) {
    return {
      ok: false,
      reason: 'TOO_MANY_PINS',
      count: pinRows,
      max: EMPLOYEE_IMPORT_MAX_PIN_ROWS,
    };
  }
  return { ok: true, rows };
}

/** One line of the preview. */
export interface PreviewRow {
  /** Stable list key (`r<row>`). */
  id: string;
  /** 1-based data row number (the header is row 0). */
  row: number;
  code: string;
  /** Name as typed in the file (may be empty when the cell is empty). */
  name: string;
  status: EmployeeImportRowResult['status'];
  errors: { field: string; message: string }[];
}

/**
 * Joins the API's per-row results with the names from the file.
 *
 * @param result - The dry-run result.
 * @param rows - The rows that were sent (same order; `row` is 1-based).
 */
export function toPreviewRows(
  result: Pick<EmployeeImportResult, 'rows'>,
  rows: readonly Record<string, string>[],
): PreviewRow[] {
  return result.rows.map((r) => ({
    id: `r${r.row}`,
    row: r.row,
    code: r.code,
    name: rows[r.row - 1]?.name ?? '',
    status: r.status,
    errors: r.errors,
  }));
}

/** The "show errors only" filter. */
export function filterPreview(rows: readonly PreviewRow[], errorsOnly: boolean): PreviewRow[] {
  return errorsOnly ? rows.filter((r) => r.status === 'error') : [...rows];
}

/**
 * Whether "Import N employees" may be pressed: the dry run found no errors and something to write.
 *
 * @returns The number of employees that would be created or updated, or 0 when blocked.
 */
export function importableCount(result: Pick<EmployeeImportResult, 'counts'> | null): number {
  if (!result || result.counts.error > 0) return 0;
  return result.counts.create + result.counts.update;
}
