/**
 * @file audit.service.ts
 * @module audit
 *
 * The only writer of `audit_logs` and `audit_checkpoints` (SYSTEM_DESIGN §11.6, ADR-005).
 *
 *   record(tx, event)    Business writes. Inserts INSIDE the caller's transaction, so the change
 *                        and its audit row commit or roll back together.
 *   recordOutcome(event) DENIED/FAILED (or other) events that must persist even though the
 *                        request fails: written in their own short transaction.
 *   recordAccess(event)  Sensitive reads. Queued in memory and batch-inserted every few seconds
 *                        so screens don't wait for audit writes.
 *   verifyChain(tenant)  Recomputes the tenant's hash chain and appends a checkpoint.
 *
 * Chain mechanics (§11.3): per tenant, `pg_advisory_xact_lock` serialises appends; the next
 * `seq` is the last + 1; `at` comes from the database clock read while holding the lock (so time
 * never runs backwards along the chain); `hash = SHA-256(prev_hash ‖ canonical_json(record))`.
 * The lock is held until the surrounding transaction ends, so keep audited transactions short.
 *
 * Who/where fields come from the RequestContext. Secrets in `changes`/`meta` are masked by
 * `redactSecrets()` as a safety net; callers are still responsible for redacting personal data
 * with `diff(…, { redact })` (§11.4).
 */
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  type AuditHashRecord,
  type AuditIntegrity,
  ActorType,
  Outcome,
  canonicalJson,
  categoryOfAction,
  toStoredText,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { ChainVerifier, computeAuditHash } from './audit-chain.js';
import { redactSecrets } from './audit-diff.js';
import type { AuditEvent, AuditTx } from './audit.types.js';

/** A record with everything but its chain position (seq, at, hashes). */
type Draft = Omit<AuditHashRecord, 'seq' | 'at'>;

/** How often queued access records are written. */
const ACCESS_FLUSH_INTERVAL_MS = 2_000;
/** Flush early when this many access records are queued. */
const ACCESS_FLUSH_THRESHOLD = 200;
/**
 * Upper bound of the in-memory queue (DB down for a long time). Beyond it the oldest entries are
 * dropped with an error log rather than letting the 2 GB server run out of memory (§12).
 */
const ACCESS_QUEUE_MAX = 10_000;
/** Rows read per page during chain verification (bounded memory). */
const VERIFY_PAGE_SIZE = 1_000;
/**
 * Longest time shutdown waits for the access queue to drain (review #6). PM2 kills the process
 * after its own kill timeout, so this stays well below it; what is left after it is logged.
 */
export const SHUTDOWN_FLUSH_MAX_MS = 5_000;
/** Shutdown gives up after this many flush rounds in a row that wrote nothing (DB down). */
const SHUTDOWN_FLUSH_MAX_STALLS = 3;

/** Lower-cases uuid-like ids: Postgres returns uuids in lower case, the hash must match. */
function lowerId(id: string | null | undefined): string | null {
  return id ? id.toLowerCase() : null;
}

/**
 * A text column value as Postgres will store it (review #7): lone surrogates and NUL become
 * U+FFFD, so the hash is computed over exactly the stored text and the insert can't fail on NUL.
 */
function storedText(value: string | null | undefined): string | null {
  return value === null || value === undefined ? null : toStoredText(value);
}

/**
 * How long repeat views of the same thing by the same person count as one access record
 * (`recordAccess` `dedupeMs`): visit detail, photos and audit-trail views use it.
 */
export const ACCESS_DEDUPE_MS = 10 * 60_000;

/** Writes and verifies the tamper-evident audit trail. */
@Injectable()
export class AuditService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuditService.name);
  private accessQueue: Draft[] = [];
  private flushTimer: NodeJS.Timeout | undefined;
  private flushing: Promise<void> | null = null;
  /** Records taken off the queue by the running flush and not yet written or re-queued. */
  private inFlight = 0;
  /** Last time (ms) a de-duplicated access was queued, per tenant + actor + action + entity. */
  private readonly lastAccess = new Map<string, number>();

  /**
   * @param prisma - Base client: audit rows carry an explicit tenant_id, and the tables are
   *                 append-only (INSERT + SELECT only for entrygate_app).
   */
  constructor(private readonly prisma: PrismaService) {}

  /** Starts the access-record flush timer. */
  onModuleInit(): void {
    this.flushTimer = setInterval(() => void this.flushAccess(), ACCESS_FLUSH_INTERVAL_MS);
    // Don't keep the process (or a test run) alive just for this timer.
    this.flushTimer.unref();
  }

  /**
   * Writes whatever access records are still queued before the pool closes (review #6).
   *
   * One flush is not enough: a flush already running when shutdown starts leaves the records
   * queued meanwhile behind, and a failed tenant batch is re-queued. So this flushes in a loop
   * until the queue is empty, for at most {@link SHUTDOWN_FLUSH_MAX_MS} and at most
   * SHUTDOWN_FLUSH_MAX_STALLS rounds in a row that wrote nothing. Whatever is still queued (or
   * held by a flush that hangs) then is lost; the count (never the content) is logged as an error.
   *
   * @returns When the queue is empty, or the time/stall bound was reached.
   */
  async onModuleDestroy(): Promise<void> {
    clearInterval(this.flushTimer);
    const deadline = Date.now() + SHUTDOWN_FLUSH_MAX_MS;
    let stalls = 0;
    while (this.accessQueue.length > 0 || this.flushing) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0 || stalls >= SHUTDOWN_FLUSH_MAX_STALLS) break;
      const before = this.accessQueue.length;
      const wasRunning = this.flushing !== null;
      // A hanging DB call must not hold the shutdown past the deadline.
      const finished = await raceTimeout(this.flushAccess(), remainingMs);
      if (!finished) break;
      // A round that only awaited a flush started earlier proves nothing about progress.
      if (!wasRunning) stalls = this.accessQueue.length >= before ? stalls + 1 : 0;
    }
    // Queued, plus taken by a flush that is still hanging when the bound was reached.
    const lost = this.accessQueue.length + this.inFlight;
    if (lost > 0) {
      this.logger.error(`Shutdown: ${lost} access audit record(s) could not be written`);
    }
  }

  /**
   * Appends an audit record inside the caller's transaction (ADR-005): if the transaction rolls
   * back, so does the record; if the insert fails, the caller's change fails too.
   *
   * Concurrency (review n5): the append takes a per-tenant `pg_advisory_xact_lock` and only then
   * reads the chain head (last seq + hash) with a fresh statement. That is correct because the
   * transaction runs at READ COMMITTED (Postgres' and Prisma's default): each statement sees the
   * rows committed before it started, so after waiting for the lock it sees the head the previous
   * holder committed. Under REPEATABLE READ or SERIALIZABLE the snapshot would be taken at the
   * transaction's first statement, possibly before the lock wait, and two appends could read the
   * same head and fork the chain (seq unique violation). Never call this inside a transaction
   * opened with a higher isolation level. The lock is held until the caller's transaction ends,
   * so other appends of the tenant wait for it: keep audited transactions short.
   *
   * @param tx    - The caller's interactive transaction client (READ COMMITTED).
   * @param event - What happened.
   * @returns The record's per-tenant seq.
   * @throws Error when no tenant can be determined, or on DB errors (which abort the tx).
   * @sideeffect Takes the tenant's audit advisory lock until the transaction ends.
   */
  async record(tx: AuditTx, event: AuditEvent): Promise<bigint> {
    const draft = this.draft(event);
    const [seq] = await this.append(tx, draft.tenantId, [draft]);
    // `append` returns one seq per draft; one draft in, one seq out.
    return seq as bigint;
  }

  /**
   * Records an event in its own transaction, for refusals and failures whose business
   * transaction is rolled back or never started (403, failed login on an unknown account,
   * rate limit) and for events with no business write (logout of an unknown session).
   *
   * @param event - What happened (usually outcome DENIED or FAILED).
   * @returns The record's seq.
   */
  async recordOutcome(event: AuditEvent): Promise<bigint> {
    const draft = this.draft(event);
    const [seq] = await this.prisma.$transaction((tx) => this.append(tx, draft.tenantId, [draft]));
    return seq as bigint;
  }

  /**
   * Queues a sensitive-read record (photo, ID image, visit detail, export…). The who/where is
   * captured now; the row is written by the next batch flush, in chain order per tenant.
   * The row's `at` is therefore the write time (the chain needs it non-decreasing), so the real
   * access time goes into `meta.accessedAt` (ISO-8601 UTC, review n4).
   * Never throws into the read path: a bad event is logged and skipped.
   *
   * @param event - What was viewed.
   * @param options - `dedupeMs`: skip the record when the same person already viewed the same
   *                  thing (same action) within this many ms. For screens that re-fetch while
   *                  open (the guard's visit status page polls every few seconds, lists reload
   *                  photos): the trail keeps "who looked at what, when" without one identical
   *                  row per reload. "The same thing" is `dedupeKey` when given (e.g. the audit
   *                  log's filters), else the entity id; with neither, nothing is skipped.
   */
  recordAccess(event: AuditEvent, options: { dedupeMs?: number; dedupeKey?: string } = {}): void {
    const accessedAt = new Date().toISOString();
    let draft: Draft;
    try {
      draft = this.draft({ ...event, meta: { ...event.meta, accessedAt } });
    } catch (err) {
      this.logger.error(`Access audit event dropped: ${(err as Error).message}`);
      return;
    }
    const what = options.dedupeKey ?? draft.entityId;
    if (options.dedupeMs && what) {
      const key = `${draft.tenantId}|${draft.actorUserId ?? draft.actorType}|${draft.action}|${what}`;
      const now = Date.now();
      const last = this.lastAccess.get(key);
      if (last !== undefined && now - last < options.dedupeMs) return;
      this.lastAccess.set(key, now);
      // Bounded memory: drop entries older than the window once the map grows.
      if (this.lastAccess.size > ACCESS_QUEUE_MAX) {
        for (const [k, at] of this.lastAccess)
          if (now - at >= options.dedupeMs) this.lastAccess.delete(k);
      }
    }
    this.accessQueue.push(draft);
    if (this.accessQueue.length > ACCESS_QUEUE_MAX) {
      const dropped = this.accessQueue.length - ACCESS_QUEUE_MAX;
      this.accessQueue.splice(0, dropped);
      this.logger.error(`Audit access queue full: dropped ${dropped} oldest record(s)`);
    }
    if (this.accessQueue.length >= ACCESS_FLUSH_THRESHOLD) void this.flushAccess();
  }

  /**
   * Writes all queued access records now: one transaction per tenant, rows chained in queue
   * order. On a DB error the batch goes back to the front of the queue for the next flush.
   * Concurrent calls share one flush.
   */
  async flushAccess(): Promise<void> {
    if (this.flushing) return this.flushing;
    if (this.accessQueue.length === 0) return;
    this.flushing = this.doFlush().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async doFlush(): Promise<void> {
    const batch = this.accessQueue;
    this.accessQueue = [];
    this.inFlight = batch.length;
    const byTenant = new Map<string, Draft[]>();
    for (const draft of batch) {
      const list = byTenant.get(draft.tenantId) ?? [];
      list.push(draft);
      byTenant.set(draft.tenantId, list);
    }
    for (const [tenantId, drafts] of byTenant) {
      try {
        await this.prisma.$transaction((tx) => this.append(tx, tenantId, drafts));
      } catch (err) {
        this.logger.error(
          `Audit access flush failed (${drafts.length} record(s) re-queued): ${(err as Error).message}`,
        );
        this.accessQueue.unshift(...drafts);
      } finally {
        this.inFlight -= drafts.length;
      }
    }
  }

  /**
   * Verifies a tenant's whole chain (seq continuity, prev_hash links, every hash, and the
   * previous OK checkpoint as an anchor), then appends an `audit_checkpoints` row and a
   * `SYSTEM.AUDIT_CHAIN_VERIFIED` audit record in one transaction.
   *
   * @param tenantId - Tenant to verify. The RequestContext tenant, if set, must match.
   * @returns The checkpoint written.
   */
  async verifyChain(tenantId: string): Promise<AuditIntegrity> {
    const anchorRow = await this.prisma.auditCheckpoint.findFirst({
      where: { tenantId, status: 'OK', uptoSeq: { gt: 0n } },
      orderBy: [{ verifiedAt: 'desc' }, { id: 'desc' }],
      select: { uptoSeq: true, hash: true },
    });
    const anchor = anchorRow?.hash ? { seq: anchorRow.uptoSeq, hash: anchorRow.hash } : null;
    const verifier = new ChainVerifier(anchor);

    const last = await this.prisma.auditLog.findFirst({
      where: { tenantId },
      orderBy: { seq: 'desc' },
      select: { seq: true },
    });
    // Verify up to the max seq seen now; rows appended meanwhile belong to the next run.
    const uptoSeq = last?.seq ?? 0n;
    let cursor = 0n;
    while (!verifier.isBroken && cursor < uptoSeq) {
      const rows = await this.prisma.auditLog.findMany({
        where: { tenantId, seq: { gt: cursor, lte: uptoSeq } },
        orderBy: { seq: 'asc' },
        take: VERIFY_PAGE_SIZE,
      });
      const lastRow = rows.at(-1);
      if (!lastRow) break;
      for (const row of rows) if (!verifier.push(row)) break;
      cursor = lastRow.seq;
    }
    const result = verifier.result(uptoSeq);

    const checkpoint = await this.prisma.$transaction(async (tx) => {
      const row = await tx.auditCheckpoint.create({
        data: {
          id: uuidv7(),
          tenantId,
          uptoSeq: result.uptoSeq,
          hash: result.hash,
          status: result.status,
          brokenAtSeq: result.brokenAtSeq,
        },
      });
      await this.append(tx, tenantId, [
        this.draft({
          tenantId,
          action: 'SYSTEM.AUDIT_CHAIN_VERIFIED',
          // A broken chain is an alarm, so make it stand out in outcome filters.
          outcome: result.status === 'OK' ? Outcome.SUCCESS : Outcome.FAILED,
          entity: 'AuditCheckpoint',
          entityId: row.id,
          entityLabel: `Audit checkpoint up to #${result.uptoSeq}`,
          meta: {
            status: result.status,
            uptoSeq: result.uptoSeq,
            brokenAtSeq: result.brokenAtSeq,
          },
        }),
      ]);
      return row;
    });
    if (result.status === 'BROKEN') {
      // TODO(step-5): alert admins through the notification router (audit.alertOn, §11.5).
      this.logger.error(`Audit chain BROKEN for tenant ${tenantId} at seq ${result.brokenAtSeq}`);
    }
    return toIntegrity(checkpoint);
  }

  /**
   * The latest checkpoint of a tenant.
   *
   * @param tenantId - Tenant.
   * @returns The checkpoint, or null if the chain was never verified.
   */
  async latestCheckpoint(tenantId: string): Promise<AuditIntegrity | null> {
    const row = await this.prisma.auditCheckpoint.findFirst({
      where: { tenantId },
      orderBy: [{ verifiedAt: 'desc' }, { id: 'desc' }],
    });
    return row ? toIntegrity(row) : null;
  }

  /**
   * Records `SYSTEM.APP_STARTED` once per ACTIVE tenant (ADR-016: there is no tenant-less
   * chain, so a process-level event is copied into every tenant's trail). Called from main.ts
   * after the server listens; integration tests don't call it.
   *
   * @param meta - Version facts (no secrets).
   * @returns Number of tenants recorded.
   */
  async recordAppStarted(meta: { version: string; nodeEnv: string }): Promise<number> {
    // Cross-tenant by design: boot-time enumeration of tenants, read-only.
    const tenants = await this.prisma.tenant.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true },
    });
    for (const { id } of tenants) {
      await RequestContext.runAsSystem(
        () => this.recordOutcome({ tenantId: id, action: 'SYSTEM.APP_STARTED', meta }),
        { tenantId: id },
      );
    }
    return tenants.length;
  }

  /**
   * Resolves the tenant and the who/where fields of an event from the RequestContext.
   * Outside any context (should not happen) the actor is SYSTEM.
   */
  private draft(event: AuditEvent): Draft {
    const ctx = RequestContext.current();
    const eventTenant = lowerId(event.tenantId);
    const ctxTenant = lowerId(ctx?.tenantId);
    if (eventTenant && ctxTenant && eventTenant !== ctxTenant) {
      throw new Error('Audit event tenant differs from the request tenant');
    }
    const tenantId = eventTenant ?? ctxTenant;
    if (!tenantId) throw new Error(`Audit event ${event.action} has no tenant`);
    const actor = ctx?.actor ?? {
      type: ActorType.SYSTEM,
      userId: null,
      name: 'system',
      roleCode: null,
    };
    // Free-text fields (some client-supplied: user agent, device id, reason) go through
    // storedText(): see the review #7 note on toStoredText in @entrygate/shared.
    return {
      tenantId,
      requestId: storedText(ctx?.requestId),
      actorType: actor.type,
      actorUserId: lowerId(actor.userId),
      actorName: storedText(actor.name),
      actorRole: storedText(actor.roleCode),
      siteId: lowerId(ctx?.siteId),
      gateId: lowerId(ctx?.gateId),
      ip: storedText(ctx?.ip),
      userAgent: storedText(ctx?.userAgent),
      deviceId: storedText(ctx?.deviceId),
      category: categoryOfAction(event.action),
      action: event.action,
      entity: storedText(event.entity),
      entityId: storedText(event.entityId),
      entityLabel: storedText(event.entityLabel),
      outcome: event.outcome ?? Outcome.SUCCESS,
      reason: storedText(event.reason),
      changes: event.changes ? redactSecrets(event.changes) : null,
      meta: event.meta ? redactSecrets(event.meta) : null,
    };
  }

  /**
   * Appends drafts to one tenant's chain inside `tx`.
   *
   * @returns The seq of each draft, in order.
   */
  private async append(tx: AuditTx, tenantId: string, drafts: Draft[]): Promise<bigint[]> {
    // One lock per tenant: two transactions appending to the same tenant would otherwise read
    // the same "last" row and fork the chain. hashtextextended gives a stable 64-bit key; the
    // 'eg.audit:' prefix keeps it apart from any other advisory lock the app may take later.
    await tx.$queryRaw(
      Prisma.sql`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`eg.audit:${tenantId}`}, 0))) AS l`,
    );
    // Read the chain head and the DB clock while holding the lock (millisecond precision, the
    // column is timestamptz(3)); both as text so no driver type conversion can alter them.
    const [head] = await tx.$queryRaw<
      Array<{ now_ms: string; last_seq: string | null; last_hash: string | null }>
    >(Prisma.sql`
      SELECT (extract(epoch FROM date_trunc('milliseconds', clock_timestamp())) * 1000)::bigint::text AS now_ms,
             l.seq::text AS last_seq,
             l.hash AS last_hash
        FROM (SELECT 1) AS one
        LEFT JOIN LATERAL (
          SELECT seq, hash FROM audit_logs WHERE tenant_id = ${tenantId}::uuid ORDER BY seq DESC LIMIT 1
        ) AS l ON true`);
    if (!head) throw new Error('Audit chain head query returned no row');
    const at = new Date(Number(head.now_ms)).toISOString();
    let prevHash = head.last_hash;
    let seq = head.last_seq ? BigInt(head.last_seq) : 0n;

    const seqs: bigint[] = [];
    for (const draft of drafts) {
      seq += 1n;
      const record: AuditHashRecord = { ...draft, seq: seq.toString(), at };
      const hash = computeAuditHash(prevHash, record);
      await tx.$queryRaw(Prisma.sql`
        INSERT INTO audit_logs (
          tenant_id, at, seq, request_id, actor_type, actor_user_id, actor_name, actor_role,
          site_id, gate_id, ip, user_agent, device_id, category, action, entity, entity_id,
          entity_label, outcome, reason, changes, meta, prev_hash, hash
        ) VALUES (
          ${record.tenantId}::uuid, ${record.at}::timestamptz, ${record.seq}::bigint,
          ${record.requestId}, ${record.actorType}, ${record.actorUserId}::uuid,
          ${record.actorName}, ${record.actorRole}, ${record.siteId}::uuid, ${record.gateId}::uuid,
          ${record.ip}, ${record.userAgent}, ${record.deviceId}, ${record.category},
          ${record.action}, ${record.entity}, ${record.entityId}, ${record.entityLabel},
          ${record.outcome}, ${record.reason},
          ${record.changes === null ? null : canonicalJson(record.changes)}::jsonb,
          ${record.meta === null ? null : canonicalJson(record.meta)}::jsonb,
          ${prevHash}, ${hash}
        ) RETURNING id`);
      prevHash = hash;
      seqs.push(seq);
    }
    return seqs;
  }
}

/**
 * Waits for `work` at most `ms` milliseconds.
 *
 * @returns true if `work` settled in time (its errors are swallowed: flushAccess logs its own),
 *          false on timeout.
 */
async function raceTimeout(work: Promise<void>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([
      work.then(
        () => true as const,
        () => true as const,
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Maps a checkpoint row to the API shape (bigints as decimal strings). */
function toIntegrity(row: {
  id: string;
  status: string;
  uptoSeq: bigint;
  hash: string | null;
  brokenAtSeq: bigint | null;
  verifiedAt: Date;
}): AuditIntegrity {
  return {
    id: row.id,
    status: row.status === 'OK' ? 'OK' : 'BROKEN',
    uptoSeq: row.uptoSeq.toString(),
    hash: row.hash,
    brokenAtSeq: row.brokenAtSeq?.toString() ?? null,
    verifiedAt: row.verifiedAt.toISOString(),
  };
}
