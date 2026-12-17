/**
 * @file audit.types.ts
 * @module audit
 *
 * Types of the AuditService API (CONVENTIONS §6, SYSTEM_DESIGN §11.2).
 */
import type { AuditAction, Outcome } from '@entrygate/shared';
import type { Prisma } from '../../generated/prisma/client.js';
import type { AuditChange } from './audit-diff.js';

/**
 * One audit event as a service describes it. Who/where (actor, IP, user agent, device, site,
 * gate, request id) is NOT part of it: AuditService takes those from the RequestContext.
 */
export interface AuditEvent {
  /** `CATEGORY.PAST_TENSE_VERB`; the category column is derived from it. */
  action: AuditAction;
  /** Defaults to SUCCESS. */
  outcome?: Outcome;
  /** Entity type, e.g. `User`, `Visit`, `AuditCheckpoint`. */
  entity?: string | null;
  entityId?: string | null;
  /** Human-readable label without personal data, e.g. `User E001`, `Visit HQ-261217-0042`. */
  entityLabel?: string | null;
  /** Mandatory for the actions in `audit.reasonRequired` (checked by the calling service). */
  reason?: string | null;
  /** Field-level diff from `diff()`. Secrets are masked again by AuditService. */
  changes?: AuditChange[] | null;
  /** Extra structured facts (method, counts, limits). Never personal data values. */
  meta?: Record<string, unknown> | null;
  /**
   * Tenant of the record. Only needed when the RequestContext has no tenant yet (failed logins,
   * boot, per-tenant jobs). If both are set they must be equal.
   */
  tenantId?: string;
}

/**
 * What `AuditService.record()` needs from a transaction: raw queries only, so it accepts the
 * plain Prisma transaction client and the tenant-scoped one alike.
 */
export interface AuditTx {
  $queryRaw<T = unknown>(query: Prisma.Sql): Prisma.PrismaPromise<T>;
}
