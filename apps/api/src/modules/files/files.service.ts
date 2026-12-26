/**
 * @file files.service.ts
 * @module files
 *
 * Visitor photo storage (DEMO_PLAN §3, contracts/visits.ts `POST /files`, `GET /files/:id`).
 * Bytes live on disk under `UPLOAD_DIR/<tenantId>/<yyyy>/<mm>/<uuid>.jpg`; only metadata is in
 * the `files` table. The stored path is built by the server, never from user input.
 *
 * Upload is audited `VISIT.PHOTO_UPLOADED` in the same transaction as the metadata row; every
 * view is a sensitive read (`DATA_ACCESS.PHOTO_VIEWED`, batched recordAccess).
 * Who may view: a host sees the photos of the visits they host, so the approval ring can show the
 * face. Users with `visit.view` see the photos of people with a visit at one of their sites (every
 * site with `visit.view_all_sites`), plus: photos they took themselves, photos of requests they
 * are asked to decide by name, and a photo the visitor lookup just showed them (photo-grants).
 *
 * Memory safety (SECURITY_PLAN A2): at most {@link PHOTO_JOBS_MAX_ACTIVE} photos are decoded at
 * once in the process; a few more wait briefly, and beyond that the upload is answered
 * 503 SERVICE_BUSY. A refused non-image is audited `SECURITY.UPLOAD_BLOCKED` (reason only, no
 * content), at most once per user per 10 minutes.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { Outcome } from '@entrygate/shared';
import type { ReadStream } from 'node:fs';
import { v7 as uuidv7 } from 'uuid';
import { ConcurrencyGate, GateBusyError } from '../../common/concurrency/concurrency-gate.js';
import { APP_ENV, type AppEnv } from '../../common/config/env.js';
import { RequestContext } from '../../common/context/request-context.js';
import type { Principal } from '../../common/context/request-context.js';
import { requirePrincipal, visibleSiteIds } from '../../common/context/site-scope.js';
import { AppException } from '../../common/errors/app.exception.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';
import { BoundedDedupe } from '../../common/rate-limit/bounded-dedupe.js';
import { ACCESS_DEDUPE_MS, AuditService } from '../audit/audit.service.js';
import { NotAnImageError, normalisePhoto } from './image.js';
import { PhotoGrants } from './photo-grants.service.js';

/** File kinds accepted by `POST /files` in the demo track. */
export const FILE_KINDS = ['VISITOR_PHOTO'] as const;
/** Upload size limit (bytes), enforced by multer before the bytes are buffered further. */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
/** Photos decoded at the same time in the process (each can use up to ~100 MB while decoding). */
export const PHOTO_JOBS_MAX_ACTIVE = 2;
/** Uploads that may wait for a decode slot; the bytes are already in memory (≤ 5 MB each). */
export const PHOTO_JOBS_MAX_QUEUED = 6;
/** Longest wait for a decode slot before 503 SERVICE_BUSY. */
const PHOTO_JOBS_WAIT_MS = 15_000;
/** One SECURITY.UPLOAD_BLOCKED row per user per this window. */
const UPLOAD_BLOCKED_DEDUPE_MS = 10 * 60_000;

/**
 * Process-wide photo decode limit. Module level (not per service instance) because the limit
 * protects the process's memory, whoever calls it.
 */
export const PHOTO_JOBS = new ConcurrencyGate(
  PHOTO_JOBS_MAX_ACTIVE,
  PHOTO_JOBS_MAX_QUEUED,
  PHOTO_JOBS_WAIT_MS,
);

function fileNotFound(): AppException {
  return new AppException(HttpStatus.NOT_FOUND, 'FILE_NOT_FOUND', 'This photo is not available.');
}

/** Stores and serves uploaded photos. */
@Injectable()
export class FilesService {
  private readonly root: string;
  private readonly log = new Logger(FilesService.name);
  /** Suppresses repeated SECURITY.UPLOAD_BLOCKED rows per user (bounded map). */
  private readonly blockedDedupe = new BoundedDedupe();

  /**
   * @param db    - Tenant-scoped Prisma client.
   * @param audit - Audit writer.
   * @param env   - UPLOAD_DIR.
   * @param grants - Photos the visitor lookup just showed to a user.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    @Inject(APP_ENV) env: AppEnv,
    private readonly grants: PhotoGrants,
  ) {
    this.root = path.resolve(env.UPLOAD_DIR);
  }

  /**
   * Normalises and stores a photo.
   *
   * @param bytes - Raw upload (≤ 5 MB, checked by multer).
   * @param kind  - File kind.
   * @returns The new file id.
   * @throws AppException 400 INVALID_IMAGE when the bytes are not an image (or too large in
   *         pixels); 400 UNSUPPORTED_IMAGE_FORMAT for an image that is not JPEG, PNG or WebP
   *         (SECURITY_PLAN A8); 503 SERVICE_BUSY when too many photos are being processed.
   * @sideeffect Writes the JPEG to disk and audit `VISIT.PHOTO_UPLOADED`; a refused image is
   *             audited `SECURITY.UPLOAD_BLOCKED` (deduplicated).
   */
  async upload(bytes: Buffer, kind: (typeof FILE_KINDS)[number]): Promise<{ id: string }> {
    const tenantId = RequestContext.requireTenantId();
    const userId = RequestContext.get().principal?.userId ?? null;
    let jpeg: Buffer;
    try {
      jpeg = await PHOTO_JOBS.run(() => normalisePhoto(bytes));
    } catch (err) {
      if (err instanceof GateBusyError) {
        throw new AppException(
          HttpStatus.SERVICE_UNAVAILABLE,
          'SERVICE_BUSY',
          'The server is busy with other photos. Please try again in a few seconds.',
          { retryAfterSeconds: err.retryAfterSeconds },
        );
      }
      if (err instanceof NotAnImageError) {
        await this.auditBlocked(userId ?? 'anonymous', err, bytes.length, kind);
        // A8: another image format (HEIC from an iPhone gallery, GIF, TIFF…) gets its own code
        // so the app can say what to do instead of "not a photo".
        if (err.reason === 'UNSUPPORTED_FORMAT') {
          throw new AppException(
            HttpStatus.BAD_REQUEST,
            'UNSUPPORTED_IMAGE_FORMAT',
            'Only JPEG, PNG or WebP photos can be used. Take the photo with the app camera instead.',
          );
        }
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          'INVALID_IMAGE',
          'Please upload a photo (JPEG, PNG or WebP).',
        );
      }
      throw err;
    }
    const id = uuidv7();
    const now = new Date();
    const relative = path.posix.join(
      tenantId,
      String(now.getUTCFullYear()),
      String(now.getUTCMonth() + 1).padStart(2, '0'),
      `${id}.jpg`,
    );
    const absolute = path.join(this.root, relative);
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, jpeg);
    try {
      await this.db.client.$transaction(async (tx) => {
        await tx.storedFile.create({
          data: {
            id,
            tenantId,
            kind,
            path: relative,
            mime: 'image/jpeg',
            sizeBytes: jpeg.length,
            sha256: createHash('sha256').update(jpeg).digest('hex'),
            createdBy: userId,
          },
        });
        await this.audit.record(tx, {
          action: 'VISIT.PHOTO_UPLOADED',
          entity: 'File',
          entityId: id,
          entityLabel: `File ${kind}`,
          meta: { kind, sizeBytes: jpeg.length },
        });
      });
    } catch (err) {
      // Don't leave an orphan image behind when the metadata row could not be written.
      await unlink(absolute).catch(() => undefined);
      throw err;
    }
    return { id };
  }

  /** Records SECURITY.UPLOAD_BLOCKED once per user per window; never fails the request. */
  private async auditBlocked(
    userKey: string,
    err: NotAnImageError,
    sizeBytes: number,
    kind: (typeof FILE_KINDS)[number],
  ): Promise<void> {
    if (!this.blockedDedupe.shouldRecord(userKey, UPLOAD_BLOCKED_DEDUPE_MS, Date.now())) return;
    try {
      await this.audit.recordOutcome({
        action: 'SECURITY.UPLOAD_BLOCKED',
        outcome: Outcome.DENIED,
        entity: 'File',
        entityLabel: `File ${kind}`,
        meta: { kind, reason: err.reason, sizeBytes },
      });
    } catch (auditErr) {
      // The 400 must still be sent even if auditing fails.
      this.log.error(`Could not audit a blocked upload: ${(auditErr as Error).message}`);
    }
  }

  /**
   * Opens a stored photo for streaming after the tenant and access checks.
   *
   * @param id - File id.
   * @returns The stream, MIME type and size.
   * @throws AppException 404 FILE_NOT_FOUND (also when the user may not see it, so ids of other
   *         visits can't be probed).
   * @sideeffect Queues `DATA_ACCESS.PHOTO_VIEWED`.
   */
  async open(id: string): Promise<{ stream: ReadStream; mime: string; size: number }> {
    const file = await this.db.client.storedFile.findFirst({ where: { id, purgedAt: null } });
    if (!file) throw fileNotFound();
    if (!(await this.mayView(requirePrincipal(), file))) throw fileNotFound();
    // Paths are server-built, but refuse anything escaping the upload root all the same.
    const absolute = path.resolve(this.root, file.path);
    if (!absolute.startsWith(this.root + path.sep)) throw fileNotFound();
    // Once per person and photo per 10 minutes: lists (Inside now, Today's log, approvals)
    // reload the same thumbnails on every refresh, which wrote hundreds of identical rows.
    this.audit.recordAccess(
      {
        action: 'DATA_ACCESS.PHOTO_VIEWED',
        entity: 'File',
        entityId: id,
        entityLabel: `File ${file.kind}`,
      },
      { dedupeMs: ACCESS_DEDUPE_MS },
    );
    return { stream: createReadStream(absolute), mime: file.mime, size: file.sizeBytes };
  }

  /**
   * The access rule of the file header. The cheap checks come first: a list opens many thumbnails.
   *
   * @param principal - The caller.
   * @param file      - The photo.
   * @returns Whether the caller may see it.
   */
  private async mayView(
    principal: Principal,
    file: { id: string; createdBy: string | null },
  ): Promise<boolean> {
    const viewer = principal.permissions.has('visit.view');
    const sites = visibleSiteIds();
    if (viewer) {
      if (sites === null || file.createdBy === principal.userId) return true;
      if (this.grants.isAllowed(principal.userId, file.id)) return true;
    }
    // The photo of a visit, or of the visitor of one (e.g. a visitor who is expected today).
    const onVisit = { OR: [{ photoFileId: file.id }, { visitor: { photoFileId: file.id } }] };
    if (viewer && sites !== null) {
      const here = await this.db.client.visit.findFirst({
        where: { ...onVisit, siteId: { in: sites } },
        select: { id: true },
      });
      if (here) return true;
    }
    // Host path: the file must be the photo of a visit (or visitor) they host.
    const me = await this.db.client.user.findFirst({
      where: { id: principal.userId },
      select: { employeeId: true },
    });
    const own: Prisma.VisitWhereInput[] = me?.employeeId ? [{ hostEmployeeId: me.employeeId }] : [];
    if (viewer) {
      // Named approvers decide at any site, so the request they see keeps its photo.
      own.push({ approvals: { some: { approverUserId: principal.userId } } });
      if (me?.employeeId) own.push({ approvals: { some: { approverEmployeeId: me.employeeId } } });
    }
    if (own.length === 0) return false;
    const visit = await this.db.client.visit.findFirst({
      where: { AND: [onVisit, { OR: own }] },
      select: { id: true },
    });
    return visit !== null;
  }
}
