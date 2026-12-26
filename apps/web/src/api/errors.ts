/**
 * @file api/errors.ts
 * @module web/api
 *
 * Maps API errors to plain-language label keys (SYSTEM_DESIGN §9.1 "plain-language errors").
 * The UI switches on the contract `code`, never on the server's message text.
 */
import type { LabelKey } from '@/i18n/en';
import { ApiRequestError } from './client';

/** Where an error is shown, because "wrong details" reads differently per login method. */
export type ErrorContext = 'login' | 'general';

/**
 * Chooses the label key for an error.
 *
 * @param error - Anything thrown by an API call.
 * @param context - Which screen shows the message.
 * @returns A key of the label dictionary; unknown errors map to a generic message.
 */
export function errorLabelKey(error: unknown, context: ErrorContext = 'general'): LabelKey {
  if (!(error instanceof ApiRequestError)) return 'error.UNKNOWN';
  // Every invite error code (INVITE_*, INVITES_DISABLED) has its own text `error.<code>`.
  if (error.code.startsWith('INVITE')) return `error.${error.code}` as LabelKey;
  switch (error.code) {
    case 'INVALID_CREDENTIALS':
      return context === 'login' ? 'error.INVALID_CREDENTIALS.login' : 'error.INVALID_CREDENTIALS';
    case 'TENANT_REQUIRED':
      return 'error.TENANT_REQUIRED';
    case 'ACCOUNT_LOCKED':
      return 'error.ACCOUNT_LOCKED';
    case 'LOGIN_DELAYED':
      return 'error.LOGIN_DELAYED';
    case 'RATE_LIMITED':
      return 'error.RATE_LIMITED';
    case 'VALIDATION_FAILED':
      return 'error.VALIDATION_FAILED';
    case 'UNAUTHENTICATED':
      return 'error.UNAUTHENTICATED';
    case 'FORBIDDEN':
      return 'error.FORBIDDEN';
    case 'PHOTO_REQUIRED':
    case 'PHOTO_NOT_FOUND':
    case 'INVALID_IMAGE':
    case 'FILE_REQUIRED':
    case 'SERVICE_BUSY':
    case 'UNSUPPORTED_IMAGE_FORMAT':
    case 'BUSY_TRY_LATER':
      return `error.${error.code}` as LabelKey;
    // People admin errors (ADR-025, ADR-041) share the generic mapping below.
    case 'HOST_NOT_FOUND':
    case 'GATE_REQUIRED':
    case 'INVALID_RANGE':
    case 'VISITOR_TYPE_CODE_TAKEN':
    case 'FORM_UNCHANGED':
    case 'IDENTIFIER_INVALID':
    case 'IDENTIFIER_REQUIRED':
    case 'MOBILE_REQUIRED':
    case 'SETTING_UNCHANGED':
    case 'EMAIL_TAKEN':
    case 'PHONE_TAKEN':
    case 'PASSWORD_NEEDS_EMAIL':
    case 'EMPLOYEE_CODE_TAKEN':
    case 'ROLE_NOT_ASSIGNABLE':
    case 'SITE_NOT_FOUND':
    case 'MANAGER_NOT_FOUND':
    case 'CANNOT_MODIFY_SELF':
    case 'LAST_ACTIVE_ADMIN':
    case 'LOGIN_METHOD_REQUIRED':
    case 'MANAGER_CYCLE':
    case 'USER_NOT_FOUND':
      return `error.${error.code}` as LabelKey;
    // Security supervisor and auditor errors (ADR-026).
    case 'WATCHLIST_DUPLICATE':
    case 'WATCHLIST_IDENTIFIER_REQUIRED':
    case 'WATCHLIST_NOT_FOUND':
    case 'INVALID_EXPECTED_OUT':
    case 'EXPORT_TOO_LARGE':
      return `error.${error.code}` as LabelKey;
    // Organisation set-up errors (ADR-027).
    case 'SITE_HAS_ACTIVE_VISITS':
    case 'LAST_ACTIVE_SITE':
    case 'LAST_ACTIVE_GATE':
    case 'SITE_CODE_TAKEN':
    case 'GATE_CODE_TAKEN':
    case 'INVALID_TIMEZONE':
    case 'GATE_INACTIVE':
    case 'ROLE_IN_USE':
    case 'ROLE_IS_SYSTEM':
    case 'ROLE_LOCKED':
    case 'ROLE_CODE_TAKEN':
    case 'CANNOT_GRANT_PERMISSION':
    case 'UNKNOWN_PERMISSION':
    case 'IMPORT_TOO_LARGE':
      return `error.${error.code}` as LabelKey;
    // Config Studio errors (ADR-035): config, forms, flows, badges, lookups, labels.
    case 'PURPOSE_NOT_FOUND':
    case 'CONFIG_KEY_UNKNOWN':
    case 'CONFIG_SCOPE_NOT_ALLOWED':
    case 'CONFIG_SCOPE_NOT_FOUND':
    case 'CONFIG_UNCHANGED':
    case 'CONFIG_OVERRIDE_NOT_FOUND':
    case 'CONFIG_HISTORY_NOT_FOUND':
    case 'CONFIG_SECRET_NOT_RESTORABLE':
    case 'ROLLBACK_NOT_SUPPORTED':
    case 'VISITOR_TYPE_NOT_FOUND':
    case 'FORM_NO_DRAFT':
    case 'FLOW_NOT_FOUND':
    case 'FLOW_SCOPE_TAKEN':
    case 'FLOW_SCOPE_INVALID':
    case 'FLOW_NO_DRAFT':
    case 'FLOW_UNCHANGED':
    case 'BADGE_TEMPLATE_NOT_FOUND':
    case 'BADGE_TEMPLATE_NAME_TAKEN':
    case 'BADGE_TEMPLATE_IS_DEFAULT':
    case 'BADGE_TEMPLATE_INACTIVE':
    case 'BADGE_TEMPLATE_UNCHANGED':
    case 'LOOKUP_NOT_FOUND':
    case 'LOOKUP_ITEM_NOT_FOUND':
    case 'LOOKUP_CODE_TAKEN':
    case 'LOOKUP_ITEM_CODE_TAKEN':
    case 'LOOKUP_IS_SYSTEM':
    case 'LOOKUP_UNCHANGED':
    case 'LABEL_NOT_FOUND':
    case 'LABEL_UNCHANGED':
      return `error.${error.code}` as LabelKey;
    // Approval policy, notification admin, saved report and bundle errors (ADR-037).
    case 'APPROVAL_POLICY_NOT_FOUND':
    case 'APPROVAL_POLICY_NAME_TAKEN':
    case 'APPROVAL_POLICY_UNCHANGED':
    case 'APPROVAL_POLICY_INACTIVE':
    case 'NOTIFICATION_RULE_NOT_FOUND':
    case 'NOTIFICATION_RULE_NAME_TAKEN':
    case 'NOTIFICATION_RULE_UNCHANGED':
    case 'NOTIFICATION_TEMPLATE_NOT_FOUND':
    case 'NOTIFICATION_TEMPLATE_UNCHANGED':
    case 'CHANNEL_UNCHANGED':
    case 'SAVED_REPORT_NOT_FOUND':
    case 'SAVED_REPORT_NAME_TAKEN':
    case 'SAVED_REPORT_NOT_OWNER':
    case 'BUNDLE_INVALID':
    case 'BUNDLE_REFERENCE_MISSING':
    case 'PRESET_NOT_FOUND':
      return `error.${error.code}` as LabelKey;
    // Approvals, check-out undo and push (ADR-036); "Met host" (ADR-050); pass PDF (ADR-064).
    case 'UNDO_WINDOW_PASSED':
    case 'PUSH_ENDPOINT_NOT_ALLOWED':
    case 'PUSH_NOT_CONFIGURED':
    case 'PUSH_SUBSCRIPTION_NOT_FOUND':
    case 'NOTIFICATION_NOT_FOUND':
    case 'APPROVAL_NOT_YOURS':
    case 'NOT_YOUR_VISIT':
    case 'HOST_MEET_DISABLED':
    case 'BADGE_SHARE_DISABLED':
      return `error.${error.code}` as LabelKey;
    case 'FORM_OUTDATED':
      return 'error.FORM_OUTDATED';
    case 'GATE_NOT_ALLOWED':
      return 'error.GATE_NOT_ALLOWED';
    case 'WATCHLIST_BLOCKED':
      return 'error.WATCHLIST_BLOCKED';
    case 'INVALID_STATE':
      return 'error.INVALID_STATE';
    case 'VISIT_NOT_FOUND':
    case 'GATE_NOT_FOUND':
    case 'ROLE_NOT_FOUND':
    case 'NOT_FOUND':
      return 'error.NOT_FOUND';
    // Connection failures (status 0): the device is offline, the server did not answer in time,
    // or the request failed in transport. Each has its own message so the guard knows whether
    // anything was saved (OFFLINE: nothing was sent).
    case 'OFFLINE':
      return 'error.OFFLINE';
    case 'TIMEOUT':
      return 'error.TIMEOUT';
    case 'NETWORK_ERROR':
      return 'error.NETWORK_ERROR';
    case 'SERVICE_UNAVAILABLE':
    case 'INTERNAL_ERROR':
      return 'error.SERVICE_UNAVAILABLE';
    default:
      return 'error.UNKNOWN';
  }
}

/**
 * Seconds until the next sign-in try is allowed, from a 429 LOGIN_DELAYED (growing delay after
 * wrong passwords, ADR-047).
 *
 * @param error - Anything thrown by the login call.
 * @returns Whole seconds (at least 1), or null when the error is not a login delay.
 */
export function loginDelaySeconds(error: unknown): number | null {
  if (!(error instanceof ApiRequestError) || error.code !== 'LOGIN_DELAYED') return null;
  const seconds = (error.details as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds;
  return typeof seconds === 'number' && seconds > 0 ? Math.ceil(seconds) : 1;
}

/** Seconds to wait when a 429 does not say how long (the server's windows are one minute). */
const DEFAULT_RETRY_SECONDS = 60;

/**
 * Seconds the server asked us to wait, from a 429 RATE_LIMITED error: `details.retryAfterSeconds`
 * (the integrity check, ADR-030), or one minute when the body does not say.
 *
 * @param error - Anything thrown by an API call.
 * @returns Whole seconds, or null when the error is not a rate limit.
 */
export function retryAfterSeconds(error: unknown): number | null {
  if (!(error instanceof ApiRequestError) || error.code !== 'RATE_LIMITED') return null;
  const details = error.details as { retryAfterSeconds?: unknown } | undefined;
  const seconds = details?.retryAfterSeconds;
  return typeof seconds === 'number' && seconds > 0 ? Math.ceil(seconds) : DEFAULT_RETRY_SECONDS;
}
