/**
 * @file lookups.service.ts
 * @module config-studio
 *
 * Lookup lists and items (SYSTEM_DESIGN §5.4: departments, purposes, ID types …; ADR-032).
 * Codes are fixed after creation because answers, reports and `visits.purpose_item_id` refer to
 * them; there is no delete (deactivate instead) so old visits keep their labels. System lists
 * (DEPARTMENT, PURPOSE, ID_TYPE) can be edited but not deactivated.
 *
 * Every write: audit CONFIG.LOOKUP_* in the same transaction, config_history (entity LookupList /
 * LookupItem), config version bump (the snapshot carries the active lists) and SSE.
 */
import { Injectable } from '@nestjs/common';
import {
  type CreateLookupItem,
  type CreateLookupList,
  LookupErrorCode,
  type LookupItem,
  type LookupList,
  type UpdateLookupItem,
  type UpdateLookupList,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../generated/prisma/client.js';
import { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';
import { diff } from '../audit/audit-diff.js';
import { AuditService } from '../audit/audit.service.js';
import { ConfigChangeService } from '../config/config-change.service.js';
import { conflict, isUniqueViolation, notFound, sameJson } from './studio-common.js';

type ItemRow = Prisma.LookupItemGetPayload<object>;

function toItem(r: ItemRow): LookupItem {
  return {
    id: r.id,
    code: r.code,
    label: r.label,
    sortOrder: r.sortOrder,
    isActive: r.isActive,
    meta: (r.meta ?? {}) as Record<string, unknown>,
  };
}

function listNotFound() {
  return notFound(LookupErrorCode.LOOKUP_NOT_FOUND, 'This list no longer exists.');
}

function unchanged() {
  return conflict(LookupErrorCode.LOOKUP_UNCHANGED, 'Nothing was changed.');
}

/** Lookup list administration. */
@Injectable()
export class LookupsService {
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

  /** @returns Lists with item counts (inactive too). */
  async list(): Promise<LookupList[]> {
    const rows = await this.db.client.lookupList.findMany({
      orderBy: { code: 'asc' },
      include: { _count: { select: { items: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      description: r.description,
      isSystem: r.isSystem,
      isActive: r.isActive,
      itemCount: r._count.items,
    }));
  }

  /**
   * @param id - List.
   * @returns The list with every item.
   * @throws 404 LOOKUP_NOT_FOUND.
   */
  async get(id: string): Promise<LookupList> {
    const r = await this.db.client.lookupList.findFirst({
      where: { id },
      include: { items: { orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }] } },
    });
    if (!r) throw listNotFound();
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      description: r.description,
      isSystem: r.isSystem,
      isActive: r.isActive,
      itemCount: r.items.length,
      items: r.items.map(toItem),
    };
  }

  /**
   * @throws 409 LOOKUP_CODE_TAKEN.
   * @sideeffect Audit CONFIG.LOOKUP_LIST_CREATED; history CREATED; bump.
   */
  async createList(body: CreateLookupList): Promise<LookupList> {
    try {
      const id = await this.changes.apply(async (tx, change) => {
        const id = uuidv7();
        await tx.lookupList.create({
          data: { id, tenantId: change.tenantId, code: body.code, name: body.name, description: body.description },
        });
        const after = { code: body.code, name: body.name, description: body.description, isActive: true };
        await this.audit.record(tx, {
          action: 'CONFIG.LOOKUP_LIST_CREATED',
          entity: 'LookupList',
          entityId: id,
          entityLabel: `Lookup ${body.code}`,
          changes: diff(null, after),
        });
        await change.history({ entity: 'LookupList', entityId: id, version: 1, action: 'CREATED', after });
        change.bump();
        return id;
      });
      return this.get(id);
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict(LookupErrorCode.LOOKUP_CODE_TAKEN, 'Another list already uses this code.');
      throw err;
    }
  }

  /**
   * @throws 404; 409 LOOKUP_IS_SYSTEM (deactivating a system list) / LOOKUP_UNCHANGED.
   * @sideeffect Audit CONFIG.LOOKUP_LIST_UPDATED; history UPDATED; bump.
   */
  async updateList(id: string, body: UpdateLookupList): Promise<LookupList> {
    await this.changes.apply(async (tx, change) => {
      const row = await tx.lookupList.findFirst({ where: { id } });
      if (!row) throw listNotFound();
      if (row.isSystem && !body.isActive) {
        throw conflict(LookupErrorCode.LOOKUP_IS_SYSTEM, 'Built-in lists cannot be turned off.');
      }
      const before = { name: row.name, description: row.description, isActive: row.isActive };
      const after = { name: body.name, description: body.description, isActive: body.isActive };
      if (sameJson(before, after)) throw unchanged();
      await tx.lookupList.update({ where: { id }, data: after });
      await this.audit.record(tx, {
        action: 'CONFIG.LOOKUP_LIST_UPDATED',
        entity: 'LookupList',
        entityId: id,
        entityLabel: `Lookup ${row.code}`,
        changes: diff(before, after),
      });
      await change.history({
        entity: 'LookupList',
        entityId: id,
        version: 0,
        action: 'UPDATED',
        before: { code: row.code, ...before },
        after: { code: row.code, ...after },
      });
      change.bump();
    });
    return this.get(id);
  }

  /**
   * @throws 404; 409 LOOKUP_ITEM_CODE_TAKEN.
   * @sideeffect Audit CONFIG.LOOKUP_ITEM_CREATED; history CREATED; bump.
   */
  async createItem(listId: string, body: CreateLookupItem): Promise<LookupList> {
    try {
      await this.changes.apply(async (tx, change) => {
        const list = await tx.lookupList.findFirst({ where: { id: listId }, select: { code: true } });
        if (!list) throw listNotFound();
        const id = uuidv7();
        await tx.lookupItem.create({
          data: {
            id,
            tenantId: change.tenantId,
            listId,
            code: body.code,
            label: body.label,
            sortOrder: body.sortOrder,
            meta: body.meta as Prisma.InputJsonValue,
          },
        });
        const after = { code: body.code, label: body.label, sortOrder: body.sortOrder, isActive: true, meta: body.meta };
        await this.audit.record(tx, {
          action: 'CONFIG.LOOKUP_ITEM_CREATED',
          entity: 'LookupItem',
          entityId: id,
          entityLabel: `Lookup ${list.code}.${body.code}`,
          changes: diff(null, after),
          meta: { listId },
        });
        await change.history({ entity: 'LookupItem', entityId: id, version: 1, action: 'CREATED', after: { listId, ...after } });
        change.bump();
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw conflict(LookupErrorCode.LOOKUP_ITEM_CODE_TAKEN, 'This list already has an item with this code.');
      }
      throw err;
    }
    return this.get(listId);
  }

  /**
   * @throws 404 LOOKUP_NOT_FOUND / LOOKUP_ITEM_NOT_FOUND; 409 LOOKUP_UNCHANGED.
   * @sideeffect Audit CONFIG.LOOKUP_ITEM_UPDATED; history UPDATED; bump.
   */
  async updateItem(listId: string, itemId: string, body: UpdateLookupItem): Promise<LookupList> {
    await this.changes.apply(async (tx, change) => {
      const item = await tx.lookupItem.findFirst({
        where: { id: itemId, listId },
        include: { list: { select: { code: true } } },
      });
      if (!item) {
        if (!(await tx.lookupList.findFirst({ where: { id: listId }, select: { id: true } }))) throw listNotFound();
        throw notFound(LookupErrorCode.LOOKUP_ITEM_NOT_FOUND, 'This item no longer exists.');
      }
      const before = { label: item.label, sortOrder: item.sortOrder, isActive: item.isActive, meta: item.meta };
      const after = { label: body.label, sortOrder: body.sortOrder, isActive: body.isActive, meta: body.meta };
      if (sameJson(before, after)) throw unchanged();
      await tx.lookupItem.update({
        where: { id: itemId },
        data: { ...after, meta: body.meta as Prisma.InputJsonValue },
      });
      await this.audit.record(tx, {
        action: 'CONFIG.LOOKUP_ITEM_UPDATED',
        entity: 'LookupItem',
        entityId: itemId,
        entityLabel: `Lookup ${item.list.code}.${item.code}`,
        changes: diff(before, after),
        meta: { listId },
      });
      await change.history({
        entity: 'LookupItem',
        entityId: itemId,
        version: 0,
        action: 'UPDATED',
        before: { listId, code: item.code, ...before },
        after: { listId, code: item.code, ...after },
      });
      change.bump();
    });
    return this.get(listId);
  }
}
