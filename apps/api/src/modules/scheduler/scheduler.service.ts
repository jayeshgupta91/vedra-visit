/**
 * @file scheduler.service.ts
 * @module scheduler
 *
 * The DB-backed job runner (SYSTEM_DESIGN §6.5, ROADMAP Step 5, ADR-034). One in-process poller
 * per API process, no Redis: durable timers are rows of `scheduled_tasks`.
 *
 *   schedule(tx, …)   inserts a task in the caller's transaction (approval timeout, ladder rung),
 *                     idempotent on `dedupe_key` (INSERT … ON CONFLICT DO NOTHING)
 *   tick()            1. reclaims RUNNING tasks whose lock is stale (crashed process)
 *                     2. plans the recurring tasks of every active tenant (overstay scan per
 *                        5-minute slot, invite no-shows on the same slot (ADR-038), nightly
 *                        jobs at `maintenance.nightlyHour`), at most once
 *                        a minute, deduped so several processes plan each run only once
 *                     3. claims due tasks with `FOR UPDATE SKIP LOCKED` and runs each through
 *                        its registered handler as the SYSTEM actor of the task's tenant
 *                     4. runs the after-tick hooks (the notification sender)
 *   start() / stop()  the interval timer (main.ts only; tests call tick() themselves). stop()
 *                     waits for the tick in flight, so a deploy never kills a job half-way.
 *
 * Claim timing: due = `run_at <= clock_timestamp()` evaluated by the DB, so the API host's
 * clock does not matter. `run_at` is stored with millisecond precision (rounded), so a task
 * scheduled for "now" can be up to 0.5 ms in the future and wait one more tick; nothing relies
 * on sub-tick precision. Tests pass `asOf` to claim tasks due at a simulated time.
 *
 * The poller works across tenants by design (it is the platform's clock), so the claim/plan
 * queries use the unscoped PrismaService with explicit tenant ids; each handler then runs in a
 * tenant context and uses the tenant-scoped client like any request.
 */
import { HttpStatus, Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { hostname } from 'node:os';
import { ErrorCode, type ScheduledTaskItem, type ScheduledTaskType } from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../generated/prisma/client.js';
import { APP_ENV, type AppEnv } from '../../common/config/env.js';
import { RequestContext } from '../../common/context/request-context.js';
import { requirePrincipal } from '../../common/context/site-scope.js';
import { AppException } from '../../common/errors/app.exception.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { DEFAULT_TIMEZONE } from '../../common/time/zoned.js';
import { AuditService } from '../audit/audit.service.js';
import { ConfigService } from '../config/config.service.js';
import { STALE_LOCK_MS, afterFailure, nextNightlyRun, overstaySlot } from './scheduler-timing.js';

/** Manual jobs that delete or anonymise data: `config.manage` only, `audit.view` is not enough. */
const DESTRUCTIVE_JOBS: ReadonlySet<ScheduledTaskType> = new Set<ScheduledTaskType>(['RETENTION_PURGE', 'VISIT_ANONYMISE']);

/** A claimed task as handed to its handler. */
export interface ClaimedTask {
  id: string;
  tenantId: string;
  type: string;
  payload: Record<string, unknown>;
  /** Attempts including this one. */
  attempts: number;
  maxAttempts: number;
  runAt: Date;
}

/**
 * Runs one task. Called inside `RequestContext.runAsSystem({ tenantId })`. Returns a small
 * result (counts only, no personal data) stored on the task, or nothing. Throwing = retry.
 */
export type JobHandler = (task: ClaimedTask, now: Date) => Promise<Record<string, unknown> | void>;

/** Input of {@link SchedulerService.schedule}. */
export interface ScheduleInput {
  type: ScheduledTaskType;
  runAt: Date;
  /** Ids and codes only. */
  payload?: Record<string, unknown>;
  /** Idempotency key, unique per tenant (a second insert with it is ignored). */
  dedupeKey?: string | null;
  maxAttempts?: number;
}

/** Options of {@link SchedulerService.tick}. */
export interface TickOptions {
  /** Claim tasks due at this (simulated) time instead of the DB clock. Tests only. */
  asOf?: Date;
  /** Plan the recurring tasks even if they were planned less than a minute ago. */
  forcePlan?: boolean;
  /** Skip planning the recurring tasks (tests that only want their own tasks). */
  skipPlan?: boolean;
  /** Only claim tasks of this tenant (tests). */
  tenantId?: string;
}

/** Nightly task types planned for every tenant. */
const NIGHTLY_TYPES = [
  'AUDIT_VERIFY',
  'RETENTION_PURGE',
  'VISIT_ANONYMISE',
  'AUDIT_ARCHIVE',
  'HOUSEKEEPING',
] as const satisfies readonly ScheduledTaskType[];

/** Tasks claimed per batch; a tick keeps claiming batches up to {@link MAX_PER_TICK}. */
const CLAIM_BATCH = 20;
/** Upper bound of tasks one tick runs (keeps a tick short; the rest waits for the next one). */
const MAX_PER_TICK = 200;
/** Recurring tasks are planned at most this often. */
const PLAN_EVERY_MS = 60_000;

interface ClaimRow {
  id: string;
  tenant_id: string;
  type: string;
  payload: unknown;
  attempts: number;
  max_attempts: number;
  run_at: Date;
}

/** The job runner. */
@Injectable()
export class SchedulerService implements OnApplicationShutdown {
  private readonly logger = new Logger(SchedulerService.name);
  private readonly handlers = new Map<string, JobHandler>();
  private readonly afterTickHooks: Array<() => Promise<void>> = [];
  private readonly workerId = `${hostname()}:${process.pid}`;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | null = null;
  private lastPlanAt = 0;
  private stopping = false;

  /**
   * @param prisma - Unscoped client: cross-tenant claim/plan queries only (see file header).
   * @param db     - Tenant-scoped client (admin list, manual run).
   * @param audit  - Audit writer (job requested / failed).
   * @param config - `maintenance.nightlyHour`.
   * @param env    - Poll interval and switch.
   */
  constructor(
    private readonly prisma: PrismaService,
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** @returns Whether the interval timer runs in this process. */
  get isRunning(): boolean {
    return this.timer !== undefined;
  }

  /** @returns Poll interval in seconds. */
  get pollSeconds(): number {
    return this.env.SCHEDULER_POLL_SECONDS;
  }

  /**
   * Registers the handler of a task type (modules call this in `onModuleInit`).
   *
   * @param type    - Task type.
   * @param handler - Work.
   * @throws Error when the type already has a handler (two modules claiming one type is a bug).
   */
  register(type: ScheduledTaskType, handler: JobHandler): void {
    if (this.handlers.has(type)) throw new Error(`Scheduler: handler for ${type} already registered`);
    this.handlers.set(type, handler);
  }

  /**
   * Adds work to run after every tick (the notification sender's delivery pass).
   *
   * @param hook - Must not throw (errors are logged).
   */
  onTick(hook: () => Promise<void>): void {
    this.afterTickHooks.push(hook);
  }

  /**
   * Inserts a task in the caller's transaction (it only exists if the business change commits).
   *
   * @param tx    - Tenant-scoped transaction.
   * @param input - Type, time, payload, dedupe key.
   * @returns true when inserted, false when the dedupe key already existed.
   */
  async schedule(tx: TenantTx, input: ScheduleInput): Promise<boolean> {
    const { count } = await tx.scheduledTask.createMany({
      data: [
        {
          id: uuidv7(),
          tenantId: RequestContext.requireTenantId(),
          type: input.type,
          runAt: input.runAt,
          payload: (input.payload ?? {}) as Prisma.InputJsonValue,
          dedupeKey: input.dedupeKey ?? null,
          maxAttempts: input.maxAttempts ?? 5,
        },
      ],
      skipDuplicates: true,
    });
    return count === 1;
  }

  /**
   * Cancels open tasks (e.g. an approval's timeout once it is decided).
   *
   * @param tx    - Tenant-scoped transaction.
   * @param where - Type and dedupe keys, or a dedupe key prefix.
   * @returns Number cancelled.
   */
  async cancel(
    tx: TenantTx,
    where: { type: ScheduledTaskType; dedupeKeyPrefix: string },
  ): Promise<number> {
    const { count } = await tx.scheduledTask.updateMany({
      where: { type: where.type, status: 'PENDING', dedupeKey: { startsWith: where.dedupeKeyPrefix } },
      data: { status: 'CANCELLED', completedAt: new Date() },
    });
    return count;
  }

  /** Starts the poller (main.ts; no-op when SCHEDULER_ENABLED=false or already started). */
  start(): void {
    if (!this.env.SCHEDULER_ENABLED || this.timer) return;
    this.stopping = false;
    this.timer = setInterval(() => void this.safeTick(), this.env.SCHEDULER_POLL_SECONDS * 1000);
    // The poller alone must not keep a process alive (shutdown, scripts).
    this.timer.unref();
    this.logger.log(`Scheduler started (every ${this.env.SCHEDULER_POLL_SECONDS} s, worker ${this.workerId})`);
    void this.safeTick();
  }

  /** Stops the poller and waits for the tick in flight. */
  async stop(): Promise<void> {
    this.stopping = true;
    clearInterval(this.timer);
    this.timer = undefined;
    if (this.running) await this.running;
  }

  /** Nest shutdown hook (enableShutdownHooks is on): finish the running tick first. */
  async onApplicationShutdown(): Promise<void> {
    await this.stop();
  }

  /** Runs a tick now unless one is in flight (used after a commit to deliver at once). */
  kick(): void {
    if (this.timer && !this.running && !this.stopping) void this.safeTick();
  }

  private async safeTick(): Promise<void> {
    if (this.running) return;
    try {
      await this.tick();
    } catch (err) {
      this.logger.error(`Scheduler tick failed: ${(err as Error).message}`);
    }
  }

  /**
   * One poller round (see file header). Ticks never overlap within a process.
   *
   * @param options - Test controls.
   * @returns Number of tasks run.
   */
  async tick(options: TickOptions = {}): Promise<number> {
    if (this.running) await this.running;
    let ran = 0;
    const work = (async () => {
      await this.reclaimStale();
      const now = options.asOf ?? new Date();
      if (!options.skipPlan && (options.forcePlan || Date.now() - this.lastPlanAt >= PLAN_EVERY_MS)) {
        await this.planRecurring(now);
        this.lastPlanAt = Date.now();
      }
      while (ran < MAX_PER_TICK && !this.stopping) {
        const batch = await this.claim(CLAIM_BATCH, options.asOf, options.tenantId);
        if (batch.length === 0) break;
        for (const task of batch) await this.runOne(task, now);
        ran += batch.length;
      }
      for (const hook of this.afterTickHooks) {
        try {
          await hook();
        } catch (err) {
          this.logger.error(`After-tick hook failed: ${(err as Error).message}`);
        }
      }
    })();
    this.running = work;
    try {
      await work;
    } finally {
      this.running = null;
    }
    return ran;
  }

  /**
   * Claims due tasks: one UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED) RETURNING, so
   * two pollers never take the same row and a crashed claim leaves no half state.
   *
   * @param limit    - Batch size.
   * @param asOf     - Simulated "now" (tests); default the DB clock.
   * @param tenantId - Restrict to one tenant (tests).
   * @returns The claimed tasks (attempts already incremented).
   */
  async claim(limit: number, asOf?: Date, tenantId?: string): Promise<ClaimedTask[]> {
    const due = asOf ? Prisma.sql`${asOf}::timestamptz` : Prisma.sql`clock_timestamp()`;
    const tenantFilter = tenantId ? Prisma.sql`AND tenant_id = ${tenantId}::uuid` : Prisma.empty;
    // Cross-tenant by design (platform clock; see file header).
    const rows = await this.prisma.$queryRaw<ClaimRow[]>(Prisma.sql`
      UPDATE scheduled_tasks
         SET status = 'RUNNING', locked_at = clock_timestamp(), locked_by = ${this.workerId},
             attempts = attempts + 1, updated_at = clock_timestamp()
       WHERE id IN (
         SELECT id FROM scheduled_tasks
          WHERE status = 'PENDING' AND run_at <= ${due} ${tenantFilter}
          ORDER BY run_at
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED)
      RETURNING id, tenant_id, type, payload, attempts, max_attempts, run_at`);
    return rows
      .map((r) => ({
        id: r.id,
        tenantId: r.tenant_id,
        type: r.type,
        payload: (r.payload ?? {}) as Record<string, unknown>,
        attempts: r.attempts,
        maxAttempts: r.max_attempts,
        runAt: r.run_at,
      }))
      .sort((a, b) => a.runAt.getTime() - b.runAt.getTime());
  }

  /** Puts RUNNING tasks of a crashed worker back to PENDING (or FAILED when out of attempts). */
  private async reclaimStale(): Promise<void> {
    const cutoff = new Date(Date.now() - STALE_LOCK_MS);
    // Cross-tenant by design (platform clock).
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE scheduled_tasks
         SET status = CASE WHEN attempts >= max_attempts THEN 'FAILED' ELSE 'PENDING' END,
             completed_at = CASE WHEN attempts >= max_attempts THEN clock_timestamp() ELSE NULL END,
             locked_at = NULL, locked_by = NULL,
             last_error = 'Worker stopped while running (lock reclaimed)',
             updated_at = clock_timestamp()
       WHERE status = 'RUNNING' AND locked_at < ${cutoff}::timestamptz`);
  }

  /** Runs one claimed task and records the outcome. */
  private async runOne(task: ClaimedTask, now: Date): Promise<void> {
    const handler = this.handlers.get(task.type);
    try {
      if (!handler) throw new Error(`No handler for task type ${task.type}`);
      const result = await RequestContext.runAsSystem(() => handler(task, now), {
        tenantId: task.tenantId,
        name: `job:${task.type}`,
      });
      await this.prisma.scheduledTask.update({
        where: { id: task.id },
        data: {
          status: 'DONE',
          completedAt: new Date(),
          lockedAt: null,
          lockedBy: null,
          lastError: null,
          ...(result ? { payload: { ...task.payload, result } as Prisma.InputJsonValue } : {}),
        },
      });
    } catch (err) {
      const message = ((err as Error).message ?? 'error').slice(0, 500);
      const next = afterFailure(task.attempts, task.maxAttempts, new Date());
      await this.prisma.scheduledTask.update({
        where: { id: task.id },
        data:
          next.status === 'FAILED'
            ? { status: 'FAILED', completedAt: new Date(), lockedAt: null, lockedBy: null, lastError: message }
            : { status: 'PENDING', runAt: next.runAt, lockedAt: null, lockedBy: null, lastError: message },
      });
      this.logger.warn(`Task ${task.type} ${task.id} failed (attempt ${task.attempts}): ${message}`);
      if (next.status === 'FAILED') {
        await RequestContext.runAsSystem(
          () =>
            this.audit
              .recordOutcome({
                action: 'SYSTEM.JOB_FAILED',
                outcome: 'FAILED',
                entity: 'ScheduledTask',
                entityId: task.id,
                entityLabel: `Job ${task.type}`,
                // The message is our own error text (no personal data is put into errors).
                meta: { type: task.type, attempts: task.attempts, error: message.slice(0, 200) },
              })
              .catch((e: unknown) => this.logger.error(`JOB_FAILED audit failed: ${(e as Error).message}`)),
          { tenantId: task.tenantId, name: `job:${task.type}` },
        );
      }
    }
  }

  /**
   * Plans the recurring tasks of every active tenant (idempotent through dedupe keys).
   *
   * @param now - Current time.
   */
  async planRecurring(now: Date): Promise<void> {
    // Cross-tenant by design: the platform plans every tenant's maintenance.
    const tenants = await this.prisma.tenant.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true, sites: { where: { isActive: true }, orderBy: { createdAt: 'asc' }, take: 1, select: { timezone: true } } },
    });
    for (const tenant of tenants) {
      const tz = tenant.sites[0]?.timezone ?? DEFAULT_TIMEZONE;
      const hour = await RequestContext.runAsSystem(
        () => this.config.resolve('maintenance.nightlyHour', { tenantId: tenant.id }),
        { tenantId: tenant.id },
      );
      const slot = overstaySlot(now);
      const nightly = nextNightlyRun(now, tz, hour);
      const rows: Prisma.ScheduledTaskCreateManyInput[] = [
        { id: uuidv7(), tenantId: tenant.id, type: 'OVERSTAY_SCAN', runAt: slot.runAt, dedupeKey: slot.dedupeKey, maxAttempts: 1 },
        // Invite no-shows (ADR-038) ride on the same 5-minute slots: a no-show is never urgent.
        {
          id: uuidv7(),
          tenantId: tenant.id,
          type: 'INVITE_EXPIRY',
          runAt: slot.runAt,
          dedupeKey: `INVITE_EXPIRY:${slot.runAt.toISOString()}`,
          maxAttempts: 1,
        },
        // Unanswered requests of an earlier day: each site's midnight falls on one of these slots.
        {
          id: uuidv7(),
          tenantId: tenant.id,
          type: 'PENDING_EXPIRY',
          runAt: slot.runAt,
          dedupeKey: `PENDING_EXPIRY:${slot.runAt.toISOString()}`,
          maxAttempts: 1,
        },
        ...NIGHTLY_TYPES.map((type) => ({
          id: uuidv7(),
          tenantId: tenant.id,
          type,
          runAt: nightly.runAt,
          dedupeKey: `${type}:${nightly.date}`,
          maxAttempts: 3,
        })),
      ];
      await this.prisma.scheduledTask.createMany({ data: rows, skipDuplicates: true });
    }
  }

  /* ----------------------------------------------------------------------------- admin -- */

  /**
   * Recent tasks of the tenant (`GET /admin/jobs`).
   *
   * @param query - Filters.
   * @returns Newest first.
   */
  async list(query: { type?: string; status?: string; limit: number }): Promise<ScheduledTaskItem[]> {
    const rows = await this.db.client.scheduledTask.findMany({
      where: { ...(query.type ? { type: query.type } : {}), ...(query.status ? { status: query.status } : {}) },
      orderBy: [{ runAt: 'desc' }, { id: 'desc' }],
      take: query.limit,
    });
    return rows.map(toTaskItem);
  }

  /**
   * Queues a maintenance job to run now (`POST /admin/jobs/:type/run`).
   *
   * @param type - A manual job type.
   * @returns The queued task.
   * @throws AppException 403 FORBIDDEN when a job that deletes data is requested without
   *         `config.manage` (an auditor may verify or archive, never purge).
   * @sideeffect Audit SYSTEM.JOB_REQUESTED in the same transaction; kicks the poller.
   */
  async runNow(type: ScheduledTaskType): Promise<ScheduledTaskItem> {
    if (DESTRUCTIVE_JOBS.has(type) && !requirePrincipal().permissions.has('config.manage')) {
      throw new AppException(HttpStatus.FORBIDDEN, ErrorCode.FORBIDDEN, 'Only a configuration admin can run this job.');
    }
    const id = uuidv7();
    const row = await this.db.client.$transaction(async (tx) => {
      const created = await tx.scheduledTask.create({
        data: {
          id,
          tenantId: RequestContext.requireTenantId(),
          type,
          runAt: new Date(),
          // requestedBy: the audit archive records who ran it (audit_archives.created_by).
          payload: { manual: true, requestedBy: RequestContext.get().principal?.userId ?? null },
          maxAttempts: 1,
        },
      });
      await this.audit.record(tx, {
        action: 'SYSTEM.JOB_REQUESTED',
        entity: 'ScheduledTask',
        entityId: id,
        entityLabel: `Job ${type}`,
        meta: { type },
      });
      return created;
    });
    this.kick();
    return toTaskItem(row);
  }
}

/**
 * Maps a task row to the admin contract.
 *
 * @param row - scheduled_tasks row.
 * @returns The list item (payload reduced to its `result`).
 */
export function toTaskItem(row: {
  id: string;
  type: string;
  status: string;
  runAt: Date;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  completedAt: Date | null;
  payload: unknown;
  createdAt: Date;
}): ScheduledTaskItem {
  const payload = (row.payload ?? {}) as Record<string, unknown>;
  const result = payload.result;
  return {
    id: row.id,
    type: row.type,
    status: row.status as ScheduledTaskItem['status'],
    runAt: row.runAt.toISOString(),
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    lastError: row.lastError,
    completedAt: row.completedAt?.toISOString() ?? null,
    result: result && typeof result === 'object' ? (result as Record<string, unknown>) : null,
    createdAt: row.createdAt.toISOString(),
  };
}
