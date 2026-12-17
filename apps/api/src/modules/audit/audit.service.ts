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

/** Lower-cases uuid-like ids: Postgres returns uuids in lower case, the hash must match. */
function lowerId(id: string | null | undefined): string | null {
  return id ? id.toLowerCase() : null;
}

/** Writes and verifies the tamper-evident audit trail. */
@Injectable()
export class AuditService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuditService.name);
  private accessQueue: Draft[] = [];
  private flushTimer: NodeJS.Timeout | undefined;
  private flushing: Promise<void> | null = null;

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

  /** Writes whatever access records are still queued before the pool closes. */
  async onModuleDestroy(): Promise<void> {
    clearInterval(this.flushTimer);
    await this.flushAccess();
  }

  /**
   * Appends an audit record inside the caller's transaction (ADR-005): if the transaction rolls
   * back, so does the record; if the insert fails, the caller's change fails too.
   *
   * @param tx    - The caller's interactive transaction client.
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
   * Never throws into the read path: a bad event is logged and skipped.
   *
   * @param event - What was viewed.
   */
  recordAccess(event: AuditEvent): void {
    try {
      this.accessQueue.push(this.draft(event));
    } catch (err) {
      this.logger.error(`Access audit event dropped: ${(err as Error).message}`);
      return;
    }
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
    return {
      tenantId,
      requestId: ctx?.requestId ?? null,
      actorType: actor.type,
      actorUserId: lowerId(actor.userId),
      actorName: actor.name,
      actorRole: actor.roleCode,
      siteId: lowerId(ctx?.siteId),
      gateId: lowerId(ctx?.gateId),
      ip: ctx?.ip ?? null,
      userAgent: ctx?.userAgent ?? null,
      deviceId: ctx?.deviceId ?? null,
      category: categoryOfAction(event.action),
      action: event.action,
      entity: event.entity ?? null,
      entityId: event.entityId ?? null,
      entityLabel: event.entityLabel ?? null,
      outcome: event.outcome ?? Outcome.SUCCESS,
      reason: event.reason ?? null,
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
