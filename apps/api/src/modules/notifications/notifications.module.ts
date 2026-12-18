/**
 * @file notifications.module.ts
 * @module notifications
 *
 * Notification router, sender, Web Push, inbox and their admin routes (ROADMAP Step 5,
 * ADR-034). Global so visits, approvals and maintenance jobs can route events without import
 * cycles (the router depends only on the scheduler and the SSE hub, both global).
 */
import { Global, Module } from '@nestjs/common';
import { InboxService } from './inbox.service.js';
import { NotificationRouter } from './notification-router.service.js';
import { NotificationSender } from './notification-sender.service.js';
import {
  ChannelsController,
  InboxController,
  NotificationRulesController,
  NotificationTemplatesController,
  PushAdminController,
  PushController,
} from './notifications.controller.js';
import { NotificationsAdminService } from './notifications-admin.service.js';
import { PushService } from './push.service.js';

/** Notifications module. */
@Global()
@Module({
  controllers: [
    NotificationRulesController,
    NotificationTemplatesController,
    ChannelsController,
    PushAdminController,
    InboxController,
    PushController,
  ],
  providers: [NotificationRouter, NotificationSender, PushService, InboxService, NotificationsAdminService],
  exports: [NotificationRouter, NotificationSender, PushService],
})
export class NotificationsModule {}
