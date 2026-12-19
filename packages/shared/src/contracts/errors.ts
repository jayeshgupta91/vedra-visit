/**
 * @file contracts/errors.ts
 * @module shared/contracts
 *
 * The one error shape every API error uses: `{ code, message, details? }` (CONVENTIONS §3,
 * ROADMAP §3.1). The web app switches on `code`, never on `message`, which is for humans and
 * may change. Feature modules add their own codes (e.g. `VISIT_NOT_FOUND`); the generic ones
 * the HTTP layer produces live here.
 */
import { z } from 'zod';

/** Error codes produced by the global error filter and the step-1 auth endpoints. */
export const ErrorCode = {
  /** 400: the request body/query failed Zod validation; `details` holds the issues. */
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  /** 400: malformed request that is not a schema issue (e.g. bad JSON). */
  BAD_REQUEST: 'BAD_REQUEST',
  /** 401: no or invalid access token. */
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  /** 401: wrong email or password (deliberately not saying which). */
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  /**
   * 409: the email belongs to accounts in more than one organisation, so `POST /auth/login`
   * cannot tell which one is meant. The client asks for the organisation once and retries
   * with `tenantSlug` (ADR-015, ADR-041; was ACCOUNT_AMBIGUOUS). Only returned when the
   * password matched one of the accounts, so it reveals nothing to a caller who does not know
   * a valid password; the organisations are never listed.
   */
  TENANT_REQUIRED: 'TENANT_REQUIRED',
  /** 403: authenticated but missing the permission or site access. */
  FORBIDDEN: 'FORBIDDEN',
  /** 403: the `x-gate-id` header names a gate outside the user's tenant or sites. */
  GATE_NOT_ALLOWED: 'GATE_NOT_ALLOWED',
  /** 404 */
  NOT_FOUND: 'NOT_FOUND',
  /** 409 */
  CONFLICT: 'CONFLICT',
  /**
   * 423: too many failed logins; try again later. No longer sent since ADR-047 (the account is
   * never locked); kept so older clients and old audit rows still map.
   */
  ACCOUNT_LOCKED: 'ACCOUNT_LOCKED',
  /**
   * 429: too many wrong passwords in a row on this sign-in; `details.retryAfterSeconds` says
   * when to try again (growing delay 1 s, 2 s, 4 s …, SECURITY_PLAN A6, ADR-047).
   */
  LOGIN_DELAYED: 'LOGIN_DELAYED',
  /** 429 */
  RATE_LIMITED: 'RATE_LIMITED',
  /** 500: unexpected; details are logged server-side, never sent to the client. */
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  /** 503: a dependency (the database) is unavailable. */
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
} as const;
/** A generic API error code. Feature modules may use other stable string codes too. */
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** Zod schema of the API error body. */
export const ApiErrorSchema = z.object({
  /** Stable, machine-readable code in UPPER_SNAKE, e.g. `INVALID_CREDENTIALS`. */
  code: z.string().min(1),
  /** Plain-language message, safe to show to the user. */
  message: z.string(),
  /** Optional structured detail, e.g. validation issues `[{ path, message }]`. */
  details: z.unknown().optional(),
});
/** The API error body. */
export type ApiError = z.infer<typeof ApiErrorSchema>;

/** One validation problem, as listed in `details` of a `VALIDATION_FAILED` error. */
export const ValidationIssueSchema = z.object({
  /** Dot path of the offending field, e.g. `sites.0.code`; empty for the whole body. */
  path: z.string(),
  message: z.string(),
});
/** One validation problem. */
export type ValidationIssue = z.infer<typeof ValidationIssueSchema>;
