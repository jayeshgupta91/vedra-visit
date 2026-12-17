/**
 * @file watchlist.service.ts
 * @module watchlist
 *
 * Watchlist management for the security supervisor (ADR-026, contracts/security.ts, permission
 * `watchlist.manage`): list, add, edit (name, action, reason) and deactivate/reactivate entries.
 * The gate check itself (lookup + check-in) lives in VisitorsService.watchlistMatch and matches
 * ACTIVE entries on the mobile and on the ID-number HMAC; this service only maintains the rows it
 * reads, so an entry added here is matched at the gate immediately.
 *
 * Rules:
 *   - ID numbers are stored as HMAC (`hashIdNumber`, the scheme visits and the gate use, so a
 *     check-in carrying the same ID matches) plus the masked last 4; never in full.
 *   - Matching identifiers (mobile, ID) are fixed after creation (contract): to change them,
 *     deactivate the entry and add a new one, so the trail shows who was on the list when.
 *   - At most one ACTIVE entry per mobile and per ID hash (409 WATCHLIST_DUPLICATE), checked on
 *     create and on reactivation under a per-tenant advisory lock, so two supervisors saving the
 *     same person at the same second can't both pass the check.
 *   - Not site-scoped: the watchlist is tenant-wide (a refused person is refused at every gate).
 *
 * Audit (same transaction as the write): `WATCHLIST.ENTRY_ADDED / ENTRY_UPDATED /
 * ENTRY_DEACTIVATED / ENTRY_REACTIVATED`, entity `WatchlistEntry`, label `Watchlist entry
 * (<action>)`. `changes` carry field names plus the action and isActive values only; name,
 * mobile, ID and the entry's reason appear as `"[changed]"`. The status change's own reason is
 * the record's `reason`.
 */
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type {
  CreateWatchlistEntry,
  SetWatchlistStatus,
  UpdateWatchlistEntry,
  WatchlistEntry,
  WatchlistQuery,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../generated/prisma/client.js';
import { APP_ENV, type AppEnv } from '../../common/config/env.js';
import { RequestContext } from '../../common/context/request-context.js';
import { requirePrincipal } from '../../common/context/site-scope.js';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { hashIdNumber, maskIdNumber } from '../../common/privacy/pii.js';
import { diff } from '../audit/audit-diff.js';
import { AuditService } from '../audit/audit.service.js';
import {
  WATCHLIST_REDACTED_FIELDS,
  WatchlistErrorCode,
  watchlistAuditLabel,
  watchlistAuditSnapshot,
  watchlistMatchKinds,
} from './watchlist-rules.js';

/** Relations loaded with an entry. */
const ENTRY_INCLUDE = { createdByUser: { select: { id: true, name: true } } } as const;

/** An entry row with its creator. */
type EntryRow = Prisma.WatchlistEntryGetPayload<{ include: typeof ENTRY_INCLUDE }>;

/** Safety cap of the unpaginated list (the contract has no cursor; a tenant's list is small). */
const LIST_LIMIT = 500;

/**
 * Maps a row to the `WatchlistEntry` contract.
 *
 * @param row - Entry with creator.
 * @returns The contract shape (full mobile: the supervisor must recognise the person; the ID
 *          only masked).
 */
export function toWatchlistEntry(row: EntryRow): WatchlistEntry {
  return {
    id: row.id,
    name: row.name,
    mobile: row.mobile,
    idNumberMasked: row.idNumberMasked,
    action: row.action === 'BLOCK' ? 'BLOCK' : 'ALERT',
    reason: row.reason,
    isActive: row.isActive,
    createdBy: row.createdByUser,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function entryNotFound(): AppException {
  return new AppException(
    HttpStatus.NOT_FOUND,
    WatchlistErrorCode.NOT_FOUND,
    'This watchlist entry no longer exists.',
  );
}

/** @param entryId - The active entry that already matches (so the UI can open it). */
function duplicate(entryId: string): AppException {
  return new AppException(
    HttpStatus.CONFLICT,
    WatchlistErrorCode.DUPLICATE,
    'This person is already on the watchlist. Edit the existing entry instead.',
    { entryId },
  );
}

/** Watchlist management. */
@Injectable()
export class WatchlistService {
  /**
   * @param db    - Tenant-scoped Prisma client.
   * @param audit - Audit writer.
   * @param env   - ID_HASH_KEY (the HMAC key shared with the gate check).
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /**
   * `GET /watchlist`.
   *
   * @param query - `search` (name or mobile), `action`, `active`.
   * @returns Active entries first, newest first (at most 500).
   */
  async list(query: WatchlistQuery): Promise<WatchlistEntry[]> {
    const q = query.search?.trim();
    const rows = await this.db.client.watchlistEntry.findMany({
      where: {
        ...(query.action ? { action: query.action } : {}),
        ...(query.active ? { isActive: query.active === 'true' } : {}),
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: 'insensitive' as const } },
                { mobile: { contains: q } },
              ],
            }
          : {}),
      },
      include: ENTRY_INCLUDE,
      orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      take: LIST_LIMIT,
    });
    return rows.map(toWatchlistEntry);
  }

  /**
   * `POST /watchlist`.
   *
   * @param body - Validated body (mobile normalised, ID upper-cased without spaces/dashes).
   * @returns The new entry.
   * @throws AppException 400 WATCHLIST_IDENTIFIER_REQUIRED, 409 WATCHLIST_DUPLICATE.
   * @sideeffect Audit `WATCHLIST.ENTRY_ADDED`.
   */
  async create(body: CreateWatchlistEntry): Promise<WatchlistEntry> {
    // The controller's schema already refuses this; kept so the service is safe on its own.
    if (!body.mobile && !body.idNumber) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        WatchlistErrorCode.IDENTIFIER_REQUIRED,
        'Give a mobile number or an ID number.',
      );
    }
    const tenantId = RequestContext.requireTenantId();
    const principal = requirePrincipal();
    const id = uuidv7();
    const data = {
      name: body.name,
      mobile: body.mobile ?? null,
      idNumberHash: body.idNumber ? hashIdNumber(this.env.ID_HASH_KEY, body.idNumber) : null,
      idNumberMasked: body.idNumber ? maskIdNumber(body.idNumber) : null,
      action: body.action,
      reason: body.reason,
      isActive: true,
    };
    await this.db.client.$transaction(async (tx) => {
      await this.assertNoActiveDuplicate(tx, data);
      await tx.watchlistEntry.create({
        data: { id, tenantId, ...data, createdBy: principal.userId },
      });
      await this.audit.record(tx, {
        action: 'WATCHLIST.ENTRY_ADDED',
        entity: 'WatchlistEntry',
        entityId: id,
        entityLabel: watchlistAuditLabel(data.action),
        changes: diff(null, watchlistAuditSnapshot(data), { redact: WATCHLIST_REDACTED_FIELDS }),
        meta: { matchOn: watchlistMatchKinds(data) },
      });
    });
    return this.get(id);
  }

  /**
   * `PUT /watchlist/:id`: name, action and reason (identifiers are fixed).
   *
   * @param id   - Entry id.
   * @param body - Validated body.
   * @returns The entry.
   * @throws AppException 404 WATCHLIST_NOT_FOUND.
   * @sideeffect Audit `WATCHLIST.ENTRY_UPDATED`; nothing is written when nothing changed.
   */
  async update(id: string, body: UpdateWatchlistEntry): Promise<WatchlistEntry> {
    await this.db.client.$transaction(async (tx) => {
      const current = await this.load(tx, id);
      const next = { name: body.name, action: body.action, reason: body.reason };
      const changes = diff(
        watchlistAuditSnapshot(current),
        watchlistAuditSnapshot({ ...current, ...next }),
        { redact: WATCHLIST_REDACTED_FIELDS },
      );
      if (changes.length === 0) return;
      await tx.watchlistEntry.update({ where: { id }, data: next });
      await this.audit.record(tx, {
        action: 'WATCHLIST.ENTRY_UPDATED',
        entity: 'WatchlistEntry',
        entityId: id,
        entityLabel: watchlistAuditLabel(next.action),
        changes,
      });
    });
    return this.get(id);
  }

  /**
   * `POST /watchlist/:id/status`: removes someone from the list (or puts them back), with a
   * mandatory reason. Setting the current state again changes nothing and records nothing.
   *
   * @param id   - Entry id.
   * @param body - `{ isActive, reason }`.
   * @returns The entry.
   * @throws AppException 404 WATCHLIST_NOT_FOUND, 409 WATCHLIST_DUPLICATE (reactivating while
   *         another active entry matches the same mobile or ID).
   * @sideeffect Audit `WATCHLIST.ENTRY_DEACTIVATED` / `ENTRY_REACTIVATED` with the reason.
   */
  async setStatus(id: string, body: SetWatchlistStatus): Promise<WatchlistEntry> {
    await this.db.client.$transaction(async (tx) => {
      const current = await this.load(tx, id);
      if (current.isActive === body.isActive) return;
      if (body.isActive) await this.assertNoActiveDuplicate(tx, current, id);
      await tx.watchlistEntry.update({ where: { id }, data: { isActive: body.isActive } });
      await this.audit.record(tx, {
        action: body.isActive ? 'WATCHLIST.ENTRY_REACTIVATED' : 'WATCHLIST.ENTRY_DEACTIVATED',
        entity: 'WatchlistEntry',
        entityId: id,
        entityLabel: watchlistAuditLabel(current.action),
        changes: diff({ isActive: current.isActive }, { isActive: body.isActive }),
        reason: body.reason,
      });
    });
    return this.get(id);
  }

  // ─── internals ───────────────────────────────────────────────────────────────────────────

  /** Loads one entry (after a write). */
  private async get(id: string): Promise<WatchlistEntry> {
    const row = await this.db.client.watchlistEntry.findFirst({
      where: { id },
      include: ENTRY_INCLUDE,
    });
    if (!row) throw entryNotFound();
    return toWatchlistEntry(row);
  }

  /** Loads an entry inside the write's transaction, or 404. */
  private async load(tx: TenantTx, id: string) {
    const row = await tx.watchlistEntry.findFirst({ where: { id } });
    if (!row) throw entryNotFound();
    return row;
  }

  /**
   * Refuses a second ACTIVE entry for the same mobile or ID hash.
   *
   * @param tx      - The write's transaction (the lock is held until it ends).
   * @param e       - Mobile and ID hash of the entry being activated.
   * @param exclude - The entry itself, on reactivation.
   * @throws AppException 409 WATCHLIST_DUPLICATE.
   */
  private async assertNoActiveDuplicate(
    tx: TenantTx,
    e: { mobile: string | null; idNumberHash: string | null },
    exclude?: string,
  ): Promise<void> {
    const tenantId = RequestContext.requireTenantId();
    // Serialises "check, then insert" per tenant: without it two concurrent saves of the same
    // person would both find no duplicate. 'eg.watchlist:' keeps the key apart from the audit
    // chain's lock ('eg.audit:'); the lock is released when the transaction ends.
    await tx.$queryRaw(
      Prisma.sql`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`eg.watchlist:${tenantId}`}, 0))) AS l`,
    );
    const or = [
      ...(e.mobile ? [{ mobile: e.mobile }] : []),
      ...(e.idNumberHash ? [{ idNumberHash: e.idNumberHash }] : []),
    ];
    if (or.length === 0) return;
    const clash = await tx.watchlistEntry.findFirst({
      where: { isActive: true, OR: or, ...(exclude ? { id: { not: exclude } } : {}) },
      select: { id: true },
    });
    if (clash) throw duplicate(clash.id);
  }
}
