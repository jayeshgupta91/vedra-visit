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
export type ErrorContext = 'login' | 'pin' | 'general';

/**
 * Chooses the label key for an error.
 *
 * @param error - Anything thrown by an API call.
 * @param context - Which screen shows the message.
 * @returns A key of the label dictionary; unknown errors map to a generic message.
 */
export function errorLabelKey(error: unknown, context: ErrorContext = 'general'): LabelKey {
  if (!(error instanceof ApiRequestError)) return 'error.UNKNOWN';
  switch (error.code) {
    case 'INVALID_CREDENTIALS':
      return context === 'login'
        ? 'error.INVALID_CREDENTIALS.login'
        : context === 'pin'
          ? 'error.INVALID_CREDENTIALS.pin'
          : 'error.INVALID_CREDENTIALS';
    case 'ACCOUNT_AMBIGUOUS':
      return 'error.ACCOUNT_AMBIGUOUS';
    case 'ACCOUNT_LOCKED':
      return 'error.ACCOUNT_LOCKED';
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
      return `error.${error.code}` as LabelKey;
    // People admin errors (ADR-025) share the generic mapping below.
    case 'HOST_NOT_FOUND':
    case 'GATE_REQUIRED':
    case 'INVALID_RANGE':
    case 'VISITOR_TYPE_CODE_TAKEN':
    case 'FORM_UNCHANGED':
    case 'IDENTIFIER_INVALID':
    case 'IDENTIFIER_REQUIRED':
    case 'SETTING_UNCHANGED':
    case 'EMAIL_TAKEN':
    case 'EMPLOYEE_CODE_TAKEN':
    case 'ROLE_NOT_ASSIGNABLE':
    case 'SITE_NOT_FOUND':
    case 'MANAGER_NOT_FOUND':
    case 'CANNOT_MODIFY_SELF':
    case 'PIN_NEEDS_EMPLOYEE_CODE':
    case 'LOGIN_METHOD_REQUIRED':
    case 'PASSWORD_NEEDS_EMAIL':
    case 'MANAGER_CYCLE':
    case 'EMPLOYEE_INACTIVE':
    case 'USER_NOT_FOUND':
    case 'EMPLOYEE_NOT_FOUND':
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
    case 'IMPORT_TOO_MANY_PINS':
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
    case 'NETWORK_ERROR':
      return 'error.NETWORK_ERROR';
    case 'SERVICE_UNAVAILABLE':
    case 'INTERNAL_ERROR':
      return 'error.SERVICE_UNAVAILABLE';
    default:
      return 'error.UNKNOWN';
  }
}
