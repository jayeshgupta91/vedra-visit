/**
 * @file files.module.ts
 * @module files
 *
 * Visitor photo upload/download (sharp-normalised JPEGs on disk). Exports PhotoGrants, with which
 * the visitor lookup lets a guard open the photo it just returned.
 */
import { Module } from '@nestjs/common';
import { FilesController } from './files.controller.js';
import { FilesService } from './files.service.js';
import { PhotoGrants } from './photo-grants.service.js';

/** Files module. */
@Module({
  controllers: [FilesController],
  providers: [FilesService, PhotoGrants],
  exports: [PhotoGrants],
})
export class FilesModule {}
