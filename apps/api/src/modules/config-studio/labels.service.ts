/**
 * @file labels.service.ts
 * @module config-studio
 *
 * Tenant label overrides per locale (SYSTEM_DESIGN §5.4 "Labels & language", ADR-032). The web
 * app's built-in dictionaries are the defaults; only overrides are stored and every screen gets
 * them in `GET /config/snapshot`. Writes audit CONFIG.LABEL_SET / LABEL_RESET in the same
 * transaction, append config_history (entity LabelOverride, `{locale,key,text}`) and bump the
 * config version so open screens refetch.
 */
import { Injectable } from '@nestjs/common';
import { LabelErrorCode, type LabelOverride, type SetLabel } from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { RequestContext } from '../../common/context/request-context.js';
import { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';
import { diff } from '../audit/audit-diff.js';
import { AuditService } from '../audit/audit.service.js';
import { ConfigChangeService } from '../config/config-change.service.js';
import { type RollbackOptions, conflict, notFound } from './studio-common.js';

type LabelRow = {
  locale: string;
  key: string;
  text: string;
  updatedAt: Date;
  updatedByUser: { name: string } | null;
};

function toLabel(r: LabelRow): LabelOverride {
  return {
    locale: r.locale,
    key: r.key,
    text: r.text,
    updatedAt: r.updatedAt.toISOString(),
    updatedByName: r.updatedByUser?.name ?? null,
  };
}

const LABEL_INCLUDE = { updatedByUser: { select: { name: true } } } as const;

/** Label override administration. */
@Injectable()
export class LabelsService {
  /**
   * @param db      - Tenant-scoped client.
   * @param audit   - Audit writer.
   * @param changes - Config change wrapper.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    private readonly changes: ConfigChangeService,
  ) {}

  /**
   * @param locale - Optional locale filter.
   * @returns Overrides ordered by locale and key.
   */
  async list(locale?: string): Promise<LabelOverride[]> {
    const rows = await this.db.client.labelOverride.findMany({
      where: locale ? { locale } : {},
      include: LABEL_INCLUDE,
      orderBy: [{ locale: 'asc' }, { key: 'asc' }],
    });
    return rows.map(toLabel);
  }

  /**
   * Sets one override.
   *
   * @throws 409 LABEL_UNCHANGED.
   * @sideeffect Audit CONFIG.LABEL_SET (or CONFIG.ROLLED_BACK); history CREATED/UPDATED; bump.
   */
  async set(body: SetLabel, rollback: RollbackOptions | null = null): Promise<LabelOverride> {
    const userId = RequestContext.get().principal?.userId ?? null;
    await this.changes.apply(async (tx, change) => {
      const row = await tx.labelOverride.findFirst({ where: { locale: body.locale, key: body.key } });
      if (row && row.text === body.text) throw conflict(LabelErrorCode.LABEL_UNCHANGED, 'This text is already set.');
      const id = row?.id ?? uuidv7();
      if (row) {
        await tx.labelOverride.update({ where: { id }, data: { text: body.text, updatedBy: userId } });
      } else {
        await tx.labelOverride.create({
          data: { id, tenantId: change.tenantId, locale: body.locale, key: body.key, text: body.text, updatedBy: userId },
        });
      }
      await this.audit.record(tx, {
        action: rollback ? 'CONFIG.ROLLED_BACK' : 'CONFIG.LABEL_SET',
        entity: 'LabelOverride',
        entityId: id,
        entityLabel: `Label ${body.locale}:${body.key}`,
        changes: diff({ text: row?.text ?? null }, { text: body.text }),
        reason: rollback?.reason ?? null,
        meta: { locale: body.locale, key: body.key },
      });
      await change.history({
        entity: 'LabelOverride',
        entityId: id,
        version: 0,
        action: rollback ? 'ROLLED_BACK' : row ? 'UPDATED' : 'CREATED',
        before: row ? { locale: row.locale, key: row.key, text: row.text } : null,
        after: { locale: body.locale, key: body.key, text: body.text },
        reason: rollback?.reason ?? null,
        rollbackOfId: rollback?.rollbackOfId ?? null,
      });
      change.bump();
    });
    const saved = await this.db.client.labelOverride.findFirst({
      where: { locale: body.locale, key: body.key },
      include: LABEL_INCLUDE,
    });
    if (!saved) throw notFound(LabelErrorCode.LABEL_NOT_FOUND, 'This label override was not found.');
    return toLabel(saved);
  }

  /**
   * Removes an override (back to the built-in text).
   *
   * @throws 404 LABEL_NOT_FOUND.
   * @sideeffect Audit CONFIG.LABEL_RESET (or CONFIG.ROLLED_BACK); history DELETED; bump.
   */
  async reset(locale: string, key: string, rollback: RollbackOptions | null = null): Promise<void> {
    await this.changes.apply(async (tx, change) => {
      const row = await tx.labelOverride.findFirst({ where: { locale, key } });
      if (!row) throw notFound(LabelErrorCode.LABEL_NOT_FOUND, 'This label has no override.');
      await tx.labelOverride.delete({ where: { id: row.id } });
      await this.audit.record(tx, {
        action: rollback ? 'CONFIG.ROLLED_BACK' : 'CONFIG.LABEL_RESET',
        entity: 'LabelOverride',
        entityId: row.id,
        entityLabel: `Label ${locale}:${key}`,
        changes: diff({ text: row.text }, { text: null }),
        reason: rollback?.reason ?? null,
        meta: { locale, key },
      });
      await change.history({
        entity: 'LabelOverride',
        entityId: row.id,
        version: 0,
        action: rollback ? 'ROLLED_BACK' : 'DELETED',
        before: { locale, key, text: row.text },
        after: null,
        reason: rollback?.reason ?? null,
        rollbackOfId: rollback?.rollbackOfId ?? null,
      });
      change.bump();
    });
  }
}
