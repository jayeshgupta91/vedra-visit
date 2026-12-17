/**
 * @file files.module.ts
 * @module files
 *
 * Visitor photo upload/download (sharp-normalised JPEGs on disk).
 */
import { Module } from '@nestjs/common';
import { FilesController } from './files.controller.js';
import { FilesService } from './files.service.js';

/** Files module. */
@Module({ controllers: [FilesController], providers: [FilesService] })
export class FilesModule {}
