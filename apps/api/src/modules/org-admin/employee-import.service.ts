/**
 * @file employee-import.service.ts
 * @module org-admin
 *
 * Employee CSV import (ADR-027, contracts/org-admin.ts, permission `org.manage`):
 * `POST /admin/employees/import`. The browser parses the file (shared `parseCsv`) and sends the
 * rows as JSON; every row is validated again here (employee-import-rules.ts).
 *
 *   dryRun: true   validate and report per row; nothing is written, no PIN is hashed.
 *   dryRun: false  validate; if ANY row is invalid, report and write nothing. Otherwise apply
 *                  every row in ONE transaction (all or nothing).
 *
 * Apply, in order:
 *   1. PINs are hashed BEFORE the transaction (argon2id, the login parameters, through the auth
 *      module's PasswordHasher), at most 2 at a time, so the transaction is not held open for
 *      the hashing time; at most 500 rows of a file may carry a PIN (400 IMPORT_TOO_MANY_PINS);
 *   2. inside the transaction, under the tenant's org-structure lock (so a site cannot be
 *      deactivated half-way), the plan is computed again on fresh data (a concurrent change
 *      turns into row errors, not a half import);
 *   3. new employees are inserted managers-first; existing ones (mode upsert) are updated and
 *      re-activated, and their linked login follows a name/site change (same rule as
 *      EmployeesAdminService.syncLinkedUser);
 *   4. a row with a `pin` creates the HOST login (employee code + PIN, the employee's site), or
 *      resets the PIN of the existing login: lockout cleared, login re-enabled, its sessions
 *      revoked (the importing admin's own session is kept).
 *
 * Audit: exactly ONE `ADMIN.EMPLOYEES_IMPORTED` record in the same transaction, with
 * `meta` = mode + counts. No names, phones, emails or PINs, and no per-row records: a
 * 2000-row import would otherwise add thousands of chain entries under the audit lock. The
 * sessions it revokes are counted in the same record (`sessionsRevoked`).
 */
import { availableParallelism } from 'node:os';
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  EMPLOYEE_IMPORT_MAX_PIN_ROWS,
  EMPLOYEE_IMPORT_MAX_ROWS,
  type EmployeeImportRequest,
  type EmployeeImportResult,
  OrgAdminErrorCode,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import type { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { requirePrincipal } from '../../common/context/site-scope.js';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { PasswordHasher } from '../auth/credentials.js';
import {
  concurrentSaveConflict,
  hostRole,
  isUniqueViolation,
} from '../admin-users/people-checks.js';
import { linkedUserSiteIds } from '../admin-users/people-rules.js';
import {
  type ImportDbState,
  type ImportPlan,
  managersFirst,
  mapWithConcurrency,
  normaliseImportRow,
  planEmployeeImport,
} from './employee-import-rules.js';
import { lockOrgStructure } from './sites-admin.service.js';

/**
 * PIN hashes in flight: at most 2 (ADR-027). On the 1–2 vCPU server this leaves CPU and two of
 * libuv's four pool threads for logins (argon2 verify), photo uploads and file reads, so an
 * import does not starve check-ins at the gate.
 */
const HASH_CONCURRENCY = Math.max(1, Math.min(2, availableParallelism()));

/**
 * Apply transaction limits. Prisma's 5 s default is too short for 2000 rows (each update is a
 * round trip); `maxWait` bounds the wait for a pool connection.
 */
const APPLY_TX_OPTIONS = { timeout: 120_000, maxWait: 10_000 } as const;

/** What the import reads: the model delegates of the tenant client or of a transaction. */
type ImportReader = Pick<TenantTx, 'site' | 'employee' | 'user'>;

/** Counts recorded in the audit meta and logged by the tests. */
interface ApplyCounts {
  created: number;
  updated: number;
  reactivated: number;
  loginsCreated: number;
  pinsReset: number;
  sessionsRevoked: number;
}

/** Employee CSV import. */
@Injectable()
export class EmployeeImportService {
  /**
   * @param db     - Tenant-scoped Prisma client.
   * @param audit  - Audit writer.
   * @param hasher - argon2id hashing (auth module parameters).
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    private readonly hasher: PasswordHasher,
  ) {}

  /**
   * `POST /admin/employees/import`.
   *
   * @param req - Mode, dryRun and the raw rows.
   * @returns Per-row results and counts; `applied` is true only when the rows were written.
   * @throws 400 IMPORT_TOO_LARGE (> 2000 rows), 400 IMPORT_TOO_MANY_PINS (> 500 rows with a
   *         PIN), 409 CONFLICT (tenant has no HOST role while a
   *         row has a PIN; or a concurrent save hit a unique index).
   * @sideeffect On apply: employees and HOST logins written, sessions of reset logins revoked,
   *             one audit `ADMIN.EMPLOYEES_IMPORTED`.
   */
  async import(req: EmployeeImportRequest): Promise<EmployeeImportResult> {
    if (req.rows.length > EMPLOYEE_IMPORT_MAX_ROWS) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        OrgAdminErrorCode.IMPORT_TOO_LARGE,
        `A file can have at most ${EMPLOYEE_IMPORT_MAX_ROWS} rows. Split it into smaller files.`,
        { maxRows: EMPLOYEE_IMPORT_MAX_ROWS, rows: req.rows.length },
      );
    }
    // Checked before anything else (dry run too), so the admin learns it before fixing rows.
    const pinRowCount = req.rows.filter((r) => normaliseImportRow(r).pin !== undefined).length;
    if (pinRowCount > EMPLOYEE_IMPORT_MAX_PIN_ROWS) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        OrgAdminErrorCode.IMPORT_TOO_MANY_PINS,
        `At most ${EMPLOYEE_IMPORT_MAX_PIN_ROWS} rows of one file can set a PIN. Split the file, or leave the PIN column empty and set PINs later.`,
        { max: EMPLOYEE_IMPORT_MAX_PIN_ROWS, found: pinRowCount },
      );
    }
    const preview = planEmployeeImport(req.rows, req.mode, await loadImportState(this.db.client));
    if (req.dryRun || preview.counts.error > 0) return toResult(req.dryRun, false, preview);

    // Hashing first, outside the transaction (see the file header).
    const pinRows = preview.valid.filter((r) => r.data.pin);
    const hashes = await mapWithConcurrency(pinRows, HASH_CONCURRENCY, (r) =>
      this.hasher.hash(r.data.pin as string),
    );
    const pinHashByCode = new Map(pinRows.map((r, i) => [r.data.code, hashes[i] as string]));

    let final = preview;
    try {
      await this.db.client.$transaction(async (tx) => {
        await lockOrgStructure(tx);
        final = planEmployeeImport(req.rows, req.mode, await loadImportState(tx));
        // Something changed since the preview: report it, write nothing.
        if (final.counts.error > 0) return;
        const counts = await this.apply(tx, final, pinHashByCode);
        await this.audit.record(tx, {
          action: 'ADMIN.EMPLOYEES_IMPORTED',
          entity: 'Employee',
          entityLabel: `Employee import (${req.mode})`,
          meta: { mode: req.mode, rows: req.rows.length, ...counts },
        });
      }, APPLY_TX_OPTIONS);
    } catch (err) {
      if (isUniqueViolation(err)) throw concurrentSaveConflict();
      throw err;
    }
    return toResult(false, final.counts.error === 0, final);
  }

  /** Writes a valid plan. Runs inside the import transaction. */
  private async apply(
    tx: TenantTx,
    plan: ImportPlan,
    pinHashByCode: ReadonlyMap<string, string>,
  ): Promise<ApplyCounts> {
    const tenantId = RequestContext.requireTenantId();
    const counts: ApplyCounts = {
      created: 0,
      updated: 0,
      reactivated: 0,
      loginsCreated: 0,
      pinsReset: 0,
      sessionsRevoked: 0,
    };

    // Ids of every employee the file can reference as a manager: existing ones and new ones.
    const idByCode = new Map<string, string>();
    for (const r of plan.valid) idByCode.set(r.data.code, r.existing?.id ?? uuidv7());
    const missingManagers = plan.valid
      .map((r) => r.data.managerCode)
      .filter((c): c is string => Boolean(c) && !idByCode.has(c as string));
    if (missingManagers.length > 0) {
      const managers = await tx.employee.findMany({
        where: { code: { in: [...new Set(missingManagers)] } },
        select: { id: true, code: true },
      });
      for (const m of managers) idByCode.set(m.code, m.id);
    }
    const managerIdOf = (code: string | undefined) => (code ? (idByCode.get(code) ?? null) : null);

    const creates = managersFirst(plan.valid.filter((r) => r.status === 'create'));
    if (creates.length > 0) {
      await tx.employee.createMany({
        data: creates.map((r) => ({
          id: idByCode.get(r.data.code) as string,
          tenantId,
          code: r.data.code,
          name: r.data.name,
          phone: r.data.phone ?? null,
          email: r.data.email ?? null,
          department: r.data.department ?? null,
          siteId: r.siteId,
          managerId: managerIdOf(r.data.managerCode),
          isActive: true,
        })),
      });
      counts.created = creates.length;
    }

    const updates = plan.valid.filter((r) => r.status === 'update');
    const linkedUsers = await tx.user.findMany({
      where: { employeeId: { in: plan.valid.flatMap((r) => (r.existing ? [r.existing.id] : [])) } },
      select: {
        id: true,
        employeeId: true,
        siteIds: true,
        name: true,
        isActive: true,
        role: { select: { code: true } },
      },
    });
    const userOfEmployee = new Map(linkedUsers.map((u) => [u.employeeId as string, u]));

    for (const r of updates) {
      const existing = r.existing;
      if (!existing) continue;
      // Empty optional cells keep the stored value (employee-import-rules.ts header).
      await tx.employee.update({
        where: { id: existing.id },
        data: {
          name: r.data.name,
          siteId: r.siteId,
          isActive: true,
          ...(r.data.phone !== undefined ? { phone: r.data.phone } : {}),
          ...(r.data.email !== undefined ? { email: r.data.email } : {}),
          ...(r.data.department !== undefined ? { department: r.data.department } : {}),
          ...(r.data.managerCode !== undefined
            ? { managerId: managerIdOf(r.data.managerCode) }
            : {}),
        },
      });
      counts.updated++;
      if (!existing.isActive) counts.reactivated++;

      const user = userOfEmployee.get(existing.id);
      if (!user) continue;
      const siteIds = linkedUserSiteIds(user.role.code, user.siteIds, existing.siteId, r.siteId);
      const sitesChanged = siteIds.join(',') !== user.siteIds.join(',');
      // Re-activating the employee re-activates its login, like POST /admin/employees/:id/status.
      const reactivate = !existing.isActive && !user.isActive;
      if (user.name !== r.data.name || sitesChanged || reactivate) {
        await tx.user.update({
          where: { id: user.id },
          data: { name: r.data.name, siteIds, ...(reactivate ? { isActive: true } : {}) },
        });
      }
    }

    const pinRows = plan.valid.filter((r) => r.data.pin);
    if (pinRows.length > 0) {
      const role = pinRows.some((r) => !(r.existing && userOfEmployee.has(r.existing.id)))
        ? await hostRole(tx)
        : null;
      const newLogins: Prisma.UserCreateManyInput[] = [];
      const resetUserIds: string[] = [];
      for (const r of pinRows) {
        const pinHash = pinHashByCode.get(r.data.code) as string;
        const employeeId = idByCode.get(r.data.code) as string;
        const user = r.existing ? userOfEmployee.get(r.existing.id) : undefined;
        if (user) {
          await tx.user.update({
            where: { id: user.id },
            data: {
              employeeCode: r.data.code,
              pinHash,
              isActive: true,
              failedLoginCount: 0,
              lockedUntil: null,
            },
          });
          resetUserIds.push(user.id);
          continue;
        }
        newLogins.push({
          id: uuidv7(),
          tenantId,
          // `role` is set whenever a row needs a new login (computed above).
          roleId: (role as { id: string }).id,
          employeeId,
          name: r.data.name,
          // Login by code + PIN; contact details stay on the employee row (as in admin-users).
          email: null,
          phone: null,
          employeeCode: r.data.code,
          passwordHash: null,
          pinHash,
          siteIds: [r.siteId],
          isActive: true,
        });
      }
      if (newLogins.length > 0) {
        await tx.user.createMany({ data: newLogins });
        counts.loginsCreated = newLogins.length;
      }
      counts.pinsReset = resetUserIds.length;
      if (resetUserIds.length > 0) {
        // A reset PIN ends the old sessions (as POST /admin/employees/:id/pin does), except
        // the importing admin's own session when they reset their own PIN.
        const { count } = await tx.refreshToken.updateMany({
          where: {
            userId: { in: resetUserIds },
            revokedAt: null,
            familyId: { not: requirePrincipal().sessionId },
          },
          data: { revokedAt: new Date() },
        });
        counts.sessionsRevoked = count;
      }
    }
    return counts;
  }
}

/**
 * Loads the tenant data an import is validated against.
 *
 * @param db - Tenant client or transaction.
 * @returns Sites, employees and code-holding users.
 */
export async function loadImportState(db: ImportReader): Promise<ImportDbState> {
  // Sequential on purpose: inside a transaction all three share one connection.
  const sites = await db.site.findMany({ select: { id: true, code: true, isActive: true } });
  const employees = await db.employee.findMany({
    select: { id: true, code: true, siteId: true, managerId: true, isActive: true },
  });
  const users = await db.user.findMany({
    where: { employeeCode: { not: null } },
    select: { id: true, employeeCode: true, employeeId: true },
  });
  return {
    sitesByCode: new Map(sites.map((s) => [s.code.toUpperCase(), s])),
    employeesByCode: new Map(employees.map((e) => [e.code, e])),
    userCodes: new Map(
      users.map((u) => [u.employeeCode as string, { userId: u.id, employeeId: u.employeeId }]),
    ),
  };
}

/** Builds the contract response from a plan. */
function toResult(dryRun: boolean, applied: boolean, plan: ImportPlan): EmployeeImportResult {
  return { dryRun, applied, counts: plan.counts, rows: plan.results };
}
