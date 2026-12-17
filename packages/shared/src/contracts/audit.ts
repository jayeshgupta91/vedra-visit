/**
 * @file contracts/audit.ts
 * @module shared/contracts
 *
 * Response of the audit integrity endpoints (SYSTEM_DESIGN §8, §11.3):
 *
 *   GET  /api/v1/audit/integrity          → AuditIntegrity (latest checkpoint, or null)
 *   POST /api/v1/audit/integrity/verify   → AuditIntegrity (runs a verification now)
 *
 * Both need `audit.view`. The Integrity screen (step 6) shows these fields; the `hash` is the
 * value admins can print or export as proof held outside the system.
 */
import { z } from 'zod';

/** Result of one audit chain verification (one `audit_checkpoints` row). */
export const AuditIntegritySchema = z.object({
  /** Checkpoint id. */
  id: z.uuid(),
  /** OK: every record from seq 1 to `uptoSeq` matches its hash. BROKEN: see `brokenAtSeq`. */
  status: z.enum(['OK', 'BROKEN']),
  /** Last verified seq (0 = the tenant had no audit records). Decimal string (bigint). */
  uptoSeq: z.string(),
  /** Hash of the record at `uptoSeq`; null when `uptoSeq` is 0. */
  hash: z.string().nullable(),
  /** First seq that failed verification (changed, missing or re-linked); null when OK. */
  brokenAtSeq: z.string().nullable(),
  /** When the verification ran (ISO-8601, UTC). */
  verifiedAt: z.string(),
});
/** Result of one audit chain verification. */
export type AuditIntegrity = z.infer<typeof AuditIntegritySchema>;
