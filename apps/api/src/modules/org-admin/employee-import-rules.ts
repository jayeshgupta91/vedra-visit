/**
 * @file employee-import-rules.ts
 * @module org-admin
 *
 * Validation of an employee CSV import (ADR-027, contracts/org-admin.ts), pure so it is unit
 * tested without a database (employee-import-rules.spec.ts). The service loads the tenant's
 * sites, employees and code-holding users into an {@link ImportDbState}; {@link planEmployeeImport}
 * then checks every row:
 *   - the row itself against `EmployeeImportRowSchema` (field errors);
 *   - a code may appear only once in the file;
 *   - `siteCode` must be an existing, ACTIVE site;
 *   - mode `create`: the code must be new; mode `upsert`: an existing code is an update;
 *   - the code must not be held by a login that is not this employee's own login (the same
 *     one-namespace rule as admin-users `assertEmployeeCodeFree`: PIN login finds the account by
 *     code);
 *   - `managerCode` must name an employee in the database or in the same file, not the row
 *     itself, and must not close a loop in the reporting line (file rows and database rows
 *     together).
 *
 * Upsert semantics: the file is not a full replacement. Empty optional cells (department,
 * phone, email, managerCode) KEEP the stored value, so a file with only code,name,siteCode
 * cannot wipe contact details; clearing a value is done on the edit screen.
 */
import {
  EMPLOYEE_IMPORT_COLUMNS,
  type EmployeeImportRow,
  type EmployeeImportRowResult,
  EmployeeImportRowSchema,
} from '@entrygate/shared';

/** An employee as the import needs it. */
export interface ExistingEmployee {
  id: string;
  code: string;
  siteId: string;
  managerId: string | null;
  isActive: boolean;
}

/** The tenant data an import is checked against. */
export interface ImportDbState {
  /** Every site of the tenant by (upper-case) code. */
  sitesByCode: ReadonlyMap<string, { id: string; isActive: boolean }>;
  /** Every employee of the tenant by code. */
  employeesByCode: ReadonlyMap<string, ExistingEmployee>;
  /** Users holding an employee code: code → the user and the employee it is linked to. */
  userCodes: ReadonlyMap<string, { userId: string; employeeId: string | null }>;
}

/** A valid row, ready to be written. */
export interface PlannedImportRow {
  /** 1-based data row number. */
  row: number;
  status: 'create' | 'update';
  data: EmployeeImportRow;
  siteId: string;
  /** The stored employee for an update. */
  existing: ExistingEmployee | null;
}

/** Result of {@link planEmployeeImport}. */
export interface ImportPlan {
  /** One entry per input row, in input order. */
  results: EmployeeImportRowResult[];
  /** The valid rows (all rows when `errorCount` is 0). */
  valid: PlannedImportRow[];
  counts: { create: number; update: number; error: number; pinLogins: number };
}

const CANONICAL_COLUMNS = new Map<string, string>(
  EMPLOYEE_IMPORT_COLUMNS.map((c) => [c.toLowerCase(), c]),
);

/**
 * Normalises a raw row as sent by the browser: header names matched case-insensitively to the
 * template columns (unknown ones dropped), values trimmed, empty cells removed so optional
 * fields come out undefined. The browser's `parseCsv` already does this; the API repeats it
 * because a client may send rows built another way.
 *
 * @param raw - Header → cell text.
 * @returns The cleaned row.
 */
export function normaliseImportRow(raw: Readonly<Record<string, string>>): Record<string, string> {
  const row: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    const column = CANONICAL_COLUMNS.get(key.trim().toLowerCase());
    const text = typeof value === 'string' ? value.trim() : '';
    if (column && text.length > 0) row[column] = text;
  }
  return row;
}

type FieldError = { field: string; message: string };

/**
 * Validates an import against the tenant's data. Nothing is written.
 *
 * @param rawRows - Rows from the request (header → text).
 * @param mode    - `create` (existing codes are errors) or `upsert` (existing codes update).
 * @param state   - Sites, employees and code-holding users of the tenant.
 * @returns Per-row results, the valid rows and the counts.
 */
export function planEmployeeImport(
  rawRows: readonly Readonly<Record<string, string>>[],
  mode: 'create' | 'upsert',
  state: ImportDbState,
): ImportPlan {
  // Pass 1: row-level validation, and which codes the file contains (for duplicates/managers).
  const parsed = rawRows.map((raw, idx) => {
    const clean = normaliseImportRow(raw);
    const result = EmployeeImportRowSchema.safeParse(clean);
    const errors: FieldError[] = result.success
      ? []
      : result.error.issues.map((i) => ({
          field: String(i.path[0] ?? 'row'),
          message: i.message,
        }));
    return {
      row: idx + 1,
      code: (clean.code ?? '').toUpperCase(),
      data: result.success ? result.data : null,
      errors,
    };
  });

  const firstRowOfCode = new Map<string, number>();
  for (const p of parsed) {
    if (p.code && !firstRowOfCode.has(p.code)) firstRowOfCode.set(p.code, p.row);
  }

  // The reporting line after the import (code → manager code), for the cycle check. Database
  // managers are stored by id, so translate them to codes first.
  const codeOfId = new Map<string, string>();
  for (const e of state.employeesByCode.values()) codeOfId.set(e.id, e.code);
  const managerOf = new Map<string, string | null>();
  for (const e of state.employeesByCode.values()) {
    managerOf.set(e.code, e.managerId ? (codeOfId.get(e.managerId) ?? null) : null);
  }
  for (const p of parsed) {
    if (!p.data || firstRowOfCode.get(p.code) !== p.row) continue;
    const existing = state.employeesByCode.get(p.code);
    const keptManager = existing?.managerId ? (codeOfId.get(existing.managerId) ?? null) : null;
    managerOf.set(p.code, p.data.managerCode ?? keptManager);
  }

  // Pass 2: cross-row and database checks.
  const results: EmployeeImportRowResult[] = [];
  const valid: PlannedImportRow[] = [];
  let pinLogins = 0;
  for (const p of parsed) {
    const errors = [...p.errors];
    const data = p.data;
    let siteId: string | null = null;
    let existing: ExistingEmployee | null = null;
    if (data) {
      const first = firstRowOfCode.get(p.code);
      if (first !== p.row) {
        errors.push({ field: 'code', message: `Code ${p.code} is also on row ${first}` });
      }
      const site = state.sitesByCode.get(data.siteCode);
      if (!site) errors.push({ field: 'siteCode', message: `Unknown site ${data.siteCode}` });
      else if (!site.isActive) {
        errors.push({ field: 'siteCode', message: `Site ${data.siteCode} is inactive` });
      } else siteId = site.id;

      existing = state.employeesByCode.get(data.code) ?? null;
      if (existing && mode === 'create') {
        errors.push({ field: 'code', message: `Employee ${data.code} already exists` });
      }
      const holder = state.userCodes.get(data.code);
      if (holder && (!existing || holder.employeeId !== existing.id)) {
        errors.push({ field: 'code', message: `Code ${data.code} is used by another login` });
      }

      if (data.managerCode) {
        if (data.managerCode === data.code) {
          errors.push({ field: 'managerCode', message: 'An employee cannot be their own manager' });
        } else if (
          !state.employeesByCode.has(data.managerCode) &&
          !firstRowOfCode.has(data.managerCode)
        ) {
          errors.push({ field: 'managerCode', message: `Unknown manager ${data.managerCode}` });
        } else if (closesLoop(data.code, managerOf)) {
          errors.push({
            field: 'managerCode',
            message: `Manager ${data.managerCode} reports to ${data.code}, directly or through others`,
          });
        }
      }
    }

    if (errors.length > 0 || !data || !siteId) {
      results.push({ row: p.row, code: p.code, status: 'error', errors });
      continue;
    }
    const status = existing ? 'update' : 'create';
    results.push({ row: p.row, code: p.code, status, errors: [] });
    valid.push({ row: p.row, status, data, siteId, existing });
    if (data.pin) pinLogins++;
  }

  return {
    results,
    valid,
    counts: {
      create: results.filter((r) => r.status === 'create').length,
      update: results.filter((r) => r.status === 'update').length,
      error: results.filter((r) => r.status === 'error').length,
      pinLogins,
    },
  };
}

/**
 * True when following the reporting line up from `code`'s manager comes back to `code`.
 * A pre-existing loop elsewhere stops the walk instead of hanging it.
 */
function closesLoop(code: string, managerOf: ReadonlyMap<string, string | null>): boolean {
  const seen = new Set<string>();
  let cursor = managerOf.get(code) ?? null;
  while (cursor) {
    if (cursor === code) return true;
    if (seen.has(cursor)) return false;
    seen.add(cursor);
    cursor = managerOf.get(cursor) ?? null;
  }
  return false;
}

/**
 * Orders new employees so that a manager created by the same import is inserted before the
 * people reporting to them (the manager foreign key is checked per insert statement, and a
 * large createMany may be split into several statements).
 *
 * @param rows - Rows to create.
 * @returns The same rows, managers first.
 */
export function managersFirst(rows: readonly PlannedImportRow[]): PlannedImportRow[] {
  const byCode = new Map(rows.map((r) => [r.data.code, r]));
  const depth = new Map<string, number>();
  const depthOf = (code: string, guard: number): number => {
    const known = depth.get(code);
    if (known !== undefined) return known;
    const manager = byCode.get(code)?.data.managerCode;
    // `guard` bounds the walk; plans with loops never get here (they are errors).
    const d =
      manager && byCode.has(manager) && guard < rows.length ? depthOf(manager, guard + 1) + 1 : 0;
    depth.set(code, d);
    return d;
  };
  return [...rows].sort((a, b) => depthOf(a.data.code, 0) - depthOf(b.data.code, 0));
}

/**
 * Runs async work over items with at most `limit` in flight, keeping result order. Used for
 * argon2 PIN hashing: argon2 runs on libuv's thread pool, so more than its size in flight only
 * queues, and a bound keeps memory (19 MiB per hash) predictable on the 2 GB server.
 *
 * @param items  - Inputs.
 * @param limit  - Maximum concurrent tasks (≥ 1).
 * @param worker - Async work per item.
 * @returns Results in input order.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const run = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, run));
  return results;
}
