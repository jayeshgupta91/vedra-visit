/**
 * @file contracts/auth.ts
 * @module shared/contracts
 *
 * Zod schemas and types for the step-1 auth contract (ROADMAP §3.1):
 *
 *   POST /auth/login       LoginRequest     → AuthTokenResponse
 *   POST /auth/pin-login   PinLoginRequest  → AuthTokenResponse
 *   POST /auth/refresh     (eg_refresh cookie) → AuthTokenResponse
 *   POST /auth/logout      → 204
 *   GET  /me               → AuthUser
 *
 * The API validates requests with these schemas and the web app uses the same ones for its
 * forms and to type responses, so both sides cannot drift. Errors use `ApiError`
 * (contracts/errors.ts): 401 INVALID_CREDENTIALS, 409 ACCOUNT_AMBIGUOUS, 423 ACCOUNT_LOCKED,
 * 429 RATE_LIMITED.
 */
import { z } from 'zod';
import { PERMISSION_CODES } from '../config/permissions.js';

/** Name of the httpOnly cookie carrying the rotating refresh token. */
export const REFRESH_COOKIE_NAME = 'eg_refresh';

/** An organisation (tenant) slug: lowercase kebab-case, as stored in `tenants.slug`. */
const TenantSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Enter a valid organisation code')
  .max(64);

/** Body of `POST /auth/login` (admins, auditors, guards with a password). */
export const LoginRequestSchema = z.object({
  // Normalised so "Admin@Example.com " and "admin@example.com" are the same account.
  email: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email({ message: 'Enter a valid email address' })),
  // No complexity rules here: the login endpoint must accept any stored password. The upper
  // bound stops multi-megabyte inputs from reaching argon2.
  password: z.string().min(1, 'Enter your password').max(256),
  /**
   * Optional organisation code. Only needed when the API answered 409 ACCOUNT_AMBIGUOUS
   * (the same email exists in more than one organisation, ADR-015).
   */
  tenantSlug: TenantSlugSchema.optional(),
});
/** Body of `POST /auth/login`. */
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

/** Body of `POST /auth/pin-login` (hosts and guards on shared devices). */
export const PinLoginRequestSchema = z.object({
  /** Organisation identifier, usually remembered by the device after the first login. */
  tenantSlug: TenantSlugSchema,
  /** The employee's code as printed on their ID card. */
  // Restricted to the characters real codes use: the code is written to audit `meta` (jsonb)
  // on a failed login, and NUL or lone-surrogate input would make that insert fail (a 500 and
  // an unaudited PIN guess, review finding #7).
  employeeCode: z
    .string()
    .trim()
    .min(1, 'Enter your employee code')
    .regex(/^[A-Za-z0-9._-]{1,64}$/, 'Enter a valid employee code'),
  // 4–8 digits: PIN length is a tenant setting, so the contract accepts the full allowed range.
  pin: z.string().regex(/^\d{4,8}$/, 'The PIN is 4 to 8 digits'),
});
/** Body of `POST /auth/pin-login`. */
export type PinLoginRequest = z.infer<typeof PinLoginRequestSchema>;

/** The logged-in user as returned by login, refresh and `GET /me`. */
export const AuthUserSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  role: z.object({
    // Any string: tenants can create custom roles with their own codes.
    code: z.string(),
    name: z.string(),
  }),
  /** Effective permissions; the web app uses them only to hide UI, the API re-checks. */
  permissions: z.array(z.enum(PERMISSION_CODES)),
  tenant: z.object({
    id: z.uuid(),
    name: z.string(),
    slug: z.string(),
  }),
  /** Sites the user may act on (guards: their gate's site; admins: all). */
  sites: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      code: z.string(),
    }),
  ),
  /** Set when the user is also an employee (a host), so approvals can be matched. */
  employeeId: z.uuid().optional(),
});
/** The logged-in user. */
export type AuthUser = z.infer<typeof AuthUserSchema>;

/** Response of login, PIN login and refresh. */
export const AuthTokenResponseSchema = z.object({
  /** Short-lived JWT; the web app keeps it in memory only (never localStorage). */
  accessToken: z.string().min(1),
  /** Seconds until `accessToken` expires. */
  expiresIn: z.number().int().positive(),
  user: AuthUserSchema,
});
/** Response of login, PIN login and refresh. */
export type AuthTokenResponse = z.infer<typeof AuthTokenResponseSchema>;
