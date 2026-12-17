/**
 * @file sites-admin.service.ts
 * @module org-admin
 *
 * Sites & gates editor (ADR-027, contracts/org-admin.ts, permission `org.manage`).
 *
 * Rules (each checked inside the write's transaction, so the check and the write see the same
 * data):
 *   - site codes are unique per tenant, gate codes per site (409 SITE_CODE_TAKEN /
 *     GATE_CODE_TAKEN); codes never change after creation because they are part of badge
 *     numbers (`HQ-261217-0042`), so the update bodies have no code;
 *   - the time zone must be an IANA zone (400 INVALID_TIMEZONE): it decides the local day of
 *     badge numbering and of "today" lists;
 *   - a site with visitors PENDING_APPROVAL or CHECKED_IN cannot be deactivated
 *     (409 SITE_HAS_ACTIVE_VISITS), nor the last active site (409 LAST_ACTIVE_SITE);
 *   - a gate cannot be deactivated while it is the last active gate of an active site
 *     (409 LAST_ACTIVE_GATE), so an active site always has a way in.
 * Deactivation hides a site/gate from the pickers (`GET /gates`, `GET /admin/sites`, `/me`
 * sites) and makes check-in through it fail with 409 GATE_INACTIVE (JwtAuthGuard + visits).
 *
 * Audit: `ADMIN.SITE_*` / `ADMIN.GATE_*` in the same transaction. `changes` hold codes, names,
 * time zones and isActive; the address is diffed as `"[changed]"` only.
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type CreateGate,
  type CreateSite,
  type GateAdmin,
  OrgAdminErrorCode,
  type SiteAdmin,
  type UpdateGate,
  type UpdateSite,
  VisitStatus,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { diff } from '../audit/audit-diff.js';
import { AuditService } from '../audit/audit.service.js';
import { isUniqueViolation } from '../admin-users/people-checks.js';
import { isValidTimeZone } from './org-admin-rules.js';

/** Visit states that count as "visitors at the site" for deactivation. */
const ACTIVE_VISIT_STATUSES = [VisitStatus.PENDING_APPROVAL, VisitStatus.CHECKED_IN];

/** Site fields diffed as `"[changed]"` (an address may be a person's home for a small office). */
const SITE_REDACTED_FIELDS = ['address'];

type GateRow = {
  id: string;
  siteId: string;
  code: string;
  name: string;
  isActive: boolean;
  createdAt: Date;
};

/** Maps a gate row to the contract. */
function toGateAdmin(g: GateRow): GateAdmin {
  return {
    id: g.id,
    siteId: g.siteId,
    code: g.code,
    name: g.name,
    isActive: g.isActive,
    createdAt: g.createdAt.toISOString(),
  };
}

function siteNotFound(): AppException {
  return new AppException(
    HttpStatus.NOT_FOUND,
    OrgAdminErrorCode.SITE_NOT_FOUND,
    'This site no longer exists. Reload the page.',
  );
}

function gateNotFound(): AppException {
  return new AppException(
    HttpStatus.NOT_FOUND,
    OrgAdminErrorCode.GATE_NOT_FOUND,
    'This gate no longer exists. Reload the page.',
  );
}

function siteCodeTaken(code: string): AppException {
  return new AppException(
    HttpStatus.CONFLICT,
    OrgAdminErrorCode.SITE_CODE_TAKEN,
    `Another site already uses the code ${code}.`,
  );
}

function gateCodeTaken(code: string): AppException {
  return new AppException(
    HttpStatus.CONFLICT,
    OrgAdminErrorCode.GATE_CODE_TAKEN,
    `Another gate of this site already uses the code ${code}.`,
  );
}

/**
 * @param timezone - Candidate zone.
 * @throws AppException 400 INVALID_TIMEZONE.
 */
function assertTimeZone(timezone: string): void {
  if (!isValidTimeZone(timezone)) {
    throw new AppException(
      HttpStatus.BAD_REQUEST,
      OrgAdminErrorCode.INVALID_TIMEZONE,
      'Choose a time zone from the list, for example Asia/Kolkata.',
    );
  }
}

/** The audit view of a site. */
function siteSnapshot(s: {
  code: string;
  name: string;
  address: string | null;
  timezone: string;
  isActive: boolean;
}): Record<string, unknown> {
  return {
    code: s.code,
    name: s.name,
    address: s.address,
    timezone: s.timezone,
    isActive: s.isActive,
  };
}

/**
 * Takes the tenant's org-structure advisory lock until the transaction ends. 'eg.org:' keeps
 * the key apart from the audit chain's ('eg.audit:') and the watchlist's locks.
 *
 * @param tx - Transaction.
 */
export async function lockOrgStructure(tx: TenantTx): Promise<void> {
  const tenantId = RequestContext.requireTenantId();
  await tx.$queryRaw(
    Prisma.sql`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`eg.org:${tenantId}`}, 0))) AS l`,
  );
}

/** Sites & gates administration. */
@Injectable()
export class SitesAdminService {
  /**
   * @param db    - Tenant-scoped Prisma client.
   * @param audit - Audit writer.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * `GET /admin/sites/tree`: every site (active or not) with its gates, active employee count
   * and visitors currently waiting or inside.
   *
   * @returns Sites by name, gates by code.
   */
  async tree(): Promise<SiteAdmin[]> {
    const [sites, employees, visits] = await Promise.all([
      this.db.client.site.findMany({
        include: { gates: { orderBy: { code: 'asc' } } },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      }),
      this.db.client.employee.groupBy({
        by: ['siteId'],
        where: { isActive: true },
        _count: { _all: true },
      }),
      this.db.client.visit.groupBy({
        by: ['siteId'],
        where: { status: { in: ACTIVE_VISIT_STATUSES } },
        _count: { _all: true },
      }),
    ]);
    const employeeCount = new Map(employees.map((e) => [e.siteId, e._count._all]));
    const visitCount = new Map(visits.map((v) => [v.siteId, v._count._all]));
    return sites.map((s) => ({
      id: s.id,
      code: s.code,
      name: s.name,
      address: s.address,
      timezone: s.timezone,
      isActive: s.isActive,
      gates: s.gates.map(toGateAdmin),
      employeeCount: employeeCount.get(s.id) ?? 0,
      activeVisitCount: visitCount.get(s.id) ?? 0,
      createdAt: s.createdAt.toISOString(),
    }));
  }

  /**
   * `POST /admin/sites`. The new site is active and has no gates yet.
   *
   * @param body - Validated body (code upper-cased).
   * @returns The site.
   * @throws 400 INVALID_TIMEZONE, 409 SITE_CODE_TAKEN.
   * @sideeffect Audit `ADMIN.SITE_CREATED`.
   */
  async createSite(body: CreateSite): Promise<SiteAdmin> {
    assertTimeZone(body.timezone);
    const id = uuidv7();
    await this.write(async (tx) => {
      const taken = await tx.site.findFirst({ where: { code: body.code }, select: { id: true } });
      if (taken) throw siteCodeTaken(body.code);
      const data = {
        code: body.code,
        name: body.name,
        address: body.address ?? null,
        timezone: body.timezone,
        isActive: true,
      };
      await tx.site.create({ data: { id, tenantId: RequestContext.requireTenantId(), ...data } });
      await this.audit.record(tx, {
        action: 'ADMIN.SITE_CREATED',
        entity: 'Site',
        entityId: id,
        entityLabel: `Site ${data.code}`,
        changes: diff(null, siteSnapshot(data), { redact: SITE_REDACTED_FIELDS }),
      });
    }, siteCodeTaken(body.code));
    return this.getSite(id);
  }

  /**
   * `PUT /admin/sites/:id`: name, address, time zone (the code is fixed).
   *
   * @param id   - Site id.
   * @param body - Validated body.
   * @returns The site.
   * @throws 404 SITE_NOT_FOUND, 400 INVALID_TIMEZONE.
   * @sideeffect Audit `ADMIN.SITE_UPDATED` (nothing is written when nothing changed).
   */
  async updateSite(id: string, body: UpdateSite): Promise<SiteAdmin> {
    assertTimeZone(body.timezone);
    await this.write(async (tx) => {
      const current = await this.loadSite(tx, id);
      const next = { name: body.name, address: body.address ?? null, timezone: body.timezone };
      const changes = diff(siteSnapshot(current), siteSnapshot({ ...current, ...next }), {
        redact: SITE_REDACTED_FIELDS,
      });
      if (changes.length === 0) return;
      await tx.site.update({ where: { id }, data: next });
      await this.audit.record(tx, {
        action: 'ADMIN.SITE_UPDATED',
        entity: 'Site',
        entityId: id,
        entityLabel: `Site ${current.code}`,
        changes,
      });
    });
    return this.getSite(id);
  }

  /**
   * `POST /admin/sites/:id/status`.
   *
   * @param id       - Site id.
   * @param isActive - Target state.
   * @returns The site.
   * @throws 404 SITE_NOT_FOUND, 409 SITE_HAS_ACTIVE_VISITS / LAST_ACTIVE_SITE.
   * @sideeffect Audit `ADMIN.SITE_DEACTIVATED` / `ADMIN.SITE_REACTIVATED` (no-op when unchanged).
   */
  async setSiteActive(id: string, isActive: boolean): Promise<SiteAdmin> {
    await this.write(async (tx) => {
      const current = await this.loadSite(tx, id);
      if (current.isActive === isActive) return;
      if (!isActive) {
        const inside = await tx.visit.count({
          where: { siteId: id, status: { in: ACTIVE_VISIT_STATUSES } },
        });
        if (inside > 0) {
          throw new AppException(
            HttpStatus.CONFLICT,
            OrgAdminErrorCode.SITE_HAS_ACTIVE_VISITS,
            `${inside} visitor(s) are waiting or inside at this site. Check them out first.`,
            { activeVisitCount: inside },
          );
        }
        const otherActive = await tx.site.count({ where: { isActive: true, id: { not: id } } });
        if (otherActive === 0) {
          throw new AppException(
            HttpStatus.CONFLICT,
            OrgAdminErrorCode.LAST_ACTIVE_SITE,
            'This is the only active site. Add or reactivate another site first.',
          );
        }
      }
      await tx.site.update({ where: { id }, data: { isActive } });
      await this.audit.record(tx, {
        action: isActive ? 'ADMIN.SITE_REACTIVATED' : 'ADMIN.SITE_DEACTIVATED',
        entity: 'Site',
        entityId: id,
        entityLabel: `Site ${current.code}`,
        changes: diff({ isActive: current.isActive }, { isActive }),
      });
    });
    return this.getSite(id);
  }

  /**
   * `POST /admin/sites/:siteId/gates`. Allowed on an inactive site too (set it up, then
   * reactivate the site).
   *
   * @param siteId - Site id.
   * @param body   - Validated body (code upper-cased).
   * @returns The gate.
   * @throws 404 SITE_NOT_FOUND, 409 GATE_CODE_TAKEN.
   * @sideeffect Audit `ADMIN.GATE_CREATED`.
   */
  async createGate(siteId: string, body: CreateGate): Promise<GateAdmin> {
    const id = uuidv7();
    await this.write(async (tx) => {
      const site = await this.loadSite(tx, siteId);
      const taken = await tx.gate.findFirst({
        where: { siteId, code: body.code },
        select: { id: true },
      });
      if (taken) throw gateCodeTaken(body.code);
      await tx.gate.create({
        data: {
          id,
          tenantId: RequestContext.requireTenantId(),
          siteId,
          code: body.code,
          name: body.name,
          isActive: true,
        },
      });
      await this.audit.record(tx, {
        action: 'ADMIN.GATE_CREATED',
        entity: 'Gate',
        entityId: id,
        entityLabel: `Gate ${site.code}/${body.code}`,
        changes: diff(null, {
          siteCode: site.code,
          code: body.code,
          name: body.name,
          isActive: true,
        }),
      });
    }, gateCodeTaken(body.code));
    return this.getGate(id);
  }

  /**
   * `PUT /admin/gates/:id`: the name (the code is fixed).
   *
   * @param id   - Gate id.
   * @param body - Validated body.
   * @returns The gate.
   * @throws 404 GATE_NOT_FOUND.
   * @sideeffect Audit `ADMIN.GATE_UPDATED` (nothing is written when nothing changed).
   */
  async updateGate(id: string, body: UpdateGate): Promise<GateAdmin> {
    await this.write(async (tx) => {
      const gate = await this.loadGate(tx, id);
      if (gate.name === body.name) return;
      await tx.gate.update({ where: { id }, data: { name: body.name } });
      await this.audit.record(tx, {
        action: 'ADMIN.GATE_UPDATED',
        entity: 'Gate',
        entityId: id,
        entityLabel: `Gate ${gate.site.code}/${gate.code}`,
        changes: diff({ name: gate.name }, { name: body.name }),
      });
    });
    return this.getGate(id);
  }

  /**
   * `POST /admin/gates/:id/status`.
   *
   * @param id       - Gate id.
   * @param isActive - Target state.
   * @returns The gate.
   * @throws 404 GATE_NOT_FOUND, 409 LAST_ACTIVE_GATE.
   * @sideeffect Audit `ADMIN.GATE_DEACTIVATED` / `ADMIN.GATE_REACTIVATED` (no-op when unchanged).
   */
  async setGateActive(id: string, isActive: boolean): Promise<GateAdmin> {
    await this.write(async (tx) => {
      const gate = await this.loadGate(tx, id);
      if (gate.isActive === isActive) return;
      if (!isActive && gate.site.isActive) {
        const otherActive = await tx.gate.count({
          where: { siteId: gate.siteId, isActive: true, id: { not: id } },
        });
        if (otherActive === 0) {
          throw new AppException(
            HttpStatus.CONFLICT,
            OrgAdminErrorCode.LAST_ACTIVE_GATE,
            'This is the last active gate of an active site. Add another gate first, or deactivate the site.',
          );
        }
      }
      await tx.gate.update({ where: { id }, data: { isActive } });
      await this.audit.record(tx, {
        action: isActive ? 'ADMIN.GATE_REACTIVATED' : 'ADMIN.GATE_DEACTIVATED',
        entity: 'Gate',
        entityId: id,
        entityLabel: `Gate ${gate.site.code}/${gate.code}`,
        changes: diff({ isActive: gate.isActive }, { isActive }),
      });
    });
    return this.getGate(id);
  }

  // ─── internals ───────────────────────────────────────────────────────────────────────────

  /** @returns One site of the tree. */
  private async getSite(id: string): Promise<SiteAdmin> {
    const site = (await this.tree()).find((s) => s.id === id);
    if (!site) throw siteNotFound();
    return site;
  }

  /** @returns One gate. */
  private async getGate(id: string): Promise<GateAdmin> {
    const gate = await this.db.client.gate.findFirst({ where: { id } });
    if (!gate) throw gateNotFound();
    return toGateAdmin(gate);
  }

  /** @returns The site inside the transaction. @throws 404 SITE_NOT_FOUND. */
  private async loadSite(tx: TenantTx, id: string) {
    const site = await tx.site.findFirst({ where: { id } });
    if (!site) throw siteNotFound();
    return site;
  }

  /** @returns The gate with its site's code and state. */
  private async loadGate(tx: TenantTx, id: string) {
    const gate = await tx.gate.findFirst({
      where: { id },
      include: { site: { select: { code: true, isActive: true } } },
    });
    if (!gate) throw gateNotFound();
    return gate;
  }

  /**
   * Runs a write transaction under the tenant's org-structure lock. The lock serialises
   * "check, then write": without it two admins deactivating the last two sites (or gates) at
   * the same moment would each see the other one still active. A unique-index race on a code
   * becomes the given 409.
   */
  private async write(work: (tx: TenantTx) => Promise<void>, onDuplicate?: AppException) {
    try {
      await this.db.client.$transaction(async (tx) => {
        await lockOrgStructure(tx);
        await work(tx);
      });
    } catch (err) {
      if (isUniqueViolation(err) && onDuplicate) throw onDuplicate;
      throw err;
    }
  }
}
