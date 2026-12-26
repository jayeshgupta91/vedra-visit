/**
 * @file visit-edit.ts
 * @module visits
 *
 * Pure planning of `PATCH /visits/:id` (ADR-026, contracts/security.ts `EditVisit`): which
 * columns change and what the audit record says. Kept free of Nest and Prisma so the rules are
 * unit-tested; VisitsService.edit applies the plan in one transaction with `VISIT.EDITED`.
 *
 * Rules:
 *   - Only PENDING_APPROVAL and CHECKED_IN visits are editable (409 INVALID_STATE): a closed visit
 *     (checked out, rejected, blocked) is a record, not work in progress.
 *   - `expectedOutAt` (extend or shorten a stay) only for CHECKED_IN visits and after check-in
 *     (400 INVALID_EXPECTED_OUT).
 *   - `customData` is a partial update merged over the stored answers and validated as a whole
 *     against the visit's OWN form version (`buildCustomDataSchema`), so a later form change can't
 *     make an old visit uneditable or accept fields it never had. Sensitive `id_number` answers
 *     are stored masked: a value equal to the stored masked one (the edit form echoes it) means
 *     "unchanged" and is not checked against the field's pattern or length again (it was, when it
 *     was captured; the masked text could not match); a different value is a new ID, stored
 *     masked, and when it is the visit's first ID field its HMAC replaces
 *     `visits.id_number_hash` (VisitsService.edit then repeats the watchlist check).
 *   - Audit `changes` (CLAUDE.md rule 5): `purpose` and every `customData.<key>` appear as
 *     `"[changed]"`; only `expectedOutAt` is recorded with its from → to values (a time, not
 *     personal data).
 */
import { HttpStatus } from '@nestjs/common';
import {
  AUDIT_CHANGED,
  type EditVisit,
  type FormDefinition,
  type FormRuleContext,
  VisitStatus,
  buildCustomDataSchema,
  definitionForStoredAnswers,
} from '@entrygate/shared';
import { AppException, ValidationFailedException } from '../../common/errors/app.exception.js';
import { maskIdNumber } from '../../common/privacy/pii.js';
import { toValidationIssues } from '../../common/validation/zod-validation.pipe.js';
import { type AuditChange, diff } from '../audit/audit-diff.js';

/** Statuses in which a visit may be edited. */
export const EDITABLE_VISIT_STATUSES: readonly string[] = [
  VisitStatus.PENDING_APPROVAL,
  VisitStatus.CHECKED_IN,
];

/** The visit columns an edit reads. */
export interface EditableVisit {
  status: string;
  purpose: string;
  customData: Record<string, unknown>;
  checkInAt: Date | null;
  expectedOutAt: Date | null;
}

/** Column updates of an edit (only what changes). */
export interface VisitEditData {
  purpose?: string;
  customData?: Record<string, unknown>;
  expectedOutAt?: Date;
  idNumberMasked?: string;
  idNumberHash?: string;
}

/** The result of {@link planVisitEdit}. */
export interface VisitEditPlan {
  /** Columns to update; empty when nothing changed. */
  data: VisitEditData;
  /** Audit `changes` (personal values redacted); empty when nothing changed. */
  changes: AuditChange[];
}

/** Result of {@link planCustomDataEdit}. */
export interface CustomDataEditPlan {
  /** The answers to store (sensitive values masked). */
  customData: Record<string, unknown>;
  /** New masked/hashed ID when the visit's first ID field (`key`) received a new value. */
  idNumber: { key: string; masked: string; hash: string } | null;
}

/**
 * @param message - User-facing text.
 * @returns 409 INVALID_STATE.
 */
export function visitNotEditable(
  message = 'Only a visit that is waiting for approval or checked in can be edited.',
): AppException {
  return new AppException(HttpStatus.CONFLICT, 'INVALID_STATE', message);
}

function invalidExpectedOut(message: string): AppException {
  return new AppException(HttpStatus.BAD_REQUEST, 'INVALID_EXPECTED_OUT', message);
}

function isBlank(v: unknown): boolean {
  return v === undefined || v === null || v === '';
}

/**
 * Merges and validates a `customData` edit against the visit's form version.
 *
 * @param definition - The form version the visit was captured with.
 * @param stored     - The stored answers (sensitive values masked).
 * @param incoming   - The keys the client sends (partial).
 * @param hashId     - HMAC of a raw ID number (`hashIdNumber` with ID_HASH_KEY).
 * @param context    - `visit.*` values for `showIf` rules (hidden fields are ignored, as at check-in).
 * @returns The answers to store and the visit's new ID columns, if any.
 * @throws ValidationFailedException with `customData.<key>` paths.
 */
export function planCustomDataEdit(
  definition: FormDefinition,
  stored: Record<string, unknown>,
  incoming: Record<string, unknown>,
  hashId: (raw: string) => string,
  context: FormRuleContext = {},
): CustomDataEditPlan {
  const merged = { ...stored, ...incoming };
  const isUnchanged = (key: string) => !(key in incoming) || incoming[key] === stored[key];
  // Only stored texts are masked; anything else is checked by the field's own rules as before.
  const unchangedKeys = new Set(
    definition.fields
      .map((f) => f.key)
      .filter((key) => typeof stored[key] === 'string' && isUnchanged(key)),
  );
  const parsed = buildCustomDataSchema(
    definitionForStoredAnswers(definition, unchangedKeys),
    context,
  ).safeParse(merged);
  if (!parsed.success) {
    throw new ValidationFailedException(
      toValidationIssues(parsed.error.issues).map((i) => ({
        ...i,
        path: i.path ? `customData.${i.path}` : 'customData',
      })),
    );
  }
  const values = parsed.data;
  const customData: Record<string, unknown> = {};
  let idNumber: CustomDataEditPlan['idNumber'] = null;
  // Same rule as check-in (VisitsService.prepareCustomData): the visit's ID columns follow the
  // FIRST non-empty id_number field.
  let firstIdSeen = false;
  for (const field of definition.fields) {
    const value = values[field.key];
    // Optional fields arrive as '' or null from the form: store nothing for them.
    if (isBlank(value)) continue;
    if (field.sensitive === 'id_number' && typeof value === 'string') {
      if (!isUnchanged(field.key)) {
        const masked = maskIdNumber(value);
        customData[field.key] = masked;
        if (!firstIdSeen) idNumber = { key: field.key, masked, hash: hashId(value) };
      } else {
        // Unchanged: keep the stored masked value (the full number was never stored).
        customData[field.key] = stored[field.key];
      }
      firstIdSeen = true;
      continue;
    }
    customData[field.key] = value;
  }
  return { customData, idNumber };
}

/** `{ purpose, expectedOutAt, customData.<key>… }`: the audit view of the editable columns. */
function auditView(
  purpose: string,
  expectedOutAt: Date | null,
  customData: Record<string, unknown>,
): Record<string, unknown> {
  const view: Record<string, unknown> = { purpose, expectedOutAt };
  for (const [key, value] of Object.entries(customData)) view[`customData.${key}`] = value;
  return view;
}

/**
 * Plans a visit edit: checks the state rules, validates the answers and builds the audit diff.
 *
 * @param visit      - The stored visit.
 * @param edit       - The validated request (reason is handled by the caller).
 * @param definition - The visit's own form version.
 * @param hashId     - HMAC of a raw ID number.
 * @param context    - `visit.*` values for `showIf` rules.
 * @returns Columns to update and audit changes (both empty when nothing changed).
 * @throws AppException 409 INVALID_STATE, 400 INVALID_EXPECTED_OUT; ValidationFailedException.
 */
export function planVisitEdit(
  visit: EditableVisit,
  edit: Omit<EditVisit, 'reason'>,
  definition: FormDefinition,
  hashId: (raw: string) => string,
  context: FormRuleContext = {},
): VisitEditPlan {
  if (!EDITABLE_VISIT_STATUSES.includes(visit.status)) throw visitNotEditable();

  let expectedOutAt = visit.expectedOutAt;
  if (edit.expectedOutAt !== undefined) {
    if (visit.status !== VisitStatus.CHECKED_IN || !visit.checkInAt) {
      throw invalidExpectedOut('A stay can only be extended once the visitor is checked in.');
    }
    const next = new Date(edit.expectedOutAt);
    if (next.getTime() <= visit.checkInAt.getTime()) {
      throw invalidExpectedOut('The expected check-out time must be after the check-in time.');
    }
    expectedOutAt = next;
  }

  const custom =
    edit.customData !== undefined
      ? planCustomDataEdit(definition, visit.customData, edit.customData, hashId, context)
      : null;
  const purpose = edit.purpose ?? visit.purpose;
  const customData = custom?.customData ?? visit.customData;

  const before = auditView(visit.purpose, visit.expectedOutAt, visit.customData);
  const after = auditView(purpose, expectedOutAt, customData);
  const redact = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (f) => f !== 'expectedOutAt',
  );
  const changes = diff(before, after, { redact });
  // A new ID with the same last 4 characters masks to the stored value, so diff() sees no
  // change, yet the HMAC (watchlist matching) does change: record it as a change of that field.
  const idField = custom?.idNumber ? `customData.${custom.idNumber.key}` : null;
  if (idField && !changes.some((c) => c.field === idField)) {
    changes.push({ field: idField, from: AUDIT_CHANGED, to: AUDIT_CHANGED });
    changes.sort((x, y) => (x.field < y.field ? -1 : x.field > y.field ? 1 : 0));
  }
  if (changes.length === 0) return { data: {}, changes };

  const changed = new Set(changes.map((c) => c.field));
  const data: VisitEditData = {};
  if (changed.has('purpose')) data.purpose = purpose;
  if (changed.has('expectedOutAt') && expectedOutAt) data.expectedOutAt = expectedOutAt;
  if ([...changed].some((f) => f.startsWith('customData.'))) {
    data.customData = customData;
    if (custom?.idNumber) {
      data.idNumberMasked = custom.idNumber.masked;
      data.idNumberHash = custom.idNumber.hash;
    }
  }
  return { data, changes };
}
