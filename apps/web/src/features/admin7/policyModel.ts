/**
 * @file features/admin7/policyModel.ts
 * @module web/features/admin7
 *
 * Pure model of the approval policy editor (SYSTEM_DESIGN §5.7, contracts/approvals.ts): the
 * editable draft, conversion to and from the API shape, the approver reference helpers
 * (`HOST`, `HOST_MANAGER`, `ROLE:<CODE>`, `USER:<id>`), plain-language validation and the
 * "role cannot decide" warnings. No React here so it is unit-tested directly.
 */
import {
  ApprovalPolicyCreateSchema,
  type ApprovalPolicy,
  type ApprovalPolicyCreate,
  type ApprovalPolicyDefinitionInput,
} from '@entrygate/shared';
import type { LabelKey } from '@/i18n/en';

/** Approver kinds an admin can choose. */
export const APPROVER_KINDS = ['HOST', 'HOST_MANAGER', 'ROLE', 'USER'] as const;
/** An approver kind. */
export type ApproverKind = (typeof APPROVER_KINDS)[number];

/** Most approvers in one step (the contract's limit). */
export const MAX_APPROVERS = 5;
/** Most steps in one policy (the contract's limit). */
export const MAX_STEPS = 20;
/** Timeout a new step starts with. */
export const DEFAULT_TIMEOUT_MINUTES = 15;

/**
 * Splits an approver reference into kind and value.
 *
 * @param ref - `HOST`, `HOST_MANAGER`, `ROLE:SECURITY_ADMIN` or `USER:<uuid>`.
 * @returns The kind and the value after the colon (empty for HOST / HOST_MANAGER).
 */
export function parseApprover(ref: string): { kind: ApproverKind; value: string } {
  if (ref === 'HOST_MANAGER') return { kind: 'HOST_MANAGER', value: '' };
  if (ref.startsWith('ROLE:')) return { kind: 'ROLE', value: ref.slice(5) };
  if (ref.startsWith('USER:')) return { kind: 'USER', value: ref.slice(5) };
  return { kind: 'HOST', value: '' };
}

/**
 * Builds an approver reference.
 *
 * @param kind - The approver kind.
 * @param value - Role code or user id for ROLE / USER; ignored otherwise.
 * @returns The reference string the API expects.
 */
export function formatApprover(kind: ApproverKind, value: string): string {
  return kind === 'ROLE' || kind === 'USER' ? `${kind}:${value}` : kind;
}

/** One editable step. `uid` is a local React key only (never sent). */
export interface StepDraft {
  uid: string;
  approvers: string[];
  fallback: string | null;
  /** Kept as a number or null while the admin is typing. */
  timeoutMinutes: number | null;
}

/** The editable policy. */
export interface PolicyDraft {
  name: string;
  priority: number;
  mode: 'ESCALATION' | 'SEQUENTIAL';
  onFinalTimeout: ApprovalPolicy['onFinalTimeout'];
  steps: StepDraft[];
  /** json-logic or null (= only where linked). */
  when: unknown;
  /** json-logic or null. */
  autoApproveIf: unknown;
}

let stepCounter = 0;
/** A fresh step with the host as the approver. */
export function newStep(approvers: string[] = ['HOST']): StepDraft {
  stepCounter += 1;
  return {
    uid: `step-${stepCounter}`,
    approvers,
    fallback: null,
    timeoutMinutes: DEFAULT_TIMEOUT_MINUTES,
  };
}

/** A blank policy: the host decides, then the gate may admit. */
export function emptyDraft(): PolicyDraft {
  return {
    name: '',
    priority: 100,
    mode: 'ESCALATION',
    onFinalTimeout: 'GUARD_OVERRIDE',
    steps: [newStep()],
    when: null,
    autoApproveIf: null,
  };
}

/**
 * Turns a stored policy (or one of its older versions' definitions) into a draft.
 *
 * @param policy - The policy being edited.
 * @param definition - Optional older definition to load over the policy's own (a version).
 */
export function draftFromPolicy(policy: ApprovalPolicy, definition?: unknown): PolicyDraft {
  const def = (definition ?? policy.definition) as ApprovalPolicy['definition'];
  return {
    name: policy.name,
    priority: policy.priority,
    mode: def.mode ?? 'ESCALATION',
    onFinalTimeout: policy.onFinalTimeout,
    steps: (def.steps ?? []).map((s) => {
      const step = newStep([...s.approvers]);
      step.fallback = s.fallback ?? null;
      step.timeoutMinutes = s.timeoutMinutes;
      return step;
    }),
    when: def.when ?? null,
    autoApproveIf: def.autoApproveIf ?? null,
  };
}

/** The API body of a draft (steps without local ids). */
export function draftToBody(draft: PolicyDraft): ApprovalPolicyCreate {
  const definition: ApprovalPolicyDefinitionInput = {
    mode: draft.mode,
    when: draft.when ?? null,
    autoApproveIf: draft.autoApproveIf ?? null,
    steps: draft.steps.map((s) => ({
      approvers: s.approvers,
      fallback: s.fallback,
      timeoutMinutes: s.timeoutMinutes ?? 0,
    })),
  };
  return {
    name: draft.name.trim(),
    priority: draft.priority,
    onFinalTimeout: draft.onFinalTimeout,
    definition,
  };
}

/** What is wrong with a draft, as label keys the screen shows (and which step, when it is one). */
export interface DraftProblem {
  key: LabelKey;
  /** 0-based step index when the problem belongs to a step. */
  step?: number;
}

/**
 * Checks a draft before the server does, in plain language. The final word is the shared Zod
 * schema (it also validates both rules with the POLICY variable set).
 *
 * @param draft - The draft.
 * @returns Problems in reading order; empty when the draft can be sent.
 */
export function validateDraft(draft: PolicyDraft): DraftProblem[] {
  const problems: DraftProblem[] = [];
  if (draft.name.trim().length < 1) problems.push({ key: 'a7.policy.err.name' });
  if (draft.name.trim().length > 80) problems.push({ key: 'a7.policy.err.nameLong' });
  if (!Number.isInteger(draft.priority) || draft.priority < 0 || draft.priority > 10000) {
    problems.push({ key: 'a7.policy.err.priority' });
  }
  if (draft.steps.length < 1) problems.push({ key: 'a7.policy.err.noSteps' });
  draft.steps.forEach((s, i) => {
    if (s.approvers.length < 1) problems.push({ key: 'a7.policy.err.noApprover', step: i });
    if (
      s.approvers.some((a) => !isComplete(a)) ||
      (s.fallback !== null && !isComplete(s.fallback))
    ) {
      problems.push({ key: 'a7.policy.err.incomplete', step: i });
    }
    if (new Set(s.approvers).size !== s.approvers.length) {
      problems.push({ key: 'a7.policy.err.duplicate', step: i });
    }
    if (
      s.timeoutMinutes === null ||
      !Number.isInteger(s.timeoutMinutes) ||
      s.timeoutMinutes < 1 ||
      s.timeoutMinutes > 1440
    ) {
      problems.push({ key: 'a7.policy.err.timeout', step: i });
    }
  });
  if (problems.length === 0) {
    const parsed = ApprovalPolicyCreateSchema.safeParse(draftToBody(draft));
    if (!parsed.success) problems.push({ key: 'a7.policy.err.rules' });
  }
  return problems;
}

/** HOST / HOST_MANAGER are always complete; ROLE / USER need their value. */
function isComplete(ref: string): boolean {
  const { kind, value } = parseApprover(ref);
  return kind === 'HOST' || kind === 'HOST_MANAGER' || value.trim().length > 0;
}

/** A role as the warning check needs it. */
export interface RolePermissions {
  code: string;
  permissions: readonly string[];
}

/**
 * Role codes used as approvers (or fallbacks) whose role does not hold `approval.decide`: such a
 * step is treated as "nobody can decide" by the server, so the admin should know before saving.
 *
 * @param draft - The draft.
 * @param roles - Roles with their permissions; omit (undefined) when the admin cannot read roles.
 * @returns Distinct role codes that cannot decide. Unknown codes count as not able to decide.
 */
export function rolesThatCannotDecide(
  draft: PolicyDraft,
  roles: readonly RolePermissions[] | undefined,
): string[] {
  if (!roles) return [];
  const refs = draft.steps.flatMap((s) => [...s.approvers, ...(s.fallback ? [s.fallback] : [])]);
  const out = new Set<string>();
  for (const ref of refs) {
    const { kind, value } = parseApprover(ref);
    if (kind !== 'ROLE' || value === '') continue;
    const role = roles.find((r) => r.code === value);
    if (!role?.permissions.includes('approval.decide')) out.add(value);
  }
  return [...out];
}

/** True when two drafts would produce the same API body (to disable "Publish" when nothing changed). */
export function sameDraft(a: PolicyDraft, b: PolicyDraft): boolean {
  return JSON.stringify(draftToBody(a)) === JSON.stringify(draftToBody(b));
}
