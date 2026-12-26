/**
 * @file approval-engine.ts
 * @module visits
 *
 * Pure rules of the approval engine (SYSTEM_DESIGN §5.7, ROADMAP Step 5, ADR-034), free of Nest
 * and Prisma so they are unit tested directly (approval-engine.spec.ts). The runtime around them
 * is approval-chain.service.ts.
 *
 * Policy selection, in order:
 *   1. `visit.requiresApproval` = false at the site/gate → no approval (an explicit switch-off).
 *   2. The `approval.policyId` setting (site / gate / visitor-type scoped), when active and its
 *      `when` rule is empty or true.
 *   3. When approval is required (`visit.requiresApproval` override, else the visitor type's
 *      flag): the visitor type's linked policy, when active and its `when` is empty or true.
 *   4. The first active policy (lowest priority) whose `when` rule is set and true. These apply
 *      even when the type does not require approval (e.g. "after hours: ask security").
 *   5. Approval required but nothing matched → the implicit chain: one HOST step (the demo
 *      track), timeout `approval.defaultTimeoutMinutes` (null = no timer), on final timeout WAIT.
 *   Otherwise no approval.
 * A selected policy whose `autoApproveIf` is true admits at once (APPROVAL.AUTO_APPROVED).
 *
 * Chain modes: ESCALATION (one decision ends the chain; a step timeout hands the request to the
 * next step) and SEQUENTIAL (every step approves in order; any rejection rejects; a timeout
 * ends the chain with onFinalTimeout). Final-timeout actions: WAIT (the last step stays open),
 * GUARD_OVERRIDE (open steps time out; a gate user may admit), AUTO_APPROVE, AUTO_REJECT.
 */
import {
  type ApprovalChainMode,
  type ApprovalFinalTimeoutAction,
  type ApprovalPolicyDefinition,
  ApprovalPolicyDefinitionSchema,
  type ApproverType,
  type RuleData,
  ruleMatches,
} from '@entrygate/shared';

/** A policy as the engine sees it. */
export interface PolicyCandidate {
  id: string;
  name: string;
  version: number;
  priority: number;
  isActive: boolean;
  onFinalTimeout: ApprovalFinalTimeoutAction;
  definition: ApprovalPolicyDefinition;
}

/** Result of {@link selectPolicy}. */
export type PolicyChoice =
  | { kind: 'NONE' }
  | { kind: 'IMPLICIT' }
  | { kind: 'POLICY'; policy: PolicyCandidate; source: 'SETTING' | 'VISITOR_TYPE' | 'RULE' };

/**
 * Parses a stored policy row; a row whose definition no longer validates is ignored (logged by
 * the caller) instead of blocking every check-in.
 *
 * @param row - approval_policies row.
 * @returns The candidate, or null when the definition is invalid.
 */
export function toCandidate(row: {
  id: string;
  name: string;
  version: number;
  priority: number;
  isActive: boolean;
  onFinalTimeout: string;
  definition: unknown;
}): PolicyCandidate | null {
  const def = ApprovalPolicyDefinitionSchema.safeParse(row.definition);
  if (!def.success) return null;
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    priority: row.priority,
    isActive: row.isActive,
    onFinalTimeout: row.onFinalTimeout as ApprovalFinalTimeoutAction,
    definition: def.data,
  };
}

/** A rule that throws while evaluating counts as "does not match" (never blocks a check-in). */
function safeMatch(rule: unknown, facts: RuleData): boolean {
  try {
    return ruleMatches(rule, facts);
  } catch {
    return false;
  }
}

/**
 * Picks the policy of a new visit (order in the file header).
 *
 * @param input - Switches, candidates and the rule facts.
 * @returns NONE, IMPLICIT or the policy and why it was chosen.
 */
export function selectPolicy(input: {
  /** `visit.requiresApproval` resolved for the site/gate; null = no override. */
  override: boolean | null;
  typeRequires: boolean;
  /** `approval.policyId` setting's policy. */
  configured: PolicyCandidate | null;
  /** The visitor type's linked policy. */
  linked: PolicyCandidate | null;
  /** Active policies of the tenant, any order (sorted here by priority, then name). */
  all: PolicyCandidate[];
  facts: RuleData;
}): PolicyChoice {
  if (input.override === false) return { kind: 'NONE' };
  const applies = (p: PolicyCandidate | null): p is PolicyCandidate =>
    !!p && p.isActive && (p.definition.when === null || safeMatch(p.definition.when, input.facts));
  if (applies(input.configured)) return { kind: 'POLICY', policy: input.configured, source: 'SETTING' };
  const required = input.override ?? input.typeRequires;
  if (required && applies(input.linked)) return { kind: 'POLICY', policy: input.linked, source: 'VISITOR_TYPE' };
  const ruled = [...input.all]
    .filter((p) => p.isActive && p.definition.when !== null)
    .sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name))
    .find((p) => safeMatch(p.definition.when, input.facts));
  if (ruled) return { kind: 'POLICY', policy: ruled, source: 'RULE' };
  return required ? { kind: 'IMPLICIT' } : { kind: 'NONE' };
}

/**
 * @param policy - Selected policy.
 * @param facts  - Rule facts.
 * @returns Whether `autoApproveIf` admits the visitor without asking anyone.
 */
export function shouldAutoApprove(policy: PolicyCandidate, facts: RuleData): boolean {
  const rule = policy.definition.autoApproveIf;
  return rule !== null && safeMatch(rule, facts);
}

/**
 * The implicit single-step host chain.
 *
 * @param timeoutMinutes - `approval.defaultTimeoutMinutes` (null = no timer).
 * @returns The steps.
 */
export function implicitSteps(
  timeoutMinutes: number | null,
): Array<{ approvers: string[]; fallback: string | null; timeoutMinutes: number | null }> {
  return [{ approvers: ['HOST'], fallback: null, timeoutMinutes }];
}

/** What follows a step's timeout. */
export type TimeoutOutcome = { kind: 'NEXT_STEP'; stepIndex: number } | { kind: 'FINAL'; action: ApprovalFinalTimeoutAction };

/**
 * @param mode           - Chain mode.
 * @param stepIndex      - Step that timed out (or could not be asked).
 * @param stepCount      - Steps of the chain.
 * @param onFinalTimeout - Policy action.
 * @returns The next step (ESCALATION) or the final action.
 */
export function afterTimeout(
  mode: ApprovalChainMode,
  stepIndex: number,
  stepCount: number,
  onFinalTimeout: ApprovalFinalTimeoutAction,
): TimeoutOutcome {
  if (mode === 'ESCALATION' && stepIndex + 1 < stepCount) return { kind: 'NEXT_STEP', stepIndex: stepIndex + 1 };
  return { kind: 'FINAL', action: onFinalTimeout };
}

/**
 * A step nobody can be asked for is skipped. In both modes the chain moves to the next step;
 * after the last one the final action applies.
 *
 * @param stepIndex      - Skipped step.
 * @param stepCount      - Steps of the chain.
 * @param onFinalTimeout - Policy action.
 * @returns Next step or final action.
 */
export function afterSkip(stepIndex: number, stepCount: number, onFinalTimeout: ApprovalFinalTimeoutAction): TimeoutOutcome {
  if (stepIndex + 1 < stepCount) return { kind: 'NEXT_STEP', stepIndex: stepIndex + 1 };
  return { kind: 'FINAL', action: onFinalTimeout };
}

/**
 * @param mode      - Chain mode.
 * @param stepIndex - Step just approved.
 * @param stepCount - Steps of the chain.
 * @returns ADMIT, or the next step a SEQUENTIAL chain still needs.
 */
export function afterApproval(
  mode: ApprovalChainMode,
  stepIndex: number,
  stepCount: number,
): { kind: 'ADMIT' } | { kind: 'NEXT_STEP'; stepIndex: number } {
  if (mode === 'SEQUENTIAL' && stepIndex + 1 < stepCount) return { kind: 'NEXT_STEP', stepIndex: stepIndex + 1 };
  return { kind: 'ADMIT' };
}

/** A parsed approver reference. */
export type ApproverRefParsed =
  | { type: 'HOST' | 'HOST_MANAGER' }
  | { type: 'ROLE'; roleCode: string }
  | { type: 'USER'; userId: string };

/**
 * @param ref - `HOST`, `HOST_MANAGER`, `ROLE:<CODE>` or `USER:<uuid>` (validated by the schema).
 * @returns The parsed reference.
 */
export function parseApproverRef(ref: string): ApproverRefParsed {
  if (ref.startsWith('ROLE:')) return { type: 'ROLE', roleCode: ref.slice(5) };
  if (ref.startsWith('USER:')) return { type: 'USER', userId: ref.slice(5).toLowerCase() };
  return { type: ref === 'HOST_MANAGER' ? 'HOST_MANAGER' : 'HOST' };
}

/** The approver columns of an approval row. */
export interface ApprovalRowRef {
  approverType: string;
  approverEmployeeId: string | null;
  approverRoleCode: string | null;
  approverUserId: string | null;
}

/** A signed-in user as an approver. */
export interface ApproverIdentity {
  userId: string;
  employeeId: string | null;
  roleCode: string;
  /** Sites the user works at; null = every site (`visit.view_all_sites`). Limits ROLE steps. */
  siteIds: readonly string[] | null;
}

/**
 * Whether a signed-in user may decide an open approval row (they also need `approval.decide`,
 * checked by the route guard). A ROLE step is for the people of that role at the visit's site;
 * hosts, managers and users named in the policy decide wherever the visit is.
 *
 * @param row    - Approval row.
 * @param me     - The user.
 * @param siteId - Site of the visit.
 * @returns true when the row is theirs.
 */
export function canDecideRow(row: ApprovalRowRef, me: ApproverIdentity, siteId: string): boolean {
  switch (row.approverType as ApproverType) {
    case 'HOST':
    case 'HOST_MANAGER':
      return me.employeeId !== null && row.approverEmployeeId === me.employeeId;
    case 'ROLE':
      return row.approverRoleCode === me.roleCode && (me.siteIds === null || me.siteIds.includes(siteId));
    case 'USER':
      return row.approverUserId === me.userId;
    default:
      return false;
  }
}

/**
 * Builds the json-logic facts of a visit (SYSTEM_DESIGN §5.5 variable list).
 *
 * @param input - Visit, visitor, host and clock facts.
 * @returns Nested data for `{ "var": "visitor.isRepeat" }` etc.
 */
export function ruleFacts(input: {
  typeCode: string;
  siteCode: string;
  gateCode: string | null;
  purpose: string;
  visitCount: number;
  lastVisitAt: Date | null;
  watchlist: 'NONE' | 'ALERT' | 'BLOCK';
  hostDepartment: string | null;
  hostActive: boolean;
  now: Date;
  local: { hour: number; dayOfWeek: number };
}): RuleData {
  const days = input.lastVisitAt ? Math.floor((input.now.getTime() - input.lastVisitAt.getTime()) / 86_400_000) : null;
  return {
    visitor: {
      isRepeat: input.visitCount > 0,
      visitCount: input.visitCount,
      daysSinceLastVisit: days,
      watchlist: input.watchlist,
    },
    visit: { typeCode: input.typeCode, siteCode: input.siteCode, gateCode: input.gateCode, purpose: input.purpose },
    host: { department: input.hostDepartment, isActive: input.hostActive },
    time: {
      hour: input.local.hour,
      dayOfWeek: input.local.dayOfWeek,
      // Working hours: Monday–Saturday 09:00–18:00 site time. There is no working-hours or
      // holiday calendar in the registry yet (TODO(step-7+)), so isHoliday is always false.
      isWorkingHours: input.local.dayOfWeek <= 6 && input.local.hour >= 9 && input.local.hour < 18,
      isHoliday: false,
    },
  };
}
