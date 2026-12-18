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
 * Who may view: users with `visit.view` (tenant-wide in the demo track); a host with only
 * `approval.decide` sees photos of visits they host, so the approval ring can show the face.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { ReadStream } from 'node:fs';
import { v7 as uuidv7 } from 'uuid';
import { APP_ENV, type AppEnv } from '../../common/config/env.js';
import { RequestContext } from '../../common/context/request-context.js';
import { requirePrincipal } from '../../common/context/site-scope.js';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';
import { ACCESS_DEDUPE_MS, AuditService } from '../audit/audit.service.js';
import { NotAnImageError, normalisePhoto } from './image.js';

/** File kinds accepted by `POST /files` in the demo track. */
export const FILE_KINDS = ['VISITOR_PHOTO'] as const;
/** Upload size limit (bytes), enforced by multer before the bytes are buffered further. */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

function fileNotFound(): AppException {
  return new AppException(HttpStatus.NOT_FOUND, 'FILE_NOT_FOUND', 'This photo is not available.');
}

/** Stores and serves uploaded photos. */
@Injectable()
export class FilesService {
  private readonly root: string;

  /**
   * @param db    - Tenant-scoped Prisma client.
   * @param audit - Audit writer.
   * @param env   - UPLOAD_DIR.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    @Inject(APP_ENV) env: AppEnv,
  ) {
    this.root = path.resolve(env.UPLOAD_DIR);
  }

  /**
   * Normalises and stores a photo.
   *
   * @param bytes - Raw upload (≤ 5 MB, checked by multer).
   * @param kind  - File kind.
   * @returns The new file id.
   * @throws AppException 400 INVALID_IMAGE when the bytes are not an image.
   * @sideeffect Writes the JPEG to disk and audit `VISIT.PHOTO_UPLOADED`.
   */
  async upload(bytes: Buffer, kind: (typeof FILE_KINDS)[number]): Promise<{ id: string }> {
    const tenantId = RequestContext.requireTenantId();
    const userId = RequestContext.get().principal?.userId ?? null;
    let jpeg: Buffer;
    try {
      jpeg = await normalisePhoto(bytes);
    } catch (err) {
      if (err instanceof NotAnImageError) {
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
    const principal = requirePrincipal();
    if (!principal.permissions.has('visit.view')) {
      // Host path: the file must be the photo of a visit (or visitor) they host.
      const me = await this.db.client.user.findFirst({
        where: { id: principal.userId },
        select: { employeeId: true },
      });
      const hosted = me?.employeeId
        ? await this.db.client.visit.count({
            where: {
              hostEmployeeId: me.employeeId,
              OR: [{ photoFileId: id }, { visitor: { photoFileId: id } }],
            },
          })
        : 0;
      if (hosted === 0) throw fileNotFound();
    }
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
}
