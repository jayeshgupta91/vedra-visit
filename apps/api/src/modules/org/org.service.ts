/**
 * @file org.service.ts
 * @module org
 *
 * Read-only organisation lookups the gate needs in the demo track: the host picker
 * (`GET /employees`) and the gate selector (`GET /gates`). Both are tenant-scoped and limited
 * to the user's sites, so a guard never sees hosts or gates of a site they don't work at.
 * Employee administration (CRUD, CSV import) is ROADMAP step 2.
 */
import { Injectable } from '@nestjs/common';
import type { EmployeeSummary } from '@entrygate/shared';
import { requirePrincipal } from '../../common/context/site-scope.js';
import { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';
import { maskMobile } from '../../common/privacy/pii.js';

/** A gate in the selector. */
export interface GateOption {
  id: string;
  name: string;
  siteId: string;
  siteName: string;
}

/** Host and gate lookups. */
@Injectable()
export class OrgService {
  /** @param db - Tenant-scoped Prisma client. */
  constructor(private readonly db: TenantPrismaService) {}

  /**
   * Host picker search over active employees of the user's sites.
   *
   * @param search - Matches name, code or department (case-insensitive substring); empty = all.
   * @param limit  - Max results.
   * @returns Employees by name, phone masked.
   */
  async searchEmployees(search: string | undefined, limit: number): Promise<EmployeeSummary[]> {
    const principal = requirePrincipal();
    const q = search?.trim();
    const rows = await this.db.client.employee.findMany({
      where: {
        isActive: true,
        ...(principal.permissions.has('visit.view_all_sites')
          ? {}
          : { siteId: { in: [...principal.siteIds] } }),
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: 'insensitive' as const } },
                { code: { contains: q, mode: 'insensitive' as const } },
                { department: { contains: q, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      orderBy: { name: 'asc' },
      take: limit,
      select: { id: true, code: true, name: true, department: true, phone: true },
    });
    return rows.map((r) => ({ ...r, phone: maskMobile(r.phone) }));
  }

  /**
   * @returns Active gates at active sites of the user's sites, for the gate selector of a guard
   *          tablet. A deactivated gate or site disappears here (ADR-027).
   */
  async listGates(): Promise<GateOption[]> {
    const principal = requirePrincipal();
    const rows = await this.db.client.gate.findMany({
      where: { isActive: true, siteId: { in: [...principal.siteIds] }, site: { isActive: true } },
      orderBy: [{ siteId: 'asc' }, { code: 'asc' }],
      select: { id: true, name: true, siteId: true, site: { select: { name: true } } },
    });
    return rows.map((g) => ({ id: g.id, name: g.name, siteId: g.siteId, siteName: g.site.name }));
  }
}
