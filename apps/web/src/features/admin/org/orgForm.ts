/**
 * @file features/admin/org/orgForm.ts
 * @module web/features/admin/org
 *
 * Form plumbing shared by the organisation set-up forms (sites, gates, roles): collecting Zod
 * issues into one message per field, reading the field errors of a server `400 VALIDATION_FAILED`,
 * and mapping business error codes (`SITE_CODE_TAKEN`, ...) to the field they belong to. Pure
 * functions, unit tested through `siteModel.spec.ts` and `roleModel.spec.ts`.
 */
import { ApiRequestError } from '@/api/client';
import type { LabelKey } from '@/i18n/en';

/** Field name to label key of its error. */
export type OrgFieldErrors = Readonly<Record<string, LabelKey>>;

/** Result of validating a form. */
export type OrgValidated<T> = { ok: true; data: T } | { ok: false; errors: OrgFieldErrors };

/** Issue message to label key, for messages that carry a dedicated wording. */
const MESSAGE_KEYS: Readonly<Record<string, LabelKey>> = {
  'Letters, digits and dashes only': 'org.err.codeChars',
  'Letters, digits and underscores, e.g. RECEPTION': 'org.err.roleCodeChars',
};

/** Fallback label per field when an issue has no dedicated wording (e.g. "too short"). */
const FIELD_KEYS: Readonly<Record<string, LabelKey>> = {
  code: 'org.err.code',
  name: 'org.err.name',
  address: 'org.err.address',
  timezone: 'org.err.timezone',
  description: 'org.err.description',
  permissions: 'org.err.permissions',
};

/** Label key for one issue of one field. */
export function orgIssueKey(field: string, message: string): LabelKey {
  return MESSAGE_KEYS[message] ?? FIELD_KEYS[field] ?? 'error.VALIDATION_FAILED';
}

/** First issue per field wins (the form shows one message under each input). */
export function collectIssues(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
): OrgFieldErrors {
  const errors: Record<string, LabelKey> = {};
  for (const issue of issues) {
    const field = String(issue.path[0] ?? '');
    if (field && !(field in errors)) errors[field] = orgIssueKey(field, issue.message);
  }
  return errors;
}

/**
 * Field errors from a server `400 VALIDATION_FAILED`.
 *
 * @returns Field to label key; empty when the error has no usable details.
 */
export function orgServerErrors(error: unknown): OrgFieldErrors {
  if (!(error instanceof ApiRequestError) || error.code !== 'VALIDATION_FAILED') return {};
  if (!Array.isArray(error.details)) return {};
  const issues = (error.details as unknown[]).flatMap((d) => {
    if (typeof d !== 'object' || d === null) return [];
    const { path, message } = d as { path?: unknown; message?: unknown };
    const first: unknown = Array.isArray(path)
      ? (path[0] as unknown)
      : typeof path === 'string'
        ? path.split('.')[0]
        : undefined;
    if (typeof first !== 'string') return [];
    return [{ path: [first], message: typeof message === 'string' ? message : '' }];
  });
  return collectIssues(issues);
}

/**
 * The form field a business error belongs to, so the message shows next to the input the admin
 * must change; codes not listed show as a banner above the form.
 */
export function orgFieldOfErrorCode(code: string): string | undefined {
  switch (code) {
    case 'SITE_CODE_TAKEN':
    case 'GATE_CODE_TAKEN':
    case 'ROLE_CODE_TAKEN':
      return 'code';
    case 'INVALID_TIMEZONE':
      return 'timezone';
    case 'UNKNOWN_PERMISSION':
      return 'permissions';
    default:
      return undefined;
  }
}

/** Trimmed text, or undefined when blank (optional fields are "absent", not ""). */
export function optionalText(value: string): string | undefined {
  const v = value.trim();
  return v === '' ? undefined : v;
}
