/**
 * @file health.module.ts
 * @module health
 *
 * Feature module for the public health probe (`GET /api/v1/health`).
 */
import { Module } from '@nestjs/common';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';

/** Health probe module. */
@Module({
  controllers: [HealthController],
  providers: [HealthService],
})
export class HealthModule {}
