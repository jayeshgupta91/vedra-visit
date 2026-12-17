/**
 * @file audit-chain.ts
 * @module audit
 *
 * Pure hash-chain logic of the audit trail (SYSTEM_DESIGN §11.3):
 *   hash(n) = SHA-256( hash(n-1) ‖ canonical_json(record n) ), per tenant, seq 1, 2, 3, …
 *
 * - {@link computeAuditHash} hashes one record (canonical JSON from @entrygate/shared).
 * - {@link hashRecordFromRow} rebuilds the hashed fields from a stored `audit_logs` row.
 * - {@link ChainVerifier} walks a tenant's rows in seq order and reports the first break.
 *
 * Kept free of Nest and Prisma so the tamper-detection rules are unit-tested on in-memory rows
 * (the database itself refuses UPDATE/DELETE, so a real tampered row can't be produced by the app).
 */
import { createHash } from 'node:crypto';
import {
  type AuditHashRecord,
  type JsonValue,
  auditHashInput,
  toJsonValue,
} from '@entrygate/shared';

/**
 * Computes the SHA-256 (lowercase hex) of one audit record.
 *
 * @param prevHash - Hash of the tenant's previous record; null for seq 1.
 * @param record   - The hashed fields.
 * @returns 64 lowercase hex characters (matches the `audit_logs_hash_format_check` CHECK).
 */
export function computeAuditHash(prevHash: string | null, record: AuditHashRecord): string {
  return createHash('sha256').update(auditHashInput(prevHash, record), 'utf8').digest('hex');
}

/** The `audit_logs` columns the chain needs, as Prisma returns them. */
export interface StoredAuditRow {
  tenantId: string;
  seq: bigint;
  at: Date;
  requestId: string | null;
  actorType: string;
  actorUserId: string | null;
  actorName: string | null;
  actorRole: string | null;
  siteId: string | null;
  gateId: string | null;
  ip: string | null;
  userAgent: string | null;
  deviceId: string | null;
  category: string;
  action: string;
  entity: string | null;
  entityId: string | null;
  entityLabel: string | null;
  outcome: string;
  reason: string | null;
  changes: unknown;
  meta: unknown;
  prevHash: string | null;
  hash: string;
}

/**
 * Rebuilds the hashed record from a stored row. Must produce exactly what AuditService hashed
 * at insert time: `seq` as a decimal string, `at` as ISO-8601 with milliseconds, JSON columns
 * normalised (SQL NULL → null).
 *
 * @param row - A row read from `audit_logs`.
 * @returns The hashed fields.
 */
export function hashRecordFromRow(row: StoredAuditRow): AuditHashRecord {
  return {
    tenantId: row.tenantId,
    seq: row.seq.toString(),
    at: row.at.toISOString(),
    requestId: row.requestId,
    actorType: row.actorType,
    actorUserId: row.actorUserId,
    actorName: row.actorName,
    actorRole: row.actorRole,
    siteId: row.siteId,
    gateId: row.gateId,
    ip: row.ip,
    userAgent: row.userAgent,
    deviceId: row.deviceId,
    category: row.category,
    action: row.action,
    entity: row.entity,
    entityId: row.entityId,
    entityLabel: row.entityLabel,
    outcome: row.outcome,
    reason: row.reason,
    changes: toJsonValue(row.changes) satisfies JsonValue,
    meta: toJsonValue(row.meta) satisfies JsonValue,
  };
}

/** Outcome of verifying a tenant's chain. */
export interface ChainVerification {
  status: 'OK' | 'BROKEN';
  /** Last seq verified as intact (0 = nothing verified). */
  uptoSeq: bigint;
  /** Stored hash at `uptoSeq` (null when `uptoSeq` is 0). */
  hash: string | null;
  /** First seq that failed (changed, missing, re-linked), or null. */
  brokenAtSeq: bigint | null;
}

/**
 * A previously verified point of the chain (the latest OK checkpoint). If the record at that
 * seq no longer has that hash, or the chain is now shorter, someone rewrote or truncated the
 * history, even if they recomputed every hash after their change.
 */
export interface ChainAnchor {
  seq: bigint;
  hash: string;
}

/**
 * Streams a tenant's audit rows (in ascending seq order) through the chain checks:
 *   1. seq is exactly previous + 1, starting at 1 (no gaps, no duplicates);
 *   2. `prev_hash` equals the previous row's hash (null for seq 1);
 *   3. the recomputed hash equals the stored `hash`;
 *   4. the row at the anchor's seq still has the anchor's hash.
 * Stops at the first failure.
 */
export class ChainVerifier {
  private expectedSeq = 1n;
  private lastHash: string | null = null;
  private brokenAt: bigint | null = null;

  /** @param anchor - Optional earlier checkpoint to hold the chain to. */
  constructor(private readonly anchor: ChainAnchor | null = null) {}

  /** True once a break was found; later rows are ignored. */
  get isBroken(): boolean {
    return this.brokenAt !== null;
  }

  /**
   * Checks the next row.
   *
   * @param row - The next row in seq order.
   * @returns false when the chain is broken (at this row or earlier).
   */
  push(row: StoredAuditRow): boolean {
    if (this.brokenAt !== null) return false;
    const ok =
      row.seq === this.expectedSeq &&
      row.prevHash === this.lastHash &&
      computeAuditHash(row.prevHash, hashRecordFromRow(row)) === row.hash &&
      !(this.anchor && row.seq === this.anchor.seq && row.hash !== this.anchor.hash);
    if (!ok) {
      // A gap is reported at the missing seq; any other failure at this row's seq.
      this.brokenAt = this.expectedSeq;
      return false;
    }
    this.lastHash = row.hash;
    this.expectedSeq += 1n;
    return true;
  }

  /**
   * Final result after all rows up to `uptoSeq` were pushed.
   *
   * @param uptoSeq - The highest seq that existed when verification started.
   * @returns The verification outcome.
   */
  result(uptoSeq: bigint): ChainVerification {
    const verifiedUpto = this.expectedSeq - 1n;
    if (this.brokenAt === null) {
      // Rows missing at the end (fewer rows than the max seq, or shorter than the anchor).
      const required = this.anchor && this.anchor.seq > uptoSeq ? this.anchor.seq : uptoSeq;
      if (verifiedUpto < required) this.brokenAt = this.expectedSeq;
    }
    return {
      status: this.brokenAt === null ? 'OK' : 'BROKEN',
      uptoSeq: verifiedUpto,
      hash: this.lastHash,
      brokenAtSeq: this.brokenAt,
    };
  }
}
