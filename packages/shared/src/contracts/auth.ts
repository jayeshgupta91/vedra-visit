/**
 * @file contracts/auth.ts
 * @module shared/contracts
 *
 * Zod schemas and types for the auth contract (ROADMAP §3.1, ADR-041):
 *
 *   POST /auth/login       LoginRequest     → AuthTokenResponse
 *   POST /auth/refresh     (eg_refresh cookie) → AuthTokenResponse
 *   POST /auth/logout      → 204
 *   GET  /me               → AuthUser
 *
 * ONE sign-in method for everybody (ADR-041): email OR mobile number, + password. PIN login
 * and user IDs were removed. The API validates requests with these schemas and the web app uses the same ones for
 * its forms and to type responses, so both sides cannot drift. Errors use `ApiError`
 * (contracts/errors.ts): 401 INVALID_CREDENTIALS, 409 TENANT_REQUIRED, 423 ACCOUNT_LOCKED,
 * 429 RATE_LIMITED.
 */
import { z } from 'zod';
import { PERMISSION_CODES } from '../config/permissions.js';
import { normalizeVisitorIdentifier } from './visitor-identifier.js';

/** Name of the httpOnly cookie carrying the rotating refresh token. */
export const REFRESH_COOKIE_NAME = 'eg_refresh';

/** An organisation (tenant) slug: lowercase kebab-case, as stored in `tenants.slug`. */
const TenantSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Enter a valid organisation code')
  .max(64);

/** The mobile-number rules of the visitor check-in, reused for sign-in (one normaliser). */
const MOBILE_LOGIN = { type: 'MOBILE', label: 'Mobile number', uppercase: false } as const;

/**
 * True when a sign-in identifier is an email (it has an `@`); otherwise it is a mobile number.
 *
 * @param login - What the user typed.
 * @returns Whether the identifier is an email.
 */
export function isEmailLogin(login: string): boolean {
  return login.includes('@');
}

/**
 * Normalises a mobile number exactly like the visitor check-in does (spaces, dashes and a
 * leading +91 / 91 / 0 dropped; 10 digits starting 6–9). Used for the sign-in identifier and for
 * `users.phone`, so "+91 98200 11001" and "9820011001" are the same account.
 *
 * @param raw - The number as typed.
 * @returns The canonical 10 digits, or null when it is not a valid mobile number.
 */
export function normalizeLoginMobile(raw: string): string | null {
  const r = normalizeVisitorIdentifier(MOBILE_LOGIN, raw);
  return r.ok ? r.value : null;
}

/**
 * Body of `POST /auth/login`: `{ login, password, tenantSlug? }` (ADR-041).
 *
 * - `login` is an email (has an `@`; lower-cased) OR a mobile number (normalised by
 *   {@link normalizeLoginMobile}). Both are unique per organisation only and the form has no
 *   organisation field, so the account is looked up across organisations (ADR-015).
 * - `tenantSlug` is needed only after the API answered 409 TENANT_REQUIRED (the same identifier
 *   and password belong to accounts in more than one organisation); the web app then asks for
 *   it once and remembers it on the device.
 * - `email` is still accepted in place of `login` (the body of older app versions still cached
 *   on devices), so an old client keeps signing in after a deploy.
 */
export const LoginRequestSchema = z.preprocess(
  (v) => {
    if (typeof v !== 'object' || v === null) return v;
    const body = v as Record<string, unknown>;
    return body.login === undefined && body.email !== undefined
      ? { ...body, login: body.email }
      : v;
  },
  z.object({
    // Normalised per field (not on the whole object), so a bad identifier and a missing
    // password are both reported at once.
    login: z
      .string()
      .trim()
      .min(1, 'Enter your email or mobile number')
      .max(254)
      .transform((login, ctx) => {
        if (isEmailLogin(login)) {
          const email = login.toLowerCase();
          if (z.email().safeParse(email).success) return email;
          ctx.addIssue({ code: 'custom', message: 'Enter a valid email address' });
          return z.NEVER;
        }
        const mobile = normalizeLoginMobile(login);
        if (mobile !== null) return mobile;
        ctx.addIssue({ code: 'custom', message: 'Enter a valid email or 10-digit mobile number' });
        return z.NEVER;
      }),
    // No complexity rules here: the login endpoint must accept any stored password. The upper
    // bound stops multi-megabyte inputs from reaching argon2.
    password: z.string().min(1, 'Enter your password').max(256),
    /** Organisation code; only needed after 409 TENANT_REQUIRED. */
    tenantSlug: TenantSlugSchema.optional(),
  }),
);

/** Body of `POST /auth/login` (after normalisation: an email or 10 mobile digits). */
export type LoginRequest = z.infer<typeof LoginRequestSchema>;
/** What a client sends to `POST /auth/login`. */
export type LoginRequestInput = { login: string; password: string; tenantSlug?: string };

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

/** Response of login and refresh. */
export const AuthTokenResponseSchema = z.object({
  /** Short-lived JWT; the web app keeps it in memory only (never localStorage). */
  accessToken: z.string().min(1),
  /** Seconds until `accessToken` expires. */
  expiresIn: z.number().int().positive(),
  user: AuthUserSchema,
});
/** Response of login and refresh. */
export type AuthTokenResponse = z.infer<typeof AuthTokenResponseSchema>;
