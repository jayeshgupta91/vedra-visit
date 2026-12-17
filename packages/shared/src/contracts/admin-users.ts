/**
 * @file contracts/admin-users.ts
 * @module shared/contracts
 *
 * Admin screens for people (ADR-025): staff logins (guards, security, admins, auditors) and
 * employees (hosts). Used by the API (`modules/admin-users`, `modules/org`) and the web app
 * (`/admin/users`).
 *
 *   Staff users (permission `user.manage`)
 *     GET  /admin/users?search=&roleId=&active=   → StaffUserListResponse
 *     POST /admin/users                            CreateStaffUser → StaffUser
 *     PUT  /admin/users/:id                        UpdateStaffUser → StaffUser
 *     POST /admin/users/:id/password               ResetPassword   → 204
 *     POST /admin/users/:id/pin                    ResetPin        → 204   (needs an employee code)
 *     POST /admin/users/:id/status                 SetActive       → StaffUser
 *     POST /admin/users/:id/unlock                                 → 204   (clears the lockout)
 *     GET  /admin/roles                                            → RoleOption[]  (assignable roles)
 *     GET  /admin/sites                                            → SiteOption[]
 *
 *   Employees / hosts (permission `org.manage`)
 *     GET  /admin/employees?search=&siteId=&active= → EmployeeAdminListResponse
 *     POST /admin/employees                          CreateEmployee → EmployeeAdmin
 *     PUT  /admin/employees/:id                      UpdateEmployee → EmployeeAdmin
 *     POST /admin/employees/:id/pin                  ResetPin       → 204 (creates the HOST login if missing)
 *     POST /admin/employees/:id/status               SetActive      → EmployeeAdmin
 *
 * Rules the API enforces (the web app mirrors them for a good UX, the API is the authority):
 *   - Passwords and PINs are never returned, logged or put in audit `changes` (only "was reset").
 *   - Audit `changes` hold field NAMES that changed plus non-personal values (role code, site
 *     count, active flag), never names, emails or phones (CLAUDE.md rule 5).
 *   - An admin cannot deactivate, or change the role of, their own account (409 CANNOT_MODIFY_SELF).
 *   - SUPER_ADMIN (Vedra Tech operator) and HOST are not assignable as staff roles here; hosts get
 *     their login through the employee screen.
 *   - Deactivating a user or employee, or resetting a password/PIN, revokes the user's sessions.
 *   - Error codes: EMAIL_TAKEN, EMPLOYEE_CODE_TAKEN, ROLE_NOT_ASSIGNABLE, SITE_NOT_FOUND,
 *     MANAGER_NOT_FOUND, CANNOT_MODIFY_SELF, PIN_NEEDS_EMPLOYEE_CODE, LOGIN_METHOD_REQUIRED.
 */
import { z } from 'zod';
import { MobileSchema } from './forms.js';

const Uuid = z.uuid();

/**
 * New password policy (set by an admin). Login accepts any stored password; this applies only
 * when a password is set. TODO(step-2): read length/complexity from the config registry.
 */
export const NewPasswordSchema = z
  .string()
  .min(10, 'At least 10 characters')
  .max(128)
  .regex(/[A-Za-z]/, 'Include a letter')
  .regex(/\d/, 'Include a digit');

/** A PIN for PIN login: 4 to 8 digits. */
export const NewPinSchema = z.string().regex(/^\d{4,8}$/, 'The PIN is 4 to 8 digits');

/** Employee / staff code: letters, digits, dash; stored upper-case. */
export const EmployeeCodeSchema = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .regex(/^[A-Za-z0-9-]+$/, 'Letters, digits and dashes only')
  .transform((v) => v.toUpperCase());

const OptionalEmail = z
  .email()
  .max(254)
  .transform((v) => v.toLowerCase())
  .optional();

/** A role that can be chosen in the staff form. */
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

/** A staff login as shown in the admin list. */
export const StaffUserSchema = z.object({
  id: Uuid,
  name: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  employeeCode: z.string().nullable(),
  role: z.object({ id: Uuid, code: z.string(), name: z.string() }),
  sites: z.array(SiteOptionSchema),
  isActive: z.boolean(),
  hasPassword: z.boolean(),
  hasPin: z.boolean(),
  /** True while a lockout after failed logins is in force. */
  isLocked: z.boolean(),
  lastLoginAt: z.iso.datetime({ offset: true }).nullable(),
  /** Linked employee when the user is also a host. */
  employee: z.object({ id: Uuid, code: z.string(), name: z.string() }).nullable(),
  createdAt: z.iso.datetime({ offset: true }),
});
/** Staff user. */
export type StaffUser = z.infer<typeof StaffUserSchema>;

/** `GET /admin/users` response. */
export const StaffUserListResponseSchema = z.object({ items: z.array(StaffUserSchema) });
/** Staff user list. */
export type StaffUserListResponse = z.infer<typeof StaffUserListResponseSchema>;

/** `GET /admin/users` query. */
export const StaffUserQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  roleId: Uuid.optional(),
  active: z.enum(['true', 'false']).optional(),
});
/** Staff user query. */
export type StaffUserQuery = z.infer<typeof StaffUserQuerySchema>;

const StaffUserBase = z.object({
  name: z.string().trim().min(2).max(100),
  email: OptionalEmail,
  phone: MobileSchema.optional(),
  /** Needed for PIN login (e.g. a guard on a shared tablet). */
  employeeCode: EmployeeCodeSchema.optional(),
  roleId: Uuid,
  siteIds: z.array(Uuid).min(1, 'Choose at least one site'),
});

/**
 * `POST /admin/users`. At least one login method: email + password, or employee code + PIN
 * (400 LOGIN_METHOD_REQUIRED).
 */
export const CreateStaffUserSchema = StaffUserBase.extend({
  password: NewPasswordSchema.optional(),
  pin: NewPinSchema.optional(),
}).superRefine((v, ctx) => {
  const hasPasswordLogin = v.email !== undefined && v.password !== undefined;
  const hasPinLogin = v.employeeCode !== undefined && v.pin !== undefined;
  if (v.password !== undefined && v.email === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['email'],
      message: 'Email is needed for a password login',
    });
  }
  if (v.pin !== undefined && v.employeeCode === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['employeeCode'],
      message: 'Employee code is needed for a PIN login',
    });
  }
  if (!hasPasswordLogin && !hasPinLogin) {
    ctx.addIssue({
      code: 'custom',
      path: ['password'],
      message: 'Give email + password, or employee code + PIN',
    });
  }
});
/** Create staff user body. */
export type CreateStaffUser = z.infer<typeof CreateStaffUserSchema>;

/** `PUT /admin/users/:id`: profile, role and sites. Secrets are changed with their own endpoints. */
export const UpdateStaffUserSchema = StaffUserBase;
/** Update staff user body. */
export type UpdateStaffUser = z.infer<typeof UpdateStaffUserSchema>;

/** `POST /admin/users/:id/password`. */
export const ResetPasswordSchema = z.object({ password: NewPasswordSchema });
/** Reset password body. */
export type ResetPassword = z.infer<typeof ResetPasswordSchema>;

/** `POST /admin/users/:id/pin` and `POST /admin/employees/:id/pin`. */
export const ResetPinSchema = z.object({ pin: NewPinSchema });
/** Reset PIN body. */
export type ResetPin = z.infer<typeof ResetPinSchema>;

/** `POST …/:id/status`. */
export const SetActiveSchema = z.object({ isActive: z.boolean() });
/** Activate / deactivate body. */
export type SetActive = z.infer<typeof SetActiveSchema>;

/** An employee (host) as shown in the admin list. Admins see the full phone. */
export const EmployeeAdminSchema = z.object({
  id: Uuid,
  code: z.string(),
  name: z.string(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  department: z.string().nullable(),
  site: SiteOptionSchema,
  manager: z.object({ id: Uuid, code: z.string(), name: z.string() }).nullable(),
  isActive: z.boolean(),
  /** The employee has a PIN login (HOST user) that is active. */
  canLogin: z.boolean(),
  createdAt: z.iso.datetime({ offset: true }),
});
/** Employee in the admin list. */
export type EmployeeAdmin = z.infer<typeof EmployeeAdminSchema>;

/** `GET /admin/employees` response. */
export const EmployeeAdminListResponseSchema = z.object({ items: z.array(EmployeeAdminSchema) });
/** Employee list. */
export type EmployeeAdminListResponse = z.infer<typeof EmployeeAdminListResponseSchema>;

/** `GET /admin/employees` query. */
export const EmployeeAdminQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  siteId: Uuid.optional(),
  active: z.enum(['true', 'false']).optional(),
});
/** Employee query. */
export type EmployeeAdminQuery = z.infer<typeof EmployeeAdminQuerySchema>;

const EmployeeBase = z.object({
  name: z.string().trim().min(2).max(100),
  phone: MobileSchema.optional(),
  email: OptionalEmail,
  department: z.string().trim().min(1).max(80).optional(),
  siteId: Uuid,
  managerId: Uuid.optional(),
});

/** `POST /admin/employees`. With `pin`, a HOST login (employee code + PIN) is created too. */
export const CreateEmployeeSchema = EmployeeBase.extend({
  code: EmployeeCodeSchema,
  pin: NewPinSchema.optional(),
});
/** Create employee body. */
export type CreateEmployee = z.infer<typeof CreateEmployeeSchema>;

/** `PUT /admin/employees/:id`. The code is the login id and cannot change. */
export const UpdateEmployeeSchema = EmployeeBase;
/** Update employee body. */
export type UpdateEmployee = z.infer<typeof UpdateEmployeeSchema>;

/**
 * Error codes of the people-admin endpoints (the web app switches on these). The first eight
 * are the contract's; the last five were added by the API (additive, ADR-025):
 *   - VALIDATION_FAILED, not LOGIN_METHOD_REQUIRED / PIN_NEEDS_EMPLOYEE_CODE, is what a CREATE
 *     body without a login method returns, because {@link CreateStaffUserSchema} refuses it
 *     before the service runs. The two codes are returned by an update that would leave no
 *     login method, and by `POST /admin/users/:id/pin` for a user without an employee code.
 */
export const AdminPeopleErrorCode = {
  /** 409: another user of the tenant has this email. */
  EMAIL_TAKEN: 'EMAIL_TAKEN',
  /** 409: another user or employee of the tenant has this code. */
  EMPLOYEE_CODE_TAKEN: 'EMPLOYEE_CODE_TAKEN',
  /** 400: unknown role, or SUPER_ADMIN / HOST. */
  ROLE_NOT_ASSIGNABLE: 'ROLE_NOT_ASSIGNABLE',
  /** 400: a site id is not a site of the tenant. */
  SITE_NOT_FOUND: 'SITE_NOT_FOUND',
  /** 400: the manager is not an employee of the tenant, or is the employee itself. */
  MANAGER_NOT_FOUND: 'MANAGER_NOT_FOUND',
  /** 409: an admin tried to deactivate, or change the role of, their own account. */
  CANNOT_MODIFY_SELF: 'CANNOT_MODIFY_SELF',
  /** 400: a PIN was set for a user without an employee code. */
  PIN_NEEDS_EMPLOYEE_CODE: 'PIN_NEEDS_EMPLOYEE_CODE',
  /** 400: the update would leave the user with no way to sign in. */
  LOGIN_METHOD_REQUIRED: 'LOGIN_METHOD_REQUIRED',
  /** 400 (added): a password was set for a user without an email. */
  PASSWORD_NEEDS_EMAIL: 'PASSWORD_NEEDS_EMAIL',
  /** 400 (added): the chosen manager reports (directly or not) to this employee. */
  MANAGER_CYCLE: 'MANAGER_CYCLE',
  /** 409 (added): a login cannot be given to an inactive employee; reactivate first. */
  EMPLOYEE_INACTIVE: 'EMPLOYEE_INACTIVE',
  /** 404 (added): no staff user with this id (HOST and SUPER_ADMIN users are not staff here). */
  USER_NOT_FOUND: 'USER_NOT_FOUND',
  /** 404 (added): no employee with this id. */
  EMPLOYEE_NOT_FOUND: 'EMPLOYEE_NOT_FOUND',
} as const;
/** A people-admin error code. */
export type AdminPeopleErrorCode = (typeof AdminPeopleErrorCode)[keyof typeof AdminPeopleErrorCode];
