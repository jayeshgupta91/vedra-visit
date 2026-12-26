/**
 * @file contracts/admin-users.ts
 * @module shared/contracts
 *
 * The admin Users screen (ADR-041): ONE list of people who can sign in (guards, hosts, admins,
 * auditors, directors). Replaces the separate Staff and Employees screens of ADR-025. Used by the
 * API (`modules/admin-users`) and the web app (`/admin/users`).
 *
 *   Users (permission `user.manage`)
 *     GET  /admin/users?search=&roleId=&active=&receivesVisitors= → AdminUserListResponse
 *     POST /admin/users                CreateAdminUser → AdminUser
 *     PUT  /admin/users/:id            UpdateAdminUser → AdminUser
 *     POST /admin/users/:id/password   ResetPassword   → 204
 *     POST /admin/users/:id/status     SetActive       → AdminUser
 *     POST /admin/users/:id/unlock                     → 204   (clears the lockout)
 *     GET  /admin/roles                                → RoleOption[]  (assignable roles, HOST too)
 *     GET  /admin/sites                                → SiteOption[]
 *
 * One sign-in method (ADR-041): email OR mobile number, + password. Both identifiers are unique
 * per organisation (409 EMAIL_TAKEN / PHONE_TAKEN); the mobile is stored normalised (10 digits,
 * the check-in's normaliser). A user without a password, or with neither an email nor a mobile,
 * cannot sign in (an admin sets them later); such a user can still receive visitors, e.g. hosts
 * imported only so the gate can pick them.
 *
 * "Receives visitors": the user is a host. The API keeps a linked `employees` row (the host
 * directory that visits reference) in step with the user: created or updated with name, employee
 * code, phone, email, department, home site and manager when ON; deactivated (never deleted,
 * visits reference it) when OFF. The HOST role always receives visitors. The employee code is an
 * optional HR code of the host record (import matching, display), never a login; the API makes
 * one up when none is given.
 *
 * Rules the API enforces (the web app mirrors them for a good UX, the API is the authority):
 *   - Passwords are never returned, logged or put in audit `changes` (only "was reset").
 *   - Audit `changes` hold field NAMES that changed plus non-personal values (role code, site
 *     count, active flag), never names, emails or phones (CLAUDE.md rule 5).
 *   - An admin cannot deactivate, or change the role of, their own account (409 CANNOT_MODIFY_SELF).
 *   - SUPER_ADMIN (the Vedra Tech operator) is not assignable and not listed.
 *   - No escalation: a user manager may only give roles, and only edit, reset or (de)activate
 *     users, whose permissions they hold themselves (403 CANNOT_GRANT_PERMISSION, as in the
 *     roles editor), and cannot add sites to their own account (403 FORBIDDEN). ADMIN may
 *     manage everybody. The last active ADMIN stays (409 LAST_ACTIVE_ADMIN).
 *   - Deactivating a user or resetting a password revokes the user's sessions.
 */
import { z } from 'zod';
import { normalizeLoginMobile } from './auth.js';

const Uuid = z.uuid();

/**
 * New password policy floor (set by an admin). Login accepts any stored password; this applies
 * only when a password is set. A tenant can require more characters with the config key
 * `auth.password.minLength` (checked by the API, ADR-032); the floor itself never goes down.
 */
export const NewPasswordSchema = z
  .string()
  .min(10, 'At least 10 characters')
  .max(128)
  .regex(/[A-Za-z]/, 'Include a letter')
  .regex(/\d/, 'Include a digit');

/** Employee (HR) code of a host record: letters, digits, dash; stored upper-case. */
export const EmployeeCodeSchema = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .regex(/^[A-Za-z0-9-]+$/, 'Letters, digits and dashes only')
  .transform((v) => v.toUpperCase());

/**
 * A user's mobile number, which is also a sign-in identifier: accepts the forms the check-in
 * accepts (+91, spaces, dashes) and stores the canonical 10 digits.
 */
export const UserMobileSchema = z.string().transform((v, ctx) => {
  const mobile = normalizeLoginMobile(v);
  if (mobile === null) {
    ctx.addIssue({ code: 'custom', message: 'Enter a valid 10-digit mobile number' });
    return z.NEVER;
  }
  return mobile;
});

const OptionalEmail = z
  .email()
  .max(254)
  .transform((v) => v.toLowerCase())
  .optional();

/** A role that can be chosen in the user form. */
export const RoleOptionSchema = z.object({
  id: Uuid,
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
});
/** Role option. */
export type RoleOption = z.infer<typeof RoleOptionSchema>;

/** A site that can be chosen in the forms. */
export const SiteOptionSchema = z.object({ id: Uuid, code: z.string(), name: z.string() });
/** Site option. */
export type SiteOption = z.infer<typeof SiteOptionSchema>;

/** A user as shown in the admin list. */
export const AdminUserSchema = z.object({
  id: Uuid,
  name: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  /** Employee (HR) code of the host record, e.g. E001; display only, not a login. */
  employeeCode: z.string().nullable(),
  role: z.object({ id: Uuid, code: z.string(), name: z.string() }),
  /** Allowed sites. */
  sites: z.array(SiteOptionSchema),
  isActive: z.boolean(),
  /** False = the user cannot sign in until an admin sets an email and a password. */
  hasPassword: z.boolean(),
  /** True while a lockout after failed logins is in force. */
  isLocked: z.boolean(),
  lastLoginAt: z.iso.datetime({ offset: true }).nullable(),
  /** The user is a host: their linked employee row is active, so the gate offers them. */
  receivesVisitors: z.boolean(),
  /** The linked host-directory row (kept when "Receives visitors" is turned off). */
  employeeId: Uuid.nullable(),
  /** Host details from the linked employee row; null without one. */
  homeSite: SiteOptionSchema.nullable(),
  department: z.string().nullable(),
  /** Reporting manager: another host (an employee id), for approval escalation. */
  manager: z.object({ id: Uuid, code: z.string(), name: z.string() }).nullable(),
  /**
   * The role has `approval.decide`, so as a host the user can approve their visitors in the app.
   * False on a host = the UI warns that this host cannot decide approvals.
   */
  canApprove: z.boolean(),
  createdAt: z.iso.datetime({ offset: true }),
});
/** A user in the admin list. */
export type AdminUser = z.infer<typeof AdminUserSchema>;

/** `GET /admin/users` response. */
export const AdminUserListResponseSchema = z.object({ items: z.array(AdminUserSchema) });
/** User list. */
export type AdminUserListResponse = z.infer<typeof AdminUserListResponseSchema>;

/** `GET /admin/users` query. */
export const AdminUserQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  roleId: Uuid.optional(),
  active: z.enum(['true', 'false']).optional(),
  receivesVisitors: z.enum(['true', 'false']).optional(),
});
/** User list query. */
export type AdminUserQuery = z.infer<typeof AdminUserQuerySchema>;

const AdminUserBase = z.object({
  name: z.string().trim().min(2).max(100),
  email: OptionalEmail,
  /** Mobile number; with a password it signs the user in, like the email. */
  phone: UserMobileSchema.optional(),
  /** Employee (HR) code of the host record; the API makes one up for a host without one. */
  employeeCode: EmployeeCodeSchema.optional(),
  roleId: Uuid,
  /** Allowed sites. */
  siteIds: z.array(Uuid).min(1, 'Choose at least one site'),
  /** Host switch. Forced ON by the API for the HOST role. */
  receivesVisitors: z.boolean().default(false),
  /** The host's home site (the gate's host list filters by it). Default: the first allowed site. */
  homeSiteId: Uuid.optional(),
  department: z.string().trim().min(1).max(80).optional(),
  /** The manager's employee id (another host). */
  managerId: Uuid.optional(),
});

/** Cross-field rules shared by create and update. */
function refineUser(
  v: {
    email?: string;
    phone?: string;
    receivesVisitors: boolean;
    homeSiteId?: string;
    siteIds: string[];
  },
  ctx: z.RefinementCtx,
): void {
  if (v.email === undefined && v.phone === undefined && !v.receivesVisitors) {
    ctx.addIssue({
      code: 'custom',
      path: ['email'],
      message:
        'Give an email or a mobile number so the user can sign in, or turn on "Receives visitors"',
    });
  }
  if (v.homeSiteId !== undefined && !v.siteIds.includes(v.homeSiteId)) {
    ctx.addIssue({
      code: 'custom',
      path: ['homeSiteId'],
      message: 'The home site must be one of the allowed sites',
    });
  }
}

/** `POST /admin/users`. Without a password the user exists but cannot sign in yet. */
export const CreateAdminUserSchema = AdminUserBase.extend({
  password: NewPasswordSchema.optional(),
}).superRefine((v, ctx) => {
  refineUser(v, ctx);
  if (v.password !== undefined && v.email === undefined && v.phone === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['email'],
      message: 'A password needs an email or a mobile number to sign in with',
    });
  }
});
/** Create user body. */
export type CreateAdminUser = z.infer<typeof CreateAdminUserSchema>;

/**
 * `PUT /admin/users/:id`: full replacement of the profile, role, sites and host details (an
 * omitted email, mobile, department or manager is removed; an omitted employee code keeps the
 * host record's code). Removing both the email and the mobile also removes the password and
 * ends the user's sessions. The password has its own endpoint.
 */
export const UpdateAdminUserSchema = AdminUserBase.superRefine(refineUser);
/** Update user body. */
export type UpdateAdminUser = z.infer<typeof UpdateAdminUserSchema>;

/** `POST /admin/users/:id/password`. */
export const ResetPasswordSchema = z.object({ password: NewPasswordSchema });
/** Reset password body. */
export type ResetPassword = z.infer<typeof ResetPasswordSchema>;

/** `POST …/:id/status`. */
export const SetActiveSchema = z.object({ isActive: z.boolean() });
/** Activate / deactivate body. */
export type SetActive = z.infer<typeof SetActiveSchema>;

/** Error codes of the people-admin endpoints (the web app switches on these). */
export const AdminPeopleErrorCode = {
  /** 409: another user of the tenant has this email. */
  EMAIL_TAKEN: 'EMAIL_TAKEN',
  /** 409: another user of the tenant has this mobile number (it is a sign-in identifier). */
  PHONE_TAKEN: 'PHONE_TAKEN',
  /** 409: another user or host of the tenant has this employee code. */
  EMPLOYEE_CODE_TAKEN: 'EMPLOYEE_CODE_TAKEN',
  /** 400: unknown role, or SUPER_ADMIN. */
  ROLE_NOT_ASSIGNABLE: 'ROLE_NOT_ASSIGNABLE',
  /** 400: a site id is not a site of the tenant. */
  SITE_NOT_FOUND: 'SITE_NOT_FOUND',
  /** 400: the manager is not a host of the tenant, or is the user themself. */
  MANAGER_NOT_FOUND: 'MANAGER_NOT_FOUND',
  /** 409: an admin tried to deactivate, or change the role of, their own account. */
  CANNOT_MODIFY_SELF: 'CANNOT_MODIFY_SELF',
  /** 400: the user would have no email, no mobile and not receive visitors. */
  LOGIN_METHOD_REQUIRED: 'LOGIN_METHOD_REQUIRED',
  /** 400: a password was set for a user with neither an email nor a mobile. */
  PASSWORD_NEEDS_EMAIL: 'PASSWORD_NEEDS_EMAIL',
  /** 400: the chosen manager reports (directly or not) to this user. */
  MANAGER_CYCLE: 'MANAGER_CYCLE',
  /** 409: the organisation needs at least one active ADMIN. */
  LAST_ACTIVE_ADMIN: 'LAST_ACTIVE_ADMIN',
  /** 404: no user with this id (SUPER_ADMIN users are not listed here). */
  USER_NOT_FOUND: 'USER_NOT_FOUND',
} as const;
/** A people-admin error code. */
export type AdminPeopleErrorCode = (typeof AdminPeopleErrorCode)[keyof typeof AdminPeopleErrorCode];
