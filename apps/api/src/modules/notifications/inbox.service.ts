/**
 * @file inbox.service.ts
 * @module notifications
 *
 * The in-app inbox (ROADMAP Step 5, contracts/notifications.ts): the signed-in user's IN_APP
 * notifications, rendered from the templates at read time (the outbox stores no text), plus
 * "mark read" and the "Send test alert" button of the push setup screen (§6.3).
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  NotificationErrorCode,
  type NotificationItem,
  type NotificationPage,
  type PushTestResult,
  type TemplateVars,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { RequestContext } from '../../common/context/request-context.js';
import { requirePrincipal } from '../../common/context/site-scope.js';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ConfigService } from '../config/config.service.js';
import { MAX_DEVICE_FAILURES, PushService } from './push.service.js';
import { NotificationSender } from './notification-sender.service.js';
import { notificationUrl, renderNotification } from './push-payload.js';

/** Statuses shown in the inbox (skipped/cancelled rows never reached the user). */
const VISIBLE = ['PENDING', 'SENDING', 'SENT', 'DELIVERED'];

/** In-app inbox of the signed-in user. */
@Injectable()
export class InboxService {
  /**
   * @param db     - Tenant-scoped client.
   * @param audit  - Audit writer.
   * @param config - Default locale.
   * @param push   - Device count / push switch for the test alert.
   * @param sender - Kicked after the test alert.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly push: PushService,
    private readonly sender: NotificationSender,
  ) {}

  /**
   * One page of the caller's inbox, newest first.
   *
   * @param query - unread filter, locale, cursor (last id of the previous page), limit.
   * @returns Items, next cursor and the unread count.
   */
  async list(query: { unread: boolean; locale?: string; cursor?: string; limit: number }): Promise<NotificationPage> {
    const userId = requirePrincipal().userId;
    const where = {
      recipientUserId: userId,
      channel: 'IN_APP',
      status: { in: VISIBLE },
      ...(query.unread ? { readAt: null } : {}),
    };
    const rows = await this.db.client.notification.findMany({
      where: { ...where, ...(query.cursor ? { id: { lt: query.cursor } } : {}) },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);
    const locale = query.locale ?? (await this.config.resolve('i18n.defaultLocale', {}));
    const templates = await this.db.client.notificationTemplate.findMany({
      where: { channel: 'IN_APP', isActive: true, locale: { in: [locale, 'en'] } },
      select: { event: true, locale: true, title: true, body: true },
    });
    const pick = (event: string) =>
      templates.find((t) => t.event === event && t.locale === locale) ??
      templates.find((t) => t.event === event && t.locale === 'en') ??
      null;
    const items: NotificationItem[] = page.map((r) => {
      const vars = ((r.payload ?? {}) as { vars?: TemplateVars }).vars ?? {};
      const text = renderNotification(pick(r.event), r.event, vars);
      return {
        id: r.id,
        event: r.event,
        channel: 'IN_APP',
        status: r.status as NotificationItem['status'],
        visitId: r.visitId,
        approvalId: r.approvalId,
        title: text.title,
        body: text.body,
        url: notificationUrl(r.event, r.visitId),
        createdAt: r.createdAt.toISOString(),
        readAt: r.readAt?.toISOString() ?? null,
      };
    });
    const unreadCount = await this.db.client.notification.count({ where: { ...where, readAt: null } });
    return { items, nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null, unreadCount };
  }

  /**
   * Marks one of the caller's notifications read (idempotent).
   *
   * @param id - Notification id.
   * @throws 404 NOTIFICATION_NOT_FOUND (also for another user's notification).
   * @sideeffect Audit NOTIFY.MARKED_READ when it was unread.
   */
  async markRead(id: string): Promise<void> {
    const userId = requirePrincipal().userId;
    await this.db.client.$transaction(async (tx) => {
      const row = await tx.notification.findFirst({ where: { id, recipientUserId: userId, channel: 'IN_APP' }, select: { id: true, readAt: true } });
      if (!row) throw new AppException(HttpStatus.NOT_FOUND, NotificationErrorCode.NOTIFICATION_NOT_FOUND, 'Notification not found.');
      if (row.readAt) return;
      await tx.notification.update({ where: { id }, data: { readAt: new Date() } });
      await this.audit.record(tx, {
        action: 'NOTIFY.MARKED_READ',
        entity: 'Notification',
        entityId: id,
        entityLabel: 'In-app notification',
        meta: { count: 1 },
      });
    });
  }

  /**
   * Marks all of the caller's notifications read.
   *
   * @returns How many were unread.
   * @sideeffect Audit NOTIFY.MARKED_READ (meta.count) when any changed.
   */
  async readAll(): Promise<{ count: number }> {
    const userId = requirePrincipal().userId;
    return this.db.client.$transaction(async (tx) => {
      const { count } = await tx.notification.updateMany({
        where: { recipientUserId: userId, channel: 'IN_APP', readAt: null },
        data: { readAt: new Date() },
      });
      if (count > 0) {
        await this.audit.record(tx, {
          action: 'NOTIFY.MARKED_READ',
          entity: 'User',
          entityId: userId,
          entityLabel: 'In-app notifications',
          meta: { count, all: true },
        });
      }
      return { count };
    });
  }

  /**
   * "Send test alert": a PUSH and an IN_APP notification to the caller.
   *
   * @returns The outbox ids and the caller's device count.
   * @throws 409 PUSH_NOT_CONFIGURED when the server has no VAPID keys.
   * @sideeffect Two outbox rows; audit NOTIFY.TEST_REQUESTED; delivery kicked.
   */
  async test(): Promise<PushTestResult> {
    if (!this.push.enabled) {
      throw new AppException(
        HttpStatus.CONFLICT,
        NotificationErrorCode.PUSH_NOT_CONFIGURED,
        'Push notifications are not set up on this server yet. Ask the administrator.',
      );
    }
    const userId = requirePrincipal().userId;
    const tenantId = RequestContext.requireTenantId();
    const ids = [uuidv7(), uuidv7()];
    const devices = await this.db.client.pushSubscription.count({ where: { userId, failedCount: { lt: MAX_DEVICE_FAILURES } } });
    await this.db.client.$transaction(async (tx) => {
      await tx.notification.createMany({
        data: (['PUSH', 'IN_APP'] as const).map((channel, i) => ({
          id: ids[i] as string,
          tenantId,
          event: 'TEST',
          channel,
          recipientUserId: userId,
          payload: {},
          maxAttempts: 1,
        })),
      });
      await this.audit.record(tx, {
        action: 'NOTIFY.TEST_REQUESTED',
        entity: 'User',
        entityId: userId,
        entityLabel: 'Test alert',
        meta: { devices, notificationIds: ids },
      });
    });
    this.sender.kick();
    return { notificationIds: ids, devices };
  }
}
