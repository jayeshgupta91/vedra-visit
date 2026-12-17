/**
 * @file files.controller.ts
 * @module files
 *
 *   POST /files?kind=VISITOR_PHOTO   multipart field `file` → `{ id }`   visit.checkin
 *   GET  /files/:id                  JPEG stream (audited view)          visit.view | approval.decide
 *
 * Multer (bundled with @nestjs/platform-express) keeps the upload in memory with a 5 MB limit;
 * a larger body is refused with 413 before it is fully read.
 */
import {
  Controller,
  Get,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { z } from 'zod';
import { RequireAnyPermission, RequirePermission } from '../../common/auth/auth.decorators.js';
import { AppException } from '../../common/errors/app.exception.js';
import { UuidParam } from '../../common/validation/uuid-param.js';
import { createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { FILE_KINDS, FilesService, MAX_UPLOAD_BYTES } from './files.service.js';

/** Query of the upload. */
class UploadQueryDto extends createZodDto(
  z.object({ kind: z.enum(FILE_KINDS).default('VISITOR_PHOTO') }),
) {}

/** The part of a multer file this controller uses (avoids a dependency on @types/multer). */
interface UploadedBytes {
  buffer: Buffer;
  size: number;
}

/** Photo upload and download. */
@Controller('files')
export class FilesController {
  /** @param files - Service. */
  constructor(private readonly files: FilesService) {}

  /**
   * @param query - `kind`.
   * @param file  - The multipart `file` field.
   * @returns `{ id }`. Audited `VISIT.PHOTO_UPLOADED`.
   */
  @Post()
  @RequirePermission('visit.checkin')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  upload(
    @Query() query: UploadQueryDto,
    @UploadedFile() file: UploadedBytes | undefined,
  ): Promise<{ id: string }> {
    if (!file?.buffer?.length) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'FILE_REQUIRED',
        'Attach a photo in the "file" field.',
      );
    }
    return this.files.upload(file.buffer, query.kind);
  }

  /**
   * @param id  - File id.
   * @param res - Express response (headers only; the body is the stream).
   * @returns The image. Audited `DATA_ACCESS.PHOTO_VIEWED`.
   */
  @Get(':id')
  @RequireAnyPermission('visit.view', 'approval.decide')
  async download(
    @Param('id', UuidParam) id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const file = await this.files.open(id);
    // Personal data: never cached by the browser, a proxy or the service worker.
    res.setHeader('Cache-Control', 'private, no-store');
    return new StreamableFile(file.stream, { type: file.mime, length: file.size });
  }
}
