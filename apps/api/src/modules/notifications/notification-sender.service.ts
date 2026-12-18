/**
 * @file notification-sender.service.ts
 * @module notifications
 *
 * Delivers the notification outbox (SYSTEM_DESIGN §6, ADR-034). Runs after every scheduler tick
 * and right after a commit that created rows (`kick`). Per pass it claims due PENDING rows with
 * `FOR UPDATE SKIP LOCKED` (status → SENDING), delivers each OUTSIDE any transaction (a slow
 * push service must not hold DB locks), then finalises the row and writes its audit record in
 * one transaction.
 *
 *   IN_APP       inbox row: SENT + SSE `notification.created` to the recipient
 *   IN_APP_RING  SSE `approval.requested` to the recipient (the host ring screen)
 *   GUARD_CALL   SSE `approval.callHost` to the recipient (a gate user)
 *   CONSOLE      log line with ids only (development)
 *   PUSH         Web Push to each of the recipient's devices; 404/410 removes the device;
 *                SKIPPED PUSH_NOT_CONFIGURED without VAPID keys, NO_DEVICE without devices
 *   EMAIL/SMS/WHATSAPP/VOICE  no adapter in the MVP: SKIPPED CHANNEL_NOT_AVAILABLE
 *
 * Retries: a failed PUSH goes back to PENDING with a back-off until `max_attempts`, then FAILED.
 * Rows stuck in SENDING > 5 min (process died mid-delivery) are released at the start of a pass.
 * Audit: NOTIFY.SENT / NOTIFY.FAILED with ids, channel, event and device count only, on the
 * visit (entity Visit) when there is one, so the visit timeline shows who was alerted.
 */
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { type NotificationChannel, type TemplateVars } from '@entrygate/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ConfigService } from '../config/config.service.js';
import { EventsHub } from '../events/events-hub.service.js';
import { SchedulerService } from '../scheduler/scheduler.service.js';
import { afterFailure } from '../scheduler/scheduler-timing.js';
import { buildPushPayload, renderNotification } from './push-payload.js';
import { MAX_DEVICE_FAILURES, PushService } from './push.service.js';

/** Rows claimed per pass. */
const SEND_BATCH = 50;

/**
 * A row SENDING for longer than this was orphaned by a dead process (one delivery takes at most
 * the 10 s push timeout per device), so the next pass releases it.
 */
export const STUCK_SENDING_SECONDS = 300;

interface OutboxRow {
  id: string;
  tenant_id: string;
  event: string;
  channel: string;
  recipient_user_id: string | null;
  visit_id: string | null;
  approval_id: string | null;
  ladder_step: number | null;
  payload: unknown;
  attempts: number;
  max_attempts: number;
}

type Delivery =
  | { status: 'SENT'; devices?: number }
  | { status: 'SKIPPED'; reason: string }
  | { status: 'RETRY' | 'FAILED'; reason: string };

/** Outbox delivery. */
@Injectable()
export class NotificationSender implements OnModuleInit {
  private readonly logger = new Logger(NotificationSender.name);
  private pass: Promise<number> | null = null;

  /**
   * @param prisma    - Unscoped client: the cross-tenant claim query only.
   * @param db        - Tenant-scoped client.
   * @param audit     - Audit writer.
   * @param events    - SSE hub.
   * @param push      - Web Push.
   * @param config    - Default locale.
   * @param scheduler - After-tick hook.
   */
  constructor(
    private readonly prisma: PrismaService,
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsHub,
    private readonly push: PushService,
    private readonly config: ConfigService,
    private readonly scheduler: SchedulerService,
  ) {}

  /** Delivers after every poller tick. */
  onModuleInit(): void {
    this.scheduler.onTick(async () => {
      await this.deliverDue();
    });
  }

  /**
   * Delivers soon after a commit (fire and forget). Only when the poller runs in this process,
   * so tests stay deterministic (they call {@link deliverDue} themselves).
   */
  kick(): void {
    if (this.scheduler.isRunning) setImmediate(() => void this.deliverDue().catch(() => undefined));
  }

  /**
   * One delivery pass (shared by concurrent callers).
   *
   * @param tenantId - Restrict to one tenant (tests).
   * @returns Rows processed.
   */
  async deliverDue(tenantId?: string): Promise<number> {
    if (this.pass) return this.pass;
    this.pass = this.doPass(tenantId).finally(() => {
      this.pass = null;
    });
    return this.pass;
  }

  private async doPass(tenantId?: string): Promise<number> {
    const filter = tenantId ? Prisma.sql`AND tenant_id = ${tenantId}::uuid` : Prisma.empty;
    await this.recoverStuck(filter);
    // Cross-tenant by design: the outbox is drained for every tenant by one sender.
    const rows = await this.prisma.$queryRaw<OutboxRow[]>(Prisma.sql`
      UPDATE notifications
         SET status = 'SENDING', attempts = attempts + 1, updated_at = clock_timestamp()
       WHERE id IN (
         SELECT id FROM notifications
          WHERE status = 'PENDING' AND next_attempt_at <= clock_timestamp() ${filter}
          ORDER BY next_attempt_at
          LIMIT ${SEND_BATCH}
          FOR UPDATE SKIP LOCKED)
      RETURNING id, tenant_id, event, channel, recipient_user_id, visit_id, approval_id, ladder_step,
                payload, attempts, max_attempts`);
    for (const row of rows) {
      await RequestContext.runAsSystem(() => this.deliverOne(row), { tenantId: row.tenant_id, name: 'notifier' }).catch(
        (err: unknown) => this.logger.error(`Notification ${row.id} delivery crashed: ${(err as Error).message}`),
      );
    }
    return rows.length;
  }

  /**
   * Releases rows left in SENDING by a process that died mid-delivery (crash, SIGKILL on
   * deploy): back to PENDING for another try, or FAILED (audited) when no attempt is left.
   * Idempotent: each row is re-checked under its own transaction, so a second sender or a
   * re-run changes nothing twice.
   */
  private async recoverStuck(filter: Prisma.Sql): Promise<void> {
    // Cross-tenant discovery (same reason as the claim); every change below runs tenant-scoped.
    const stuck = await this.prisma.$queryRaw<Array<{ id: string; tenant_id: string }>>(Prisma.sql`
      SELECT id, tenant_id FROM notifications
       WHERE status = 'SENDING'
         AND updated_at < clock_timestamp() - make_interval(secs => ${STUCK_SENDING_SECONDS}) ${filter}
       ORDER BY updated_at
       LIMIT ${SEND_BATCH}`);
    for (const s of stuck) {
      await RequestContext.runAsSystem(
        () =>
          this.db.client.$transaction(async (tx) => {
            const [row] = await tx.$queryRaw<
              Array<{ status: string; event: string; channel: string; visit_id: string | null; ladder_step: number | null; recipient_user_id: string | null }>
            >(Prisma.sql`
              UPDATE notifications
                 SET status = CASE WHEN attempts >= max_attempts THEN 'FAILED' ELSE 'PENDING' END,
                     next_attempt_at = clock_timestamp(), last_error = 'STUCK_SENDING', updated_at = clock_timestamp()
               WHERE id = ${s.id}::uuid AND tenant_id = ${s.tenant_id}::uuid AND status = 'SENDING'
                 AND updated_at < clock_timestamp() - make_interval(secs => ${STUCK_SENDING_SECONDS})
              RETURNING status, event, channel, visit_id, ladder_step, recipient_user_id`);
            // A reset to PENDING is a retry like any other (not audited); giving up is.
            if (row?.status !== 'FAILED') return;
            await this.audit.record(tx, {
              action: 'NOTIFY.FAILED',
              outcome: 'FAILED',
              entity: row.visit_id ? 'Visit' : 'Notification',
              entityId: row.visit_id ?? s.id,
              entityLabel: `Notification ${row.event}`,
              meta: {
                notificationId: s.id,
                channel: row.channel,
                event: row.event,
                ladderStep: row.ladder_step,
                recipientUserId: row.recipient_user_id,
                error: 'STUCK_SENDING',
              },
            });
          }),
        { tenantId: s.tenant_id, name: 'notifier' },
      ).catch((err: unknown) => this.logger.error(`Notification ${s.id} recovery failed: ${(err as Error).message}`));
    }
  }

  private async deliverOne(row: OutboxRow): Promise<void> {
    let result: Delivery;
    try {
      result = await this.deliver(row);
    } catch (err) {
      result = { status: 'RETRY', reason: ((err as Error).message ?? 'ERROR').slice(0, 200) };
    }
    const now = new Date();
    if (result.status === 'RETRY') {
      const next = afterFailure(row.attempts, row.max_attempts, now);
      result = next.status === 'FAILED' ? { status: 'FAILED', reason: result.reason } : result;
      if (next.status === 'PENDING') {
        await this.db.client.notification.update({
          where: { id: row.id },
          data: { status: 'PENDING', nextAttemptAt: next.runAt, lastError: result.reason },
        });
        return;
      }
    }
    await this.db.client.$transaction(async (tx) => {
      await tx.notification.update({
        where: { id: row.id },
        data:
          result.status === 'SENT'
            ? { status: 'SENT', sentAt: now, lastError: null }
            : { status: result.status === 'SKIPPED' ? 'SKIPPED' : 'FAILED', lastError: 'reason' in result ? result.reason : null },
      });
      // SKIPPED rows (no device, channel not built) are visible on the row itself; audit what
      // reached someone and what failed for good.
      if (result.status === 'SENT' || result.status === 'FAILED') {
        await this.audit.record(tx, {
          action: result.status === 'SENT' ? 'NOTIFY.SENT' : 'NOTIFY.FAILED',
          outcome: result.status === 'SENT' ? 'SUCCESS' : 'FAILED',
          entity: row.visit_id ? 'Visit' : 'Notification',
          entityId: row.visit_id ?? row.id,
          entityLabel: `Notification ${row.event}`,
          meta: {
            notificationId: row.id,
            channel: row.channel,
            event: row.event,
            ladderStep: row.ladder_step,
            recipientUserId: row.recipient_user_id,
            ...(result.status === 'SENT' && result.devices !== undefined ? { devices: result.devices } : {}),
            ...(result.status === 'FAILED' ? { error: result.reason } : {}),
          },
        });
      }
    });
  }

  private async deliver(row: OutboxRow): Promise<Delivery> {
    const tenantId = row.tenant_id;
    const userId = row.recipient_user_id;
    if (!userId) return { status: 'SKIPPED', reason: 'NO_RECIPIENT' };
    const payload = (row.payload ?? {}) as { siteId?: string | null; vars?: TemplateVars };
    const channel = row.channel as NotificationChannel;
    switch (channel) {
      case 'IN_APP':
        this.events.toUser(tenantId, userId, 'notification.created', { notificationId: row.id, event: row.event });
        return { status: 'SENT' };
      case 'IN_APP_RING':
        if (!row.visit_id || !payload.siteId) return { status: 'SKIPPED', reason: 'NO_VISIT' };
        this.events.toUser(tenantId, userId, 'approval.requested', { visitId: row.visit_id, siteId: payload.siteId });
        return { status: 'SENT' };
      case 'GUARD_CALL':
        if (!row.visit_id || !payload.siteId) return { status: 'SKIPPED', reason: 'NO_VISIT' };
        this.events.toUser(tenantId, userId, 'approval.callHost', { visitId: row.visit_id, siteId: payload.siteId });
        return { status: 'SENT' };
      case 'CONSOLE':
        this.logger.log(`[notify] ${row.event} → user ${userId} (notification ${row.id})`);
        return { status: 'SENT' };
      case 'PUSH':
        return this.deliverPush(row, userId, payload.vars ?? {});
      default:
        return { status: 'SKIPPED', reason: 'CHANNEL_NOT_AVAILABLE' };
    }
  }

  private async deliverPush(row: OutboxRow, userId: string, vars: TemplateVars): Promise<Delivery> {
    if (!this.push.enabled) return { status: 'SKIPPED', reason: 'PUSH_NOT_CONFIGURED' };
    const devices = await this.db.client.pushSubscription.findMany({
      where: { userId, failedCount: { lt: MAX_DEVICE_FAILURES } },
    });
    if (devices.length === 0) return { status: 'SKIPPED', reason: 'NO_DEVICE' };
    const text = await this.render(row.event, 'PUSH', vars);
    const unread = await this.db.client.notification.count({
      where: { recipientUserId: userId, channel: 'IN_APP', readAt: null, status: { in: ['SENT', 'PENDING', 'SENDING'] } },
    });
    const body = JSON.stringify(
      buildPushPayload({ id: row.id, event: row.event, ...text, visitId: row.visit_id, approvalId: row.approval_id, badgeCount: unread }),
    );
    let ok = 0;
    let lastError = 'PUSH_FAILED';
    for (const device of devices) {
      const outcome = await this.push.send(
        { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
        body,
        row.event === 'APPROVAL_REQUESTED',
      );
      if (outcome.ok) {
        ok += 1;
        await this.db.client.pushSubscription.update({ where: { id: device.id }, data: { lastOkAt: new Date(), failedCount: 0 } });
      } else if (outcome.gone) {
        await this.removeGoneDevice(device.id);
      } else {
        lastError = outcome.error;
        await this.db.client.pushSubscription.update({ where: { id: device.id }, data: { failedCount: { increment: 1 } } });
      }
    }
    if (ok > 0) return { status: 'SENT', devices: ok };
    return { status: 'RETRY', reason: lastError };
  }

  /** The push service says the subscription is gone (404/410): forget the device. */
  private async removeGoneDevice(id: string): Promise<void> {
    await this.db.client.$transaction(async (tx: TenantTx) => {
      const { count } = await tx.pushSubscription.deleteMany({ where: { id } });
      if (count === 0) return;
      await this.audit.record(tx, {
        action: 'NOTIFY.DEVICE_UNSUBSCRIBED',
        entity: 'PushSubscription',
        entityId: id,
        entityLabel: 'Push device',
        meta: { by: 'PUSH_SERVICE' },
      });
    });
  }

  /**
   * Renders the text of a notification in the tenant's default language (template, else the
   * English template, else the built-in text).
   *
   * @param event   - Event code.
   * @param channel - Channel of the template.
   * @param vars    - Placeholder values.
   * @param locale  - Preferred locale (default `i18n.defaultLocale`).
   * @returns Title and body.
   */
  async render(event: string, channel: NotificationChannel, vars: TemplateVars, locale?: string): Promise<{ title: string; body: string }> {
    const wanted = locale ?? (await this.config.resolve('i18n.defaultLocale', {}));
    const templates = await this.db.client.notificationTemplate.findMany({
      where: { event, channel, isActive: true, locale: { in: [wanted, 'en'] } },
      select: { locale: true, title: true, body: true },
    });
    const template = templates.find((t) => t.locale === wanted) ?? templates.find((t) => t.locale === 'en') ?? null;
    return renderNotification(template, event, vars);
  }
}
