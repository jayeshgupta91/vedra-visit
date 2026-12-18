/**
 * @file pwa.module.ts
 * @module pwa
 *
 * Per-tenant Web App Manifest (public route; ROADMAP Step 7, ADR-034).
 */
import { Module } from '@nestjs/common';
import { PwaController } from './pwa.controller.js';
import { PwaService } from './pwa.service.js';

/** PWA manifest module. */
@Module({ controllers: [PwaController], providers: [PwaService] })
export class PwaModule {}
