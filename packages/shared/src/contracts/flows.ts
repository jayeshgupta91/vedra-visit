/**
 * @file contracts/flows.ts
 * @module shared/contracts
 *
 * Forms Draft → Publish and check-in flows (ROADMAP Step 3, SYSTEM_DESIGN §5.6, §5.9; ADR-029,
 * ADR-032). All routes under `/api/v1`, Bearer token, tenant-scoped; writes are audited and
 * written to `config_history` in the same transaction; publishes bump the tenant config version
 * and send SSE `config.changed`.
 *
 * Forms (one per visitor type; published versions are immutable `form_versions` rows):
 *   GET    /admin/forms/:visitorTypeId            config.manage  draft + published version
 *   PUT    /admin/forms/:visitorTypeId/draft      config.manage  save draft      CONFIG.FORM_DRAFT_SAVED
 *   DELETE /admin/forms/:visitorTypeId/draft      config.manage  discard draft   CONFIG.FORM_DRAFT_DISCARDED
 *   POST   /admin/forms/:visitorTypeId/publish    config.manage  draft → new version  CONFIG.FORM_PUBLISHED
 *   GET    /admin/forms/:visitorTypeId/versions   config.manage  every version, newest first
 * (`PUT /admin/visitor-types/:id/form` still publishes directly, as before.)
 *
 * Check-in flows (scope columns: type / site / gate; most specific ACTIVE match wins:
 * type+gate > type+site > type > gate > site > tenant default; none → DEFAULT_CHECKIN_FLOW):
 *   GET  /admin/checkin-flows                     config.manage  all flows (inactive too)
 *   POST /admin/checkin-flows                     config.manage  create published v1  CONFIG.FLOW_CREATED
 *   PUT  /admin/checkin-flows/:id/draft           config.manage  save draft      CONFIG.FLOW_DRAFT_SAVED
 *   DELETE /admin/checkin-flows/:id/draft         config.manage  discard draft   CONFIG.FLOW_DRAFT_DISCARDED
 *   POST /admin/checkin-flows/:id/publish         config.manage  draft → version+1  CONFIG.FLOW_PUBLISHED
 *   POST /admin/checkin-flows/:id/status          config.manage  activate/deactivate CONFIG.FLOW_ACTIVATED/DEACTIVATED
 *   GET  /admin/checkin-flows/:id/versions        config.manage  published versions (history)
 *   GET  /checkin-flow?visitorTypeId=             visit.checkin  the flow the guard's device must run
 * `POST /visits` records the resolved flow's id and version on the visit.
 */
import { z } from 'zod';
import { CHECKIN_STEP_IDS, REQUIRED_CHECKIN_STEPS } from '../config/codes.js';
import { validateRule } from '../rules/json-logic.js';
import { FormDefinitionSchema } from './forms.js';

const Uuid = z.uuid();
const IsoDateTime = z.iso.datetime({ offset: true });

/** Error codes of the form and flow routes. */
export const FlowErrorCode = {
  /** 404 */
  VISITOR_TYPE_NOT_FOUND: 'VISITOR_TYPE_NOT_FOUND',
  /** 409: publish/discard without a draft. */
  FORM_NO_DRAFT: 'FORM_NO_DRAFT',
  /** 409: the draft equals the published version. */
  FORM_UNCHANGED: 'FORM_UNCHANGED',
  /** 404 */
  FLOW_NOT_FOUND: 'FLOW_NOT_FOUND',
  /** 409: another ACTIVE flow has the same scope (`details.flowId`). */
  FLOW_SCOPE_TAKEN: 'FLOW_SCOPE_TAKEN',
  /** 400: the site, gate or type does not exist, or the gate is not at the site. */
  FLOW_SCOPE_INVALID: 'FLOW_SCOPE_INVALID',
  /** 409: publish/discard without a draft. */
  FLOW_NO_DRAFT: 'FLOW_NO_DRAFT',
  /** 409: the draft equals the published flow, or status unchanged. */
  FLOW_UNCHANGED: 'FLOW_UNCHANGED',
} as const;

/* ----------------------------------------------------------------------------------- forms -- */

/** `GET /admin/forms/:visitorTypeId`. */
export const FormAdminSchema = z.object({
  visitorTypeId: Uuid,
  formId: Uuid,
  name: z.string(),
  published: z.object({
    versionId: Uuid,
    version: z.number().int(),
    definition: FormDefinitionSchema,
    publishedAt: IsoDateTime,
  }),
  /** Unpublished edits, or null. */
  draft: z
    .object({
      definition: FormDefinitionSchema,
      updatedAt: IsoDateTime,
      updatedByName: z.string().nullable(),
    })
    .nullable(),
});
/** A form with its draft. */
export type FormAdmin = z.infer<typeof FormAdminSchema>;

/** `PUT /admin/forms/:visitorTypeId/draft` body. Returns `FormAdmin`. */
export const SaveFormDraftSchema = z.object({ definition: FormDefinitionSchema });
/** Draft body. */
export type SaveFormDraft = z.infer<typeof SaveFormDraftSchema>;

/** `GET /admin/forms/:visitorTypeId/versions` item (newest first). */
export const FormVersionItemSchema = z.object({
  id: Uuid,
  version: z.number().int(),
  definition: FormDefinitionSchema,
  createdAt: IsoDateTime,
  createdByName: z.string().nullable(),
  /** The version check-in uses now. */
  isPublished: z.boolean(),
});
/** A form version. */
export type FormVersionItem = z.infer<typeof FormVersionItemSchema>;

/* ---------------------------------------------------------------------------------- flows -- */

/** One step of a check-in flow (§5.6). */
export const FlowStepSchema = z.object({
  id: z.enum(CHECKIN_STEP_IDS),
  /** The guard cannot finish without completing the step. */
  required: z.boolean().optional(),
  /** The guard may skip the step (e.g. PHOTO when the camera fails). */
  skippable: z.boolean().optional(),
  /**
   * Step shown only when this rule is true. Variables: `visit.*`, `visitor.*`, `time.*`,
   * `config.<registry key>` (e.g. `{ "var": "config.visit.photoRequired" }`).
   */
  enabledIf: z.unknown().optional(),
});
/** A flow step. */
export type FlowStep = z.infer<typeof FlowStepSchema>;

/**
 * A flow definition. Guardrails (§5.11): 1–20 unique steps, starts with MOBILE (the visitor
 * identifier) and ends with REVIEW; `enabledIf` rules use only whitelisted operators/variables.
 */
export const FlowDefinitionSchema = z
  .object({ steps: z.array(FlowStepSchema).min(1).max(20) })
  .superRefine((d, ctx) => {
    const ids = d.steps.map((s) => s.id);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: 'custom', path: ['steps'], message: 'Each step can appear once' });
    }
    for (const required of REQUIRED_CHECKIN_STEPS) {
      if (!ids.includes(required)) {
        ctx.addIssue({
          code: 'custom',
          path: ['steps'],
          message: `The ${required} step is required`,
        });
      }
    }
    if (ids[0] !== 'MOBILE') {
      ctx.addIssue({ code: 'custom', path: ['steps', 0], message: 'The flow starts with MOBILE' });
    }
    if (ids.at(-1) !== 'REVIEW') {
      ctx.addIssue({ code: 'custom', path: ['steps'], message: 'The flow ends with REVIEW' });
    }
    d.steps.forEach((s, i) => {
      if (s.enabledIf === undefined || s.enabledIf === null) return;
      if (s.id === 'MOBILE' || s.id === 'REVIEW') {
        ctx.addIssue({
          code: 'custom',
          path: ['steps', i, 'enabledIf'],
          message: `${s.id} is always shown`,
        });
        return;
      }
      for (const issue of validateRule(s.enabledIf, { context: 'FLOW' })) {
        ctx.addIssue({
          code: 'custom',
          path: ['steps', i, 'enabledIf', ...(issue.path ? issue.path.split('.') : [])],
          message: issue.message,
        });
      }
    });
  });
/** A flow definition. */
export type FlowDefinition = z.infer<typeof FlowDefinitionSchema>;

/**
 * The built-in flow used when a tenant has no active flow for the scope: the fixed steps the
 * guard app ran before flows existed (consent on the review screen).
 */
export const DEFAULT_CHECKIN_FLOW: FlowDefinition = {
  steps: [
    { id: 'MOBILE', required: true },
    { id: 'TYPE', required: true },
    { id: 'PHOTO', required: true },
    { id: 'FORM', required: true },
    { id: 'HOST', required: true },
    { id: 'CONSENT', required: true },
    { id: 'REVIEW', required: true },
  ],
};

/** A flow as the admin sees it. */
export const CheckinFlowSchema = z.object({
  id: Uuid,
  name: z.string(),
  visitorTypeId: Uuid.nullable(),
  siteId: Uuid.nullable(),
  gateId: Uuid.nullable(),
  definition: FlowDefinitionSchema,
  version: z.number().int(),
  draftDefinition: FlowDefinitionSchema.nullable(),
  isActive: z.boolean(),
  publishedAt: IsoDateTime,
  publishedByName: z.string().nullable(),
});
/** An admin flow item. */
export type CheckinFlow = z.infer<typeof CheckinFlowSchema>;

/** `GET /admin/checkin-flows` response. */
export const CheckinFlowListSchema = z.object({ items: z.array(CheckinFlowSchema) });

/**
 * `POST /admin/checkin-flows` body: creates an ACTIVE, published v1 for the scope (all null =
 * tenant default). `gateId` needs `siteId` (the gate's site). 409 FLOW_SCOPE_TAKEN.
 */
export const CreateCheckinFlowSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    visitorTypeId: Uuid.nullable().default(null),
    siteId: Uuid.nullable().default(null),
    gateId: Uuid.nullable().default(null),
    definition: FlowDefinitionSchema,
  })
  .refine((f) => f.gateId === null || f.siteId !== null, {
    message: 'A gate flow also names its site',
    path: ['siteId'],
  });
/** Create body. */
export type CreateCheckinFlow = z.infer<typeof CreateCheckinFlowSchema>;

/** `PUT /admin/checkin-flows/:id/draft` body. Returns `CheckinFlow`. */
export const SaveFlowDraftSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  definition: FlowDefinitionSchema,
});
/** Draft body. */
export type SaveFlowDraft = z.infer<typeof SaveFlowDraftSchema>;

/** `POST /admin/checkin-flows/:id/status` body. Activation re-checks the scope (409). */
export const FlowStatusSchema = z.object({ isActive: z.boolean() });

/** `GET /admin/checkin-flows/:id/versions` item (newest first). */
export const FlowVersionItemSchema = z.object({
  version: z.number().int(),
  definition: FlowDefinitionSchema,
  publishedAt: IsoDateTime.nullable(),
  publishedByName: z.string().nullable(),
  isCurrent: z.boolean(),
});
/** A published flow version. */
export type FlowVersionItem = z.infer<typeof FlowVersionItemSchema>;

/** `GET /checkin-flow` query. Site and gate come from the device (`x-gate-id`). */
export const ResolveFlowQuerySchema = z.object({ visitorTypeId: Uuid.optional() });

/** `GET /checkin-flow` response. `flowId`/`version` are null for the built-in default. */
export const ResolvedCheckinFlowSchema = z.object({
  flowId: Uuid.nullable(),
  name: z.string(),
  version: z.number().int().nullable(),
  definition: FlowDefinitionSchema,
});
/** The flow a device runs. */
export type ResolvedCheckinFlow = z.infer<typeof ResolvedCheckinFlowSchema>;
