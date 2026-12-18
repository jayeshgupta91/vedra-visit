/**
 * @file retention.ts
 * @module maintenance
 *
 * Pure helpers of the maintenance jobs (ROADMAP Step 6, SYSTEM_DESIGN §11.4, ADR-034): retention
 * cut-offs, overstay timing, and the audit archive's file name, manifest, signature and segment
 * verification. No I/O, so the date and chain arithmetic is unit-tested without a database
 * (retention.spec.ts). MaintenanceService does the queries and file writes.
 */
import { createHmac, hkdfSync } from 'node:crypto';
import { computeAuditHash, hashRecordFromRow, type StoredAuditRow } from '../audit/audit-chain.js';

const DAY_MS = 86_400_000;

/** Most audit rows one archive file holds (bounded memory and job time on the 2 GB host). */
export const ARCHIVE_MAX_ROWS = 50_000;
/** Visits anonymised per transaction (one SYSTEM.VISITS_ANONYMISED record per batch). */
export const ANONYMISE_BATCH = 200;
/** Upper bound of visits one anonymisation run handles; the next night continues. */
export const ANONYMISE_MAX_PER_RUN = 5_000;
/** Photo files purged per transaction. */
export const PURGE_BATCH = 200;
/** Finished scheduled tasks are deleted after this many days (HOUSEKEEPING). */
export const TASK_KEEP_DAYS = 7;

/**
 * @param now  - Reference time.
 * @param days - Retention period in days.
 * @returns The instant before which data is past retention (`now - days`).
 */
export function cutoff(now: Date, days: number): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

/**
 * How long one photo file is kept. A photo can be referenced by visits of several visitor
 * types (the visitor's latest photo is reused); the LONGEST period wins, so no type loses a
 * photo earlier than its own setting allows.
 *
 * @param typeIds  - Visitor types of the visits referencing the file (may be empty).
 * @param byType   - `retention.imageDays` resolved per visitor type.
 * @param fallback - Tenant-level `retention.imageDays` (unreferenced files, unknown types).
 * @returns Days to keep the file.
 */
export function photoRetentionDays(
  typeIds: readonly string[],
  byType: ReadonlyMap<string, number>,
  fallback: number,
): number {
  let days: number | null = null;
  for (const id of typeIds) {
    const d = byType.get(id) ?? fallback;
    days = days === null ? d : Math.max(days, d);
  }
  return days ?? fallback;
}

/**
 * @param expectedOutAt - Visit's expected check-out time.
 * @param graceMinutes  - `visit.overstayGraceMinutes` of the visit's site.
 * @param now           - Reference time.
 * @returns Whether the visit counts as overstaying now.
 */
export function isOverstaying(expectedOutAt: Date, graceMinutes: number, now: Date): boolean {
  return now.getTime() > expectedOutAt.getTime() + graceMinutes * 60_000;
}

/**
 * @param expectedOutAt - Expected check-out.
 * @param now           - Reference time.
 * @returns Whole minutes past the expected check-out (≥ 0).
 */
export function minutesOver(expectedOutAt: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - expectedOutAt.getTime()) / 60_000));
}

/**
 * Relative archive path (CHECK: no leading slash or drive, no `..`). Seq numbers are
 * zero-padded so a directory listing sorts in chain order.
 *
 * @param tenantId - Tenant.
 * @param fromSeq  - First seq.
 * @param toSeq    - Last seq.
 * @returns `<tenantId>/audit-<from>-<to>.jsonl.gz`.
 */
export function archiveRelativePath(tenantId: string, fromSeq: bigint, toSeq: bigint): string {
  const pad = (n: bigint) => n.toString().padStart(12, '0');
  return `${tenantId}/audit-${pad(fromSeq)}-${pad(toSeq)}.jsonl.gz`;
}

/** What the archive signature covers. */
export interface ArchiveManifest {
  tenantId: string;
  fromSeq: bigint;
  toSeq: bigint;
  rowCount: number;
  lastHash: string;
  fileSha256: string;
}

/**
 * Canonical manifest text. Fixed field order and `|` separators, so a verifier can rebuild it
 * from the audit_archives row alone.
 *
 * @param m - Manifest fields.
 * @returns The text that is signed.
 */
export function manifestText(m: ArchiveManifest): string {
  return ['entrygate.audit-archive.v1', m.tenantId, m.fromSeq, m.toSeq, m.rowCount, m.lastHash, m.fileSha256].join('|');
}

/**
 * The archive signing key: AUDIT_ARCHIVE_KEY when set, else derived from CONFIG_ENCRYPTION_KEY
 * with HKDF (label `audit-archive`), so archives are always signed without a new secret.
 *
 * @param archiveKeyHex - AUDIT_ARCHIVE_KEY ('' = unset).
 * @param configKeyHex  - CONFIG_ENCRYPTION_KEY.
 * @returns 32-byte key.
 */
export function archiveKey(archiveKeyHex: string, configKeyHex: string): Buffer {
  if (archiveKeyHex) return Buffer.from(archiveKeyHex, 'hex');
  return Buffer.from(hkdfSync('sha256', Buffer.from(configKeyHex, 'hex'), Buffer.alloc(0), 'audit-archive', 32));
}

/**
 * @param m   - Manifest.
 * @param key - Signing key ({@link archiveKey}).
 * @returns HMAC-SHA256 hex of {@link manifestText}.
 */
export function signManifest(m: ArchiveManifest, key: Buffer): string {
  return createHmac('sha256', key).update(manifestText(m)).digest('hex');
}

/**
 * Checks one contiguous slice of a tenant's chain before it is archived: seq continuity from
 * `fromSeq`, prev_hash links (the first row links to the previous archive's last hash, or null
 * at seq 1) and every recomputed hash. An archive of a broken chain would carry the break into
 * the evidence file, so the job refuses instead.
 *
 * Stateful: call {@link ArchiveSegmentVerifier.push} for each row in seq order.
 */
export class ArchiveSegmentVerifier {
  private expected: bigint;
  private last: string | null;
  private broken: bigint | null = null;

  /**
   * @param fromSeq  - First seq of the segment.
   * @param prevHash - Hash of row `fromSeq - 1` (null when fromSeq = 1).
   */
  constructor(fromSeq: bigint, prevHash: string | null) {
    this.expected = fromSeq;
    this.last = prevHash;
  }

  /** First failing seq, or null. */
  get brokenAt(): bigint | null {
    return this.broken;
  }

  /** The seq the next row must have (toSeq + 1 once a complete range was pushed). */
  get expectedNext(): bigint {
    return this.expected;
  }

  /** Hash of the last verified row. */
  get lastHash(): string | null {
    return this.last;
  }

  /**
   * @param row - Next row.
   * @returns false once the segment is broken.
   */
  push(row: StoredAuditRow): boolean {
    if (this.broken !== null) return false;
    const ok =
      row.seq === this.expected &&
      row.prevHash === this.last &&
      computeAuditHash(row.prevHash, hashRecordFromRow(row)) === row.hash;
    if (!ok) {
      this.broken = this.expected;
      return false;
    }
    this.last = row.hash;
    this.expected += 1n;
    return true;
  }
}
