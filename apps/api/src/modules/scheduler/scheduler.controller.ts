/**
 * @file scheduler.controller.ts
 * @module scheduler
 *
 * Background job administration (ROADMAP Step 6, contracts/jobs.ts):
 *   GET  /admin/jobs?type=&status=&limit=   config.manage | audit.view   recent tasks + poller state
 *   POST /admin/jobs/:type/run              config.manage | audit.view   SYSTEM.JOB_REQUESTED
 *        (RETENTION_PURGE and VISIT_ANONYMISE delete data: config.manage only, checked in the service)
 * `:type` is one of MANUAL_JOB_TYPES (overstay scan, audit verify, retention purge, visit
 * anonymisation, audit archive). The task runs on the next poller tick of this process.
 */
import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import {
  ManualJobTypeSchema,
  type ScheduledTaskItem,
  type ScheduledTaskPage,
  ScheduledTaskQuerySchema,
} from '@entrygate/shared';
import { RequireAnyPermission } from '../../common/auth/auth.decorators.js';
import { ZodValidationPipe, createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { SchedulerService } from './scheduler.service.js';

class TaskQueryDto extends createZodDto(ScheduledTaskQuerySchema) {}

/** `/admin/jobs`. */
@Controller('admin/jobs')
@RequireAnyPermission('config.manage', 'audit.view')
export class SchedulerController {
  /** @param scheduler - Job runner. */
  constructor(private readonly scheduler: SchedulerService) {}

  /** @returns Recent tasks of the tenant and whether this process polls. */
  @Get()
  async list(@Query() query: TaskQueryDto): Promise<ScheduledTaskPage> {
    return {
      items: await this.scheduler.list(query),
      scheduler: { running: this.scheduler.isRunning, pollSeconds: this.scheduler.pollSeconds },
    };
  }

  /** @returns The queued task. */
  @Post(':type/run')
  @HttpCode(202)
  run(@Param('type', new ZodValidationPipe(ManualJobTypeSchema)) type: (typeof ManualJobTypeSchema.options)[number]): Promise<ScheduledTaskItem> {
    return this.scheduler.runNow(type);
  }
}
