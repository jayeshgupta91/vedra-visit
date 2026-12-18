/**
 * @file badge-templates.service.ts
 * @module config-studio
 *
 * Badge templates (SYSTEM_DESIGN §5.4, ROADMAP Step 3, ADR-032): admin CRUD, the tenant default,
 * activation, and `GET /badge-template` for printing (the visitor type's template, else the
 * tenant default, else the built-in layout).
 *
 * Invariants (DB + service): one default per tenant (partial unique index), the default is
 * active, names are unique per tenant. Every save bumps the template's own version and writes
 * the full template to config_history (so rollback can restore it), audits CONFIG.BADGE_TEMPLATE_*
 * in the same transaction and bumps the tenant config version.
 */
import { Injectable } from '@nestjs/common';
import {
  BadgeErrorCode,
  type BadgeDefinition,
  BadgeDefinitionSchema,
  type BadgeTemplate,
  type BadgeTemplateUpsert,
  DEFAULT_BADGE_DEFINITION,
  type PrintBadgeTemplate,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { type BadgeTemplate as BadgeRow, Prisma } from '../../generated/prisma/client.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { RequestContext } from '../../common/context/request-context.js';
import { diff } from '../audit/audit-diff.js';
import { AuditService } from '../audit/audit.service.js';
import { type ConfigChange, ConfigChangeService } from '../config/config-change.service.js';
import { type RollbackOptions, badRequest, conflict, isUniqueViolation, notFound, sameJson } from './studio-common.js';

type Paper = BadgeTemplate['paper'];

/** Full JSON of a template for history (restorable). */
function snapshotOf(row: {
  name: string;
  paper: string;
  copies: number;
  definition: unknown;
  isDefault: boolean;
  isActive: boolean;
}): Record<string, unknown> {
  return {
    name: row.name,
    paper: row.paper,
    copies: row.copies,
    definition: row.definition,
    isDefault: row.isDefault,
    isActive: row.isActive,
  };
}

/** Audit-friendly summary (block list as text instead of the JSON). */
function auditView(row: { name: string; paper: string; copies: number; definition: unknown }): Record<string, unknown> {
  const blocks = (row.definition as BadgeDefinition | null)?.blocks ?? [];
  return { name: row.name, paper: row.paper, copies: row.copies, blocks: blocks.map((b) => b.type).join(',') };
}

function toTemplate(row: BadgeRow): BadgeTemplate {
  return {
    id: row.id,
    name: row.name,
    paper: row.paper as Paper,
    copies: row.copies,
    definition: row.definition as unknown as BadgeDefinition,
    isDefault: row.isDefault,
    isActive: row.isActive,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function templateNotFound() {
  return notFound(BadgeErrorCode.BADGE_TEMPLATE_NOT_FOUND, 'This badge template no longer exists.');
}

function nameTaken() {
  return conflict(BadgeErrorCode.BADGE_TEMPLATE_NAME_TAKEN, 'Another badge template already has this name.');
}

/** Badge template administration and print lookup. */
@Injectable()
export class BadgeTemplatesService {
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

  /** @returns All templates, default first. */
  async list(): Promise<BadgeTemplate[]> {
    const rows = await this.db.client.badgeTemplate.findMany({
      orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
    });
    return rows.map(toTemplate);
  }

  private async load(tx: Pick<TenantTx, 'badgeTemplate'>, id: string): Promise<BadgeRow> {
    const row = await tx.badgeTemplate.findFirst({ where: { id } });
    if (!row) throw templateNotFound();
    return row;
  }

  private async write<T>(work: (tx: TenantTx, change: ConfigChange) => Promise<T>): Promise<T> {
    try {
      return await this.changes.apply(work);
    } catch (err) {
      if (isUniqueViolation(err)) throw nameTaken();
      throw err;
    }
  }

  /**
   * Creates an active, non-default template (the first template of a tenant becomes default).
   *
   * @throws 409 BADGE_TEMPLATE_NAME_TAKEN.
   * @sideeffect Audit CONFIG.BADGE_TEMPLATE_CREATED; history CREATED; bump.
   */
  async create(body: BadgeTemplateUpsert): Promise<BadgeTemplate> {
    const userId = RequestContext.get().principal?.userId ?? null;
    const id = await this.write(async (tx, change) => {
      const id = uuidv7();
      const isDefault = (await tx.badgeTemplate.count({ where: { isDefault: true } })) === 0;
      await tx.badgeTemplate.create({
        data: {
          id,
          tenantId: change.tenantId,
          name: body.name,
          paper: body.paper,
          copies: body.copies,
          definition: body.definition as unknown as Prisma.InputJsonValue,
          isDefault,
          isActive: true,
          version: 1,
          updatedBy: userId,
        },
      });
      await this.audit.record(tx, {
        action: 'CONFIG.BADGE_TEMPLATE_CREATED',
        entity: 'BadgeTemplate',
        entityId: id,
        entityLabel: `Badge template ${body.name}`,
        changes: diff(null, auditView(body)),
        meta: { version: 1, isDefault },
      });
      await change.history({
        entity: 'BadgeTemplate',
        entityId: id,
        version: 1,
        action: 'CREATED',
        after: snapshotOf({ ...body, isDefault, isActive: true }),
      });
      change.bump();
      return id;
    });
    return toTemplate(await this.load(this.db.client, id));
  }

  /**
   * Saves a template (version + 1).
   *
   * @throws 404; 409 BADGE_TEMPLATE_NAME_TAKEN / BADGE_TEMPLATE_UNCHANGED.
   * @sideeffect Audit CONFIG.BADGE_TEMPLATE_UPDATED; history UPDATED; bump.
   */
  async update(id: string, body: BadgeTemplateUpsert): Promise<BadgeTemplate> {
    await this.write((tx, change) => this.saveContent(tx, change, id, body, null));
    return toTemplate(await this.load(this.db.client, id));
  }

  private async saveContent(
    tx: TenantTx,
    change: ConfigChange,
    id: string,
    body: BadgeTemplateUpsert,
    rollback: RollbackOptions | null,
  ): Promise<void> {
    const row = await this.load(tx, id);
    if (sameJson(snapshotOf(row), snapshotOf({ ...row, ...body }))) {
      throw conflict(BadgeErrorCode.BADGE_TEMPLATE_UNCHANGED, 'Nothing was changed.');
    }
    const version = row.version + 1;
    await tx.badgeTemplate.update({
      where: { id },
      data: {
        name: body.name,
        paper: body.paper,
        copies: body.copies,
        definition: body.definition as unknown as Prisma.InputJsonValue,
        version,
        updatedBy: RequestContext.get().principal?.userId ?? null,
      },
    });
    await this.audit.record(tx, {
      action: rollback ? 'CONFIG.ROLLED_BACK' : 'CONFIG.BADGE_TEMPLATE_UPDATED',
      entity: 'BadgeTemplate',
      entityId: id,
      entityLabel: `Badge template ${body.name}`,
      changes: diff(auditView(row), auditView(body)),
      reason: rollback?.reason ?? null,
      meta: { version, previousVersion: row.version },
    });
    await change.history({
      entity: 'BadgeTemplate',
      entityId: id,
      version,
      action: rollback ? 'ROLLED_BACK' : 'UPDATED',
      before: snapshotOf(row),
      after: snapshotOf({ ...row, ...body }),
      reason: rollback?.reason ?? null,
      rollbackOfId: rollback?.rollbackOfId ?? null,
    });
    change.bump();
  }

  /**
   * Makes a template the tenant default.
   *
   * @throws 404; 409 BADGE_TEMPLATE_INACTIVE / BADGE_TEMPLATE_UNCHANGED.
   * @sideeffect Audit CONFIG.BADGE_TEMPLATE_DEFAULT_CHANGED; history UPDATED (both rows); bump.
   */
  async makeDefault(id: string): Promise<BadgeTemplate> {
    await this.write(async (tx, change) => {
      const row = await this.load(tx, id);
      if (row.isDefault) throw conflict(BadgeErrorCode.BADGE_TEMPLATE_UNCHANGED, 'This template is already the default.');
      if (!row.isActive) {
        throw conflict(BadgeErrorCode.BADGE_TEMPLATE_INACTIVE, 'Activate the template before making it the default.');
      }
      const previous = await tx.badgeTemplate.findFirst({ where: { isDefault: true } });
      // Clear the old default first: the partial unique index allows one default at a time.
      if (previous) {
        await tx.badgeTemplate.update({ where: { id: previous.id }, data: { isDefault: false } });
        await change.history({
          entity: 'BadgeTemplate',
          entityId: previous.id,
          version: previous.version,
          action: 'UPDATED',
          before: snapshotOf(previous),
          after: snapshotOf({ ...previous, isDefault: false }),
        });
      }
      await tx.badgeTemplate.update({ where: { id }, data: { isDefault: true } });
      await change.history({
        entity: 'BadgeTemplate',
        entityId: id,
        version: row.version,
        action: 'UPDATED',
        before: snapshotOf(row),
        after: snapshotOf({ ...row, isDefault: true }),
      });
      await this.audit.record(tx, {
        action: 'CONFIG.BADGE_TEMPLATE_DEFAULT_CHANGED',
        entity: 'BadgeTemplate',
        entityId: id,
        entityLabel: `Badge template ${row.name}`,
        changes: diff({ defaultTemplate: previous?.name ?? null }, { defaultTemplate: row.name }),
        meta: { previousDefaultId: previous?.id ?? null },
      });
      change.bump();
    });
    return toTemplate(await this.load(this.db.client, id));
  }

  /**
   * Activates or deactivates a template.
   *
   * @throws 404; 409 BADGE_TEMPLATE_IS_DEFAULT (deactivating the default) / BADGE_TEMPLATE_UNCHANGED.
   * @sideeffect Audit CONFIG.BADGE_TEMPLATE_ACTIVATED / DEACTIVATED; history UPDATED; bump.
   */
  async setStatus(id: string, isActive: boolean): Promise<BadgeTemplate> {
    await this.write(async (tx, change) => {
      const row = await this.load(tx, id);
      if (row.isActive === isActive) throw conflict(BadgeErrorCode.BADGE_TEMPLATE_UNCHANGED, 'Nothing was changed.');
      if (!isActive && row.isDefault) {
        throw conflict(BadgeErrorCode.BADGE_TEMPLATE_IS_DEFAULT, 'Make another template the default first.');
      }
      await tx.badgeTemplate.update({ where: { id }, data: { isActive } });
      await this.audit.record(tx, {
        action: isActive ? 'CONFIG.BADGE_TEMPLATE_ACTIVATED' : 'CONFIG.BADGE_TEMPLATE_DEACTIVATED',
        entity: 'BadgeTemplate',
        entityId: id,
        entityLabel: `Badge template ${row.name}`,
        changes: diff({ isActive: row.isActive }, { isActive }),
      });
      await change.history({
        entity: 'BadgeTemplate',
        entityId: id,
        version: row.version,
        action: 'UPDATED',
        before: snapshotOf(row),
        after: snapshotOf({ ...row, isActive }),
      });
      change.bump();
    });
    return toTemplate(await this.load(this.db.client, id));
  }

  /**
   * Restores name, paper, copies and layout from a history row (version + 1).
   *
   * @throws 404; 400 ROLLBACK_NOT_SUPPORTED when the stored layout no longer validates; 409.
   */
  async rollbackTo(id: string, snapshot: Record<string, unknown>, options: RollbackOptions): Promise<void> {
    const definition = BadgeDefinitionSchema.safeParse(snapshot.definition);
    const paper = snapshot.paper as Paper;
    const copies = snapshot.copies;
    if (!definition.success || typeof snapshot.name !== 'string' || typeof copies !== 'number') {
      throw badRequest('ROLLBACK_NOT_SUPPORTED', 'This version can no longer be restored.');
    }
    await this.write((tx, change) =>
      this.saveContent(tx, change, id, { name: snapshot.name as string, paper, copies, definition: definition.data }, options),
    );
  }

  /**
   * The template to print for a visitor type (`GET /badge-template`).
   *
   * @param visitorTypeId - Optional type.
   * @returns Type template → tenant default → built-in layout.
   */
  async forPrinting(visitorTypeId: string | null): Promise<PrintBadgeTemplate> {
    let row: BadgeRow | null = null;
    if (visitorTypeId) {
      const type = await this.db.client.visitorType.findFirst({
        where: { id: visitorTypeId },
        select: { badgeTemplate: true },
      });
      if (type?.badgeTemplate?.isActive) row = type.badgeTemplate;
    }
    row ??= await this.db.client.badgeTemplate.findFirst({ where: { isDefault: true, isActive: true } });
    const def = row ? BadgeDefinitionSchema.safeParse(row.definition) : null;
    if (!row || !def?.success) {
      return { id: null, name: 'Standard badge', paper: 'A6', copies: 1, definition: DEFAULT_BADGE_DEFINITION, version: null };
    }
    return { id: row.id, name: row.name, paper: row.paper as Paper, copies: row.copies, definition: def.data, version: row.version };
  }
}
