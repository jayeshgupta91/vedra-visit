/**
 * @file contracts/rules.ts
 * @module shared/contracts
 *
 * Rule tester contract (SYSTEM_DESIGN §5.5, §5.11 "Test rule" panel; ROADMAP Step 3):
 *
 *   POST /admin/rules/test   config.manage   validate + evaluate a rule against sample data
 *
 * Pure evaluation, no state change, not audited. The evaluator is `evaluateRule` from
 * `rules/json-logic.ts`, the same code the browser runs.
 */
import { z } from 'zod';

/** Rule contexts (which variables are allowed). */
export const RULE_CONTEXT_KINDS = ['FORM', 'FLOW', 'POLICY'] as const;

/** `POST /admin/rules/test` body. */
export const RuleTestRequestSchema = z.object({
  /** The rule (json-logic). */
  rule: z.unknown(),
  context: z.enum(RULE_CONTEXT_KINDS).default('POLICY'),
  /** Field keys allowed as `form.<key>` (optional; any camelCase key when omitted). */
  formKeys: z
    .array(z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/))
    .max(40)
    .optional(),
  /** Sample values, e.g. `{ visit: { typeCode: 'VENDOR' }, form: { laptop: true } }`. */
  data: z.record(z.string(), z.unknown()).default({}),
});
/** Rule test body. */
export type RuleTestRequest = z.infer<typeof RuleTestRequestSchema>;

/**
 * Response. `valid: false` lists the problems (unknown operator/variable, too deep/large) and
 * does not evaluate. Otherwise `result` is the rule's value and `matches` its truthiness.
 */
export const RuleTestResponseSchema = z.object({
  valid: z.boolean(),
  issues: z.array(z.object({ path: z.string(), code: z.string(), message: z.string() })),
  result: z.unknown().nullable(),
  matches: z.boolean().nullable(),
});
/** Rule test response. */
export type RuleTestResponse = z.infer<typeof RuleTestResponseSchema>;
