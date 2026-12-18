/**
 * @file features/studio/flowModel.ts
 * @module web/features/studio
 *
 * The pure model behind the check-in flow editor (SYSTEM_DESIGN §5.6, §5.11): moving, adding,
 * removing and configuring steps of a `FlowDefinition`, always keeping the guardrails the server
 * enforces (MOBILE first, REVIEW last, each step once) and validating with the shared
 * `FlowDefinitionSchema`. Also says, per step, how the guard's FlowRunner treats it today, so the
 * editor can be honest (OTP and ID_PROOF have no API yet and are skipped; TYPE, FORM and HOST are
 * always asked). Unit tested in flowModel.spec.ts.
 */
import {
  CHECKIN_STEP_IDS,
  FlowDefinitionSchema,
  type CheckinStepId,
  type FlowDefinition,
  type FlowStep,
} from '@entrygate/shared';

/** How the guard app treats a step (see pages/guard/checkin/flowPlan.ts). */
export type StepSupport =
  /** First or last step: cannot be moved, removed or made conditional. */
  | 'fixed'
  /** Always asked: the step's data is needed to create the visit, so a condition is ignored. */
  | 'always'
  /** Fully configurable: required, skippable and a condition. */
  | 'configurable'
  /** The API cannot verify / store it yet; the runner skips it. */
  | 'unsupported';

/** Step -> support level. */
export function stepSupport(id: CheckinStepId): StepSupport {
  switch (id) {
    case 'MOBILE':
    case 'REVIEW':
      return 'fixed';
    case 'TYPE':
    case 'FORM':
    case 'HOST':
      return 'always';
    case 'OTP':
    case 'ID_PROOF':
      return 'unsupported';
    default:
      return 'configurable';
  }
}

/** Steps that can still be added (not already in the flow). */
export function addableSteps(def: FlowDefinition): CheckinStepId[] {
  const used = new Set(def.steps.map((s) => s.id));
  return CHECKIN_STEP_IDS.filter((id) => !used.has(id));
}

/** Adds a step just before REVIEW (the last step). */
export function addStep(def: FlowDefinition, id: CheckinStepId): FlowDefinition {
  if (def.steps.some((s) => s.id === id)) return def;
  const steps = [...def.steps];
  const at =
    steps.length > 0 && steps[steps.length - 1]?.id === 'REVIEW' ? steps.length - 1 : steps.length;
  steps.splice(at, 0, { id, required: true });
  return { steps };
}

/** Removes a step; MOBILE and REVIEW cannot be removed. */
export function removeStep(def: FlowDefinition, id: CheckinStepId): FlowDefinition {
  if (stepSupport(id) === 'fixed') return def;
  return { steps: def.steps.filter((s) => s.id !== id) };
}

/** Moves a step one place; never above MOBILE or below REVIEW, and the fixed steps stay put. */
export function moveStep(def: FlowDefinition, id: CheckinStepId, delta: -1 | 1): FlowDefinition {
  const i = def.steps.findIndex((s) => s.id === id);
  const j = i + delta;
  const a = def.steps[i];
  const b = def.steps[j];
  if (!a || !b || stepSupport(a.id) === 'fixed' || stepSupport(b.id) === 'fixed') return def;
  const steps = [...def.steps];
  steps[i] = b;
  steps[j] = a;
  return { steps };
}

/** Changes the options of a step; an `undefined` value removes the option (clean payload). */
export function updateStep(
  def: FlowDefinition,
  id: CheckinStepId,
  patch: Partial<Pick<FlowStep, 'required' | 'skippable' | 'enabledIf'>>,
): FlowDefinition {
  return {
    steps: def.steps.map((s) => {
      if (s.id !== id) return s;
      const next: FlowStep = { ...s, ...patch };
      if (next.enabledIf === undefined || next.enabledIf === null) delete next.enabledIf;
      if (next.skippable !== true) delete next.skippable;
      return next;
    }),
  };
}

/** Result of validating a flow. */
export type FlowValidation =
  { ok: true; definition: FlowDefinition } | { ok: false; messages: string[] };

/** Validates with the shared schema (the same check the API runs on save). */
export function validateFlow(def: FlowDefinition): FlowValidation {
  const parsed = FlowDefinitionSchema.safeParse(def);
  if (parsed.success) return { ok: true, definition: parsed.data };
  return { ok: false, messages: parsed.error.issues.map((i) => i.message) };
}

/** True when two definitions are the same flow (step order and options). */
export function sameFlow(a: FlowDefinition, b: FlowDefinition): boolean {
  return JSON.stringify(a.steps) === JSON.stringify(b.steps);
}
