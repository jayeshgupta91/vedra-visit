/**
 * @file features/security/watchlistModel.ts
 * @module web/features/security
 *
 * Pure logic behind the Watchlist screen (ADR-026), kept out of the components so it is unit
 * tested without a DOM: turning form text into request bodies, validating them with the SHARED
 * Zod schemas (the same ones the API enforces, including the rule "a mobile number or an ID
 * number"), mapping every issue to a plain-language label key, and mapping server errors
 * (`WATCHLIST_DUPLICATE`, `WATCHLIST_IDENTIFIER_REQUIRED`, `WATCHLIST_NOT_FOUND`) to the field or
 * banner that explains them. Nothing here logs or stores an ID number.
 */
import {
  CreateWatchlistEntrySchema,
  SetWatchlistStatusSchema,
  UpdateWatchlistEntrySchema,
  type CreateWatchlistEntry,
  type SetWatchlistStatus,
  type UpdateWatchlistEntry,
  type WatchlistActionType,
} from '@entrygate/shared';
import { ApiRequestError } from '@/api/client';
import type { LabelKey } from '@/i18n/en';

/** Field name to label key of its error. */
export type WatchlistErrors = Readonly<Record<string, LabelKey>>;

/** Result of validating a form. */
export type WatchlistResult<T> = { ok: true; data: T } | { ok: false; errors: WatchlistErrors };

/** Text state of the "Add to watchlist" form (all strings; empty = not given). */
export interface WatchlistFormValues {
  name: string;
  mobile: string;
  idNumber: string;
  action: WatchlistActionType;
  reason: string;
}

/** Empty form: the gentler ALERT is the default, BLOCK is a deliberate choice. */
export const EMPTY_WATCHLIST_FORM: WatchlistFormValues = {
  name: '',
  mobile: '',
  idNumber: '',
  action: 'ALERT',
  reason: '',
};

/** Trimmed text, or undefined when blank (the schemas treat "absent" and "" differently). */
const text = (value: string): string | undefined => {
  const v = value.trim();
  return v === '' ? undefined : v;
};

/** Schema message of "neither identifier given" (shared contract), mapped to its own label. */
const IDENTIFIER_MESSAGE = 'Give a mobile number or an ID number';

/** Fallback message per field. */
const FIELD_KEYS: Readonly<Record<string, LabelKey>> = {
  name: 'watchlist.err.name',
  mobile: 'watchlist.err.mobile',
  idNumber: 'watchlist.err.idNumber',
  action: 'watchlist.err.action',
  reason: 'watchlist.err.reason',
};

/** First issue per field wins (one message under each input). */
function collect(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
): WatchlistErrors {
  const errors: Record<string, LabelKey> = {};
  for (const issue of issues) {
    const field = String(issue.path[0] ?? '');
    if (!field || field in errors) continue;
    errors[field] =
      issue.message === IDENTIFIER_MESSAGE
        ? 'watchlist.err.identifier'
        : (FIELD_KEYS[field] ?? 'error.VALIDATION_FAILED');
  }
  return errors;
}

/**
 * Builds and validates the "add to watchlist" body.
 *
 * @param v - Form text.
 * @returns The parsed body (the ID number normalised by the schema) or field errors.
 */
export function validateWatchlistCreate(
  v: WatchlistFormValues,
): WatchlistResult<CreateWatchlistEntry> {
  const parsed = CreateWatchlistEntrySchema.safeParse({
    name: v.name,
    mobile: text(v.mobile),
    idNumber: text(v.idNumber),
    action: v.action,
    reason: v.reason,
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, errors: collect(parsed.error.issues) };
}

/** Builds and validates the "edit entry" body (name, action and reason; identifiers are fixed). */
export function validateWatchlistUpdate(
  v: Pick<WatchlistFormValues, 'name' | 'action' | 'reason'>,
): WatchlistResult<UpdateWatchlistEntry> {
  const parsed = UpdateWatchlistEntrySchema.safeParse({
    name: v.name,
    action: v.action,
    reason: v.reason,
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, errors: collect(parsed.error.issues) };
}

/** Builds and validates the deactivate / reactivate body: a reason is mandatory. */
export function validateWatchlistStatus(
  isActive: boolean,
  reason: string,
): WatchlistResult<SetWatchlistStatus> {
  const parsed = SetWatchlistStatusSchema.safeParse({ isActive, reason });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, errors: collect(parsed.error.issues) };
}

/** Where a server error should be shown. */
export interface WatchlistServerError {
  /** The form field to mark, when the error belongs to one. */
  field?: 'mobile' | 'idNumber';
  /** Plain-language message. */
  key: LabelKey;
  /** The entry no longer exists: the list should be refreshed. */
  gone?: boolean;
  /** For a duplicate: the active entry that already matches (`details.entryId`), to offer "View existing entry". */
  entryId?: string;
}

/** Reads `details.entryId` of a WATCHLIST_DUPLICATE error. */
export function duplicateEntryId(error: ApiRequestError): string | undefined {
  const d = error.details;
  if (d && typeof d === 'object' && !Array.isArray(d)) {
    const id = (d as { entryId?: unknown }).entryId;
    return typeof id === 'string' ? id : undefined;
  }
  return undefined;
}

/**
 * Maps an API error of the watchlist endpoints to the field or banner that explains it.
 *
 * @param error - Anything thrown by a mutation.
 * @param fallback - Label key used for errors that are not watchlist-specific.
 */
export function watchlistServerError(error: unknown, fallback: LabelKey): WatchlistServerError {
  if (error instanceof ApiRequestError) {
    switch (error.code) {
      case 'WATCHLIST_DUPLICATE':
        return {
          field: 'mobile',
          key: 'error.WATCHLIST_DUPLICATE',
          entryId: duplicateEntryId(error),
        };
      case 'WATCHLIST_IDENTIFIER_REQUIRED':
        return { field: 'mobile', key: 'error.WATCHLIST_IDENTIFIER_REQUIRED' };
      case 'WATCHLIST_NOT_FOUND':
        return { key: 'error.WATCHLIST_NOT_FOUND', gone: true };
      default:
        break;
    }
  }
  return { key: fallback };
}
