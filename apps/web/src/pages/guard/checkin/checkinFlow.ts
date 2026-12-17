/**
 * @file pages/guard/checkin/checkinFlow.ts
 * @module web/pages/guard/checkin
 *
 * The pure logic of the guard check-in stepper (no React): which steps apply, whether the guard
 * may continue, the repeat-visitor shortcut ("same as last time": about 3 taps) and the request
 * body for `POST /visits`. Kept separate from the screens so it can be unit tested
 * (checkinFlow.spec.ts) and so a later flow editor (SYSTEM_DESIGN §5.4) can replace `stepsFor`
 * with configured flows without touching the UI.
 *
 * Steps: mobile → type → photo → details → host → review. The consent text and checkbox are on
 * the review screen (one screen less to tap through).
 */
import {
  DEFAULT_VISITOR_IDENTIFIER,
  MobileSchema,
  normalizeVisitorIdentifier,
  type CreateVisit,
  type EmployeeSummary,
  type VisitorIdentifierConfig,
  type VisitorLookupResponse,
  type VisitorType,
} from '@entrygate/shared';
import { initialCustomData, validateCustomData } from '@/lib/customData';

/** The check-in steps, in order. */
export type StepId = 'mobile' | 'type' | 'photo' | 'details' | 'host' | 'review';

/** All steps in order (every step applies today; kept as a function for the future flow editor). */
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

/** Everything the guard has entered so far. */
export interface CheckInState {
  step: StepId;
  /**
   * The visitor identifier as typed on the first screen (ADR-024). For the MOBILE type it always
   * equals `mobile`.
   */
  identifier: string;
  /** The visitor's mobile number: the identifier itself (MOBILE) or a details-step field (other types). */
  mobile: string;
  lookup: VisitorLookupResponse | null;
  fullName: string;
  typeId: string | null;
  photoFileId: string | null;
  customData: Record<string, unknown>;
  host: HostChoice | null;
  purpose: string;
  consent: boolean;
  /** True after the repeat-visitor shortcut ("Same as last time"): the photo step then returns to review. */
  quick: boolean;
}

/** An empty check-in. */
export const EMPTY_CHECKIN: CheckInState = {
  step: 'mobile',
  identifier: '',
  mobile: '',
  lookup: null,
  fullName: '',
  typeId: null,
  photoFileId: null,
  customData: {},
  host: null,
  purpose: '',
  consent: false,
  quick: false,
};

/** Is the mobile number complete and valid? */
export function isValidMobile(mobile: string): boolean {
  return MobileSchema.safeParse(mobile).success;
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

/** The steps that apply for this visit (all of them today). */
export function stepsFor(): readonly StepId[] {
  return STEP_ORDER;
}

/**
 * Can the guard leave `step`?
 *
 * @param state - Current entries.
 * @param type - The chosen visitor type (undefined until chosen).
 * @returns `true` when the step's requirements are met. The photo step passes without a photo
 *   only when the type does not require one.
 */
export function canProceed(
  state: CheckInState,
  type: VisitorType | undefined,
  cfg: VisitorIdentifierConfig = DEFAULT_VISITOR_IDENTIFIER,
): boolean {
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
      return !!state.photoFileId || (!!type && !type.photoRequired);
    case 'details':
      return (
        state.fullName.trim().length >= 2 &&
        // With a non-mobile identifier the details step also collects the mobile number.
        (cfg.type === 'MOBILE' || isValidMobile(state.mobile)) &&
        !!type &&
        validateCustomData(type.form.definition, state.customData).ok
      );
    case 'host':
      return !!state.host && state.purpose.trim().length > 0;
    case 'review':
      return state.consent && !!type;
  }
}

/** The step after `step`, or the same step at the end. */
export function nextStep(step: StepId): StepId {
  const i = STEP_ORDER.indexOf(step);
  return STEP_ORDER[Math.min(i + 1, STEP_ORDER.length - 1)] as StepId;
}

/** The step before `step`, or the same step at the start. */
export function prevStep(step: StepId): StepId {
  const i = STEP_ORDER.indexOf(step);
  return STEP_ORDER[Math.max(i - 1, 0)] as StepId;
}

/**
 * Pre-fills a repeat visitor from the lookup: name, photo, last type, last host and the last
 * answers for that type (only keys the current form still has).
 *
 * @param state - Current entries (mobile already set).
 * @param lookup - Lookup result with a known visitor.
 * @param types - Active visitor types.
 * @returns The state with fields filled; `step` is unchanged.
 */
export function prefillFromLookup(
  state: CheckInState,
  lookup: VisitorLookupResponse,
  types: readonly VisitorType[],
): CheckInState {
  const v = lookup.visitor;
  if (!v) return { ...state, lookup };
  const type = types.find((t) => t.id === v.lastVisitorTypeId);
  const prev = type ? v.lastCustomData[type.code] : undefined;
  return {
    ...state,
    lookup,
    // Contact mobile of the stored visitor (the identifier may be an email or an employee code).
    mobile: v.mobile,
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
): StepId {
  if (!type) return 'type';
  if (type.photoRequired && !state.photoFileId) return 'photo';
  if (
    state.fullName.trim().length < 2 ||
    (cfg.type !== 'MOBILE' && !isValidMobile(state.mobile)) ||
    !validateCustomData(type.form.definition, state.customData).ok
  ) {
    return 'details';
  }
  return state.host ? 'review' : 'host';
}

/** Builds the `POST /visits` body. Call only when the state is complete (review step). */
export function buildCreateVisit(
  state: CheckInState,
  type: VisitorType,
  cfg: VisitorIdentifierConfig = DEFAULT_VISITOR_IDENTIFIER,
): CreateVisit {
  const result = validateCustomData(type.form.definition, state.customData);
  return {
    visitorTypeId: type.id,
    mobile: state.mobile,
    // The API requires `identifier` unless the tenant identifies visitors by mobile number.
    ...(cfg.type === 'MOBILE' ? {} : { identifier: state.identifier.trim() }),
    fullName: state.fullName.trim(),
    ...(state.photoFileId ? { photoFileId: state.photoFileId } : {}),
    hostEmployeeId: (state.host as HostChoice).id,
    purpose: state.purpose.trim(),
    customData: result.ok ? result.data : {},
    formVersionId: type.form.versionId,
    consent: true,
  };
}
