/**
 * @file features/security/editVisitModel.ts
 * @module web/features/security
 *
 * Pure logic behind the "Edit visit" drawer (ADR-026, `PATCH /visits/:id`): which visits can be
 * edited, the starting values, the "Extend stay" quick buttons, the local date-time input
 * conversion and, above all, `buildEditPayload`: it sends ONLY what changed (purpose, the visit's
 * custom answers, the new expected-out time) plus the mandatory reason, validated with the shared
 * `EditVisitSchema` and the visit's own form version. Kept out of the component so it is unit
 * tested without a DOM.
 */
import {
  definitionForStoredAnswers,
  EditVisitSchema,
  type EditVisit,
  type FormDefinition,
  type VisitDetail,
} from '@entrygate/shared';
import type { LabelKey } from '@/i18n/en';
import {
  cleanCustomData,
  initialCustomData,
  validateCustomData,
  type CustomDataErrorKind,
} from '@/lib/customData';

/** The minutes offered by the "Extend stay" quick buttons. */
export const EXTEND_MINUTES: readonly number[] = [30, 60, 120];

/** Statuses a visit can be edited in (contract: 409 INVALID_STATE otherwise). */
export function isVisitEditable(status: string): boolean {
  return status === 'PENDING_APPROVAL' || status === 'CHECKED_IN';
}

/** Only a visitor who is inside can have the stay extended or shortened. */
export function canExtendStay(status: string): boolean {
  return status === 'CHECKED_IN';
}

/** Text state of the edit form. */
export interface EditVisitValues {
  purpose: string;
  /** Answers of the editable fields. */
  customData: Record<string, unknown>;
  /** `datetime-local` value (`YYYY-MM-DDTHH:mm`, local time); empty when the visit has none. */
  expectedOutLocal: string;
  reason: string;
}

/** Field name to label key of its error (plus per-answer error kinds for the custom form). */
export interface EditVisitErrors {
  purpose?: LabelKey;
  expectedOut?: LabelKey;
  reason?: LabelKey;
  /** Nothing was changed. */
  form?: LabelKey;
  customData?: Record<string, CustomDataErrorKind>;
}

/** Result of building the payload. */
export type EditPayloadResult =
  { ok: true; data: EditVisit } | { ok: false; errors: EditVisitErrors };

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * ISO instant to the value of an `<input type="datetime-local">` (local time, minute precision).
 *
 * @param iso - An ISO date-time, or null.
 * @returns `YYYY-MM-DDTHH:mm`, or '' when there is no time.
 */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * The value of an `<input type="datetime-local">` to an ISO instant (UTC, `Z`).
 *
 * @param local - `YYYY-MM-DDTHH:mm` in local time.
 * @returns The ISO string, or null when the text is not a valid date-time.
 */
export function fromLocalInput(local: string): string | null {
  if (!local) return null;
  const d = new Date(local);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * The expected-out time after pressing a quick button.
 *
 * The extension counts from the later of the time in the form and "now": an overstayer whose
 * expected time is already past gets `now + minutes` (so the quick button really turns it back to
 * normal), and pressing several buttons adds up.
 *
 * @param currentLocal - The time currently in the form (`datetime-local` value, may be empty).
 * @param minutes - How much to add.
 * @param now - Current time (injectable for tests).
 * @returns A `datetime-local` value.
 */
export function extendedLocal(
  currentLocal: string,
  minutes: number,
  now: Date = new Date(),
): string {
  const current = fromLocalInput(currentLocal);
  const base = Math.max(current ? new Date(current).getTime() : 0, now.getTime());
  return toLocalInput(new Date(base + minutes * 60_000).toISOString());
}

/** Fields the supervisor cannot retype (ID numbers are stored masked and must stay as they are). */
export function editableDefinition(definition: FormDefinition): FormDefinition {
  return { ...definition, fields: definition.fields.filter((f) => !f.sensitive) };
}

/** Starting values of the edit form for a visit. */
export function initialEditValues(visit: VisitDetail): EditVisitValues {
  const editable = editableDefinition(visit.formDefinition);
  return {
    purpose: visit.purpose,
    customData: initialCustomData(editable, visit.customData),
    expectedOutLocal: toLocalInput(visit.expectedOutAt),
    reason: '',
  };
}

const sameAnswers = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  JSON.stringify(Object.entries(a).sort(([x], [y]) => x.localeCompare(y))) ===
  JSON.stringify(Object.entries(b).sort(([x], [y]) => x.localeCompare(y)));

/** Which parts of the form differ from the visit. */
export function changedParts(visit: VisitDetail, values: EditVisitValues) {
  const start = initialEditValues(visit);
  const editable = editableDefinition(visit.formDefinition);
  return {
    purpose: values.purpose.trim() !== visit.purpose,
    customData: !sameAnswers(
      cleanCustomData(editable, values.customData),
      cleanCustomData(editable, start.customData),
    ),
    expectedOut:
      canExtendStay(visit.status) &&
      values.expectedOutLocal !== '' &&
      values.expectedOutLocal !== start.expectedOutLocal,
  };
}

/**
 * Builds the `PATCH /visits/:id` body: only the changed fields plus the reason.
 *
 * - `purpose`: sent when the trimmed text differs.
 * - `customData`: only the answers that changed (the server merges them over the stored answers;
 *   ID-number answers are never sent, which the server reads as "unchanged"). The complete set is
 *   still validated here first, so the supervisor sees field errors before sending.
 * - `expectedOutAt`: sent for CHECKED_IN visits when the time changed; must be after check-in.
 * - `reason`: mandatory (3 to 300 characters).
 *
 * @param visit - The visit as loaded.
 * @param values - The form state.
 * @returns The body, or the errors to show under the fields.
 */
export function buildEditPayload(visit: VisitDetail, values: EditVisitValues): EditPayloadResult {
  const errors: EditVisitErrors = {};
  const changed = changedParts(visit, values);
  const body: Record<string, unknown> = {};

  if (changed.purpose) {
    if (values.purpose.trim() === '') errors.purpose = 'editVisit.err.purpose';
    else body.purpose = values.purpose.trim();
  }

  if (changed.customData) {
    // Validate the whole set (hidden ID answers included) against the visit's own form version.
    // The ID answers are the stored masked text, which cannot satisfy the field's own pattern or
    // length (the API relaxes them the same way).
    const merged = { ...visit.customData, ...values.customData };
    const masked = new Set(
      visit.formDefinition.fields
        .filter((f) => f.sensitive && typeof visit.customData[f.key] === 'string')
        .map((f) => f.key),
    );
    const checked = validateCustomData(
      definitionForStoredAnswers(visit.formDefinition, masked),
      merged,
    );
    if (checked.ok) {
      const editable = editableDefinition(visit.formDefinition);
      const before = cleanCustomData(editable, initialEditValues(visit).customData);
      const after = cleanCustomData(editable, values.customData);
      const delta: Record<string, unknown> = {};
      for (const f of editable.fields) {
        // A cleared optional answer is sent as "" so the server can drop it.
        if (JSON.stringify(after[f.key]) !== JSON.stringify(before[f.key]))
          delta[f.key] = after[f.key] ?? '';
      }
      body.customData = delta;
    } else errors.customData = checked.errors;
  }

  if (changed.expectedOut) {
    const iso = fromLocalInput(values.expectedOutLocal);
    const checkIn = visit.checkInAt ? new Date(visit.checkInAt).getTime() : 0;
    if (!iso || new Date(iso).getTime() <= checkIn)
      errors.expectedOut = 'editVisit.err.expectedOut';
    else body.expectedOutAt = iso;
  }

  if (values.reason.trim().length < 3) errors.reason = 'editVisit.err.reason';
  else body.reason = values.reason.trim();

  const nothing = !changed.purpose && !changed.customData && !changed.expectedOut;
  if (nothing) errors.form = 'editVisit.err.nothing';
  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const parsed = EditVisitSchema.safeParse(body);
  if (!parsed.success) return { ok: false, errors: { form: 'error.VALIDATION_FAILED' } };
  return { ok: true, data: parsed.data };
}
