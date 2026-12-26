/**
 * @file approval-chain.service.ts
 * @module visits
 *
 * Runtime of the approval engine (SYSTEM_DESIGN §5.7, §6.4; ROADMAP Step 5; ADR-034). Pure rules
 * live in approval-engine.ts; this service reads policies and config, resolves approvers, writes
 * approval rows, schedules step timeouts and routes the APPROVAL_REQUESTED notifications. The
 * visit status changes (admit / reject) stay in VisitsService, which orchestrates: it calls
 * {@link ApprovalChainService.plan} before its transaction and {@link openStep} /
 * {@link closeOpen} / {@link cancelTimers} inside it.
 *
 * Approver resolution of a step (`approvers` is an any-of list, one row per approver):
 *   HOST          the visit's host employee (always resolvable; their login, if any, is rung)
 *   HOST_MANAGER  the host's active manager
 *   ROLE:<CODE>   the role, when it holds approval.decide and has at least one active user at the
 *                 visit's site (`users.site_ids`, or the role holds visit.view_all_sites)
 *   USER:<id>     that active user, when their role holds approval.decide
 * Nobody resolvable → the step's `fallback` → the `approval.fallbackApprover` setting → the step
 * is skipped (APPROVAL.ESCALATED, reason NO_APPROVER) and the chain moves on.
 */
import { Injectable, Logger } from '@nestjs/common';
import {
  type ApprovalChainMode,
  type ApprovalFinalTimeoutAction,
  type ApprovalPolicyDefinition,
  ApprovalPolicyDefinitionSchema,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { worksAtSite } from '../../common/context/site-scope.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ConfigService } from '../config/config.service.js';
import { EventsHub } from '../events/events-hub.service.js';
import { NotificationRouter } from '../notifications/notification-router.service.js';
import { NotificationSender } from '../notifications/notification-sender.service.js';
import { SchedulerService } from '../scheduler/scheduler.service.js';
import { localClock } from '../scheduler/scheduler-timing.js';
import {
  type PolicyCandidate,
  implicitSteps,
  parseApproverRef,
  ruleFacts,
  selectPolicy,
  shouldAutoApprove,
  toCandidate,
} from './approval-engine.js';
import { visitAuditLabel } from './visit-label.js';

/** Callbacks to run after the transaction commits (SSE, sender kick). */
export class AfterCommit {
  private readonly work: Array<() => void> = [];

  /** @param fn - Side effect that must only happen once the data is committed. */
  add(fn: () => void): void {
    this.work.push(fn);
  }

  /** Forgets what a rolled-back attempt queued (the transaction is about to run again). */
  clear(): void {
    this.work.length = 0;
  }

  /** Runs every callback; one failing does not stop the others. */
  run(): void {
    for (const fn of this.work) {
      try {
        fn();
      } catch {
        // SSE/kick failures are not business errors: the screens refetch on reconnect.
      }
    }
  }
}

/** One step of a running chain. */
export interface ChainStep {
  approvers: string[];
  fallback: string | null;
  /** null = no timer (implicit chain without approval.defaultTimeoutMinutes). */
  timeoutMinutes: number | null;
}

/** A chain: the policy (or the implicit host chain) a visit runs. */
export interface Chain {
  policy: { id: string; name: string; version: number } | null;
  mode: ApprovalChainMode;
  onFinalTimeout: ApprovalFinalTimeoutAction;
  steps: ChainStep[];
}

/** Result of {@link ApprovalChainService.plan}. */
export type ChainPlan =
  | { kind: 'NONE' }
  | { kind: 'AUTO'; policy: { id: string; name: string; version: number } }
  | { kind: 'CHAIN'; chain: Chain };

/** The visit facts the chain needs. */
export interface ChainVisit {
  id: string;
  siteId: string;
  hostEmployeeId: string;
  badgeNo: string | null;
}

/** An approver resolved to row columns and the users to ring. */
interface ResolvedApprover {
  type: 'HOST' | 'HOST_MANAGER' | 'ROLE' | 'USER';
  employeeId: string | null;
  roleCode: string | null;
  userId: string | null;
  ringUserIds: string[];
}

/** Approval chain runtime. */
@Injectable()
export class ApprovalChainService {
  private readonly logger = new Logger(ApprovalChainService.name);

  /**
   * @param db        - Tenant-scoped client.
   * @param config    - Approval settings.
   * @param scheduler - Step timeouts.
   * @param router    - APPROVAL_REQUESTED notifications.
   * @param sender    - Delivery kick after commit.
   * @param events    - Ring SSE.
   * @param audit     - Audit writer.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly config: ConfigService,
    private readonly scheduler: SchedulerService,
    private readonly router: NotificationRouter,
    private readonly sender: NotificationSender,
    private readonly events: EventsHub,
    private readonly audit: AuditService,
  ) {}

  /**
   * Decides how a new visit is approved (before the check-in transaction).
   *
   * @param input - Type, site, gate, host, visitor history and watchlist facts.
   * @returns NONE, AUTO (autoApproveIf matched) or the chain to start.
   */
  async plan(input: {
    type: { id: string; code: string; requiresApproval: boolean; approvalPolicyId: string | null };
    site: { id: string; code: string; timezone: string };
    gateId: string | null;
    purpose: string;
    host: { department: string | null; isActive: boolean };
    visitor: { visitCount: number; lastVisitAt: Date | null } | null;
    watchlist: 'NONE' | 'ALERT' | 'BLOCK';
    now: Date;
  }): Promise<ChainPlan> {
    const scope = { siteId: input.site.id, gateId: input.gateId, visitorTypeId: input.type.id };
    const [override, settingId, defaultTimeout] = await Promise.all([
      this.config.resolve('visit.requiresApproval', scope),
      this.config.resolve('approval.policyId', scope),
      this.config.resolve('approval.defaultTimeoutMinutes', scope),
    ]);
    const rows = await this.db.client.approvalPolicy.findMany({ where: { isActive: true } });
    const all: PolicyCandidate[] = [];
    for (const row of rows) {
      const c = toCandidate(row);
      if (c) all.push(c);
      else this.logger.warn(`Approval policy ${row.id} has an invalid definition; ignored`);
    }
    const byId = (id: string | null) => (id ? (all.find((p) => p.id === id) ?? null) : null);
    const gate = input.gateId
      ? await this.db.client.gate.findFirst({ where: { id: input.gateId }, select: { code: true } })
      : null;
    const facts = ruleFacts({
      typeCode: input.type.code,
      siteCode: input.site.code,
      gateCode: gate?.code ?? null,
      purpose: input.purpose,
      visitCount: input.visitor?.visitCount ?? 0,
      lastVisitAt: input.visitor?.lastVisitAt ?? null,
      watchlist: input.watchlist,
      hostDepartment: input.host.department,
      hostActive: input.host.isActive,
      now: input.now,
      local: localClock(input.now, input.site.timezone),
    });
    const choice = selectPolicy({
      override,
      typeRequires: input.type.requiresApproval,
      configured: byId(settingId),
      linked: byId(input.type.approvalPolicyId),
      all,
      facts,
    });
    if (choice.kind === 'NONE') return { kind: 'NONE' };
    if (choice.kind === 'IMPLICIT') {
      return {
        kind: 'CHAIN',
        chain: { policy: null, mode: 'ESCALATION', onFinalTimeout: 'WAIT', steps: implicitSteps(defaultTimeout) },
      };
    }
    const p = choice.policy;
    const ref = { id: p.id, name: p.name, version: p.version };
    if (shouldAutoApprove(p, facts)) return { kind: 'AUTO', policy: ref };
    return { kind: 'CHAIN', chain: chainOf(ref, p.onFinalTimeout, p.definition) };
  }

  /**
   * Reloads the chain a visit is running: the policy version recorded on its rows (from
   * config_history when the policy was edited since), or the implicit host chain. When no step
   * had anybody to ask there are no rows; the policy then comes from the visit's
   * VISIT.APPROVAL_REQUESTED record, so its final action (a gate user may admit) still applies.
   *
   * @param tx      - Transaction.
   * @param visitId - Visit.
   * @param siteId  - Visit site (implicit chain timeout).
   * @returns The chain, or null when the visit never asked for approval.
   */
  async loadChain(tx: TenantTx, visitId: string, siteId: string): Promise<Chain | null> {
    const first =
      (await tx.approval.findFirst({
        where: { visitId },
        orderBy: { createdAt: 'asc' },
        select: { policyId: true, policyVersion: true },
      })) ?? (await this.requestedPolicy(tx, visitId));
    if (!first) return null;
    if (!first.policyId) {
      const timeout = await this.config.resolve('approval.defaultTimeoutMinutes', { siteId });
      return { policy: null, mode: 'ESCALATION', onFinalTimeout: 'WAIT', steps: implicitSteps(timeout) };
    }
    const policy = await tx.approvalPolicy.findFirst({ where: { id: first.policyId } });
    let definition: unknown = policy?.definition;
    let onFinal = policy?.onFinalTimeout ?? 'WAIT';
    if (policy && first.policyVersion !== null && policy.version !== first.policyVersion) {
      // The policy was published again while this visit waited: keep the version it started with.
      const old = await tx.configHistory.findFirst({
        where: { entity: 'ApprovalPolicy', entityId: policy.id, version: first.policyVersion },
        orderBy: { at: 'desc' },
        select: { after: true },
      });
      const snap = (old?.after ?? null) as { definition?: unknown; onFinalTimeout?: string } | null;
      if (snap?.definition) {
        definition = snap.definition;
        onFinal = snap.onFinalTimeout ?? onFinal;
      }
    }
    const def = ApprovalPolicyDefinitionSchema.safeParse(definition);
    if (!policy || !def.success) {
      // Policy gone or unreadable: finish as a single waiting host step rather than failing.
      return { policy: null, mode: 'ESCALATION', onFinalTimeout: 'WAIT', steps: implicitSteps(null) };
    }
    return chainOf(
      { id: policy.id, name: policy.name, version: first.policyVersion ?? policy.version },
      onFinal as ApprovalFinalTimeoutAction,
      def.data,
    );
  }

  /**
   * The policy a visit asked for approval with, from its audit record (always written with the
   * request, never deleted).
   *
   * @returns Policy id and version (null = the implicit host chain), or null without a request.
   */
  private async requestedPolicy(
    tx: TenantTx,
    visitId: string,
  ): Promise<{ policyId: string | null; policyVersion: number | null } | null> {
    const row = await tx.auditLog.findFirst({
      where: { entity: 'Visit', entityId: visitId, action: 'VISIT.APPROVAL_REQUESTED' },
      orderBy: { seq: 'desc' },
      select: { meta: true },
    });
    if (!row) return null;
    const meta = (row.meta ?? {}) as { policyId?: unknown; policyVersion?: unknown };
    return {
      policyId: typeof meta.policyId === 'string' ? meta.policyId : null,
      policyVersion: typeof meta.policyVersion === 'number' ? meta.policyVersion : null,
    };
  }

  /**
   * The people asked by the open step of a visit (for refreshing their screens when the request
   * ends without an answer).
   *
   * @param tx    - Transaction.
   * @param visit - Visit id and site.
   * @returns Employees (HOST, HOST_MANAGER) and users (USER, and the ROLE users of the site).
   */
  async openApprovers(
    tx: TenantTx,
    visit: { id: string; siteId: string },
  ): Promise<{ employeeIds: string[]; userIds: string[] }> {
    const rows = await tx.approval.findMany({
      where: { visitId: visit.id, status: 'PENDING' },
      select: { approverEmployeeId: true, approverUserId: true, approverRoleCode: true },
    });
    const userIds = rows.flatMap((r) => (r.approverUserId ? [r.approverUserId] : []));
    for (const r of rows) {
      if (r.approverRoleCode) userIds.push(...(await this.roleUsers(tx, r.approverRoleCode, visit.siteId)));
    }
    return {
      employeeIds: rows.flatMap((r) => (r.approverEmployeeId ? [r.approverEmployeeId] : [])),
      userIds,
    };
  }

  /** Active users of a role who may decide for a site (at most 50). */
  private async roleUsers(tx: TenantTx, roleCode: string, siteId: string): Promise<string[]> {
    const users = await tx.user.findMany({
      where: {
        isActive: true,
        role: { code: roleCode, permissions: { some: { permission: 'approval.decide' } } },
        ...worksAtSite(siteId),
      },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: 50,
    });
    return users.map((u) => u.id);
  }

  /**
   * Opens one step: inserts a PENDING row per resolved approver, schedules the timeout, routes
   * APPROVAL_REQUESTED and queues the ring SSE for after the commit.
   *
   * @param tx        - The caller's transaction (visit row locked or just created).
   * @param visit     - Visit facts.
   * @param chain     - The chain.
   * @param stepIndex - Step to open.
   * @param now       - Request / tick time.
   * @param after     - After-commit queue.
   * @returns opened=false when nobody can be asked (APPROVAL.ESCALATED NO_APPROVER recorded).
   */
  async openStep(
    tx: TenantTx,
    visit: ChainVisit,
    chain: Chain,
    stepIndex: number,
    now: Date,
    after: AfterCommit,
  ): Promise<{ opened: boolean }> {
    const step = chain.steps[stepIndex];
    if (!step) return { opened: false };
    let resolved = await this.resolveAll(tx, step.approvers, visit);
    if (resolved.length === 0 && step.fallback) resolved = await this.resolveAll(tx, [step.fallback], visit);
    if (resolved.length === 0) {
      const setting = await this.config.resolve('approval.fallbackApprover', { siteId: visit.siteId });
      if (setting) resolved = await this.resolveAll(tx, [setting], visit);
    }
    if (resolved.length === 0) {
      await this.audit.record(tx, {
        action: 'APPROVAL.ESCALATED',
        entity: 'Visit',
        entityId: visit.id,
        entityLabel: visitAuditLabel(visit.badgeNo),
        meta: { fromStep: stepIndex, reason: 'NO_APPROVER', policyId: chain.policy?.id ?? null },
      });
      return { opened: false };
    }
    const tenantId = RequestContext.requireTenantId();
    const dueAt = step.timeoutMinutes ? new Date(now.getTime() + step.timeoutMinutes * 60_000) : null;
    const rows = resolved.map((r) => ({
      id: uuidv7(),
      tenantId,
      visitId: visit.id,
      approverEmployeeId: r.employeeId,
      approverType: r.type,
      approverRoleCode: r.roleCode,
      approverUserId: r.userId,
      policyId: chain.policy?.id ?? null,
      policyVersion: chain.policy?.version ?? null,
      stepIndex,
      dueAt,
      status: 'PENDING',
    }));
    await tx.approval.createMany({ data: rows });
    if (dueAt) {
      await this.scheduler.schedule(tx, {
        type: 'APPROVAL_TIMEOUT',
        runAt: dueAt,
        payload: { visitId: visit.id, stepIndex },
        dedupeKey: `APPROVAL_TIMEOUT:${visit.id}:${stepIndex}`,
        maxAttempts: 5,
      });
    }
    const ringUsers = [...new Set(resolved.flatMap((r) => r.ringUserIds))];
    // Who answered (or failed to answer) the previous step: their lists must drop this visit.
    const previous =
      stepIndex > 0
        ? await tx.approval.findMany({
            where: { visitId: visit.id, stepIndex: { lt: stepIndex } },
            select: { approverEmployeeId: true, approverUserId: true },
          })
        : [];
    await this.router.dispatch(
      tx,
      'APPROVAL_REQUESTED',
      {
        visitId: visit.id,
        approvalId: rows[0]?.id ?? null,
        siteId: visit.siteId,
        hostEmployeeId: visit.hostEmployeeId,
        approverUserIds: ringUsers,
        stepKey: `step${stepIndex}`,
      },
      now,
    );
    after.add(() => {
      for (const r of resolved) {
        if (r.employeeId) {
          this.events.approvalRequested(tenantId, { visitId: visit.id, siteId: visit.siteId, hostEmployeeId: r.employeeId });
        } else {
          for (const u of r.ringUserIds) this.events.toUser(tenantId, u, 'approval.requested', { visitId: visit.id, siteId: visit.siteId });
        }
      }
      if (stepIndex > 0) {
        this.events.approvalEscalated(
          tenantId,
          { visitId: visit.id, siteId: visit.siteId, stepIndex },
          {
            employeeIds: [...resolved, ...previous.map((p) => ({ employeeId: p.approverEmployeeId }))].flatMap((r) =>
              r.employeeId ? [r.employeeId] : [],
            ),
            userIds: [...ringUsers, ...previous.flatMap((p) => (p.approverUserId ? [p.approverUserId] : []))],
          },
        );
      }
      this.sender.kick();
    });
    return { opened: true };
  }

  /**
   * Closes open rows of a visit.
   *
   * @param tx      - Transaction.
   * @param visitId - Visit.
   * @param status  - SKIPPED (any-of sibling answered), TIMED_OUT, CANCELLED.
   * @param now     - Decision time.
   * @param where   - Optional step filter.
   * @returns Rows closed.
   */
  async closeOpen(
    tx: TenantTx,
    visitId: string,
    status: 'SKIPPED' | 'TIMED_OUT' | 'CANCELLED',
    now: Date,
    where: { stepIndex?: number } = {},
  ): Promise<number> {
    const { count } = await tx.approval.updateMany({
      where: { visitId, status: 'PENDING', ...(where.stepIndex !== undefined ? { stepIndex: where.stepIndex } : {}) },
      data: { status, decidedAt: now },
    });
    return count;
  }

  /**
   * Cancels the step timeouts and notification ladders of a visit.
   *
   * @param tx      - Transaction.
   * @param visitId - Visit.
   */
  async cancelTimers(tx: TenantTx, visitId: string): Promise<void> {
    await this.scheduler.cancel(tx, { type: 'APPROVAL_TIMEOUT', dedupeKeyPrefix: `APPROVAL_TIMEOUT:${visitId}:` });
    await this.router.cancelVisitLadders(tx, visitId);
  }

  private async resolveAll(tx: TenantTx, refs: string[], visit: ChainVisit): Promise<ResolvedApprover[]> {
    const out: ResolvedApprover[] = [];
    for (const ref of refs) {
      const r = await this.resolveOne(tx, ref, visit);
      if (r && !out.some((o) => o.type === r.type && (o.employeeId ?? o.userId ?? o.roleCode) === (r.employeeId ?? r.userId ?? r.roleCode))) {
        out.push(r);
      }
    }
    return out;
  }

  private async resolveOne(tx: TenantTx, ref: string, visit: ChainVisit): Promise<ResolvedApprover | null> {
    const parsed = parseApproverRef(ref);
    const canDecide = { role: { permissions: { some: { permission: 'approval.decide' } } } };
    if (parsed.type === 'HOST' || parsed.type === 'HOST_MANAGER') {
      let employeeId: string | null = visit.hostEmployeeId;
      if (parsed.type === 'HOST_MANAGER') {
        const host = await tx.employee.findFirst({ where: { id: visit.hostEmployeeId }, select: { managerId: true } });
        const manager = host?.managerId
          ? await tx.employee.findFirst({ where: { id: host.managerId, isActive: true }, select: { id: true } })
          : null;
        employeeId = manager?.id ?? null;
      }
      if (!employeeId) return null;
      const user = await tx.user.findFirst({ where: { employeeId, isActive: true, ...canDecide }, select: { id: true } });
      return { type: parsed.type, employeeId, roleCode: null, userId: user?.id ?? null, ringUserIds: user ? [user.id] : [] };
    }
    if (parsed.type === 'ROLE') {
      const users = await this.roleUsers(tx, parsed.roleCode, visit.siteId);
      if (users.length === 0) return null;
      return { type: 'ROLE', employeeId: null, roleCode: parsed.roleCode, userId: null, ringUserIds: users };
    }
    if (parsed.type !== 'USER') return null;
    const user = await tx.user.findFirst({ where: { id: parsed.userId, isActive: true, ...canDecide }, select: { id: true } });
    if (!user) return null;
    return { type: 'USER', employeeId: null, roleCode: null, userId: user.id, ringUserIds: [user.id] };
  }

  /**
   * Locks a visit row for the rest of the transaction (decision, timeout, override and undo
   * serialise on it, so two answers to an any-of step cannot both win).
   *
   * @param tx      - Transaction.
   * @param visitId - Visit.
   */
  async lockVisit(tx: TenantTx, visitId: string): Promise<void> {
    const tenantId = RequestContext.requireTenantId();
    // Raw SQL is not tenant-scoped by the extension: tenant_id is part of the WHERE.
    await tx.$queryRaw(Prisma.sql`SELECT id FROM visits WHERE id = ${visitId}::uuid AND tenant_id = ${tenantId}::uuid FOR UPDATE`);
  }
}

/** Builds a chain from a policy definition. */
function chainOf(
  policy: { id: string; name: string; version: number },
  onFinalTimeout: ApprovalFinalTimeoutAction,
  def: ApprovalPolicyDefinition,
): Chain {
  return {
    policy,
    mode: def.mode,
    onFinalTimeout,
    steps: def.steps.map((s) => ({ approvers: s.approvers, fallback: s.fallback, timeoutMinutes: s.timeoutMinutes })),
  };
}
