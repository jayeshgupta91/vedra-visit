/**
 * @file pages/guard/checkin/flowPlan.ts
 * @module web/pages/guard/checkin
 *
 * Turns a configured check-in flow (`GET /checkin-flow`, SYSTEM_DESIGN §5.6) into the list of
 * screens the guard walks through (no React; unit tested in flowPlan.spec.ts). The `FlowRunner`
 * uses it; the Config Studio flow editor shows the same preview.
 *
 * Rules, and why:
 *   - A step's `enabledIf` rule is evaluated with the shared whitelisted evaluator on the facts the
 *     guard's screen knows (`visit.*`, `visitor.*`, `time.*`, `config.<key>`). A rule that cannot
 *     be evaluated shows the step (fail-open: never hide a screen silently, like form `showIf`).
 *   - MOBILE and REVIEW always run (the flow schema guarantees them).
 *   - TYPE, FORM and HOST always run, whatever the flow says: the API cannot create a visit
 *     without a visitor type, the visitor's name (asked on the FORM screen) and a host with a
 *     purpose. A flow that omits them gets them back at their usual place; their `enabledIf` is
 *     ignored for the same reason.
 *   - CONSENT: the consent text and checkbox stay on the REVIEW screen (the built-in behaviour)
 *     when CONSENT is missing or sits right before REVIEW; a CONSENT step elsewhere gets a screen
 *     of its own. The API requires `consent: true`, so consent is never dropped.
 *   - OTP and ID_PROOF have no API support yet (no contract to verify a code or store an ID
 *     proof): they are skipped, never blocking a check-in. TODO(step-5+): implement with the API.
 */
import {
  CHECKIN_STEP_IDS,
  ruleMatches,
  type CheckinStepId,
  type FlowDefinition,
  type FlowStep,
  type RuleData,
  type VisitorLookupResponse,
} from '@entrygate/shared';
import type { EffectiveVisitFlags } from '@/config/visitFlags';
import type { StepId } from './checkinFlow';

/** Usual order of the screens, used to place a missing required screen and to settle a changed plan. */
const CANONICAL: readonly StepId[] = [
  'mobile',
  'type',
  'photo',
  'details',
  'host',
  'consent',
  'review',
];

/** The screen of each flow step; `null` = not supported yet (skipped). */
const SCREEN_OF: Record<CheckinStepId, StepId | null> = {
  MOBILE: 'mobile',
  OTP: null,
  TYPE: 'type',
  PHOTO: 'photo',
  FORM: 'details',
  ID_PROOF: null,
  HOST: 'host',
  CONSENT: 'consent',
  REVIEW: 'review',
};

/** Screens that cannot be left out (see the file header). */
const ALWAYS: readonly StepId[] = ['mobile', 'type', 'details', 'host', 'review'];

/** The result of {@link planSteps}. */
export interface FlowPlan {
  /** The screens to show, in order, for the current facts. */
  screens: StepId[];
  /** True when the consent checkbox is on the review screen. */
  consentOnReview: boolean;
  /** The flow's own settings for the photo step (`skippable`), if the step is in the flow. */
  photoSkippable: boolean;
}

/** The facts a flow rule can read. */
export interface FlowRuleInput {
  typeCode: string | null;
  siteCode: string | null;
  gateCode: string | null;
  purpose: string;
  lookup: VisitorLookupResponse | null;
  /** Resolved non-sensitive config values by registry key (`values` of the snapshot). */
  configValues: Record<string, unknown>;
  /** The type's flags with the site/gate overrides applied; they replace `config.visit.*`. */
  effective: EffectiveVisitFlags | null;
  now?: Date;
}

/** `{ 'a.b': 1 }` → `{ a: { b: 1 } }`: the evaluator's `var` walks nested objects. */
function nest(values: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    const parts = key.split('.');
    const last = parts.pop() as string;
    let node = out;
    for (const part of parts) {
      const next = node[part];
      if (typeof next === 'object' && next !== null) {
        node = next as Record<string, unknown>;
      } else {
        const created: Record<string, unknown> = {};
        node[part] = created;
        node = created;
      }
    }
    node[last] = value;
  }
  return out;
}

/**
 * Builds the data object flow rules are evaluated against.
 *
 * `time.*` is the guard device's local clock: `dayOfWeek` is 1 (Monday) to 7 (Sunday),
 * `isWorkingHours` is 09:00–18:00 on Monday to Friday and `isHoliday` is false (there is no holiday
 * calendar yet). `config.visit.requiresApproval|photoRequired|maxDurationMinutes` are the EFFECTIVE
 * values for the chosen type (the type's own flag unless a site/gate override applies), so
 * `{ "var": "config.visit.photoRequired" }` means "a photo is required here".
 *
 * @param input - See {@link FlowRuleInput}.
 * @returns Data for `ruleMatches`.
 */
export function buildFlowRuleData(input: FlowRuleInput): RuleData {
  const now = input.now ?? new Date();
  const hour = now.getHours();
  const jsDay = now.getDay();
  const dayOfWeek = jsDay === 0 ? 7 : jsDay;
  const visitor = input.lookup?.visitor ?? null;
  const days = visitor?.lastVisitAt
    ? Math.floor((now.getTime() - new Date(visitor.lastVisitAt).getTime()) / 86_400_000)
    : null;
  const config = nest(input.configValues);
  if (input.effective) {
    const visit = (config['visit'] ?? {}) as Record<string, unknown>;
    visit['requiresApproval'] = input.effective.requiresApproval;
    visit['photoRequired'] = input.effective.photoRequired;
    visit['maxDurationMinutes'] = input.effective.maxDurationMinutes;
    config['visit'] = visit;
  }
  return {
    visit: {
      typeCode: input.typeCode,
      siteCode: input.siteCode,
      gateCode: input.gateCode,
      purpose: input.purpose || null,
    },
    visitor: {
      isRepeat: visitor !== null,
      visitCount: visitor?.visitCount ?? 0,
      daysSinceLastVisit: days,
      watchlist: input.lookup?.watchlist ?? 'NONE',
    },
    time: {
      hour,
      dayOfWeek,
      isWorkingHours: dayOfWeek <= 5 && hour >= 9 && hour < 18,
      isHoliday: false,
    },
    config,
  };
}

function isEnabled(step: FlowStep, data: RuleData): boolean {
  if (step.enabledIf === undefined || step.enabledIf === null) return true;
  try {
    return ruleMatches(step.enabledIf, data);
  } catch {
    return true; // fail-open, see the file header
  }
}

/**
 * Plans the screens of a flow for the current facts.
 *
 * @param flow - The resolved flow definition.
 * @param data - From {@link buildFlowRuleData}.
 * @returns The screens in order, where the consent goes and the photo step's skip setting.
 */
export function planSteps(flow: FlowDefinition, data: RuleData): FlowPlan {
  const known = flow.steps.filter((s) => (CHECKIN_STEP_IDS as readonly string[]).includes(s.id));
  const active: StepId[] = [];
  for (const step of known) {
    const screen = SCREEN_OF[step.id];
    if (!screen || active.includes(screen)) continue;
    if (ALWAYS.includes(screen) || isEnabled(step, data)) active.push(screen);
  }
  // Put back what the API needs, next to where it normally is.
  for (const required of ALWAYS) {
    if (active.includes(required)) continue;
    const rank = CANONICAL.indexOf(required);
    const at = active.findIndex((s) => CANONICAL.indexOf(s) > rank);
    active.splice(at < 0 ? active.length : at, 0, required);
  }
  // `review` is last, `mobile` first, whatever the flow's order.
  const screens = [
    ...active.filter((s) => s === 'mobile'),
    ...active.filter((s) => s !== 'mobile' && s !== 'review'),
    'review' as StepId,
  ];
  const consentAt = screens.indexOf('consent');
  const consentOnReview = consentAt < 0 || consentAt === screens.length - 2;
  const finalScreens = consentOnReview ? screens.filter((s) => s !== 'consent') : screens;
  const photo = known.find((s) => s.id === 'PHOTO');
  return {
    screens: finalScreens,
    consentOnReview,
    photoSkippable: photo?.skippable === true,
  };
}

/**
 * Where to go from `current` when the plan changed under the guard (a different flow arrived after
 * the visitor type was chosen, or a rule flipped): the first screen of the new plan that follows
 * `current` in the canonical order.
 *
 * @param current - The screen the guard is on.
 * @param screens - The new plan.
 * @returns A screen of the plan.
 */
export function settleStep(current: StepId, screens: readonly StepId[]): StepId {
  if (screens.includes(current)) return current;
  const rank = CANONICAL.indexOf(current);
  return (
    screens.find((s) => CANONICAL.indexOf(s) >= rank) ?? screens[screens.length - 1] ?? 'review'
  );
}
