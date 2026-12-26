/**
 * @file notification-router.service.ts
 * @module notifications
 *
 * The notification router (SYSTEM_DESIGN §5.8, §6; ROADMAP Step 5; ADR-034). Business code calls
 * {@link NotificationRouter.dispatch} INSIDE its transaction when something notifiable happens
 * (approval requested/decided/timed out, visitor arrived, overstay, watchlist hit). For every
 * active rule of the event the router:
 *   1. resolves the recipients (HOST, HOST_MANAGER, CURRENT_APPROVER, GATE_GUARDS, ROLE:<CODE>,
 *      USER:<id>) to active user ids, at most {@link MAX_RECIPIENTS}. For approval events a ROLE
 *      means the people of that role at the visit's site, like a ROLE approval step;
 *   2. writes the outbox rows of ladder rung 0 (one per recipient and channel), PENDING, or
 *      SKIPPED when the channel is off / in quiet hours;
 *   3. schedules every later rung as a NOTIFY_LADDER_STEP task at event time + afterMinutes.
 * So the outbox rows and timers exist exactly when the business change commits. The sender
 * (notification-sender.service.ts) delivers PENDING rows on the next poller tick or right after
 * the commit (`kick`).
 *
 * Ladders stop: when the visit is decided / escalated the caller runs {@link cancelVisitLadders}
 * (pending rung tasks and undelivered approval-request rows become CANCELLED), and a rung task
 * re-checks `stopWhen` when it runs.
 *
 * Privacy (CLAUDE.md rule 5): payloads hold ids and template variables that are not personal
 * data (visitor TYPE, gate, site, badge number, decision, minutes). Never a name or a phone.
 */
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  type LadderStep,
  type NotificationChannel,
  type NotificationEvent,
  NotificationRuleDefinitionSchema,
  type TemplateVars,
  VisitStatus,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { worksAtSite } from '../../common/context/site-scope.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { DEFAULT_TIMEZONE } from '../../common/time/zoned.js';
import { EventsHub } from '../events/events-hub.service.js';
import { type ClaimedTask, SchedulerService } from '../scheduler/scheduler.service.js';
import { inWindow, localClock } from '../scheduler/scheduler-timing.js';

/** Most users one rule notifies (a big guard team or role still gets one message each). */
export const MAX_RECIPIENTS = 50;

/** Channels that stay silent in quiet hours (IN_APP still lands in the inbox). */
const LOUD_CHANNELS = new Set<NotificationChannel>(['PUSH', 'IN_APP_RING', 'SMS', 'WHATSAPP', 'VOICE']);

/**
 * Channels that work without a channel_configs row (built in, no provider). Paid channels are
 * off until an admin enables and configures them.
 */
const BUILT_IN_CHANNELS = new Set<NotificationChannel>(['PUSH', 'IN_APP_RING', 'IN_APP', 'GUARD_CALL', 'CONSOLE']);

/** Events about one approval request: ROLE recipients are limited to the visit's site. */
const APPROVAL_EVENTS = new Set<NotificationEvent>([
  'APPROVAL_REQUESTED',
  'APPROVAL_DECIDED',
  'APPROVAL_TIMEOUT',
]);

/** What a notifiable event is about. */
export interface NotifyContext {
  visitId: string | null;
  /** The approval row the message is about (APPROVAL_* events). */
  approvalId?: string | null;
  siteId: string | null;
  hostEmployeeId: string | null;
  /** CURRENT_APPROVER recipients (users who may decide the open step). */
  approverUserIds?: string[];
  /** Distinguishes ladders of the same visit (e.g. `step0`, `step1`); part of dedupe keys. */
  stepKey?: string;
  /** Extra template variables (decision, minutes …); visit facts are filled in by the router. */
  vars?: TemplateVars;
}

/** NOTIFY_LADDER_STEP task payload. */
interface LadderPayload {
  ruleId: string;
  ladderStep: number;
  event: NotificationEvent;
  ctx: NotifyContext;
  at: string;
}

/** Event → rules → outbox rows and ladder timers. */
@Injectable()
export class NotificationRouter implements OnModuleInit {
  private readonly logger = new Logger(NotificationRouter.name);

  /**
   * @param db        - Tenant-scoped client (ladder rung tasks run in a tenant context).
   * @param scheduler - Timers for later rungs.
   * @param events    - SSE for the SHOW_CALL_HOST_TO_GUARD action.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly scheduler: SchedulerService,
    private readonly events: EventsHub,
  ) {}

  /** Registers the ladder rung handler. */
  onModuleInit(): void {
    this.scheduler.register('NOTIFY_LADDER_STEP', (task, now) => this.runLadderStep(task, now));
  }

  /**
   * Routes an event (call inside the business transaction).
   *
   * @param tx    - The caller's transaction.
   * @param event - Event code.
   * @param ctx   - What it is about.
   * @param now   - Event time (ladder base).
   * @returns Number of outbox rows created.
   */
  async dispatch(tx: TenantTx, event: NotificationEvent, ctx: NotifyContext, now = new Date()): Promise<number> {
    const rules = await tx.notificationRule.findMany({ where: { event, isActive: true }, orderBy: { name: 'asc' } });
    if (rules.length === 0) return 0;
    const full: NotifyContext = { ...ctx, vars: { ...(await this.visitVars(tx, ctx.visitId)), ...ctx.vars } };
    let created = 0;
    for (const rule of rules) {
      const def = NotificationRuleDefinitionSchema.safeParse(rule.definition);
      if (!def.success) {
        this.logger.warn(`Notification rule ${rule.id} has an invalid definition; skipped`);
        continue;
      }
      for (const [index, rung] of def.data.ladder.entries()) {
        if (index === 0 && rung.afterMinutes === 0 && !rung.action) {
          created += await this.writeRung(tx, rule, index, rung, event, full, def.data.quietHours ?? null, now);
          continue;
        }
        const payload: LadderPayload = { ruleId: rule.id, ladderStep: index, event, ctx: full, at: now.toISOString() };
        await this.scheduler.schedule(tx, {
          type: 'NOTIFY_LADDER_STEP',
          runAt: new Date(now.getTime() + rung.afterMinutes * 60_000),
          payload: payload as unknown as Record<string, unknown>,
          dedupeKey: `LADDER:${ladderRef(full)}:${rule.id}:${index}`,
          maxAttempts: 3,
        });
      }
    }
    return created;
  }

  /**
   * Stops the ladders of a visit (decision, escalation, override, check-out).
   *
   * @param tx      - Caller's transaction.
   * @param visitId - Visit.
   * @returns Tasks and rows cancelled.
   */
  async cancelVisitLadders(tx: TenantTx, visitId: string): Promise<number> {
    const tasks = await this.scheduler.cancel(tx, { type: 'NOTIFY_LADDER_STEP', dedupeKeyPrefix: `LADDER:${visitId}:` });
    const { count } = await tx.notification.updateMany({
      where: { visitId, event: 'APPROVAL_REQUESTED', status: 'PENDING' },
      data: { status: 'CANCELLED', lastError: 'STOPPED' },
    });
    return tasks + count;
  }

  /** NOTIFY_LADDER_STEP handler: re-checks stopWhen, then writes the rung's rows or runs its action. */
  private async runLadderStep(task: ClaimedTask, now: Date): Promise<Record<string, unknown>> {
    const p = task.payload as unknown as LadderPayload;
    const rule = await this.db.client.notificationRule.findFirst({ where: { id: p.ruleId, isActive: true } });
    const def = rule ? NotificationRuleDefinitionSchema.safeParse(rule.definition) : null;
    const rung = def?.success ? def.data.ladder[p.ladderStep] : undefined;
    if (!rule || !def?.success || !rung) return { skipped: 'RULE_GONE' };
    if (def.data.stopWhen === 'APPROVAL_DECIDED' && p.ctx.visitId) {
      const visit = await this.db.client.visit.findFirst({ where: { id: p.ctx.visitId }, select: { status: true } });
      if (visit?.status !== VisitStatus.PENDING_APPROVAL) return { skipped: 'STOPPED' };
    }
    if (rung.action === 'SHOW_CALL_HOST_TO_GUARD') {
      if (p.ctx.visitId && p.ctx.siteId) {
        const screens = this.events.callHost(RequestContext.requireTenantId(), { visitId: p.ctx.visitId, siteId: p.ctx.siteId });
        return { action: rung.action, screens };
      }
      return { skipped: 'NO_VISIT' };
    }
    const created = await this.db.client.$transaction((tx) =>
      this.writeRung(tx, rule, p.ladderStep, rung, p.event, p.ctx, def.data.quietHours ?? null, now),
    );
    return { created };
  }

  /** Writes the outbox rows of one rung (recipients × channels). */
  private async writeRung(
    tx: TenantTx,
    rule: { id: string; recipient: string },
    ladderStep: number,
    rung: LadderStep,
    event: NotificationEvent,
    ctx: NotifyContext,
    quietHours: { from: string; to: string } | null,
    now: Date,
  ): Promise<number> {
    const channels = rung.channels ?? [];
    if (channels.length === 0) return 0;
    const recipients = await this.recipients(tx, rule.recipient, ctx, event);
    if (recipients.length === 0) return 0;
    const enabled = await this.enabledChannels(tx);
    const quiet = quietHours ? inWindow(localClock(now, await this.siteZone(tx, ctx.siteId)), quietHours.from, quietHours.to) : false;
    const tenantId = RequestContext.requireTenantId();
    const rows: Prisma.NotificationCreateManyInput[] = [];
    for (const channel of channels) {
      const on = enabled.has(channel);
      // Default: a switched-off channel is left out silently; skipIfChannelOff=false records it.
      if (!on && rung.skipIfChannelOff !== false) continue;
      const skip = !on ? 'CHANNEL_OFF' : quiet && LOUD_CHANNELS.has(channel) ? 'QUIET_HOURS' : null;
      for (const userId of recipients) {
        rows.push({
          id: uuidv7(),
          tenantId,
          event,
          channel,
          recipientUserId: userId,
          ruleId: rule.id,
          ladderStep,
          visitId: ctx.visitId,
          approvalId: ctx.approvalId ?? null,
          payload: { siteId: ctx.siteId, vars: ctx.vars ?? {} },
          status: skip ? 'SKIPPED' : 'PENDING',
          lastError: skip,
          nextAttemptAt: now,
          dedupeKey: `${ladderRef(ctx)}:${rule.id}:${ladderStep}:${channel}:${userId}`,
        });
      }
    }
    if (rows.length === 0) return 0;
    const { count } = await tx.notification.createMany({ data: rows, skipDuplicates: true });
    return count;
  }

  /** Channels switched on for the tenant (built-in ones default on when not configured). */
  private async enabledChannels(tx: TenantTx): Promise<Set<NotificationChannel>> {
    const rows = await tx.channelConfig.findMany({ select: { channel: true, isEnabled: true } });
    const set = new Set<NotificationChannel>(BUILT_IN_CHANNELS);
    for (const r of rows) {
      if (r.isEnabled) set.add(r.channel as NotificationChannel);
      else set.delete(r.channel as NotificationChannel);
    }
    return set;
  }

  private async siteZone(tx: TenantTx, siteId: string | null): Promise<string> {
    if (!siteId) return DEFAULT_TIMEZONE;
    const site = await tx.site.findFirst({ where: { id: siteId }, select: { timezone: true } });
    return site?.timezone ?? DEFAULT_TIMEZONE;
  }

  /**
   * Resolves a rule recipient to active user ids.
   *
   * @param tx        - Transaction.
   * @param recipient - Rule recipient code.
   * @param ctx       - Event context.
   * @param event     - The event.
   * @returns Distinct user ids (≤ MAX_RECIPIENTS).
   */
  async recipients(
    tx: TenantTx,
    recipient: string,
    ctx: NotifyContext,
    event: NotificationEvent,
  ): Promise<string[]> {
    let ids: string[] = [];
    if (recipient === 'HOST' || recipient === 'HOST_MANAGER') {
      let employeeId = ctx.hostEmployeeId;
      if (recipient === 'HOST_MANAGER' && employeeId) {
        const host = await tx.employee.findFirst({ where: { id: employeeId }, select: { managerId: true } });
        employeeId = host?.managerId ?? null;
      }
      if (employeeId) {
        const user = await tx.user.findFirst({ where: { employeeId, isActive: true }, select: { id: true } });
        ids = user ? [user.id] : [];
      }
    } else if (recipient === 'CURRENT_APPROVER') {
      ids = ctx.approverUserIds ?? [];
    } else if (recipient === 'GATE_GUARDS') {
      if (!ctx.siteId) return [];
      const users = await tx.user.findMany({
        where: {
          isActive: true,
          role: { permissions: { some: { permission: 'visit.checkin' } } },
          ...worksAtSite(ctx.siteId),
        },
        select: { id: true },
        orderBy: { id: 'asc' },
        take: MAX_RECIPIENTS,
      });
      ids = users.map((u) => u.id);
    } else if (recipient.startsWith('ROLE:')) {
      const users = await tx.user.findMany({
        where: {
          isActive: true,
          role: { code: recipient.slice(5) },
          ...(ctx.siteId && APPROVAL_EVENTS.has(event) ? worksAtSite(ctx.siteId) : {}),
        },
        select: { id: true },
        orderBy: { id: 'asc' },
        take: MAX_RECIPIENTS,
      });
      ids = users.map((u) => u.id);
    } else if (recipient.startsWith('USER:')) {
      const user = await tx.user.findFirst({ where: { id: recipient.slice(5), isActive: true }, select: { id: true } });
      ids = user ? [user.id] : [];
    }
    return [...new Set(ids)].slice(0, MAX_RECIPIENTS);
  }

  /** Template variables of a visit: type name, gate, site, badge number (no personal data). */
  private async visitVars(tx: TenantTx, visitId: string | null): Promise<TemplateVars> {
    if (!visitId) return {};
    const v = await tx.visit.findFirst({
      where: { id: visitId },
      select: {
        badgeNo: true,
        visitorType: { select: { name: true } },
        checkInGate: { select: { name: true } },
        site: { select: { name: true } },
      },
    });
    if (!v) return {};
    return { visitorType: v.visitorType.name, gate: v.checkInGate?.name ?? null, site: v.site.name, badgeNo: v.badgeNo };
  }
}

/** The ladder reference of a context: `<visitId>:<stepKey>` (or a random id without a visit). */
function ladderRef(ctx: NotifyContext): string {
  if (!ctx.visitId) return `x-${uuidv7()}`;
  return `${ctx.visitId}:${ctx.stepKey ?? 'event'}`;
}
