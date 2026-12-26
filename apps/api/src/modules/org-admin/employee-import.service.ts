/**
 * @file employee-import.service.ts
 * @module org-admin
 *
 * "Import users" CSV (ADR-027, ADR-041, contracts/org-admin.ts, permission `user.manage`):
 * `POST /admin/employees/import`. The browser parses the file (shared `parseCsv`) and sends the
 * rows as JSON; every row is validated again here (employee-import-rules.ts). Every row is a
 * host: a user who receives visitors (role HOST by default, no password: an admin sets one to
 * let them sign in) plus their host record (employees row), the same pair the Users screen keeps.
 *
 *   dryRun: true   validate and report per row; nothing is written.
 *   dryRun: false  validate; if ANY row is invalid, report and write nothing. Otherwise apply
 *                  every row in ONE transaction (all or nothing).
 *
 * Apply, in order:
 *   1. inside the transaction, under the tenant's org-structure lock (so a site cannot be
 *      deactivated half-way), the plan is computed again on fresh data (a concurrent change
 *      turns into row errors, not a half import);
 *   2. new host records are inserted managers-first, then their users;
 *   3. existing ones (mode upsert) are updated and re-activated, and their user follows (name,
 *      site, the email/mobile given in the file; re-activated with the record). A record
 *      without a user gets one.
 *
 * No escalation (as on the Users screen): the user of a row is left exactly as it is when their
 * role holds permissions the importer lacks, or is SUPER_ADMIN; their host record (no access
 * rights) is still updated. An importer who is not ADMIN cannot add a site to their own account.
 *
 * Audit: exactly ONE `ADMIN.EMPLOYEES_IMPORTED` record in the same transaction, with
 * `meta` = mode + counts (`usersSkipped` when users were left alone, see above). No names, phones or emails, and no per-row records: a 2000-row import
 * would otherwise add thousands of chain entries under the audit lock.
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import {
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
import {
  concurrentSaveConflict,
  hostRole,
  isUniqueViolation,
} from '../admin-users/people-checks.js';
import {
  isAssignableRoleCode,
  linkedUserSiteIds,
  permissionsBeyond,
  widensOwnSites,
} from '../admin-users/people-rules.js';
import {
  type ImportDbState,
  type ImportPlan,
  type PlannedImportRow,
  managersFirst,
  planEmployeeImport,
} from './employee-import-rules.js';
import { lockOrgStructure } from './sites-admin.service.js';

/**
 * Apply transaction limits. Prisma's 5 s default is too short for 2000 rows (each update is a
 * round trip); `maxWait` bounds the wait for a pool connection.
 */
const APPLY_TX_OPTIONS = { timeout: 120_000, maxWait: 10_000 } as const;

/** What the import reads: the model delegates of the tenant client or of a transaction. */
type ImportReader = Pick<TenantTx, 'site' | 'employee' | 'user'>;

/** Counts recorded in the audit meta. */
interface ApplyCounts {
  created: number;
  updated: number;
  reactivated: number;
  usersCreated: number;
  /** Linked users left alone because their role outranks the importer (absent when none). */
  usersSkipped?: number;
}

/** "Import users" CSV. */
@Injectable()
export class EmployeeImportService {
  /**
   * @param db    - Tenant-scoped Prisma client.
   * @param audit - Audit writer.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * `POST /admin/employees/import`.
   *
   * @param req - Mode, dryRun and the raw rows.
   * @returns Per-row results and counts; `applied` is true only when the rows were written.
   * @throws 400 IMPORT_TOO_LARGE (> 2000 rows), 409 CONFLICT (tenant has no HOST role while a
   *         user must be created; or a concurrent save hit a unique index).
   * @sideeffect On apply: host records and their users written, one audit
   *             `ADMIN.EMPLOYEES_IMPORTED`.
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
    const preview = planEmployeeImport(req.rows, req.mode, await loadImportState(this.db.client));
    if (req.dryRun || preview.counts.error > 0) return toResult(req.dryRun, false, preview);

    let final = preview;
    try {
      await this.db.client.$transaction(async (tx) => {
        await lockOrgStructure(tx);
        final = planEmployeeImport(req.rows, req.mode, await loadImportState(tx));
        // Something changed since the preview: report it, write nothing.
        if (final.counts.error > 0) return;
        const counts = await this.apply(tx, final);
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
  private async apply(tx: TenantTx, plan: ImportPlan): Promise<ApplyCounts> {
    const tenantId = RequestContext.requireTenantId();
    const actor = requirePrincipal();
    const counts: ApplyCounts = { created: 0, updated: 0, reactivated: 0, usersCreated: 0 };

    // Ids of every host record the file can reference as a manager: existing ones and new ones.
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

    const linkedUsers = await tx.user.findMany({
      where: { employeeId: { in: plan.valid.flatMap((r) => (r.existing ? [r.existing.id] : [])) } },
      select: {
        id: true,
        employeeId: true,
        siteIds: true,
        name: true,
        isActive: true,
        role: { select: { code: true, permissions: { select: { permission: true } } } },
      },
    });
    const userOfEmployee = new Map(linkedUsers.map((u) => [u.employeeId as string, u]));
    // Rows that need a new user: every new record, and an existing record without one.
    const newUserRows: PlannedImportRow[] = [];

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
      newUserRows.push(...creates);
    }

    for (const r of plan.valid.filter((x) => x.status === 'update')) {
      const existing = r.existing;
      if (!existing) continue;
      // Empty optional cells keep the stored value (employee-import-rules.ts header).
      const contact = {
        ...(r.data.phone !== undefined ? { phone: r.data.phone } : {}),
        ...(r.data.email !== undefined ? { email: r.data.email } : {}),
      };
      await tx.employee.update({
        where: { id: existing.id },
        data: {
          name: r.data.name,
          siteId: r.siteId,
          isActive: true,
          ...contact,
          ...(r.data.department !== undefined ? { department: r.data.department } : {}),
          ...(r.data.managerCode !== undefined
            ? { managerId: managerIdOf(r.data.managerCode) }
            : {}),
        },
      });
      counts.updated++;
      if (!existing.isActive) counts.reactivated++;

      const user = userOfEmployee.get(existing.id);
      if (!user) {
        newUserRows.push(r);
        continue;
      }
      const rolePermissions = user.role.permissions.map((p) => p.permission);
      if (
        !isAssignableRoleCode(user.role.code) ||
        permissionsBeyond(actor, rolePermissions).length > 0
      ) {
        // Email and mobile are sign-in identifiers: changing them on a stronger account would be
        // a way into it.
        counts.usersSkipped = (counts.usersSkipped ?? 0) + 1;
        continue;
      }
      const moved = linkedUserSiteIds(user.role.code, user.siteIds, existing.siteId, r.siteId);
      const siteIds = widensOwnSites(actor, user.id, user.siteIds, moved) ? user.siteIds : moved;
      // A row is a host who receives visitors: re-activating the record re-activates the user.
      await tx.user.update({
        where: { id: user.id },
        data: { name: r.data.name, siteIds, employeeCode: r.data.code, isActive: true, ...contact },
      });
    }

    if (newUserRows.length > 0) {
      const role = await hostRole(tx);
      const users: Prisma.UserCreateManyInput[] = newUserRows.map((r) => ({
        id: uuidv7(),
        tenantId,
        roleId: role.id,
        employeeId: idByCode.get(r.data.code) as string,
        name: r.data.name,
        email: r.data.email ?? null,
        phone: r.data.phone ?? null,
        employeeCode: r.data.code,
        // No password: the user receives visitors at once and can sign in once an admin sets
        // a password on the Users screen.
        passwordHash: null,
        siteIds: [r.siteId],
        isActive: true,
      }));
      await tx.user.createMany({ data: users });
      counts.usersCreated = users.length;
    }
    return counts;
  }
}

/**
 * Loads the tenant data an import is validated against.
 *
 * @param db - Tenant client or transaction.
 * @returns Sites, host records and users by code, email and mobile.
 */
export async function loadImportState(db: ImportReader): Promise<ImportDbState> {
  // Sequential on purpose: inside a transaction all three share one connection.
  const sites = await db.site.findMany({ select: { id: true, code: true, isActive: true } });
  const employees = await db.employee.findMany({
    select: { id: true, code: true, siteId: true, managerId: true, isActive: true },
  });
  const users = await db.user.findMany({
    where: {
      OR: [{ employeeCode: { not: null } }, { email: { not: null } }, { phone: { not: null } }],
    },
    select: { id: true, employeeCode: true, email: true, phone: true, employeeId: true },
  });
  const byKey = (key: 'employeeCode' | 'email' | 'phone') =>
    new Map(
      users.flatMap((u) => {
        const value = u[key];
        return value ? [[value, { userId: u.id, employeeId: u.employeeId }] as const] : [];
      }),
    );
  return {
    sitesByCode: new Map(sites.map((s) => [s.code.toUpperCase(), s])),
    employeesByCode: new Map(employees.map((e) => [e.code, e])),
    userCodes: byKey('employeeCode'),
    userEmails: byKey('email'),
    userPhones: byKey('phone'),
  };
}

/** Builds the contract response from a plan. */
function toResult(dryRun: boolean, applied: boolean, plan: ImportPlan): EmployeeImportResult {
  return { dryRun, applied, counts: plan.counts, rows: plan.results };
}
