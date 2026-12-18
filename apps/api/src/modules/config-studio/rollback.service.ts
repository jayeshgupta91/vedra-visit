/**
 * @file rollback.service.ts
 * @module config-studio
 *
 * `POST /admin/config/rollback` (SYSTEM_DESIGN §5.9 "History & rollback", ADR-032): restores the
 * state a config_history row recorded (its `after`; a deletion restores "no override"). The
 * restore is itself a normal change, so it gets a new history row with action ROLLED_BACK,
 * `rollback_of_id` = the source row and the mandatory reason, plus a CONFIG.ROLLED_BACK audit
 * record in the same transaction; nothing in history is ever edited (append-only table).
 *
 * Supported: ConfigEntry (registry overrides, not secrets), CheckinFlow, BadgeTemplate,
 * LabelOverride. Forms go back by loading an old version into the draft and publishing.
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigErrorCode, type ConfigHistoryItem, type ConfigRollback, type ConfigScopeType } from '@entrygate/shared';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';
import { ConfigService, canRollback, isEncryptedMarker, toHistoryItem } from '../config/config.service.js';
import { BadgeTemplatesService } from './badge-templates.service.js';
import { CheckinFlowsService } from './checkin-flows.service.js';
import { LabelsService } from './labels.service.js';

/** Config rollback. */
@Injectable()
export class RollbackService {
  /**
   * @param db     - Tenant-scoped client.
   * @param config - Registry overrides.
   * @param flows  - Check-in flows.
   * @param badges - Badge templates.
   * @param labels - Label overrides.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly config: ConfigService,
    private readonly flows: CheckinFlowsService,
    private readonly badges: BadgeTemplatesService,
    private readonly labels: LabelsService,
  ) {}

  /**
   * Restores one history row.
   *
   * @param body - History id + reason.
   * @returns The new ROLLED_BACK history row.
   * @throws 404 CONFIG_HISTORY_NOT_FOUND; 400 CONFIG_SECRET_NOT_RESTORABLE / ROLLBACK_NOT_SUPPORTED;
   *         plus the target's own 404/409 (e.g. CONFIG_UNCHANGED when already in that state).
   */
  async rollback(body: ConfigRollback): Promise<{ history: ConfigHistoryItem }> {
    const row = await this.db.client.configHistory.findFirst({ where: { id: body.historyId } });
    if (!row) {
      throw new AppException(HttpStatus.NOT_FOUND, ConfigErrorCode.CONFIG_HISTORY_NOT_FOUND, 'This history entry was not found.');
    }
    const after = (row.after ?? null) as Record<string, unknown> | null;
    if (row.entity === 'ConfigEntry' && after !== null && isEncryptedMarker(after.value)) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        ConfigErrorCode.CONFIG_SECRET_NOT_RESTORABLE,
        'Secrets are not kept in history; enter the value again.',
      );
    }
    if (!canRollback(row)) {
      throw new AppException(HttpStatus.BAD_REQUEST, ConfigErrorCode.ROLLBACK_NOT_SUPPORTED, 'This change cannot be rolled back.');
    }
    const options = { rollbackOfId: row.id, reason: body.reason };
    switch (row.entity) {
      case 'ConfigEntry': {
        const scope = { scopeType: row.scopeType as ConfigScopeType, scopeId: row.scopeId ?? undefined };
        const write = {
          auditAction: 'CONFIG.ROLLED_BACK' as const,
          historyAction: 'ROLLED_BACK' as const,
          rollbackOfId: row.id,
          reason: body.reason,
        };
        // configKey is non-null for ConfigEntry rows (DB CHECK, verified by canRollback).
        const key = row.configKey as string;
        if (after === null) await this.config.reset(key, scope, write);
        else await this.config.set(key, { ...scope, value: after.value }, write);
        break;
      }
      case 'CheckinFlow':
        await this.flows.rollbackTo(row.entityId, after ?? {}, options);
        break;
      case 'BadgeTemplate':
        await this.badges.rollbackTo(row.entityId, after ?? {}, options);
        break;
      case 'LabelOverride': {
        const source = (after ?? row.before) as { locale: string; key: string; text?: string };
        if (after === null) await this.labels.reset(source.locale, source.key, options);
        else await this.labels.set({ locale: source.locale, key: source.key, text: String(after.text) }, options);
        break;
      }
    }
    const created = await this.db.client.configHistory.findFirst({
      where: { rollbackOfId: row.id },
      orderBy: { id: 'desc' },
    });
    // The restore above wrote it in its transaction; absence would be a bug.
    if (!created) throw new Error('Rollback history row missing');
    return { history: toHistoryItem(created) };
  }
}
