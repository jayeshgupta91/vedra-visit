/**
 * @file maintenance.service.ts
 * @module maintenance
 *
 * The maintenance jobs (ROADMAP Step 6, SYSTEM_DESIGN §6.5 / §11.4, ADR-034). Each is a handler
 * of the DB-backed scheduler, registered on module init, and runs as the SYSTEM actor of one
 * tenant (RequestContext.runAsSystem, so the tenant-scoped client and audit work as usual):
 *
 *   OVERSTAY_SCAN    every 5 minutes: CHECKED_IN visits past expected_out_at +
 *                    `visit.overstayGraceMinutes` (per site) → VISIT.OVERSTAY_FLAGGED (once per
 *                    visit and expected time, so an extended stay can be flagged again) and the
 *                    OVERSTAY notification event.
 *   AUDIT_VERIFY     nightly: AuditService.verifyChain (checkpoint + SYSTEM.AUDIT_CHAIN_VERIFIED).
 *   RETENTION_PURGE  nightly: visitor photos past `retention.imageDays` (per visitor type; a
 *                    photo shared by several types keeps the longest period). References are
 *                    cleared and `files.purged_at` set in one transaction with
 *                    SYSTEM.RETENTION_PURGED; the bytes are deleted after the commit.
 *   VISIT_ANONYMISE  nightly: finished visits older than `retention.visitAnonymiseDays` (per
 *                    type) lose answers, ID mask/hash, photo and approval remarks; visitors
 *                    whose visits are all anonymised lose name, mobile, identifier, photo and
 *                    profile. The DB CHECKs make "anonymised" mean "data gone".
 *   AUDIT_ARCHIVE    nightly: audit rows older than `audit.retentionDays` are exported to a
 *                    gzip JSONL file under AUDIT_ARCHIVE_DIR, after their hashes are verified,
 *                    with an append-only audit_archives manifest row (range, last hash, file
 *                    SHA-256, HMAC signature) + SYSTEM.AUDIT_ARCHIVED. Audit rows are NEVER
 *                    deleted: chain verification from seq 1 keeps working.
 *   HOUSEKEEPING     nightly: deletes finished scheduled tasks after 7 days and in-app
 *                    notifications past `notify.retentionDays` (the audit trail keeps
 *                    NOTIFY.SENT records).
 *
 * Results stored on the task are counts only (no personal data).
 */
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import type { AuditArchiveItem } from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../generated/prisma/client.js';
import { APP_ENV, type AppEnv } from '../../common/config/env.js';
import { RequestContext } from '../../common/context/request-context.js';
import { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ConfigService } from '../config/config.service.js';
import { NotificationRouter } from '../notifications/notification-router.service.js';
import { NotificationSender } from '../notifications/notification-sender.service.js';
import { type ClaimedTask, SchedulerService } from '../scheduler/scheduler.service.js';
import { visitAuditLabel } from '../visits/visit-label.js';
import {
  ANONYMISE_BATCH,
  ANONYMISE_MAX_PER_RUN,
  ARCHIVE_MAX_ROWS,
  ArchiveSegmentVerifier,
  PURGE_BATCH,
  TASK_KEEP_DAYS,
  archiveKey,
  archiveRelativePath,
  cutoff,
  isOverstaying,
  minutesOver,
  photoRetentionDays,
  signManifest,
} from './retention.js';

/** Visits that are still in progress are never anonymised, whatever their age. */
const OPEN_VISIT_STATUSES = ['INVITED', 'PENDING_APPROVAL', 'CHECKED_IN'];
/** Overstaying visits flagged per site and scan (the next scan continues). */
const OVERSTAY_BATCH = 200;
/** Audit rows read per page while writing an archive. */
const ARCHIVE_PAGE = 1_000;
/**
 * Photo files deleted per purge run (the next night continues). Counts deleted files, not files
 * looked at: photos kept for a long time are looked at again every night, and counting them let
 * 5,000 of them use up the whole run, so due photos after them were never deleted.
 */
const PURGE_MAX_PER_RUN = 5_000;

/** Maps an archive row to the contract (bigints as strings: JSON has no bigint). */
function toArchiveItem(row: {
  id: string;
  fromSeq: bigint;
  toSeq: bigint;
  fromAt: Date;
  toAt: Date;
  rowCount: number;
  lastHash: string;
  filePath: string;
  fileSha256: string;
  fileBytes: bigint;
  createdAt: Date;
}): AuditArchiveItem {
  return {
    id: row.id,
    fromSeq: row.fromSeq.toString(),
    toSeq: row.toSeq.toString(),
    fromAt: row.fromAt.toISOString(),
    toAt: row.toAt.toISOString(),
    rowCount: row.rowCount,
    lastHash: row.lastHash,
    filePath: row.filePath,
    fileSha256: row.fileSha256,
    fileBytes: row.fileBytes.toString(),
    createdAt: row.createdAt.toISOString(),
  };
}

/** One audit row as a JSON line (bigint → string, Date → ISO). */
function jsonLine(row: object): string {
  return `${JSON.stringify(row, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))}\n`;
}

/** Maintenance job handlers and the archive list. */
@Injectable()
export class MaintenanceService implements OnModuleInit {
  private readonly logger = new Logger(MaintenanceService.name);
  private readonly uploadRoot: string;
  private readonly archiveRoot: string;

  /**
   * @param db        - Tenant-scoped client (handlers run in a tenant context).
   * @param audit     - Audit writer and chain verifier.
   * @param config    - Retention and grace settings.
   * @param scheduler - Handler registration.
   * @param router    - OVERSTAY notification event.
   * @param sender    - Delivers the overstay notifications at once.
   * @param env       - UPLOAD_DIR, AUDIT_ARCHIVE_DIR, archive key.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly scheduler: SchedulerService,
    private readonly router: NotificationRouter,
    private readonly sender: NotificationSender,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {
    this.uploadRoot = path.resolve(env.UPLOAD_DIR);
    this.archiveRoot = path.resolve(env.AUDIT_ARCHIVE_DIR);
  }

  /** Registers the job handlers with the scheduler. */
  onModuleInit(): void {
    this.scheduler.register('OVERSTAY_SCAN', (_t, now) => this.overstayScan(now));
    this.scheduler.register('AUDIT_VERIFY', (t) => this.auditVerify(t));
    this.scheduler.register('RETENTION_PURGE', (_t, now) => this.purgePhotos(now));
    this.scheduler.register('VISIT_ANONYMISE', (_t, now) => this.anonymise(now));
    this.scheduler.register('AUDIT_ARCHIVE', (t, now) => this.archiveAudit(t, now));
    this.scheduler.register('HOUSEKEEPING', (_t, now) => this.housekeeping(now));
  }

  /** @returns The tenant's audit archives, newest first (`GET /admin/audit-archives`). */
  async listArchives(): Promise<AuditArchiveItem[]> {
    const rows = await this.db.client.auditArchive.findMany({ orderBy: { toSeq: 'desc' }, take: 500 });
    return rows.map(toArchiveItem);
  }

  /* ------------------------------------------------------------------------- overstay -- */

  /**
   * Flags overstaying visits once per visit and expected check-out time.
   *
   * @param now - Job time.
   * @returns `{ flagged }`.
   * @sideeffect VISIT.OVERSTAY_FLAGGED + OVERSTAY notification event per visit (one tx each).
   */
  async overstayScan(now: Date): Promise<Record<string, unknown>> {
    const sites = await this.db.client.site.findMany({ where: { isActive: true }, select: { id: true } });
    let flagged = 0;
    for (const site of sites) {
      const grace = await this.config.resolve('visit.overstayGraceMinutes', { siteId: site.id });
      const visits = await this.unflaggedOverstays(site.id, new Date(now.getTime() - grace * 60_000));
      for (const v of visits) {
        if (!isOverstaying(v.expectedOutAt, grace, now)) continue;
        const expected = v.expectedOutAt.toISOString();
        const minutes = minutesOver(v.expectedOutAt, now);
        await this.db.client.$transaction(async (tx) => {
          await this.audit.record(tx, {
            action: 'VISIT.OVERSTAY_FLAGGED',
            entity: 'Visit',
            entityId: v.id,
            entityLabel: visitAuditLabel(v.badgeNo),
            meta: { expectedOutAt: expected, minutesOver: minutes, graceMinutes: grace },
          });
          await this.router.dispatch(
            tx,
            'OVERSTAY',
            {
              visitId: v.id,
              siteId: site.id,
              hostEmployeeId: v.hostEmployeeId,
              // One alert per expected time: without its own key the alert after an extended stay
              // looked like a duplicate of the first one and was dropped.
              stepKey: `overstay-${v.expectedOutAt.getTime()}`,
              vars: { minutes },
            },
            now,
          );
        });
        flagged += 1;
      }
    }
    if (flagged > 0) this.sender.kick();
    return { flagged };
  }

  /**
   * Overstaying visits not flagged yet for their current expected time, longest overdue first.
   * "Already flagged" lives in the audit trail itself: no extra column, and an extended stay (new
   * expected_out_at) is flagged again when it runs out. The query leaves flagged visits out, so
   * {@link OVERSTAY_BATCH} long-flagged visitors cannot hide the new ones behind them.
   *
   * @param siteId - Site.
   * @param before - Expected check-out before this moment counts as overstay.
   * @returns At most {@link OVERSTAY_BATCH} visits.
   */
  private unflaggedOverstays(
    siteId: string,
    before: Date,
  ): Promise<Array<{ id: string; hostEmployeeId: string; badgeNo: string | null; expectedOutAt: Date }>> {
    const tenantId = RequestContext.requireTenantId();
    // Raw SQL is not tenant-scoped by the extension: tenant_id is in both WHERE clauses. The
    // to_char format is Date.toISOString(), as written to the audit meta below.
    return this.db.client.$queryRaw(Prisma.sql`
      SELECT v.id, v.host_employee_id AS "hostEmployeeId", v.badge_no AS "badgeNo",
             v.expected_out_at AS "expectedOutAt"
        FROM visits v
       WHERE v.tenant_id = ${tenantId}::uuid AND v.site_id = ${siteId}::uuid
         AND v.status = 'CHECKED_IN' AND v.expected_out_at < ${before}
         AND NOT EXISTS (
               SELECT 1 FROM audit_logs a
                WHERE a.tenant_id = ${tenantId}::uuid AND a.entity = 'Visit' AND a.entity_id = v.id::text
                  AND a.action = 'VISIT.OVERSTAY_FLAGGED'
                  AND a.meta ->> 'expectedOutAt'
                      = to_char(v.expected_out_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
       ORDER BY v.expected_out_at
       LIMIT ${OVERSTAY_BATCH}`);
  }

  /* ----------------------------------------------------------------------- audit verify -- */

  private async auditVerify(task: ClaimedTask): Promise<Record<string, unknown>> {
    const result = await this.audit.verifyChain(task.tenantId);
    return { status: result.status, uptoSeq: String(result.uptoSeq) };
  }

  /* ---------------------------------------------------------------------- photo purge -- */

  /**
   * Deletes visitor photos past retention.
   *
   * @param now - Job time.
   * @returns `{ purged, examined }`.
   * @sideeffect SYSTEM.RETENTION_PURGED per batch; files deleted from UPLOAD_DIR after commit.
   */
  async purgePhotos(now: Date): Promise<Record<string, unknown>> {
    const fallback = await this.config.resolve('retention.imageDays', {});
    const byType = await this.perType('retention.imageDays');
    const shortest = Math.min(fallback, ...byType.values());
    let purged = 0;
    let examined = 0;
    let after: string | undefined;
    while (purged < PURGE_MAX_PER_RUN) {
      // Cursor by id (uuidv7, time-ordered): files kept for a longer type are skipped, not
      // re-read on every page.
      const files = await this.db.client.storedFile.findMany({
        where: {
          kind: 'VISITOR_PHOTO',
          purgedAt: null,
          createdAt: { lt: cutoff(now, shortest) },
          ...(after ? { id: { gt: after } } : {}),
        },
        select: { id: true, path: true, createdAt: true },
        orderBy: { id: 'asc' },
        take: PURGE_BATCH,
      });
      if (files.length === 0) break;
      examined += files.length;
      after = files.at(-1)?.id;
      const ids = files.map((f) => f.id);
      const [visitRefs, visitorRefs] = await Promise.all([
        this.db.client.visit.findMany({
          where: { photoFileId: { in: ids } },
          select: { photoFileId: true, visitorTypeId: true },
        }),
        this.db.client.visitor.findMany({
          where: { photoFileId: { in: ids } },
          select: { photoFileId: true, lastVisitorTypeId: true },
        }),
      ]);
      const typesOf = new Map<string, string[]>();
      const addType = (fileId: string | null, typeId: string | null) => {
        if (!fileId || !typeId) return;
        typesOf.set(fileId, [...(typesOf.get(fileId) ?? []), typeId]);
      };
      for (const r of visitRefs) addType(r.photoFileId, r.visitorTypeId);
      for (const r of visitorRefs) addType(r.photoFileId, r.lastVisitorTypeId);
      const due = files.filter(
        (f) => f.createdAt < cutoff(now, photoRetentionDays(typesOf.get(f.id) ?? [], byType, fallback)),
      );
      if (due.length === 0) continue;
      await this.purgeFiles(due, now, 'RETENTION_PURGE');
      purged += due.length;
    }
    return { purged, examined };
  }

  /**
   * Clears references, marks files purged and audits in one transaction; deletes the bytes
   * after the commit (a failed unlink leaves an orphan file, never a dangling DB reference).
   */
  private async purgeFiles(files: Array<{ id: string; path: string }>, now: Date, reason: string): Promise<void> {
    const ids = files.map((f) => f.id);
    await this.db.client.$transaction(async (tx) => {
      await tx.visit.updateMany({ where: { photoFileId: { in: ids } }, data: { photoFileId: null } });
      await tx.visitor.updateMany({ where: { photoFileId: { in: ids } }, data: { photoFileId: null } });
      await tx.storedFile.updateMany({ where: { id: { in: ids }, purgedAt: null }, data: { purgedAt: now } });
      await this.audit.record(tx, {
        action: 'SYSTEM.RETENTION_PURGED',
        entity: 'File',
        entityId: null,
        entityLabel: 'Visitor photos',
        meta: { kind: 'VISITOR_PHOTO', files: ids.length, job: reason },
      });
    });
    for (const f of files) {
      const absolute = path.resolve(this.uploadRoot, f.path);
      // Server-built paths, but never delete outside the upload root.
      if (!absolute.startsWith(this.uploadRoot + path.sep)) continue;
      await unlink(absolute).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') this.logger.warn(`Could not delete purged file ${f.id}: ${err.code ?? 'error'}`);
      });
    }
  }

  /* ------------------------------------------------------------------- anonymisation -- */

  /**
   * Anonymises finished visits and then visitors with no remaining personal visits.
   *
   * @param now - Job time.
   * @returns `{ visits, visitors, photos }`.
   * @sideeffect SYSTEM.VISITS_ANONYMISED per batch; photo bytes deleted after commit.
   */
  async anonymise(now: Date): Promise<Record<string, unknown>> {
    const fallback = await this.config.resolve('retention.visitAnonymiseDays', {});
    const byType = await this.perType('retention.visitAnonymiseDays');
    const types = await this.db.client.visitorType.findMany({ select: { id: true, code: true } });
    let visits = 0;
    let photos = 0;
    for (const type of types) {
      const days = byType.get(type.id) ?? fallback;
      while (visits < ANONYMISE_MAX_PER_RUN) {
        const batch = await this.db.client.visit.findMany({
          where: {
            visitorTypeId: type.id,
            anonymisedAt: null,
            status: { notIn: OPEN_VISIT_STATUSES },
            createdAt: { lt: cutoff(now, days) },
          },
          select: { id: true, photoFileId: true },
          orderBy: { createdAt: 'asc' },
          take: ANONYMISE_BATCH,
        });
        if (batch.length === 0) break;
        const ids = batch.map((v) => v.id);
        const photoIds = [...new Set(batch.map((v) => v.photoFileId).filter((x): x is string => !!x))];
        await this.db.client.$transaction(async (tx) => {
          await tx.visit.updateMany({
            where: { id: { in: ids }, anonymisedAt: null },
            data: {
              customData: {},
              idNumberMasked: null,
              idNumberHash: null,
              photoFileId: null,
              // What a host typed for an invited person (ADR-038; CHECK visits_invitee_anonymised_check).
              inviteeName: null,
              inviteeMobile: null,
              inviteeCompany: null,
              inviteeEmail: null,
              anonymisedAt: now,
            },
          });
          // An invite's free texts (note for the guard, cancel reason) go once none of its people
          // has personal data left.
          await tx.invite.updateMany({
            where: {
              // The batch is already anonymised above, so "none left" sees it as done.
              visits: { some: { id: { in: ids } }, none: { anonymisedAt: null } },
            },
            data: { note: null, cancelReason: null },
          });
          // Remarks are free text an approver typed about the visitor.
          await tx.approval.updateMany({ where: { visitId: { in: ids } }, data: { remarks: null } });
          await this.audit.record(tx, {
            action: 'SYSTEM.VISITS_ANONYMISED',
            entity: 'VisitorType',
            entityId: type.id,
            entityLabel: `Visitor type ${type.code}`,
            meta: { visits: ids.length, days },
          });
        });
        visits += ids.length;
        // A visit photo is purged only when nothing personal still points at it.
        const stillUsed = await this.stillReferenced(photoIds);
        const orphaned = await this.db.client.storedFile.findMany({
          where: { id: { in: photoIds.filter((id) => !stillUsed.has(id)) }, purgedAt: null },
          select: { id: true, path: true },
        });
        if (orphaned.length > 0) {
          await this.purgeFiles(orphaned, now, 'VISIT_ANONYMISE');
          photos += orphaned.length;
        }
      }
    }
    const visitors = await this.anonymiseVisitors(now, Math.max(fallback, ...byType.values()));
    return { visits, visitors, photos };
  }

  /** File ids still referenced by a non-anonymised visit or a live visitor. */
  private async stillReferenced(ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const [v, p] = await Promise.all([
      this.db.client.visit.findMany({
        where: { photoFileId: { in: ids }, anonymisedAt: null },
        select: { photoFileId: true },
      }),
      this.db.client.visitor.findMany({
        where: { photoFileId: { in: ids }, anonymisedAt: null },
        select: { photoFileId: true },
      }),
    ]);
    return new Set([...v, ...p].map((r) => r.photoFileId).filter((x): x is string => !!x));
  }

  /**
   * Visitors whose last visit is older than the LONGEST anonymisation period and who have no
   * visit left with personal data. The longest period: a visitor is not tied to one type.
   */
  private async anonymiseVisitors(now: Date, days: number): Promise<number> {
    const tenantId = RequestContext.requireTenantId();
    const limit = cutoff(now, days);
    let total = 0;
    while (total < ANONYMISE_MAX_PER_RUN) {
      const batch = await this.db.client.visitor.findMany({
        where: {
          anonymisedAt: null,
          OR: [{ lastVisitAt: { lt: limit } }, { lastVisitAt: null, createdAt: { lt: limit } }],
          visits: { none: { anonymisedAt: null } },
        },
        select: { id: true, photoFileId: true },
        orderBy: { createdAt: 'asc' },
        take: ANONYMISE_BATCH,
      });
      if (batch.length === 0) break;
      const ids = batch.map((v) => v.id);
      const photoIds = [...new Set(batch.map((v) => v.photoFileId).filter((x): x is string => !!x))];
      await this.db.client.$transaction(async (tx) => {
        // Raw SQL: identifier_value must become 'ANON:' || id per row (CHECK), which updateMany
        // cannot express. Tenant condition written explicitly (raw SQL is not auto-scoped).
        await tx.$executeRaw`
          UPDATE visitors
             SET mobile = '', full_name = '', identifier_display = '',
                 identifier_value = 'ANON:' || id::text, photo_file_id = NULL,
                 profile = '{}'::jsonb, anonymised_at = ${now}, updated_at = ${now}
           WHERE tenant_id = ${tenantId}::uuid AND id = ANY(${ids}::uuid[]) AND anonymised_at IS NULL`;
        await this.audit.record(tx, {
          action: 'SYSTEM.VISITS_ANONYMISED',
          entity: 'Visitor',
          entityId: null,
          entityLabel: 'Visitors',
          meta: { visitors: ids.length, days },
        });
      });
      total += ids.length;
      const stillUsed = await this.stillReferenced(photoIds);
      const orphaned = await this.db.client.storedFile.findMany({
        where: { id: { in: photoIds.filter((id) => !stillUsed.has(id)) }, purgedAt: null },
        select: { id: true, path: true },
      });
      if (orphaned.length > 0) await this.purgeFiles(orphaned, now, 'VISIT_ANONYMISE');
    }
    return total;
  }

  /* --------------------------------------------------------------------- audit archive -- */

  /**
   * Exports the next contiguous range of audit rows past `audit.retentionDays` to a signed file.
   *
   * @param task - The task (a manual run records who asked, as created_by).
   * @param now  - Job time.
   * @returns `{ archived, fromSeq?, toSeq? }`.
   * @throws Error when the range fails hash verification (task FAILED + SYSTEM.JOB_FAILED).
   * @sideeffect Writes `AUDIT_ARCHIVE_DIR/<tenant>/audit-<from>-<to>.jsonl.gz`; inserts
   *             audit_archives + SYSTEM.AUDIT_ARCHIVED in one transaction.
   */
  async archiveAudit(task: ClaimedTask, now: Date): Promise<Record<string, unknown>> {
    const tenantId = task.tenantId;
    const days = await this.config.resolve('audit.retentionDays', {});
    const previous = await this.db.client.auditArchive.findFirst({ orderBy: { toSeq: 'desc' } });
    const fromSeq = previous ? previous.toSeq + 1n : 1n;
    const last = await this.db.client.auditLog.findFirst({
      where: { seq: { gte: fromSeq }, at: { lt: cutoff(now, days) } },
      orderBy: { seq: 'desc' },
      select: { seq: true },
    });
    if (!last) return { archived: 0 };
    const cap = fromSeq + BigInt(ARCHIVE_MAX_ROWS) - 1n;
    const toSeq = last.seq < cap ? last.seq : cap;

    const relative = archiveRelativePath(tenantId, fromSeq, toSeq);
    const absolute = path.resolve(this.archiveRoot, relative);
    if (!absolute.startsWith(this.archiveRoot + path.sep)) throw new Error('Archive path escapes the archive root');
    await mkdir(path.dirname(absolute), { recursive: true });
    const temp = `${absolute}.part`;

    const verifier = new ArchiveSegmentVerifier(fromSeq, previous?.lastHash ?? null);
    // An object, not two `let`s: TS does not see assignments made inside the generator.
    const span: { from: Date | null; to: Date | null } = { from: null, to: null };
    const db = this.db.client;
    async function* lines(): AsyncGenerator<string> {
      let cursor = fromSeq - 1n;
      while (cursor < toSeq) {
        const rows = await db.auditLog.findMany({
          where: { seq: { gt: cursor, lte: toSeq } },
          orderBy: { seq: 'asc' },
          take: ARCHIVE_PAGE,
        });
        if (rows.length === 0) break;
        for (const row of rows) {
          if (!verifier.push(row)) {
            throw new Error(`Audit chain broken at seq ${verifier.brokenAt}; archive refused`);
          }
          span.from ??= row.at;
          span.to = row.at;
          yield jsonLine(row);
        }
        cursor = rows.at(-1)?.seq ?? toSeq;
      }
    }
    try {
      await pipeline(Readable.from(lines()), createGzip(), createWriteStream(temp));
      // Rows missing at the end of the range (a gap) leave the verifier short of toSeq.
      if (verifier.lastHash === null || span.from === null || span.to === null || verifier.expectedNext !== toSeq + 1n) {
        throw new Error('Archive range incomplete');
      }
      const sha = createHash('sha256');
      await pipeline(createReadStream(temp), sha);
      const fileSha256 = sha.digest('hex');
      const { size } = await stat(temp);
      await rename(temp, absolute);
      const rowCount = Number(toSeq - fromSeq + 1n);
      const lastHash = verifier.lastHash;
      const signature = signManifest(
        { tenantId, fromSeq, toSeq, rowCount, lastHash, fileSha256 },
        archiveKey(this.env.AUDIT_ARCHIVE_KEY, this.env.CONFIG_ENCRYPTION_KEY),
      );
      const requestedBy = typeof task.payload.requestedBy === 'string' ? task.payload.requestedBy : null;
      const archiveFrom = span.from;
      const archiveTo = span.to;
      try {
        await this.db.client.$transaction(async (tx) => {
          const id = uuidv7();
          await tx.auditArchive.create({
            data: {
              id,
              tenantId,
              fromSeq,
              toSeq,
              fromAt: archiveFrom,
              // CHECK to_at >= from_at: `at` is not strictly monotonic with seq across requests.
              toAt: archiveTo < archiveFrom ? archiveFrom : archiveTo,
              rowCount,
              lastHash,
              filePath: relative,
              fileSha256,
              fileBytes: BigInt(size),
              signature,
              createdBy: requestedBy,
            },
          });
          await this.audit.record(tx, {
            action: 'SYSTEM.AUDIT_ARCHIVED',
            entity: 'AuditArchive',
            entityId: id,
            entityLabel: `Audit archive #${fromSeq}–#${toSeq}`,
            meta: { fromSeq: fromSeq.toString(), toSeq: toSeq.toString(), rowCount, fileSha256 },
          });
        });
      } catch (err) {
        // No manifest row → the file is not evidence; remove it so the next run rewrites it.
        await unlink(absolute).catch(() => undefined);
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          return { archived: 0, skipped: 'ALREADY_ARCHIVED' };
        }
        throw err;
      }
      return { archived: rowCount, fromSeq: fromSeq.toString(), toSeq: toSeq.toString() };
    } finally {
      await unlink(temp).catch(() => undefined);
    }
  }

  /* --------------------------------------------------------------------- housekeeping -- */

  /**
   * Deletes finished tasks and old in-app notifications.
   *
   * @param now - Job time.
   * @returns `{ tasks, notifications }`.
   * @sideeffect SYSTEM.RETENTION_PURGED when notifications were deleted.
   */
  async housekeeping(now: Date): Promise<Record<string, unknown>> {
    const keepDays = await this.config.resolve('notify.retentionDays', {});
    return this.db.client.$transaction(async (tx) => {
      const tasks = await tx.scheduledTask.deleteMany({
        where: { status: { in: ['DONE', 'FAILED', 'CANCELLED'] }, updatedAt: { lt: cutoff(now, TASK_KEEP_DAYS) } },
      });
      const notifications = await tx.notification.deleteMany({
        where: { status: { notIn: ['PENDING', 'SENDING'] }, createdAt: { lt: cutoff(now, keepDays) } },
      });
      if (notifications.count > 0) {
        await this.audit.record(tx, {
          action: 'SYSTEM.RETENTION_PURGED',
          entity: 'Notification',
          entityId: null,
          entityLabel: 'In-app notifications',
          meta: { kind: 'NOTIFICATION', notifications: notifications.count, tasks: tasks.count, days: keepDays },
        });
      }
      return { tasks: tasks.count, notifications: notifications.count };
    });
  }

  /** A per-visitor-type setting resolved for every type of the tenant. */
  private async perType(
    key: 'retention.imageDays' | 'retention.visitAnonymiseDays',
  ): Promise<Map<string, number>> {
    const types = await this.db.client.visitorType.findMany({ select: { id: true } });
    const map = new Map<string, number>();
    for (const t of types) map.set(t.id, await this.config.resolve(key, { visitorTypeId: t.id }));
    return map;
  }
}
