/**
 * @file checkin-flows.service.ts
 * @module config-studio
 *
 * Check-in flows (SYSTEM_DESIGN §5.6, ROADMAP Step 3, ADR-032): admin CRUD with Draft → Publish,
 * activation, version history and the runtime resolver used by `GET /checkin-flow` and
 * `POST /visits`.
 *
 * A flow row holds its published `definition` + `version` and an optional draft. Publishing
 * copies the draft over the definition and bumps the version; every published definition is
 * kept in `config_history` (CREATED / PUBLISHED / ROLLED_BACK rows carry the full flow), which is
 * where `GET …/versions` and rollback read old versions from. The DB allows one ACTIVE flow per
 * exact scope (partial unique index); the service checks first to return 409 with the flow id.
 *
 * Every write: audit CONFIG.FLOW_* in the same transaction, a history row, and (except drafts)
 * a config version bump so devices refetch.
 */
import { Injectable } from '@nestjs/common';
import {
  type CheckinFlow,
  type CreateCheckinFlow,
  DEFAULT_CHECKIN_FLOW,
  type FlowDefinition,
  FlowDefinitionSchema,
  FlowErrorCode,
  type FlowVersionItem,
  type ResolvedCheckinFlow,
  type SaveFlowDraft,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { ValidationFailedException } from '../../common/errors/app.exception.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { toValidationIssues } from '../../common/validation/zod-validation.pipe.js';
import { diff } from '../audit/audit-diff.js';
import { AuditService } from '../audit/audit.service.js';
import { type ConfigChange, ConfigChangeService } from '../config/config-change.service.js';
import { type FlowRequest, pickFlow } from './flow-resolve.js';
import {
  type RollbackOptions,
  badRequest,
  conflict,
  isUniqueViolation,
  notFound,
  sameJson,
} from './studio-common.js';

type FlowRow = Prisma.CheckinFlowGetPayload<{ include: { publishedByUser: { select: { name: true } } } }>;

const FLOW_INCLUDE = { publishedByUser: { select: { name: true } } } as const;

/** The JSON a history row stores for a flow (full, so it can be restored). */
function snapshotOf(row: {
  name: string;
  visitorTypeId: string | null;
  siteId: string | null;
  gateId: string | null;
  isActive: boolean;
  definition: unknown;
}): Record<string, unknown> {
  return {
    name: row.name,
    visitorTypeId: row.visitorTypeId,
    siteId: row.siteId,
    gateId: row.gateId,
    isActive: row.isActive,
    definition: row.definition,
  };
}

/** Step ids, for a readable audit diff (`steps: "MOBILE,TYPE,…"`). */
function stepSummary(def: unknown): string {
  const steps = (def as FlowDefinition | null)?.steps ?? [];
  return steps.map((s) => (s.required === false ? `${s.id}?` : s.id)).join(',');
}

function toFlow(row: FlowRow): CheckinFlow {
  return {
    id: row.id,
    name: row.name,
    visitorTypeId: row.visitorTypeId,
    siteId: row.siteId,
    gateId: row.gateId,
    definition: row.definition as unknown as FlowDefinition,
    version: row.version,
    draftDefinition: (row.draftDefinition ?? null) as FlowDefinition | null,
    isActive: row.isActive,
    publishedAt: row.publishedAt.toISOString(),
    publishedByName: row.publishedByUser?.name ?? null,
  };
}

function flowNotFound() {
  return notFound(FlowErrorCode.FLOW_NOT_FOUND, 'This check-in flow no longer exists.');
}

function label(row: { name: string }): string {
  return `Check-in flow ${row.name}`;
}

/** Check-in flow administration and resolution. */
@Injectable()
export class CheckinFlowsService {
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

  /** @returns Every flow (inactive too), tenant default first. */
  async list(): Promise<CheckinFlow[]> {
    const rows = await this.db.client.checkinFlow.findMany({
      include: FLOW_INCLUDE,
      orderBy: [{ createdAt: 'asc' }],
    });
    return rows.map(toFlow);
  }

  private async load(tx: Pick<TenantTx, 'checkinFlow'>, id: string): Promise<FlowRow> {
    const row = await tx.checkinFlow.findFirst({ where: { id }, include: FLOW_INCLUDE });
    if (!row) throw flowNotFound();
    return row;
  }

  /** Checks the scope objects exist and a gate belongs to the site. */
  private async checkScope(tx: TenantTx, s: { visitorTypeId: string | null; siteId: string | null; gateId: string | null }): Promise<void> {
    const invalid = () => badRequest(FlowErrorCode.FLOW_SCOPE_INVALID, 'The visitor type, site or gate of this flow was not found.');
    if (s.visitorTypeId && !(await tx.visitorType.findFirst({ where: { id: s.visitorTypeId }, select: { id: true } }))) {
      throw invalid();
    }
    if (s.siteId && !(await tx.site.findFirst({ where: { id: s.siteId }, select: { id: true } }))) throw invalid();
    if (s.gateId) {
      const gate = await tx.gate.findFirst({ where: { id: s.gateId }, select: { siteId: true } });
      if (!gate || gate.siteId.toLowerCase() !== s.siteId?.toLowerCase()) throw invalid();
    }
  }

  /** 409 when another ACTIVE flow has exactly this scope. */
  private async checkScopeFree(
    tx: TenantTx,
    s: { visitorTypeId: string | null; siteId: string | null; gateId: string | null },
    exceptId: string | null,
  ): Promise<void> {
    const other = await tx.checkinFlow.findFirst({
      where: {
        isActive: true,
        visitorTypeId: s.visitorTypeId,
        siteId: s.siteId,
        gateId: s.gateId,
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      select: { id: true },
    });
    if (other) {
      throw conflict(FlowErrorCode.FLOW_SCOPE_TAKEN, 'Another active flow already covers this scope.', {
        flowId: other.id,
      });
    }
  }

  private scopeTaken(err: unknown): unknown {
    return isUniqueViolation(err)
      ? conflict(FlowErrorCode.FLOW_SCOPE_TAKEN, 'Another active flow already covers this scope.')
      : err;
  }

  /**
   * Creates an active, published v1.
   *
   * @param body - Name, scope, definition.
   * @returns The flow.
   * @throws 400 FLOW_SCOPE_INVALID; 409 FLOW_SCOPE_TAKEN.
   * @sideeffect Audit CONFIG.FLOW_CREATED; history CREATED; bump (site-scoped when it has a site).
   */
  async create(body: CreateCheckinFlow): Promise<CheckinFlow> {
    const userId = RequestContext.get().principal?.userId ?? null;
    try {
      const id = await this.changes.apply(async (tx, change) => {
        await this.checkScope(tx, body);
        await this.checkScopeFree(tx, body, null);
        const id = uuidv7();
        await tx.checkinFlow.create({
          data: {
            id,
            tenantId: change.tenantId,
            name: body.name,
            visitorTypeId: body.visitorTypeId,
            siteId: body.siteId,
            gateId: body.gateId,
            definition: body.definition as unknown as Prisma.InputJsonValue,
            version: 1,
            isActive: true,
            publishedBy: userId,
          },
        });
        const after = snapshotOf({ ...body, isActive: true });
        await this.audit.record(tx, {
          action: 'CONFIG.FLOW_CREATED',
          entity: 'CheckinFlow',
          entityId: id,
          entityLabel: label(body),
          changes: diff(null, { ...after, definition: stepSummary(body.definition) }),
          meta: { version: 1 },
        });
        await change.history({ entity: 'CheckinFlow', entityId: id, version: 1, action: 'CREATED', after });
        change.bump(body.siteId);
        return id;
      });
      return this.get(id);
    } catch (err) {
      throw this.scopeTaken(err);
    }
  }

  /**
   * @param id - Flow.
   * @returns The flow.
   * @throws 404 FLOW_NOT_FOUND.
   */
  async get(id: string): Promise<CheckinFlow> {
    return toFlow(await this.load(this.db.client, id));
  }

  /**
   * Saves the draft (and renames immediately: the name is not used at the gate).
   *
   * @throws 404; 409 FLOW_UNCHANGED.
   * @sideeffect Audit CONFIG.FLOW_DRAFT_SAVED; history DRAFT_SAVED. No bump.
   */
  async saveDraft(id: string, body: SaveFlowDraft): Promise<CheckinFlow> {
    await this.changes.apply(async (tx, change) => {
      const row = await this.load(tx, id);
      const base = row.draftDefinition ?? row.definition;
      const name = body.name ?? row.name;
      if (sameJson(base, body.definition) && name === row.name) {
        throw conflict(FlowErrorCode.FLOW_UNCHANGED, 'The draft already has these changes.');
      }
      await tx.checkinFlow.update({
        where: { id },
        data: { name, draftDefinition: body.definition as unknown as Prisma.InputJsonValue },
      });
      await this.audit.record(tx, {
        action: 'CONFIG.FLOW_DRAFT_SAVED',
        entity: 'CheckinFlow',
        entityId: id,
        entityLabel: label({ name }),
        changes: diff(
          { name: row.name, steps: stepSummary(base) },
          { name, steps: stepSummary(body.definition) },
        ),
        meta: { version: row.version },
      });
      await change.history({
        entity: 'CheckinFlow',
        entityId: id,
        version: row.version,
        action: 'DRAFT_SAVED',
        before: row.draftDefinition ? { draft: row.draftDefinition } : null,
        after: { draft: body.definition, name },
      });
    });
    return this.get(id);
  }

  /**
   * Discards the draft.
   *
   * @throws 404; 409 FLOW_NO_DRAFT.
   * @sideeffect Audit CONFIG.FLOW_DRAFT_DISCARDED; history DRAFT_SAVED (after null).
   */
  async discardDraft(id: string): Promise<CheckinFlow> {
    await this.changes.apply(async (tx, change) => {
      const row = await this.load(tx, id);
      if (!row.draftDefinition) throw conflict(FlowErrorCode.FLOW_NO_DRAFT, 'There is no draft of this flow.');
      await tx.checkinFlow.update({ where: { id }, data: { draftDefinition: Prisma.DbNull } });
      await this.audit.record(tx, {
        action: 'CONFIG.FLOW_DRAFT_DISCARDED',
        entity: 'CheckinFlow',
        entityId: id,
        entityLabel: label(row),
        changes: [],
        meta: { version: row.version },
      });
      await change.history({
        entity: 'CheckinFlow',
        entityId: id,
        version: row.version,
        action: 'DRAFT_SAVED',
        before: { draft: row.draftDefinition },
        after: null,
        reason: 'Draft discarded',
      });
    });
    return this.get(id);
  }

  /**
   * Publishes the draft as version + 1.
   *
   * @throws 404; 409 FLOW_NO_DRAFT / FLOW_UNCHANGED; 400 when the draft no longer validates.
   * @sideeffect Audit CONFIG.FLOW_PUBLISHED; history PUBLISHED; bump; SSE.
   */
  async publish(id: string): Promise<CheckinFlow> {
    await this.changes.apply(async (tx, change) => {
      const row = await this.load(tx, id);
      if (!row.draftDefinition) throw conflict(FlowErrorCode.FLOW_NO_DRAFT, 'There is no draft of this flow.');
      // Re-validate: the draft was valid when saved, but publishing is the last gate.
      const definition = FlowDefinitionSchema.safeParse(row.draftDefinition);
      if (!definition.success) {
        throw new ValidationFailedException(toValidationIssues(definition.error.issues));
      }
      if (sameJson(definition.data, row.definition)) {
        throw conflict(FlowErrorCode.FLOW_UNCHANGED, 'The draft is the same as the published flow.');
      }
      await this.writePublished(tx, change, row, definition.data, 'CONFIG.FLOW_PUBLISHED', 'PUBLISHED', null);
    });
    return this.get(id);
  }

  /** Replaces the published definition (publish and rollback). */
  private async writePublished(
    tx: TenantTx,
    change: ConfigChange,
    row: FlowRow,
    definition: FlowDefinition,
    action: 'CONFIG.FLOW_PUBLISHED' | 'CONFIG.ROLLED_BACK',
    historyAction: 'PUBLISHED' | 'ROLLED_BACK',
    rollback: RollbackOptions | null,
    name: string = row.name,
  ): Promise<void> {
    const version = row.version + 1;
    await tx.checkinFlow.update({
      where: { id: row.id },
      data: {
        name,
        definition: definition as unknown as Prisma.InputJsonValue,
        version,
        draftDefinition: Prisma.DbNull,
        publishedAt: new Date(),
        publishedBy: RequestContext.get().principal?.userId ?? null,
      },
    });
    await this.audit.record(tx, {
      action,
      entity: 'CheckinFlow',
      entityId: row.id,
      entityLabel: label({ name }),
      changes: diff(
        { name: row.name, steps: stepSummary(row.definition) },
        { name, steps: stepSummary(definition) },
      ),
      reason: rollback?.reason ?? null,
      meta: { version, previousVersion: row.version },
    });
    await change.history({
      entity: 'CheckinFlow',
      entityId: row.id,
      version,
      action: historyAction,
      before: snapshotOf(row),
      after: snapshotOf({ ...row, name, definition }),
      reason: rollback?.reason ?? null,
      rollbackOfId: rollback?.rollbackOfId ?? null,
    });
    change.bump(row.siteId);
  }

  /**
   * Activates or deactivates a flow.
   *
   * @throws 404; 409 FLOW_UNCHANGED / FLOW_SCOPE_TAKEN (activation).
   * @sideeffect Audit CONFIG.FLOW_ACTIVATED / FLOW_DEACTIVATED; history UPDATED; bump.
   */
  async setStatus(id: string, isActive: boolean): Promise<CheckinFlow> {
    try {
      await this.changes.apply(async (tx, change) => {
        const row = await this.load(tx, id);
        if (row.isActive === isActive) {
          throw conflict(FlowErrorCode.FLOW_UNCHANGED, isActive ? 'The flow is already active.' : 'The flow is already inactive.');
        }
        if (isActive) await this.checkScopeFree(tx, row, id);
        await tx.checkinFlow.update({ where: { id }, data: { isActive } });
        await this.audit.record(tx, {
          action: isActive ? 'CONFIG.FLOW_ACTIVATED' : 'CONFIG.FLOW_DEACTIVATED',
          entity: 'CheckinFlow',
          entityId: id,
          entityLabel: label(row),
          changes: diff({ isActive: row.isActive }, { isActive }),
        });
        await change.history({
          entity: 'CheckinFlow',
          entityId: id,
          version: row.version,
          action: 'UPDATED',
          before: snapshotOf(row),
          after: snapshotOf({ ...row, isActive }),
        });
        change.bump(row.siteId);
      });
    } catch (err) {
      throw this.scopeTaken(err);
    }
    return this.get(id);
  }

  /**
   * Published versions, newest first, from config_history.
   *
   * @throws 404.
   */
  async versions(id: string): Promise<FlowVersionItem[]> {
    const row = await this.load(this.db.client, id);
    const rows = await this.db.client.configHistory.findMany({
      where: { entity: 'CheckinFlow', entityId: id, action: { in: ['CREATED', 'PUBLISHED', 'ROLLED_BACK'] } },
      orderBy: { id: 'desc' },
    });
    const seen = new Set<number>();
    const items: FlowVersionItem[] = [];
    for (const h of rows) {
      const def = FlowDefinitionSchema.safeParse((h.after as { definition?: unknown } | null)?.definition);
      if (!def.success || seen.has(h.version)) continue;
      seen.add(h.version);
      items.push({
        version: h.version,
        definition: def.data,
        publishedAt: h.at.toISOString(),
        publishedByName: h.changedByName,
        isCurrent: h.version === row.version,
      });
    }
    // Seeded flows have no history row for their current version.
    if (!seen.has(row.version)) {
      items.unshift({
        version: row.version,
        definition: row.definition as unknown as FlowDefinition,
        publishedAt: row.publishedAt.toISOString(),
        publishedByName: row.publishedByUser?.name ?? null,
        isCurrent: true,
      });
    }
    return items;
  }

  /**
   * Restores the definition (and name) of a history row as a new published version.
   *
   * @param id       - Flow.
   * @param snapshot - The history row's `after`.
   * @param options  - Rollback source and reason.
   * @throws 404; 409 FLOW_UNCHANGED when the flow already has that definition.
   */
  async rollbackTo(id: string, snapshot: Record<string, unknown>, options: RollbackOptions): Promise<void> {
    const parsed = FlowDefinitionSchema.safeParse(snapshot.definition);
    if (!parsed.success) throw badRequest('ROLLBACK_NOT_SUPPORTED', 'This version can no longer be restored.');
    await this.changes.apply(async (tx, change) => {
      const row = await this.load(tx, id);
      const name = typeof snapshot.name === 'string' ? snapshot.name : row.name;
      if (sameJson(parsed.data, row.definition) && name === row.name) {
        throw conflict(FlowErrorCode.FLOW_UNCHANGED, 'The flow already has this version.');
      }
      await this.writePublished(tx, change, row, parsed.data, 'CONFIG.ROLLED_BACK', 'ROLLED_BACK', options, name);
    });
  }

  /**
   * The flow a device runs (`GET /checkin-flow`, `POST /visits`).
   *
   * @param req - Type + the device's site and gate.
   * @returns The most specific active flow, or the built-in default.
   */
  async resolve(req: FlowRequest): Promise<ResolvedCheckinFlow> {
    const or = (field: 'visitorTypeId' | 'siteId' | 'gateId', value: string | null) =>
      value ? { OR: [{ [field]: null }, { [field]: value }] } : { [field]: null };
    const rows = await this.db.client.checkinFlow.findMany({
      where: {
        isActive: true,
        AND: [or('visitorTypeId', req.visitorTypeId), or('siteId', req.siteId), or('gateId', req.gateId)],
      },
      select: { id: true, name: true, version: true, definition: true, visitorTypeId: true, siteId: true, gateId: true, isActive: true },
    });
    const best = pickFlow(rows, req);
    const def = best ? FlowDefinitionSchema.safeParse(best.definition) : null;
    if (!best || !def?.success) {
      return { flowId: null, name: 'Standard check-in', version: null, definition: DEFAULT_CHECKIN_FLOW };
    }
    return { flowId: best.id, name: best.name, version: best.version, definition: def.data };
  }

  /**
   * Resolves for the current request's device (gate/site from `x-gate-id`, else the user's only
   * site).
   *
   * @param visitorTypeId - Optional type.
   * @returns The resolved flow.
   */
  async resolveForRequest(visitorTypeId: string | null): Promise<ResolvedCheckinFlow> {
    const ctx = RequestContext.get();
    const siteIds = ctx.principal?.siteIds ?? [];
    const siteId = ctx.siteId ?? (siteIds.length === 1 ? (siteIds[0] ?? null) : null);
    return this.resolve({ visitorTypeId, siteId, gateId: ctx.gateId ?? null });
  }
}
