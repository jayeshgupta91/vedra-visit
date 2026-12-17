/**
 * @file prisma/seed-watchlist.ts
 * @module api/prisma
 *
 * Demo watchlist entries (ADR-026), called by seed.ts after the users exist:
 *   - ALERT: mobile 9000000001, "Suresh Kumar": the guard is warned, check-in proceeds;
 *   - BLOCK: mobile 9000000002, "Ravi Malhotra": check-in is refused (409 WATCHLIST_BLOCKED).
 * The web mock API (apps/web/src/api/mock/mockVisits.ts) uses the same two numbers, so the demo
 * behaves the same against the mock and the real API.
 *
 * IDEMPOTENT: ids are deterministic (UUID v5), so a re-run upserts the same two rows and resets
 * them to the seeded values (active again after a rehearsal deactivated them). If someone added
 * another ACTIVE entry for the same mobile through the API meanwhile, the seeded row is left
 * inactive instead, so the "one active entry per mobile" rule of the API (409
 * WATCHLIST_DUPLICATE) still holds.
 *
 * NO AUDIT ROWS, like the rest of the seed (seed.ts header): the hash chain is written only by
 * AuditService at runtime.
 */
import { v5 as uuidv5 } from 'uuid';
import type { PrismaClient } from '../src/generated/prisma/client.js';

/** Fixed namespace for the watchlist seed ids (never change it, or re-runs duplicate rows). */
const WATCHLIST_NAMESPACE = '2b8f4c61-0d7e-4a39-8c5f-7e1a9b3d6f20';

/** The demo entries. */
const ENTRIES = [
  {
    key: 'alert-9000000001',
    mobile: '9000000001',
    name: 'Suresh Kumar',
    action: 'ALERT',
    reason: 'Misbehaved with staff on last visit',
  },
  {
    key: 'block-9000000002',
    mobile: '9000000002',
    name: 'Ravi Malhotra',
    action: 'BLOCK',
    reason: 'Terminated contractor: entry not allowed',
  },
] as const;

/**
 * Upserts the demo watchlist entries of a tenant.
 *
 * @param prisma    - Owner client of the seed.
 * @param tenantId  - Demo tenant.
 * @param createdBy - The security supervisor shown as the entries' author.
 * @returns How many entries are active after the seed.
 */
export async function seedWatchlist(
  prisma: PrismaClient,
  tenantId: string,
  createdBy: string,
): Promise<number> {
  let active = 0;
  for (const e of ENTRIES) {
    const id = uuidv5(`${tenantId}:watchlist:${e.key}`, WATCHLIST_NAMESPACE);
    const other = await prisma.watchlistEntry.findFirst({
      where: { tenantId, mobile: e.mobile, isActive: true, id: { not: id } },
      select: { id: true },
    });
    const values = {
      mobile: e.mobile,
      idNumberHash: null,
      idNumberMasked: null,
      name: e.name,
      action: e.action,
      reason: e.reason,
      isActive: !other,
      createdBy,
    };
    await prisma.watchlistEntry.upsert({
      where: { id },
      update: values,
      create: { id, tenantId, ...values },
    });
    if (values.isActive) active += 1;
  }
  return active;
}
