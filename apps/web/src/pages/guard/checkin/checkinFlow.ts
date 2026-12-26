/**
 * @file pages/guard/checkin/checkinFlow.ts
 * @module web/pages/guard/checkin
 *
 * The pure logic of the guard check-in stepper (no React): which steps apply, whether the guard
 * may continue, the repeat-visitor shortcut ("same as last time": about 3 taps) and the request
 * body for `POST /visits`. Kept separate from the screens so it can be unit tested
 * (checkinFlow.spec.ts). Which steps run, and in which order, is decided by the configured
 * check-in flow (`flowPlan.ts`, SYSTEM_DESIGN §5.6); `STEP_ORDER` below is the built-in default
 * (the flow every tenant had before flows existed).
 *
 * Default steps: mobile → type → photo → details → host → review. The consent text and checkbox
 * are on the review screen (one screen less to tap through) unless the flow asks for the consent
 * on a screen of its own.
 *
 * Contact mobile (ADR-049, ADR-053): a guard without `visitor.mobile_view` never receives a full
 * visitor number; the API masks it. When the server already knows the number (the invite of an
 * arrival, or the stored visitor of a non-MOBILE identifier) the state keeps only the masked
 * form in `knownMobile`, `mobile` stays empty and the request leaves `mobile` out: the API uses
 * the number it has. "Change number" drops `knownMobile` and the guard types a new number.
 */
import {
  DEFAULT_VISITOR_IDENTIFIER,
  type FormRuleContext,
  MobileSchema,
  normalizeVisitorIdentifier,
  type CreateVisit,
  type EmployeeSummary,
  type ExpectedVisit,
  type VisitorIdentifierConfig,
  type VisitorLookupResponse,
  type VisitorType,
} from '@entrygate/shared';
import { initialCustomData, validateCustomData } from '@/lib/customData';

/**
 * The check-in screens. `details` is the flow's FORM step; `consent` is a screen of its own and
 * only exists when the flow places CONSENT away from REVIEW (normally the consent sits on review).
 */
export type StepId = 'mobile' | 'type' | 'photo' | 'details' | 'host' | 'consent' | 'review';

/** The built-in step order: what runs when the configured flow is not available. */
export const STEP_ORDER: readonly StepId[] = [
  'mobile',
  'type',
  'photo',
  'details',
  'host',
  'review',
];

/** The chosen host: the picker gives the full summary, a repeat visitor's last host only id + name. */
export type HostChoice = Pick<EmployeeSummary, 'id' | 'name'> & Partial<EmployeeSummary>;

/** A contact number the server holds, shown to the guard only masked (ADR-053). */
export interface KnownMobile {
  /** `98xxxxxx21`. */
  masked: string;
  /** Where the server takes it from; mirrors the API's order (invite before stored visitor). */
  from: 'INVITE' | 'VISITOR';
}

/** Everything the guard has entered so far. */
export interface CheckInState {
  step: StepId;
  /**
   * The visitor identifier as typed on the first screen (ADR-024). For the MOBILE type it always
   * equals `mobile`.
   */
  identifier: string;
  /**
   * The visitor's mobile number as typed (or, for `visitor.mobile_view` holders, pre-filled): the
   * identifier itself (MOBILE) or a details-step field (other types). Empty while `knownMobile`
   * stands in for it.
   */
  mobile: string;
  /**
   * A number the server already has, masked (ADR-053): from the invite (`INVITE`) or the stored
   * visitor the lookup found (`VISITOR`). While set and `mobile` is empty, the check-in sends no
   * `mobile` and the API uses its own copy. Null when the guard must (or chose to) type one.
   */
  knownMobile: KnownMobile | null;
  lookup: VisitorLookupResponse | null;
  /**
   * The stored visitor whose details were filled in, kept while `lookup` is empty (a number being
   * retyped), so that they are dropped when the identifier turns out to be someone else's.
   */
  prefilledVisitorId: string | null;
  /** Started from a host's invite: its name, type, host, purpose and number win over a lookup. */
  invited: boolean;
  fullName: string;
  typeId: string | null;
  photoFileId: string | null;
  customData: Record<string, unknown>;
  host: HostChoice | null;
  purpose: string;
  /** The PURPOSE lookup item the purpose was picked from (sent as `purposeItemId`); null for free text. */
  purposeItemId: string | null;
  consent: boolean;
  /** True after the repeat-visitor shortcut ("Same as last time"): the photo step then returns to review. */
  quick: boolean;
}

/** An empty check-in. */
export const EMPTY_CHECKIN: CheckInState = {
  step: 'mobile',
  identifier: '',
  mobile: '',
  knownMobile: null,
  lookup: null,
  prefilledVisitorId: null,
  invited: false,
  fullName: '',
  typeId: null,
  photoFileId: null,
  customData: {},
  host: null,
  purpose: '',
  purposeItemId: null,
  consent: false,
  quick: false,
};

/** Is the mobile number complete and valid? */
export function isValidMobile(mobile: string): boolean {
  return MobileSchema.safeParse(mobile).success;
}

/**
 * Does the check-in have a contact number: a valid typed one, or one the server keeps
 * (`knownMobile`, nothing typed over it)? For the MOBILE identifier the first screen's number
 * counts (it was validated there).
 */
export function hasContactMobile(state: CheckInState, cfg: VisitorIdentifierConfig): boolean {
  if (state.knownMobile && state.mobile === '') return true;
  if (cfg.type === 'MOBILE' && state.identifier !== '') return true;
  return isValidMobile(state.mobile);
}

/**
 * Does the details screen ask for the contact number? Always unless the identifier is the
 * mobile and the guard typed it on the first screen. A MOBILE-identifier invite arrival of a guard
 * without `visitor.mobile_view` has no typed identifier, so the masked number shows here with
 * "Change number".
 */
export function showsContactField(state: CheckInState, cfg: VisitorIdentifierConfig): boolean {
  return cfg.type !== 'MOBILE' || state.identifier === '';
}

/** The number to show the guard: what was typed, else the server's masked copy. */
export function contactMobileText(state: CheckInState): string {
  return state.mobile || state.knownMobile?.masked || '';
}

/** Keyboard hints for the identifier input per type (EMAIL gets the @ keyboard, ID/CUSTOM caps). */
export function identifierInputProps(cfg: VisitorIdentifierConfig): {
  inputMode: 'email' | 'text' | 'tel';
  autoCapitalize: 'none' | 'characters';
  type: 'email' | 'text' | 'tel';
} {
  // MOBILE: the device's own phone keypad (no on-screen number pad of our own: it overlapped the
  // system keyboard on phones, and a hardware keyboard or barcode wedge works with a real input).
  if (cfg.type === 'MOBILE') return { inputMode: 'tel', autoCapitalize: 'none', type: 'tel' };
  if (cfg.type === 'EMAIL') return { inputMode: 'email', autoCapitalize: 'none', type: 'email' };
  const caps = cfg.type === 'ID_NUMBER' || (cfg.type === 'CUSTOM' && cfg.uppercase);
  return { inputMode: 'text', autoCapitalize: caps ? 'characters' : 'none', type: 'text' };
}

/** What the flow and the config add to the plain per-step checks. */
export interface StepRules {
  /** The consent checkbox is on the review screen (the default); otherwise the consent screen has it. */
  consentOnReview?: boolean;
  /**
   * `visit.consentCheckbox`: the guard must tick consent. When false the notice is shown without a
   * tick box and continuing counts as accepting it. Defaults to true (the strict behaviour).
   */
  consentCheckbox?: boolean;
  /** Visit facts for `visit.*` show-if rules (same values the API uses). */
  context?: FormRuleContext;
  /** Is a photo required for this type here (type column with the site/gate override applied)? */
  photoRequired?: boolean;
}

/**
 * Can the guard leave `step`?
 *
 * @param state - Current entries.
 * @param type - The chosen visitor type (undefined until chosen).
 * @param cfg - The visitor identifier setting.
 * @param rules - Flow and config facts (defaults: consent on review, type's own photo flag).
 * @returns `true` when the step's requirements are met. The photo step passes without a photo
 *   only when the type does not require one.
 */
export function canProceed(
  state: CheckInState,
  type: VisitorType | undefined,
  cfg: VisitorIdentifierConfig = DEFAULT_VISITOR_IDENTIFIER,
  rules: StepRules = {},
): boolean {
  const photoRequired = rules.photoRequired ?? type?.photoRequired ?? false;
  switch (state.step) {
    case 'mobile':
      return (
        normalizeVisitorIdentifier(cfg, state.identifier).ok &&
        state.lookup !== null &&
        state.lookup.watchlist !== 'BLOCK'
      );
    case 'type':
      return !!type;
    case 'photo':
      return !!state.photoFileId || (!!type && !photoRequired);
    case 'details':
      return (
        state.fullName.trim().length >= 2 &&
        // With a non-mobile identifier the details step also collects the mobile number (or
        // shows the server's masked copy, ADR-053).
        hasContactMobile(state, cfg) &&
        !!type &&
        validateCustomData(type.form.definition, state.customData, rules.context).ok
      );
    case 'host':
      return !!state.host && state.purpose.trim().length > 0;
    case 'consent':
      return rules.consentCheckbox === false || state.consent;
    case 'review':
      // The answers are checked once more with the full visit context (the purpose is known now):
      // a show-if rule on `visit.purpose` can reveal a required field after the details step.
      return (
        !!type &&
        (rules.consentOnReview === false || rules.consentCheckbox === false || state.consent) &&
        validateCustomData(type.form.definition, state.customData, rules.context).ok
      );
  }
}

/**
 * The screen after `step`, or the same screen at the end.
 *
 * @param step - Current screen.
 * @param order - The screens that apply (default: the built-in order).
 */
export function nextStep(step: StepId, order: readonly StepId[] = STEP_ORDER): StepId {
  const i = order.indexOf(step);
  return order[Math.min(i + 1, order.length - 1)] ?? step;
}

/**
 * The screen before `step`, or the same screen at the start.
 *
 * @param step - Current screen.
 * @param order - The screens that apply (default: the built-in order).
 */
export function prevStep(step: StepId, order: readonly StepId[] = STEP_ORDER): StepId {
  const i = order.indexOf(step);
  return order[Math.max(i - 1, 0)] ?? step;
}

/**
 * The contact-number fields after a lookup (ADR-053). A `visitor.mobile_view` holder gets the full
 * stored number pre-filled as before. Otherwise the MOBILE identifier already is the number, an
 * invite's number stays (the API prefers it too), and a stored visitor's number is kept as the
 * masked `knownMobile`. A lookup with no visitor drops a stored visitor's number of an earlier
 * lookup (the server would not find it under the new identifier).
 */
function contactAfterLookup(
  state: CheckInState,
  lookup: VisitorLookupResponse,
  cfg: VisitorIdentifierConfig,
): Pick<CheckInState, 'mobile' | 'knownMobile'> {
  const v = lookup.visitor;
  const keep = { mobile: state.mobile, knownMobile: state.knownMobile };
  if (cfg.type === 'MOBILE' || state.knownMobile?.from === 'INVITE') return keep;
  if (!v) return state.knownMobile?.from === 'VISITOR' ? { ...keep, knownMobile: null } : keep;
  if (v.mobile !== undefined) return { mobile: v.mobile, knownMobile: null };
  return {
    mobile: '',
    knownMobile: v.mobileMasked ? { masked: v.mobileMasked, from: 'VISITOR' } : null,
  };
}

/**
 * Drops what came from a stored visitor when the identifier now belongs to someone else: the
 * check-in starts again from what was typed on the first screen (or from the invite).
 */
function forgetVisitor(
  state: CheckInState,
  types: readonly VisitorType[],
  cfg: VisitorIdentifierConfig,
): CheckInState {
  if (!state.invited) {
    return {
      ...EMPTY_CHECKIN,
      step: state.step,
      identifier: state.identifier,
      // Only with the MOBILE identifier is the number part of what was just typed.
      mobile: cfg.type === 'MOBILE' ? state.mobile : '',
    };
  }
  const type = types.find((t) => t.id === state.typeId);
  return {
    ...state,
    prefilledVisitorId: null,
    photoFileId: null,
    customData: type ? initialCustomData(type.form.definition, undefined) : {},
    consent: false,
    quick: false,
  };
}

/**
 * Pre-fills a repeat visitor from the lookup: name, photo, last type, last host and the last
 * answers for that type (only keys the current form still has). Details filled in from another
 * stored visitor are dropped first. During an invite arrival the invite's name, type, host,
 * purpose and number stay; only the stored photo and answers are added.
 *
 * @param state - Current entries (mobile already set).
 * @param lookup - Lookup result with a known visitor.
 * @param types - Active visitor types.
 * @param cfg - The visitor identifier setting (decides where the contact number comes from).
 * @returns The state with fields filled; `step` is unchanged.
 */
export function prefillFromLookup(
  state: CheckInState,
  lookup: VisitorLookupResponse,
  types: readonly VisitorType[],
  cfg: VisitorIdentifierConfig = DEFAULT_VISITOR_IDENTIFIER,
): CheckInState {
  const v = lookup.visitor;
  const other = state.prefilledVisitorId !== null && state.prefilledVisitorId !== v?.id;
  const base = other ? forgetVisitor(state, types, cfg) : state;
  // An invite's number stays: the API prefers it to the stored visitor's too.
  const contact =
    base.invited && (base.mobile !== '' || base.knownMobile)
      ? { mobile: base.mobile, knownMobile: base.knownMobile }
      : contactAfterLookup(base, lookup, cfg);
  if (!v) return { ...base, ...contact, lookup };
  const invitedType = base.invited ? types.find((t) => t.id === base.typeId) : undefined;
  const type = invitedType ?? types.find((t) => t.id === v.lastVisitorTypeId);
  const prev = type ? v.lastCustomData[type.code] : undefined;
  if (base.invited) {
    return {
      ...base,
      lookup,
      ...contact,
      prefilledVisitorId: v.id,
      photoFileId: v.photoFileId ?? base.photoFileId,
      typeId: type?.id ?? null,
      customData:
        type && prev ? initialCustomData(type.form.definition, prev) : { ...base.customData },
    };
  }
  return {
    ...base,
    lookup,
    prefilledVisitorId: v.id,
    // Contact mobile of the stored visitor (the identifier may be an email or an employee code):
    // full for holders, else only masked and kept on the server.
    ...contact,
    fullName: v.fullName,
    photoFileId: v.photoFileId,
    typeId: type?.id ?? null,
    customData: type ? initialCustomData(type.form.definition, prev) : {},
    host: v.lastHost ?? null,
  };
}

/**
 * The repeat-visitor shortcut: can the guard jump straight to the review screen?
 * Only when the previous type is still active and the last host is known. Missing pieces (photo,
 * a changed form) do not block it: {@link quickNext} sends the guard to the screen that needs them.
 */
export function canQuickCheckIn(state: CheckInState, types: readonly VisitorType[]): boolean {
  const v = state.lookup?.visitor;
  if (!v || state.lookup?.watchlist === 'BLOCK') return false;
  const type = types.find((t) => t.id === state.typeId);
  if (!type || !state.host || state.fullName.trim().length < 2) return false;
  return true;
}

/**
 * Where the repeat-visitor shortcut goes next: the first screen that still needs the guard. The
 * photo when the type needs one the visitor has none on file for, the details when an answer is
 * missing or no longer valid (a required ID number is never stored in full, so a repeat vendor
 * always re-enters it), the host when unknown, otherwise the review screen.
 */
export function quickNext(
  state: CheckInState,
  type: VisitorType | undefined,
  cfg: VisitorIdentifierConfig = DEFAULT_VISITOR_IDENTIFIER,
  rules: StepRules & { screens?: readonly StepId[] } = {},
): StepId {
  if (!type) return 'type';
  const photoRequired = rules.photoRequired ?? type.photoRequired;
  const screens = rules.screens ?? STEP_ORDER;
  // The first screen after the identifier that still needs the guard; the review is the end.
  for (const screen of screens) {
    switch (screen) {
      case 'photo':
        if (photoRequired && !state.photoFileId) return 'photo';
        break;
      case 'details':
        if (
          state.fullName.trim().length < 2 ||
          !hasContactMobile(state, cfg) ||
          !validateCustomData(type.form.definition, state.customData, rules.context).ok
        ) {
          return 'details';
        }
        break;
      case 'host':
        if (!state.host) return 'host';
        break;
      case 'consent':
        return 'consent';
      default:
        break;
    }
  }
  return 'review';
}

/** Builds the `POST /visits` body. Call only when the state is complete (review step). */
export function buildCreateVisit(
  state: CheckInState,
  type: VisitorType,
  cfg: VisitorIdentifierConfig = DEFAULT_VISITOR_IDENTIFIER,
  context?: FormRuleContext,
): CreateVisit {
  // Same visit context as the server uses, so fields hidden by a show-if rule are dropped here
  // exactly as there (client = server parity, contracts/forms.ts).
  const result = validateCustomData(type.form.definition, state.customData, context);
  return {
    visitorTypeId: type.id,
    // Left out when the guard kept the server's (masked) number: the API uses its own (ADR-053).
    ...(state.mobile ? { mobile: state.mobile } : {}),
    // The API requires `identifier` unless the tenant identifies visitors by mobile number.
    ...(cfg.type === 'MOBILE' ? {} : { identifier: state.identifier.trim() }),
    fullName: state.fullName.trim(),
    ...(state.photoFileId ? { photoFileId: state.photoFileId } : {}),
    hostEmployeeId: (state.host as HostChoice).id,
    purpose: state.purpose.trim(),
    ...(state.purposeItemId ? { purposeItemId: state.purposeItemId } : {}),
    customData: result.ok ? result.data : {},
    formVersionId: type.form.versionId,
    // Ticked by the guard, or (visit.consentCheckbox off) the notice was shown on the way here.
    consent: true,
  };
}

/**
 * The starting state of the check-in of a pre-invited person (ADR-038, ADR-039): name, mobile,
 * visitor type, host, purpose and the form's empty answers come from the host's invite, so the guard
 * goes straight to the photo (the first screen after the identifier and type) and then to details.
 * When the tenant identifies visitors by something other than the mobile number, the identifier
 * cannot be known from the invite, so the guard still starts at the identifier screen (name and
 * mobile stay pre-filled) and the type screen is shown too.
 *
 * The guard (no `visitor.mobile_view`) gets the invite's number only masked (ADR-053): it becomes
 * `knownMobile` and the arrival is sent without `mobile`. With the MOBILE identifier the identifier
 * then stays empty (the API derives it from the invite's number) and the details screen shows the
 * masked number with "Change number".
 *
 * @param invite - The expected person from `GET /visits/expected`.
 * @param types - Active visitor types (the invited type must be among them).
 * @param cfg - The visitor identifier setting.
 * @returns The state to start the runner with.
 */
export function prefillFromInvite(
  invite: ExpectedVisit,
  types: readonly VisitorType[],
  cfg: VisitorIdentifierConfig = DEFAULT_VISITOR_IDENTIFIER,
): CheckInState {
  const type = types.find((t) => t.id === invite.visitorType.id);
  const full = invite.mobile ?? '';
  const base: CheckInState = {
    ...EMPTY_CHECKIN,
    invited: true,
    mobile: full,
    knownMobile:
      !full && invite.mobileMasked ? { masked: invite.mobileMasked, from: 'INVITE' } : null,
    fullName: invite.name,
    typeId: type?.id ?? null,
    customData: type ? initialCustomData(type.form.definition, undefined) : {},
    host: { id: invite.host.id, name: invite.host.name, department: invite.host.department },
    purpose: invite.purpose,
    purposeItemId: invite.purposeItemId,
  };
  if (cfg.type !== 'MOBILE' || !type) return base;
  return { ...base, identifier: full, step: 'photo' };
}
