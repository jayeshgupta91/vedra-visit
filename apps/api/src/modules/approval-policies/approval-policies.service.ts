/**
 * @file approval-policies.service.ts
 * @module approval-policies
 *
 * Approval policy administration (ROADMAP Step 5, SYSTEM_DESIGN §5.7, ADR-034): list, create,
 * publish a new version, activate/deactivate, version history, and linking a policy to a
 * visitor type. The chain engine that RUNS policies lives in the visits module
 * (approval-chain.service.ts + approval-engine.ts); this service only writes the definitions.
 *
 * Versioning: every publish bumps `approval_policies.version` and writes the full policy to
 * config_history (entity ApprovalPolicy, action CREATED / PUBLISHED). A visit that is already
 * waiting keeps the version it started with: the chain loader reads that version's snapshot
 * from config_history, so the `after` JSON written here must keep `definition` and
 * `onFinalTimeout` (see `snapshotOf`). There are no drafts: PUT publishes directly.
 *
 * Every write runs in ConfigChangeService.apply (history + config version bump + SSE) and
 * audits CONFIG.POLICY_* / CONFIG.VISITOR_TYPE_POLICY_LINKED in the same transaction.
 */
import { Injectable } from '@nestjs/common';
import {
  type ApprovalPolicy,
  type ApprovalPolicyCreateSchema,
  type ApprovalPolicyDefinition,
  ApprovalPolicyDefinitionSchema,
  ApprovalErrorCode,
  type ApprovalPolicyVersion,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import type { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { RequestContext } from '../../common/context/request-context.js';
import { diff } from '../audit/audit-diff.js';
import { AuditService } from '../audit/audit.service.js';
import { type ConfigChange, ConfigChangeService } from '../config/config-change.service.js';
import { conflict, isUniqueViolation, notFound, sameJson } from '../config-studio/studio-common.js';

/** Parsed create / publish body (defaults applied). */
export type PolicyBody = z.output<typeof ApprovalPolicyCreateSchema>;

type PolicyRow = Prisma.ApprovalPolicyGetPayload<{
  include: { visitorTypes: { select: { id: true; code: true; name: true } } };
}>;

const POLICY_INCLUDE = {
  visitorTypes: { select: { id: true, code: true, name: true }, orderBy: { name: 'asc' } },
} as const;

/**
 * Full JSON of a policy for config_history. The chain loader reads `definition` and
 * `onFinalTimeout` from it for visits that started on an older version.
 *
 * @param p - Policy fields.
 * @returns The snapshot.
 */
export function snapshotOf(p: {
  name: string;
  priority: number;
  onFinalTimeout: string;
  definition: unknown;
  isActive: boolean;
}): Record<string, unknown> {
  return {
    name: p.name,
    priority: p.priority,
    onFinalTimeout: p.onFinalTimeout,
    definition: p.definition,
    isActive: p.isActive,
  };
}

/**
 * Audit-friendly view: the step list as text, rules as presence flags. Rules may compare
 * visitor fields to literal values typed by an admin, so the rule JSON itself stays out of
 * audit `changes` (it lives in config_history for admins).
 *
 * @param p - Policy fields.
 * @returns Flat key/value view for `diff()`.
 */
export function policyAuditView(p: {
  name: string;
  priority: number;
  onFinalTimeout: string;
  definition: unknown;
}): Record<string, unknown> {
  const parsed = ApprovalPolicyDefinitionSchema.safeParse(p.definition);
  const def = parsed.success ? parsed.data : null;
  return {
    name: p.name,
    priority: p.priority,
    onFinalTimeout: p.onFinalTimeout,
    mode: def?.mode ?? null,
    steps: def
      ? def.steps
          .map((s) => `${s.approvers.join('|')}${s.fallback ? `>${s.fallback}` : ''}@${s.timeoutMinutes}m`)
          .join(', ')
      : null,
    hasWhen: def ? def.when !== null : null,
    hasAutoApprove: def ? def.autoApproveIf !== null : null,
  };
}

/**
 * Maps a row to the contract. A stored definition that no longer validates (hand-edited DB) is
 * returned as stored so the admin can see and fix it; the chain engine ignores such a policy.
 *
 * @param row - Policy with linked types.
 * @returns The contract shape.
 */
function toPolicy(row: PolicyRow): ApprovalPolicy {
  const parsed = ApprovalPolicyDefinitionSchema.safeParse(row.definition);
  return {
    id: row.id,
    name: row.name,
    priority: row.priority,
    onFinalTimeout: row.onFinalTimeout as ApprovalPolicy['onFinalTimeout'],
    definition: parsed.success ? parsed.data : (row.definition as unknown as ApprovalPolicyDefinition),
    isActive: row.isActive,
    version: row.version,
    visitorTypes: row.visitorTypes,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function policyNotFound() {
  return notFound(ApprovalErrorCode.APPROVAL_POLICY_NOT_FOUND, 'This approval policy no longer exists.');
}

function nameTaken() {
  return conflict(ApprovalErrorCode.APPROVAL_POLICY_NAME_TAKEN, 'Another approval policy already has this name.');
}

/** Approval policy administration. */
@Injectable()
export class ApprovalPoliciesService {
  /**
   * @param db      - Tenant-scoped client.
   * @param audit   - Audit writer.
   * @param changes - Config change wrapper (history + version bump + SSE).
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    private readonly changes: ConfigChangeService,
  ) {}

  /** @returns Every policy (active first, then by priority and name) with its linked types. */
  async list(): Promise<ApprovalPolicy[]> {
    const rows = await this.db.client.approvalPolicy.findMany({
      include: POLICY_INCLUDE,
      orderBy: [{ isActive: 'desc' }, { priority: 'asc' }, { name: 'asc' }],
    });
    return rows.map(toPolicy);
  }

  /**
   * @param id - Policy id.
   * @returns The policy.
   * @throws 404 APPROVAL_POLICY_NOT_FOUND.
   */
  async get(id: string): Promise<ApprovalPolicy> {
    const row = await this.db.client.approvalPolicy.findFirst({ where: { id }, include: POLICY_INCLUDE });
    if (!row) throw policyNotFound();
    return toPolicy(row);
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
   * Creates an active policy at version 1.
   *
   * @param body - Name, priority, final-timeout action, definition.
   * @returns The new policy.
   * @throws 409 APPROVAL_POLICY_NAME_TAKEN.
   * @sideeffect Audit CONFIG.POLICY_CREATED; history CREATED; config version bump.
   */
  async create(body: PolicyBody): Promise<ApprovalPolicy> {
    const userId = RequestContext.get().principal?.userId ?? null;
    const id = await this.write(async (tx, change) => {
      const id = uuidv7();
      await tx.approvalPolicy.create({
        data: {
          id,
          tenantId: change.tenantId,
          name: body.name,
          priority: body.priority,
          onFinalTimeout: body.onFinalTimeout,
          definition: body.definition as unknown as Prisma.InputJsonValue,
          isActive: true,
          version: 1,
          publishedBy: userId,
        },
      });
      await this.audit.record(tx, {
        action: 'CONFIG.POLICY_CREATED',
        entity: 'ApprovalPolicy',
        entityId: id,
        entityLabel: `Approval policy ${body.name}`,
        changes: diff(null, policyAuditView(body)),
        meta: { version: 1 },
      });
      await change.history({
        entity: 'ApprovalPolicy',
        entityId: id,
        version: 1,
        action: 'CREATED',
        after: snapshotOf({ ...body, isActive: true }),
      });
      change.bump();
      return id;
    });
    return this.get(id);
  }

  /**
   * Publishes a new version. Visits already waiting keep the version they started with.
   *
   * @param id   - Policy id.
   * @param body - The full new policy.
   * @returns The policy at version + 1.
   * @throws 404; 409 APPROVAL_POLICY_NAME_TAKEN / APPROVAL_POLICY_UNCHANGED.
   * @sideeffect Audit CONFIG.POLICY_PUBLISHED; history PUBLISHED; config version bump.
   */
  async publish(id: string, body: PolicyBody): Promise<ApprovalPolicy> {
    const userId = RequestContext.get().principal?.userId ?? null;
    await this.write(async (tx, change) => {
      const row = await tx.approvalPolicy.findFirst({ where: { id } });
      if (!row) throw policyNotFound();
      // Compare normalised definitions: a legacy `{approver}` row equals its `{approvers:[…]}` form.
      const stored = ApprovalPolicyDefinitionSchema.safeParse(row.definition);
      const before = snapshotOf({ ...row, definition: stored.success ? stored.data : row.definition });
      const after = snapshotOf({ ...body, isActive: row.isActive });
      if (sameJson(before, after)) {
        throw conflict(ApprovalErrorCode.APPROVAL_POLICY_UNCHANGED, 'Nothing was changed.');
      }
      const version = row.version + 1;
      await tx.approvalPolicy.update({
        where: { id },
        data: {
          name: body.name,
          priority: body.priority,
          onFinalTimeout: body.onFinalTimeout,
          definition: body.definition as unknown as Prisma.InputJsonValue,
          version,
          publishedBy: userId,
          // Drafts are not used since ADR-034; clear any left from the seed era.
          draftDefinition: Prisma.DbNull,
        },
      });
      await this.audit.record(tx, {
        action: 'CONFIG.POLICY_PUBLISHED',
        entity: 'ApprovalPolicy',
        entityId: id,
        entityLabel: `Approval policy ${body.name}`,
        changes: diff(policyAuditView(row), policyAuditView(body)),
        meta: { version, previousVersion: row.version },
      });
      await change.history({
        entity: 'ApprovalPolicy',
        entityId: id,
        version,
        action: 'PUBLISHED',
        before: snapshotOf(row),
        after,
      });
      change.bump();
    });
    return this.get(id);
  }

  /**
   * Activates or deactivates a policy. A deactivated policy is skipped by policy selection
   * (a visitor type still linked to it falls through to rule-matched policies, ADR-034);
   * visits already waiting on it continue.
   *
   * @param id       - Policy id.
   * @param isActive - New state.
   * @returns The policy.
   * @throws 404; 409 APPROVAL_POLICY_UNCHANGED.
   * @sideeffect Audit CONFIG.POLICY_ACTIVATED / DEACTIVATED; history UPDATED; bump.
   */
  async setStatus(id: string, isActive: boolean): Promise<ApprovalPolicy> {
    await this.write(async (tx, change) => {
      const row = await tx.approvalPolicy.findFirst({ where: { id } });
      if (!row) throw policyNotFound();
      if (row.isActive === isActive) {
        throw conflict(ApprovalErrorCode.APPROVAL_POLICY_UNCHANGED, 'Nothing was changed.');
      }
      await tx.approvalPolicy.update({ where: { id }, data: { isActive } });
      await this.audit.record(tx, {
        action: isActive ? 'CONFIG.POLICY_ACTIVATED' : 'CONFIG.POLICY_DEACTIVATED',
        entity: 'ApprovalPolicy',
        entityId: id,
        entityLabel: `Approval policy ${row.name}`,
        changes: diff({ isActive: row.isActive }, { isActive }),
      });
      await change.history({
        entity: 'ApprovalPolicy',
        entityId: id,
        version: row.version,
        action: 'UPDATED',
        before: snapshotOf(row),
        after: snapshotOf({ ...row, isActive }),
      });
      change.bump();
    });
    return this.get(id);
  }

  /**
   * @param id - Policy id.
   * @returns Published versions, newest first (from config_history CREATED / PUBLISHED rows).
   * @throws 404.
   */
  async versions(id: string): Promise<ApprovalPolicyVersion[]> {
    const exists = await this.db.client.approvalPolicy.findFirst({ where: { id }, select: { id: true } });
    if (!exists) throw policyNotFound();
    const rows = await this.db.client.configHistory.findMany({
      where: { entity: 'ApprovalPolicy', entityId: id, action: { in: ['CREATED', 'PUBLISHED', 'IMPORTED'] } },
      orderBy: [{ version: 'desc' }, { at: 'desc' }],
      select: { version: true, at: true, changedByName: true, after: true },
      take: 200,
    });
    const seen = new Set<number>();
    const items: ApprovalPolicyVersion[] = [];
    for (const r of rows) {
      if (seen.has(r.version)) continue;
      seen.add(r.version);
      const after = (r.after ?? {}) as { definition?: unknown };
      items.push({
        version: r.version,
        at: r.at.toISOString(),
        changedByName: r.changedByName,
        definition: after.definition ?? null,
      });
    }
    return items;
  }

  /**
   * Links a policy to a visitor type (or unlinks with null). The link applies only while the
   * type requires approval (or `visit.requiresApproval` says so), ADR-029 matching order.
   *
   * @param typeId   - Visitor type id.
   * @param policyId - Policy id or null.
   * @returns The policy now linked (null when unlinked).
   * @throws 404 VISITOR_TYPE_NOT_FOUND / APPROVAL_POLICY_NOT_FOUND; 409 APPROVAL_POLICY_INACTIVE /
   *         APPROVAL_POLICY_UNCHANGED.
   * @sideeffect Audit CONFIG.VISITOR_TYPE_POLICY_LINKED; history VisitorType UPDATED; bump.
   */
  async linkVisitorType(typeId: string, policyId: string | null): Promise<{ policyId: string | null }> {
    await this.write(async (tx, change) => {
      const type = await tx.visitorType.findFirst({
        where: { id: typeId },
        select: { id: true, code: true, approvalPolicyId: true },
      });
      if (!type) throw notFound('VISITOR_TYPE_NOT_FOUND', 'This visitor type no longer exists.');
      if (type.approvalPolicyId === policyId) {
        throw conflict(ApprovalErrorCode.APPROVAL_POLICY_UNCHANGED, 'Nothing was changed.');
      }
      const policy = policyId
        ? await tx.approvalPolicy.findFirst({ where: { id: policyId }, select: { name: true, isActive: true } })
        : null;
      if (policyId && !policy) throw policyNotFound();
      if (policy && !policy.isActive) {
        throw conflict(ApprovalErrorCode.APPROVAL_POLICY_INACTIVE, 'Activate the policy before linking it.');
      }
      const previous = type.approvalPolicyId
        ? await tx.approvalPolicy.findFirst({ where: { id: type.approvalPolicyId }, select: { name: true } })
        : null;
      await tx.visitorType.update({ where: { id: typeId }, data: { approvalPolicyId: policyId } });
      await this.audit.record(tx, {
        action: 'CONFIG.VISITOR_TYPE_POLICY_LINKED',
        entity: 'VisitorType',
        entityId: typeId,
        entityLabel: `Visitor type ${type.code}`,
        changes: diff({ approvalPolicy: previous?.name ?? null }, { approvalPolicy: policy?.name ?? null }),
        meta: { policyId, previousPolicyId: type.approvalPolicyId },
      });
      // visitor_types has no version column (0 = n/a), as in visitor-types.service.
      await change.history({
        entity: 'VisitorType',
        entityId: typeId,
        version: 0,
        action: 'UPDATED',
        before: { approvalPolicyId: type.approvalPolicyId },
        after: { approvalPolicyId: policyId },
      });
      change.bump();
    });
    return { policyId };
  }
}
