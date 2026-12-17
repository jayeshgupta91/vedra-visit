/**
 * @file employee-import-rules.spec.ts
 * @module org-admin
 *
 * Unit tests of the employee CSV import validation (ADR-027): row-level schema errors and the
 * cross-row / database rules (duplicate codes, unknown or inactive site, unknown manager, self
 * manager, manager loops through file and database rows, create vs upsert, code held by another
 * login), plus the managers-first ordering and the bounded-concurrency helper.
 */
import { describe, expect, it } from 'vitest';
import {
  type ExistingEmployee,
  type ImportDbState,
  managersFirst,
  mapWithConcurrency,
  normaliseImportRow,
  planEmployeeImport,
} from './employee-import-rules.js';

const HQ = '00000000-0000-7000-8000-000000000001';
const OLD = '00000000-0000-7000-8000-000000000002';

function employee(code: string, id: string, managerId: string | null = null): ExistingEmployee {
  return { id, code, siteId: HQ, managerId, isActive: true };
}

/** A tenant with sites HQ (active) and OLD (inactive), employees E001 and E002 (E002 → E001). */
function state(overrides: Partial<ImportDbState> = {}): ImportDbState {
  return {
    sitesByCode: new Map([
      ['HQ', { id: HQ, isActive: true }],
      ['OLD', { id: OLD, isActive: false }],
    ]),
    employeesByCode: new Map([
      ['E001', employee('E001', 'id-1')],
      ['E002', employee('E002', 'id-2', 'id-1')],
    ]),
    userCodes: new Map([['E001', { userId: 'u-1', employeeId: 'id-1' }]]),
    ...overrides,
  };
}

const row = (r: Record<string, string>) => ({ name: 'Some Body', siteCode: 'HQ', ...r });

function errorsOf(plan: ReturnType<typeof planEmployeeImport>, rowNo: number): string[] {
  return (plan.results[rowNo - 1]?.errors ?? []).map((e) => `${e.field}: ${e.message}`);
}

describe('normaliseImportRow', () => {
  it('maps headers case-insensitively, trims, drops empty cells and unknown columns', () => {
    expect(
      normaliseImportRow({ CODE: ' e9 ', Name: 'Asha', Phone: '  ', SiteCode: 'hq', extra: 'x' }),
    ).toEqual({ code: 'e9', name: 'Asha', siteCode: 'hq' });
  });
});

describe('planEmployeeImport', () => {
  it('accepts valid new rows and counts PIN logins', () => {
    const plan = planEmployeeImport(
      [row({ code: 'e10', pin: '4826' }), row({ code: 'E11', managerCode: 'e10' })],
      'create',
      state(),
    );
    expect(plan.counts).toEqual({ create: 2, update: 0, error: 0, pinLogins: 1 });
    expect(plan.results.map((r) => [r.row, r.code, r.status])).toEqual([
      [1, 'E10', 'create'],
      [2, 'E11', 'create'],
    ]);
    expect(plan.valid[0]?.siteId).toBe(HQ);
  });

  it('reports schema problems per field', () => {
    const plan = planEmployeeImport(
      [{ code: 'E12', name: 'A', siteCode: 'HQ', email: 'not-an-email', pin: '12' }],
      'create',
      state(),
    );
    const fields = (plan.results[0]?.errors ?? []).map((e) => e.field).sort();
    expect(fields).toEqual(['email', 'name', 'pin']);
    expect(plan.counts.error).toBe(1);
  });

  it('flags a code repeated in the file on the later row', () => {
    const plan = planEmployeeImport(
      [row({ code: 'E20' }), row({ code: 'e20' })],
      'create',
      state(),
    );
    expect(plan.results[0]?.status).toBe('create');
    expect(errorsOf(plan, 2)).toEqual(['code: Code E20 is also on row 1']);
  });

  it('needs an existing, active site', () => {
    const plan = planEmployeeImport(
      [row({ code: 'E21', siteCode: 'NOPE' }), row({ code: 'E22', siteCode: 'old' })],
      'create',
      state(),
    );
    expect(errorsOf(plan, 1)).toEqual(['siteCode: Unknown site NOPE']);
    expect(errorsOf(plan, 2)).toEqual(['siteCode: Site OLD is inactive']);
  });

  it('create mode refuses existing codes; upsert mode updates them', () => {
    const rows = [row({ code: 'E002' })];
    expect(errorsOf(planEmployeeImport(rows, 'create', state()), 1)).toEqual([
      'code: Employee E002 already exists',
    ]);
    const upsert = planEmployeeImport(rows, 'upsert', state());
    expect(upsert.results[0]?.status).toBe('update');
    expect(upsert.valid[0]?.existing?.id).toBe('id-2');
  });

  it('refuses a code held by a login that is not the employee’s own', () => {
    const s = state({
      userCodes: new Map([
        ['E001', { userId: 'u-1', employeeId: 'id-1' }],
        ['S900', { userId: 'u-9', employeeId: null }],
      ]),
    });
    const plan = planEmployeeImport(
      [row({ code: 'S900' }), row({ code: 'E001', pin: '5555' })],
      'upsert',
      s,
    );
    expect(errorsOf(plan, 1)).toEqual(['code: Code S900 is used by another login']);
    // E001's own host login carries its code: that is not a clash.
    expect(plan.results[1]?.status).toBe('update');
  });

  it('needs the manager in the database or the file, and not the row itself', () => {
    const plan = planEmployeeImport(
      [
        row({ code: 'E30', managerCode: 'E001' }),
        row({ code: 'E31', managerCode: 'E32' }),
        row({ code: 'E32' }),
        row({ code: 'E33', managerCode: 'E99' }),
        row({ code: 'E34', managerCode: 'E34' }),
      ],
      'create',
      state(),
    );
    expect(plan.results.slice(0, 3).map((r) => r.status)).toEqual(['create', 'create', 'create']);
    expect(errorsOf(plan, 4)).toEqual(['managerCode: Unknown manager E99']);
    expect(errorsOf(plan, 5)).toEqual(['managerCode: An employee cannot be their own manager']);
  });

  it('detects a manager loop within the file', () => {
    const plan = planEmployeeImport(
      [row({ code: 'E40', managerCode: 'E41' }), row({ code: 'E41', managerCode: 'E40' })],
      'create',
      state(),
    );
    expect(plan.counts.error).toBe(2);
    expect(errorsOf(plan, 1)[0]).toContain('reports to E40');
  });

  it('detects a loop through a database reporting line (E002 reports to E001)', () => {
    const plan = planEmployeeImport(
      [row({ code: 'E001', managerCode: 'E002' })],
      'upsert',
      state(),
    );
    expect(errorsOf(plan, 1)).toEqual([
      'managerCode: Manager E002 reports to E001, directly or through others',
    ]);
  });

  it('accepts re-pointing a database line when the file breaks the loop too', () => {
    // E002 moves under E50 (new) and E001 moves under E002: no loop any more.
    const plan = planEmployeeImport(
      [
        row({ code: 'E50' }),
        row({ code: 'E002', managerCode: 'E50' }),
        row({ code: 'E001', managerCode: 'E002' }),
      ],
      'upsert',
      state(),
    );
    expect(plan.counts).toMatchObject({ create: 1, update: 2, error: 0 });
  });

  it('keeps the stored manager when the cell is empty (loop check uses it)', () => {
    // E001 has no manager; E002 keeps "reports to E001"; no loop.
    const plan = planEmployeeImport([row({ code: 'E002' })], 'upsert', state());
    expect(plan.counts.error).toBe(0);
  });
});

describe('managersFirst', () => {
  it('orders new managers before their reports', () => {
    const plan = planEmployeeImport(
      [
        row({ code: 'E62', managerCode: 'E61' }),
        row({ code: 'E61', managerCode: 'E60' }),
        row({ code: 'E60' }),
      ],
      'create',
      state(),
    );
    expect(managersFirst(plan.valid).map((r) => r.data.code)).toEqual(['E60', 'E61', 'E62']);
  });
});

describe('mapWithConcurrency', () => {
  it('keeps order and never exceeds the limit', async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapWithConcurrency([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5 * (8 - n)));
      inFlight--;
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40, 50, 60, 70]);
    expect(peak).toBe(3);
  });

  it('handles an empty list', async () => {
    expect(await mapWithConcurrency([], 4, (n: number) => Promise.resolve(n))).toEqual([]);
  });
});
