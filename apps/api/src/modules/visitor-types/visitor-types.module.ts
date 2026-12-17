/**
 * @file visitor-types.module.ts
 * @module visitor-types
 *
 * Visitor types and versioned forms (demo track; config core comes in ROADMAP step 2).
 */
import { Module } from '@nestjs/common';
import { AdminVisitorTypesController, VisitorTypesController } from './visitor-types.controller.js';
import { VisitorTypesService } from './visitor-types.service.js';

/** Visitor types module. */
@Module({
  controllers: [VisitorTypesController, AdminVisitorTypesController],
  providers: [VisitorTypesService],
  exports: [VisitorTypesService],
})
export class VisitorTypesModule {}
