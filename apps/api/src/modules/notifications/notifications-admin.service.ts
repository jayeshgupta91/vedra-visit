/**
 * @file notifications-admin.service.ts
 * @module notifications
 *
 * Config Studio administration of notification rules, templates and channels (SYSTEM_DESIGN
 * §5.8, ROADMAP Step 5, contracts/notifications.ts). Same pattern as the other versioned config
 * entities (badge-templates.service.ts): every write runs in ConfigChangeService.apply with a
 * config_history row, a CONFIG.* audit record in the same transaction and a config version bump.
 *
 * Channel credentials are encrypted with ConfigCrypto (AES-256-GCM) and never returned, logged,
 * put into history or into audit `changes` (only "secrets changed: yes/no").
 */
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  type ChannelConfig,
  type ChannelConfigUpdate,
  NOTIFICATION_CHANNELS,
  type NotificationChannel,
  NotificationErrorCode,
  type NotificationRule,
  type NotificationRuleDefinition,
  type NotificationRuleUpsert,
  NotificationRuleUpsertSchema,
  type NotificationTemplate,
  type NotificationTemplateUpsert,
  NotificationTemplateUpsertSchema,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { diff } from '../audit/audit-diff.js';
import { AuditService } from '../audit/audit.service.js';
import { type ConfigChange, ConfigChangeService } from '../config/config-change.service.js';
import { ConfigCrypto } from '../config/config-crypto.js';
import { conflict, isUniqueViolation, notFound, sameJson } from '../config-studio/studio-common.js';
import { PushService } from './push.service.js';

const BUILT_IN = new Set<NotificationChannel>(['PUSH', 'IN_APP_RING', 'IN_APP', 'GUARD_CALL', 'CONSOLE']);

function ruleOf(row: {
  id: string;
  name: string;
  event: string;
  recipient: string;
  definition: unknown;
  isActive: boolean;
  version: number;
  updatedAt: Date;
}): NotificationRule {
  return {
    id: row.id,
    name: row.name,
    event: row.event as NotificationRule['event'],
    recipient: row.recipient,
    definition: row.definition as NotificationRuleDefinition,
    isActive: row.isActive,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function ruleSnapshot(r: { name: string; event: string; recipient: string; definition: unknown; isActive: boolean }) {
  return { name: r.name, event: r.event, recipient: r.recipient, definition: r.definition, isActive: r.isActive };
}

/** A ladder as text for audit `changes` (no JSON blobs in the trail). */
function ladderText(def: unknown): string {
  const ladder = (def as NotificationRuleDefinition | null)?.ladder ?? [];
  return ladder.map((s) => `+${s.afterMinutes}m:${s.action ?? (s.channels ?? []).join('+')}`).join(' ');
}

function templateOf(row: {
  id: string;
  event: string;
  channel: string;
  locale: string;
  title: string;
  body: string;
  isActive: boolean;
  version: number;
  updatedAt: Date;
}): NotificationTemplate {
  return {
    id: row.id,
    event: row.event as NotificationTemplate['event'],
    channel: row.channel as NotificationTemplate['channel'],
    locale: row.locale,
    title: row.title,
    body: row.body,
    isActive: row.isActive,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Rules, templates and channels administration. */
@Injectable()
export class NotificationsAdminService {
  /**
   * @param db      - Tenant-scoped client.
   * @param audit   - Audit writer.
   * @param changes - Config change wrapper (history + bump).
   * @param crypto  - Channel secret encryption.
   * @param push    - Whether VAPID keys exist (PUSH availability).
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    private readonly changes: ConfigChangeService,
    @Inject(ConfigCrypto) private readonly crypto: ConfigCrypto,
    private readonly push: PushService,
  ) {}

  /* ------------------------------------------------------------------------------ rules -- */

  /** @returns All rules by event and name. */
  async listRules(): Promise<NotificationRule[]> {
    const rows = await this.db.client.notificationRule.findMany({ orderBy: [{ event: 'asc' }, { name: 'asc' }] });
    return rows.map(ruleOf);
  }

  /**
   * Creates an active rule (version 1).
   *
   * @throws 409 NOTIFICATION_RULE_NAME_TAKEN.
   * @sideeffect Audit CONFIG.NOTIFICATION_RULE_CREATED; history CREATED; bump.
   */
  async createRule(input: NotificationRuleUpsert): Promise<NotificationRule> {
    const body = NotificationRuleUpsertSchema.parse(input);
    const id = uuidv7();
    await this.write(async (tx, change) => {
      await tx.notificationRule.create({
        data: {
          id,
          tenantId: change.tenantId,
          name: body.name,
          event: body.event,
          recipient: body.recipient,
          definition: body.definition as Prisma.InputJsonValue,
          version: 1,
          updatedBy: RequestContext.get().principal?.userId ?? null,
        },
      });
      await this.audit.record(tx, {
        action: 'CONFIG.NOTIFICATION_RULE_CREATED',
        entity: 'NotificationRule',
        entityId: id,
        entityLabel: `Notification rule ${body.name}`,
        changes: diff(null, { name: body.name, event: body.event, recipient: body.recipient, ladder: ladderText(body.definition) }),
        meta: { version: 1 },
      });
      await change.history({ entity: 'NotificationRule', entityId: id, version: 1, action: 'CREATED', after: ruleSnapshot({ ...body, isActive: true }) });
      change.bump();
    });
    return ruleOf(await this.loadRule(id));
  }

  /**
   * Saves a rule (version + 1). Running ladders keep the rung tasks already scheduled.
   *
   * @throws 404; 409 NOTIFICATION_RULE_NAME_TAKEN / NOTIFICATION_RULE_UNCHANGED.
   * @sideeffect Audit CONFIG.NOTIFICATION_RULE_UPDATED; history UPDATED; bump.
   */
  async updateRule(id: string, input: NotificationRuleUpsert): Promise<NotificationRule> {
    const body = NotificationRuleUpsertSchema.parse(input);
    await this.write(async (tx, change) => {
      const row = await this.loadRule(id, tx);
      if (sameJson(ruleSnapshot(row), ruleSnapshot({ ...body, isActive: row.isActive }))) {
        throw conflict(NotificationErrorCode.NOTIFICATION_RULE_UNCHANGED, 'Nothing was changed.');
      }
      const version = row.version + 1;
      await tx.notificationRule.update({
        where: { id },
        data: {
          name: body.name,
          event: body.event,
          recipient: body.recipient,
          definition: body.definition as Prisma.InputJsonValue,
          version,
          updatedBy: RequestContext.get().principal?.userId ?? null,
        },
      });
      await this.audit.record(tx, {
        action: 'CONFIG.NOTIFICATION_RULE_UPDATED',
        entity: 'NotificationRule',
        entityId: id,
        entityLabel: `Notification rule ${body.name}`,
        changes: diff(
          { name: row.name, event: row.event, recipient: row.recipient, ladder: ladderText(row.definition) },
          { name: body.name, event: body.event, recipient: body.recipient, ladder: ladderText(body.definition) },
        ),
        meta: { version, previousVersion: row.version },
      });
      await change.history({
        entity: 'NotificationRule',
        entityId: id,
        version,
        action: 'UPDATED',
        before: ruleSnapshot(row),
        after: ruleSnapshot({ ...body, isActive: row.isActive }),
      });
      change.bump();
    });
    return ruleOf(await this.loadRule(id));
  }

  /**
   * Activates / deactivates a rule.
   *
   * @throws 404; 409 NOTIFICATION_RULE_UNCHANGED.
   * @sideeffect Audit CONFIG.NOTIFICATION_RULE_ACTIVATED / DEACTIVATED; history UPDATED; bump.
   */
  async setRuleStatus(id: string, isActive: boolean): Promise<NotificationRule> {
    await this.write(async (tx, change) => {
      const row = await this.loadRule(id, tx);
      if (row.isActive === isActive) throw conflict(NotificationErrorCode.NOTIFICATION_RULE_UNCHANGED, 'Nothing was changed.');
      await tx.notificationRule.update({ where: { id }, data: { isActive } });
      await this.audit.record(tx, {
        action: isActive ? 'CONFIG.NOTIFICATION_RULE_ACTIVATED' : 'CONFIG.NOTIFICATION_RULE_DEACTIVATED',
        entity: 'NotificationRule',
        entityId: id,
        entityLabel: `Notification rule ${row.name}`,
        changes: diff({ isActive: row.isActive }, { isActive }),
      });
      await change.history({
        entity: 'NotificationRule',
        entityId: id,
        version: row.version,
        action: 'UPDATED',
        before: ruleSnapshot(row),
        after: ruleSnapshot({ ...row, isActive }),
      });
      change.bump();
    });
    return ruleOf(await this.loadRule(id));
  }

  private async loadRule(id: string, tx: Pick<TenantTx, 'notificationRule'> = this.db.client) {
    const row = await tx.notificationRule.findFirst({ where: { id } });
    if (!row) throw notFound(NotificationErrorCode.NOTIFICATION_RULE_NOT_FOUND, 'This notification rule no longer exists.');
    return row;
  }

  private async write(work: (tx: TenantTx, change: ConfigChange) => Promise<void>): Promise<void> {
    try {
      return await this.changes.apply(work);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw conflict(NotificationErrorCode.NOTIFICATION_RULE_NAME_TAKEN, 'Another rule already has this name.');
      }
      throw err;
    }
  }

  /* -------------------------------------------------------------------------- templates -- */

  /** @returns All templates by event, channel, locale. */
  async listTemplates(): Promise<NotificationTemplate[]> {
    const rows = await this.db.client.notificationTemplate.findMany({
      orderBy: [{ event: 'asc' }, { channel: 'asc' }, { locale: 'asc' }],
    });
    return rows.map(templateOf);
  }

  /**
   * Creates or replaces the template of an event + channel + locale.
   *
   * @throws 400 VALIDATION_FAILED for unknown placeholders (schema); 409 NOTIFICATION_TEMPLATE_UNCHANGED.
   * @sideeffect Audit CONFIG.NOTIFICATION_TEMPLATE_SET; history CREATED/UPDATED; bump.
   */
  async setTemplate(input: NotificationTemplateUpsert): Promise<NotificationTemplate> {
    const body = NotificationTemplateUpsertSchema.parse(input);
    const id = await this.changes.apply(async (tx, change) => {
      const row = await tx.notificationTemplate.findFirst({
        where: { event: body.event, channel: body.channel, locale: body.locale },
      });
      const after = { title: body.title, body: body.body, isActive: body.isActive };
      if (row && sameJson({ title: row.title, body: row.body, isActive: row.isActive }, after)) {
        throw conflict(NotificationErrorCode.NOTIFICATION_TEMPLATE_UNCHANGED, 'Nothing was changed.');
      }
      const version = row ? row.version + 1 : 1;
      const userId = RequestContext.get().principal?.userId ?? null;
      const tid = row?.id ?? uuidv7();
      if (row) {
        await tx.notificationTemplate.update({ where: { id: row.id }, data: { ...after, version, updatedBy: userId } });
      } else {
        await tx.notificationTemplate.create({
          data: { id: tid, tenantId: change.tenantId, event: body.event, channel: body.channel, locale: body.locale, ...after, version, updatedBy: userId },
        });
      }
      const label = `Template ${body.event}/${body.channel}/${body.locale}`;
      await this.audit.record(tx, {
        action: 'CONFIG.NOTIFICATION_TEMPLATE_SET',
        entity: 'NotificationTemplate',
        entityId: tid,
        entityLabel: label,
        // Template text is configuration, not personal data (placeholders are whitelisted).
        changes: diff(row ? { title: row.title, body: row.body, isActive: row.isActive } : null, after),
        meta: { version },
      });
      await change.history({
        entity: 'NotificationTemplate',
        entityId: tid,
        version,
        action: row ? 'UPDATED' : 'CREATED',
        before: row ? { event: row.event, channel: row.channel, locale: row.locale, title: row.title, body: row.body, isActive: row.isActive } : null,
        after: { event: body.event, channel: body.channel, locale: body.locale, ...after },
      });
      change.bump();
      return tid;
    });
    const saved = await this.db.client.notificationTemplate.findFirst({ where: { id } });
    if (!saved) throw notFound(NotificationErrorCode.NOTIFICATION_TEMPLATE_NOT_FOUND, 'Template not found.');
    return templateOf(saved);
  }

  /**
   * Deletes a template (the built-in text applies again).
   *
   * @throws 404 NOTIFICATION_TEMPLATE_NOT_FOUND.
   * @sideeffect Audit CONFIG.NOTIFICATION_TEMPLATE_RESET; history DELETED; bump.
   */
  async deleteTemplate(id: string): Promise<void> {
    await this.changes.apply(async (tx, change) => {
      const row = await tx.notificationTemplate.findFirst({ where: { id } });
      if (!row) throw notFound(NotificationErrorCode.NOTIFICATION_TEMPLATE_NOT_FOUND, 'Template not found.');
      // Notifications keep their template_id only as a hint (FK SET NULL), so deleting is safe.
      await tx.notificationTemplate.delete({ where: { id } });
      await this.audit.record(tx, {
        action: 'CONFIG.NOTIFICATION_TEMPLATE_RESET',
        entity: 'NotificationTemplate',
        entityId: id,
        entityLabel: `Template ${row.event}/${row.channel}/${row.locale}`,
        changes: diff({ title: row.title, body: row.body }, null),
      });
      await change.history({
        entity: 'NotificationTemplate',
        entityId: id,
        version: row.version,
        action: 'DELETED',
        before: { event: row.event, channel: row.channel, locale: row.locale, title: row.title, body: row.body, isActive: row.isActive },
      });
      change.bump();
    });
  }

  /* --------------------------------------------------------------------------- channels -- */

  /** @returns Every channel (built-in ones default on, paid ones off), secrets never included. */
  async listChannels(): Promise<ChannelConfig[]> {
    const rows = await this.db.client.channelConfig.findMany();
    return NOTIFICATION_CHANNELS.map((channel) => {
      const row = rows.find((r) => r.channel === channel);
      return {
        channel,
        isEnabled: row ? row.isEnabled : BUILT_IN.has(channel),
        settings: ((row?.settings ?? {}) as Record<string, unknown>),
        hasSecrets: !!row?.secretsEnc,
        available: channel === 'PUSH' ? this.push.enabled : BUILT_IN.has(channel),
        version: row?.version ?? 0,
      };
    });
  }

  /**
   * Switches a channel and stores its settings / encrypted credentials.
   *
   * @param channel - Channel code.
   * @param body    - Switch, settings, secrets (null = remove, omitted = keep).
   * @returns The channel.
   * @sideeffect Audit CONFIG.CHANNEL_UPDATED (secrets as a yes/no flag); history; bump.
   */
  async updateChannel(channel: NotificationChannel, body: ChannelConfigUpdate): Promise<ChannelConfig> {
    await this.changes.apply(async (tx, change) => {
      const row = await tx.channelConfig.findFirst({ where: { channel } });
      const settings = body.settings ?? {};
      const secretsChanged = body.secrets !== undefined;
      const before = {
        isEnabled: row ? row.isEnabled : BUILT_IN.has(channel),
        settings: (row?.settings ?? {}) as Record<string, unknown>,
      };
      if (!secretsChanged && sameJson(before, { isEnabled: body.isEnabled, settings })) {
        throw conflict('CHANNEL_UNCHANGED', 'Nothing was changed.');
      }
      const aad = `${change.tenantId.toLowerCase()}|channel|${channel}`;
      const secrets = secretsChanged
        ? body.secrets
          ? { secretsEnc: this.crypto.encrypt(body.secrets, aad), secretsKeyId: 'v1' }
          : { secretsEnc: null, secretsKeyId: null }
        : {};
      const version = (row?.version ?? 0) + 1;
      const userId = RequestContext.get().principal?.userId ?? null;
      const data = { isEnabled: body.isEnabled, settings: settings as Prisma.InputJsonValue, version, updatedBy: userId, ...secrets };
      const id = row?.id ?? uuidv7();
      if (row) await tx.channelConfig.update({ where: { id }, data });
      else await tx.channelConfig.create({ data: { id, tenantId: change.tenantId, channel, ...data } });
      await this.audit.record(tx, {
        action: 'CONFIG.CHANNEL_UPDATED',
        entity: 'ChannelConfig',
        entityId: id,
        entityLabel: `Channel ${channel}`,
        changes: diff(
          { ...before, secrets: row?.secretsEnc ? 'set' : 'none' },
          { isEnabled: body.isEnabled, settings, secrets: secretsChanged ? (body.secrets ? 'replaced' : 'none') : row?.secretsEnc ? 'set' : 'none' },
        ),
        meta: { version, secretsChanged },
      });
      await change.history({
        entity: 'ChannelConfig',
        entityId: id,
        version,
        action: row ? 'UPDATED' : 'CREATED',
        before: row ? before : null,
        // Never the credentials themselves (ADR-029 marker).
        after: { isEnabled: body.isEnabled, settings, secrets: secretsChanged && body.secrets ? { encrypted: true } : null },
      });
      change.bump();
    });
    const list = await this.listChannels();
    const out = list.find((c) => c.channel === channel);
    if (!out) throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Unknown channel.');
    return out;
  }
}
