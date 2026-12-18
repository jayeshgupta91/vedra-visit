/**
 * @file notifications.controller.ts
 * @module notifications
 *
 * Notification routes (ROADMAP Step 5, contracts/notifications.ts). Thin: Zod DTOs, permission
 * decorators, logic in the services.
 *
 *   GET    /admin/notification-rules              config.manage
 *   POST   /admin/notification-rules              config.manage   CONFIG.NOTIFICATION_RULE_CREATED
 *   PUT    /admin/notification-rules/:id          config.manage   CONFIG.NOTIFICATION_RULE_UPDATED
 *   POST   /admin/notification-rules/:id/status   config.manage   CONFIG.NOTIFICATION_RULE_(DE)ACTIVATED
 *   GET    /admin/notification-templates          config.manage
 *   PUT    /admin/notification-templates          config.manage   CONFIG.NOTIFICATION_TEMPLATE_SET
 *   DELETE /admin/notification-templates/:id      config.manage   CONFIG.NOTIFICATION_TEMPLATE_RESET
 *   GET    /admin/channels                        config.manage
 *   PUT    /admin/channels/:channel               config.manage   CONFIG.CHANNEL_UPDATED
 *   GET    /admin/push/readiness                  user.manage | config.manage
 *   GET    /notifications                         signed in (own inbox)
 *   POST   /notifications/:id/read                signed in       NOTIFY.MARKED_READ
 *   POST   /notifications/read-all                signed in       NOTIFY.MARKED_READ
 *   GET    /push/public-key                       signed in
 *   GET    /push/subscriptions                    signed in
 *   POST   /push/subscriptions                    signed in       NOTIFY.DEVICE_SUBSCRIBED
 *   DELETE /push/subscriptions                    signed in       NOTIFY.DEVICE_UNSUBSCRIBED
 *   POST   /push/test                             signed in       NOTIFY.TEST_REQUESTED
 */
import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import {
  type ChannelConfig,
  ChannelConfigUpdateSchema,
  NOTIFICATION_CHANNELS,
  type NotificationChannel,
  type NotificationPage,
  NotificationQuerySchema,
  type NotificationRule,
  NotificationRuleStatusSchema,
  NotificationRuleUpsertSchema,
  type NotificationTemplate,
  NotificationTemplateUpsertSchema,
  type PushDevice,
  type PushPublicKey,
  type PushReadiness,
  PushSubscribeSchema,
  type PushTestResult,
  PushUnsubscribeSchema,
} from '@entrygate/shared';
import { z } from 'zod';
import { RequireAnyPermission, RequirePermission } from '../../common/auth/auth.decorators.js';
import { UuidParam } from '../../common/validation/uuid-param.js';
import { ZodValidationPipe, createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { InboxService } from './inbox.service.js';
import { NotificationsAdminService } from './notifications-admin.service.js';
import { PushService } from './push.service.js';

class RuleUpsertDto extends createZodDto(NotificationRuleUpsertSchema) {}
class RuleStatusDto extends createZodDto(NotificationRuleStatusSchema) {}
class TemplateUpsertDto extends createZodDto(NotificationTemplateUpsertSchema) {}
class ChannelUpdateDto extends createZodDto(ChannelConfigUpdateSchema) {}
class InboxQueryDto extends createZodDto(NotificationQuerySchema) {}
class SubscribeDto extends createZodDto(PushSubscribeSchema) {}
class UnsubscribeDto extends createZodDto(PushUnsubscribeSchema) {}

const CHANNEL_PIPE = new ZodValidationPipe(z.enum(NOTIFICATION_CHANNELS));

/** Notification rules. */
@Controller('admin/notification-rules')
@RequirePermission('config.manage')
export class NotificationRulesController {
  /** @param admin - Service. */
  constructor(private readonly admin: NotificationsAdminService) {}

  /** @returns All rules. */
  @Get()
  async list(): Promise<{ items: NotificationRule[] }> {
    return { items: await this.admin.listRules() };
  }

  /** @returns The new rule. */
  @Post()
  create(@Body() body: RuleUpsertDto): Promise<NotificationRule> {
    return this.admin.createRule(body);
  }

  /** @returns The saved rule (version + 1). */
  @Put(':id')
  update(@Param('id', UuidParam) id: string, @Body() body: RuleUpsertDto): Promise<NotificationRule> {
    return this.admin.updateRule(id, body);
  }

  /** @returns The rule after (de)activation. */
  @Post(':id/status')
  @HttpCode(200)
  status(@Param('id', UuidParam) id: string, @Body() body: RuleStatusDto): Promise<NotificationRule> {
    return this.admin.setRuleStatus(id, body.isActive);
  }
}

/** Notification templates. */
@Controller('admin/notification-templates')
@RequirePermission('config.manage')
export class NotificationTemplatesController {
  /** @param admin - Service. */
  constructor(private readonly admin: NotificationsAdminService) {}

  /** @returns All templates. */
  @Get()
  async list(): Promise<{ items: NotificationTemplate[] }> {
    return { items: await this.admin.listTemplates() };
  }

  /** @returns The stored template. */
  @Put()
  set(@Body() body: TemplateUpsertDto): Promise<NotificationTemplate> {
    return this.admin.setTemplate(body);
  }

  /** Back to the built-in text (204). */
  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', UuidParam) id: string): Promise<void> {
    await this.admin.deleteTemplate(id);
  }
}

/** Delivery channels. */
@Controller('admin/channels')
@RequirePermission('config.manage')
export class ChannelsController {
  /** @param admin - Service. */
  constructor(private readonly admin: NotificationsAdminService) {}

  /** @returns Every channel. */
  @Get()
  async list(): Promise<{ items: ChannelConfig[] }> {
    return { items: await this.admin.listChannels() };
  }

  /** @returns The channel after the update. */
  @Put(':channel')
  update(
    @Param('channel', CHANNEL_PIPE) channel: NotificationChannel,
    @Body() body: ChannelUpdateDto,
  ): Promise<ChannelConfig> {
    return this.admin.updateChannel(channel, body);
  }
}

/** Push readiness for admins (§6.3). */
@Controller('admin/push')
@RequireAnyPermission('user.manage', 'config.manage')
export class PushAdminController {
  /** @param push - Service. */
  constructor(private readonly push: PushService) {}

  /** @returns Approvers and their devices. */
  @Get('readiness')
  async readiness(): Promise<{ items: PushReadiness[] }> {
    return { items: await this.push.readiness() };
  }
}

/** The signed-in user's inbox. */
@Controller('notifications')
export class InboxController {
  /** @param inbox - Service. */
  constructor(private readonly inbox: InboxService) {}

  /** @returns One page, newest first. */
  @Get()
  list(@Query() query: InboxQueryDto): Promise<NotificationPage> {
    return this.inbox.list(query);
  }

  /** Marks everything read. */
  @Post('read-all')
  @HttpCode(200)
  readAll(): Promise<{ count: number }> {
    return this.inbox.readAll();
  }

  /** Marks one read (204). */
  @Post(':id/read')
  @HttpCode(204)
  async read(@Param('id', UuidParam) id: string): Promise<void> {
    await this.inbox.markRead(id);
  }
}

/** Web Push device registration. */
@Controller('push')
export class PushController {
  /**
   * @param push  - Device registry.
   * @param inbox - Test alert.
   */
  constructor(
    private readonly push: PushService,
    private readonly inbox: InboxService,
  ) {}

  /** @returns The VAPID public key (or disabled). */
  @Get('public-key')
  publicKey(): PushPublicKey {
    return this.push.publicKey();
  }

  /** @returns The caller's devices. */
  @Get('subscriptions')
  async devices(): Promise<{ items: PushDevice[] }> {
    return { items: await this.push.devices() };
  }

  /** @returns The registered device. */
  @Post('subscriptions')
  subscribe(@Body() body: SubscribeDto, @Headers('user-agent') userAgent?: string): Promise<PushDevice> {
    return this.push.subscribe(body, userAgent ?? null);
  }

  /** Removes a device (204). */
  @Delete('subscriptions')
  @HttpCode(204)
  async unsubscribe(@Body() body: UnsubscribeDto): Promise<void> {
    await this.push.unsubscribe(body.endpoint);
  }

  /** @returns The queued test notifications. */
  @Post('test')
  @HttpCode(202)
  test(): Promise<PushTestResult> {
    return this.inbox.test();
  }
}
