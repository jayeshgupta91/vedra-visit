/**
 * @file scheduler.module.ts
 * @module scheduler
 *
 * Global module of the DB-backed job runner (ADR-034). Global because feature modules
 * (approvals in visits, notifications, maintenance jobs) register handlers and schedule tasks
 * without importing each other.
 */
import { Global, Module } from '@nestjs/common';
import { SchedulerController } from './scheduler.controller.js';
import { SchedulerService } from './scheduler.service.js';

/** Job runner module. */
@Global()
@Module({
  controllers: [SchedulerController],
  providers: [SchedulerService],
  exports: [SchedulerService],
})
export class SchedulerModule {}
