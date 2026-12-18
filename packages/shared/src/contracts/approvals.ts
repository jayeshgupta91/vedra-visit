/**
 * @file contracts/approvals.ts
 * @module shared/contracts
 *
 * Approval policies and chains (ROADMAP Step 5; SYSTEM_DESIGN §5.7, §6.4; ADR-029, ADR-034).
 * The API validates policy writes with these schemas; Config Studio's policy editor and the
 * host/guard approval screens type their hooks with them.
 *
 * Routes (all `/api/v1`):
 *   GET    /admin/approval-policies                       config.manage  → { items: ApprovalPolicy[] }
 *   POST   /admin/approval-policies                       config.manage  ApprovalPolicyCreate → ApprovalPolicy (v1, active)
 *   PUT    /admin/approval-policies/:id                   config.manage  ApprovalPolicyCreate → publishes version + 1
 *                                                         (running chains keep the version they started with)
 *   POST   /admin/approval-policies/:id/status            config.manage  { isActive }
 *   GET    /admin/approval-policies/:id/versions          config.manage  → { items: ApprovalPolicyVersion[] }
 *   PUT    /admin/visitor-types/:id/approval-policy       config.manage  { policyId | null }
 *   GET    /approvals/mine                                approval.decide → { items: VisitSummary[] } (every
 *                                                         visit with an open step the caller may decide)
 *   GET    /approvals/visit/:visitId                      approval.decide or visit.view → ApprovalChain
 *   POST   /approvals/:visitId/decision                   approval.decide (contracts/visits.ts)
 *
 * Who may decide an open step: HOST / HOST_MANAGER = the user linked to that employee;
 * ROLE:<CODE> = any active user with that role; USER:<id> = that user. In every case the user
 * also needs `approval.decide` (a role step whose users lack it is treated as "nobody can
 * decide", so the step's fallback, the `approval.fallbackApprover` setting or the next step
 * applies).
 */
import { z } from 'zod';
import {
  APPROVAL_CHAIN_MODES,
  APPROVAL_FINAL_TIMEOUT_ACTIONS,
  APPROVAL_STATUSES,
  APPROVER_REF_PATTERN,
  APPROVER_TYPES,
} from '../config/codes.js';
import { validateRule } from '../rules/json-logic.js';

const Uuid = z.uuid();
const IsoDateTime = z.iso.datetime({ offset: true });

/** Error codes of the approval routes. */
export const ApprovalErrorCode = {
  APPROVAL_POLICY_NOT_FOUND: 'APPROVAL_POLICY_NOT_FOUND',
  /** 409: another policy of the tenant has this name. */
  APPROVAL_POLICY_NAME_TAKEN: 'APPROVAL_POLICY_NAME_TAKEN',
  /** 409: nothing changed. */
  APPROVAL_POLICY_UNCHANGED: 'APPROVAL_POLICY_UNCHANGED',
  /** 409: linking an inactive policy to a visitor type. */
  APPROVAL_POLICY_INACTIVE: 'APPROVAL_POLICY_INACTIVE',
  /** 404 on a decision: no open step of this visit that the caller may decide. */
  APPROVAL_NOT_YOURS: 'APPROVAL_NOT_YOURS',
} as const;
/** An approval error code. */
export type ApprovalErrorCode = (typeof ApprovalErrorCode)[keyof typeof ApprovalErrorCode];

/** HOST | HOST_MANAGER | ROLE:<CODE> | USER:<uuid>. */
export const ApproverRefSchema = z
  .string()
  .regex(APPROVER_REF_PATTERN, 'Use HOST, HOST_MANAGER, ROLE:<CODE> or USER:<id>');
/** An approver reference. */
export type ApproverRef = z.infer<typeof ApproverRefSchema>;

/** A json-logic rule (validated with the POLICY variable set) or null. */
const PolicyRuleSchema = z
  .unknown()
  .optional()
  .transform((v) => (v === undefined ? null : v))
  .superRefine((rule, ctx) => {
    if (rule === null) return;
    for (const issue of validateRule(rule, { context: 'POLICY' })) {
      ctx.addIssue({
        code: 'custom',
        path: issue.path ? issue.path.split('.') : [],
        message: issue.message,
      });
    }
  });

/**
 * One step of a chain. `approvers` is an any-of list: whichever of them answers first decides
 * the step (e.g. the host OR reception). `fallback` is asked when none of them can decide
 * (no login, no manager, nobody with the role). The legacy shape `{ approver, timeoutMinutes }`
 * (seeded before Step 5) is accepted and normalised to `approvers: [approver]`.
 */
export const ApprovalStepSchema = z.preprocess(
  (raw) => {
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'approver' in raw) {
      const { approver, ...rest } = raw as Record<string, unknown>;
      return { approvers: [approver], ...rest };
    }
    return raw;
  },
  z.object({
    approvers: z
      .array(ApproverRefSchema)
      .min(1)
      .max(5)
      .refine((v) => new Set(v).size === v.length, 'Each approver once'),
    fallback: ApproverRefSchema.nullable().default(null),
    /** Minutes before the step times out (§5.11: a chain can never wait forever silently). */
    timeoutMinutes: z.number().int().min(1).max(1440),
  }),
);
/** A normalised approval step. */
export type ApprovalStep = z.infer<typeof ApprovalStepSchema>;

/** A policy definition (`approval_policies.definition`). */
export const ApprovalPolicyDefinitionSchema = z.object({
  mode: z.enum(APPROVAL_CHAIN_MODES).default('ESCALATION'),
  /**
   * When the policy applies. Variables: §5.5 (`visit.*`, `visitor.*`, `host.*`, `time.*`).
   * null = only where linked (visitor type, or the `approval.policyId` setting).
   */
  when: PolicyRuleSchema,
  /** When true, the visitor is admitted without asking anyone (e.g. repeat visitor ≤ 30 days). */
  autoApproveIf: PolicyRuleSchema,
  steps: z.array(ApprovalStepSchema).min(1).max(20),
});
/** A policy definition (output: normalised). */
export type ApprovalPolicyDefinition = z.infer<typeof ApprovalPolicyDefinitionSchema>;
/** A policy definition as sent by a client (legacy step shape accepted). */
export type ApprovalPolicyDefinitionInput = z.input<typeof ApprovalPolicyDefinitionSchema>;

/** `POST /admin/approval-policies` and `PUT /admin/approval-policies/:id` body. */
export const ApprovalPolicyCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  /** Lower = evaluated first among rule-matched policies (0–10000). */
  priority: z.number().int().min(0).max(10000).default(100),
  onFinalTimeout: z.enum(APPROVAL_FINAL_TIMEOUT_ACTIONS),
  definition: ApprovalPolicyDefinitionSchema,
});
/** Create / publish body. */
export type ApprovalPolicyCreate = z.input<typeof ApprovalPolicyCreateSchema>;

/** `POST /admin/approval-policies/:id/status` body. */
export const ApprovalPolicyStatusSchema = z.object({ isActive: z.boolean() });

/** `PUT /admin/visitor-types/:id/approval-policy` body (null = unlink). */
export const VisitorTypePolicyLinkSchema = z.object({ policyId: Uuid.nullable() });

/** A policy as the admin screens show it. */
export const ApprovalPolicySchema = z.object({
  id: Uuid,
  name: z.string(),
  priority: z.number().int(),
  onFinalTimeout: z.enum(APPROVAL_FINAL_TIMEOUT_ACTIONS),
  definition: ApprovalPolicyDefinitionSchema,
  isActive: z.boolean(),
  version: z.number().int(),
  /** Visitor types linked to this policy. */
  visitorTypes: z.array(z.object({ id: Uuid, code: z.string(), name: z.string() })),
  updatedAt: IsoDateTime,
});
/** An approval policy. */
export type ApprovalPolicy = z.infer<typeof ApprovalPolicySchema>;

/** One published version (from config history). */
export const ApprovalPolicyVersionSchema = z.object({
  version: z.number().int(),
  at: IsoDateTime,
  changedByName: z.string().nullable(),
  definition: z.unknown(),
});
/** A policy version. */
export type ApprovalPolicyVersion = z.infer<typeof ApprovalPolicyVersionSchema>;

/** One step row of a visit's chain (`GET /approvals/visit/:visitId`). */
export const ApprovalChainStepSchema = z.object({
  id: Uuid,
  stepIndex: z.number().int(),
  approverType: z.enum(APPROVER_TYPES),
  /** Who may decide, for display: employee name, `Role <CODE>` or user name. */
  approverLabel: z.string(),
  status: z.enum(APPROVAL_STATUSES),
  dueAt: IsoDateTime.nullable(),
  decidedAt: IsoDateTime.nullable(),
  /** Whether the CALLER may decide this step now. */
  canDecide: z.boolean(),
});
/** An approval step row. */
export type ApprovalChainStep = z.infer<typeof ApprovalChainStepSchema>;

/** `GET /approvals/visit/:visitId`: the chain of one visit. */
export const ApprovalChainSchema = z.object({
  visitId: Uuid,
  policy: z
    .object({
      id: Uuid,
      name: z.string(),
      version: z.number().int(),
      mode: z.enum(APPROVAL_CHAIN_MODES),
    })
    .nullable(),
  onFinalTimeout: z.enum(APPROVAL_FINAL_TIMEOUT_ACTIONS),
  /** True once the last step timed out with onFinalTimeout GUARD_OVERRIDE: a guard with check-in rights may admit. */
  guardMayAdmit: z.boolean(),
  steps: z.array(ApprovalChainStepSchema),
});
/** A visit's approval chain. */
export type ApprovalChain = z.infer<typeof ApprovalChainSchema>;
