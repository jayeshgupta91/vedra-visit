/**
 * @file features/admin/users/usersModel.ts
 * @module web/features/admin/users
 *
 * Pure logic behind the Users screen (ADR-041: ONE list of people who can sign in), kept out of
 * the components so it is unit tested without a DOM:
 *   - turning form text into the request bodies and validating them with the SHARED Zod schemas
 *     (the same ones the API enforces), then mapping every issue to a plain-language label key;
 *   - the live password policy checklist, derived from `NewPasswordSchema`;
 *   - mapping server validation details (`400 VALIDATION_FAILED`) back onto form fields;
 *   - the strong-password generator (Web Crypto, no ambiguous characters);
 *   - the status of a user and the "is this my own row" protection;
 *   - whether a role can approve (the "this host cannot approve" warning).
 * Nothing here logs or stores a secret.
 */
import {
  CreateAdminUserSchema,
  DEFAULT_ROLE_PERMISSIONS,
  NewPasswordSchema,
  UpdateAdminUserSchema,
  type AdminUser,
  type CreateAdminUser,
  type RoleCode,
  type UpdateAdminUser,
} from '@entrygate/shared';
import { ApiRequestError } from '@/api/client';
import type { LabelKey } from '@/i18n/en';

/** Text state of the user form (all strings; empty = not given). */
export interface UserFormValues {
  name: string;
  email: string;
  phone: string;
  /** Optional employee (HR) code of the host record; the API makes one up when empty. */
  employeeCode: string;
  roleId: string | undefined;
  siteIds: string[];
  /** The "Receives visitors" switch (the user is a host). */
  receivesVisitors: boolean;
  homeSiteId: string | undefined;
  department: string;
  /** The manager's employee id (another host). */
  managerId: string | undefined;
  /** Create only; empty = no password yet (needs an email or a mobile number to sign in). */
  password: string;
}

/** Field name to label key of its error. */
export type FieldErrors = Readonly<Record<string, LabelKey>>;

/** Result of validating a form. */
export type Validated<T> = { ok: true; data: T } | { ok: false; errors: FieldErrors };

/** Empty user form. */
export const EMPTY_USER_FORM: UserFormValues = {
  name: '',
  email: '',
  phone: '',
  employeeCode: '',
  roleId: undefined,
  siteIds: [],
  receivesVisitors: false,
  homeSiteId: undefined,
  department: '',
  managerId: undefined,
  password: '',
};

/** The form values of a saved user (for the edit drawer). */
export function formFromUser(user: AdminUser): UserFormValues {
  return {
    name: user.name,
    email: user.email ?? '',
    phone: user.phone ?? '',
    employeeCode: user.employeeCode ?? '',
    roleId: user.role.id,
    siteIds: user.sites.map((s) => s.id),
    receivesVisitors: user.receivesVisitors,
    homeSiteId: user.homeSite?.id,
    department: user.department ?? '',
    managerId: user.manager?.id,
    password: '',
  };
}

/** Trimmed text, or undefined when blank (the schemas treat "absent" and "" differently). */
const text = (value: string): string | undefined => {
  const v = value.trim();
  return v === '' ? undefined : v;
};

/**
 * Schema issue messages that have a dedicated, translatable label. Keyed by the shared schema's
 * own message so the web wording follows the contract: change a rule there and it shows up here
 * as an unmapped (generic) message until a label is added.
 */
const MESSAGE_KEYS: Readonly<Record<string, LabelKey>> = {
  'At least 10 characters': 'users.rule.length',
  'Include a letter': 'users.rule.letter',
  'Include a digit': 'users.rule.digit',
  'Give an email or a mobile number so the user can sign in, or turn on "Receives visitors"':
    'users.err.loginMethod',
  'A password needs an email or a mobile number to sign in with': 'users.err.passwordNeedsContact',
  'Enter a valid 10-digit mobile number': 'users.err.phone',
  'The home site must be one of the allowed sites': 'users.err.homeSite',
  'Choose at least one site': 'users.err.sites',
  'Letters, digits and dashes only': 'users.err.code',
};

/** Fallback message per field when the issue has no dedicated label (e.g. "too short"). */
const FIELD_KEYS: Readonly<Record<string, LabelKey>> = {
  name: 'users.err.name',
  email: 'users.err.email',
  phone: 'users.err.phone',
  employeeCode: 'users.err.code',
  roleId: 'users.err.role',
  siteIds: 'users.err.sites',
  homeSiteId: 'users.err.homeSite',
  department: 'users.err.department',
  managerId: 'users.err.manager',
  password: 'users.err.password',
};

/** Label key for one issue of one field. */
export function issueKey(field: string, message: string): LabelKey {
  return MESSAGE_KEYS[message] ?? FIELD_KEYS[field] ?? 'error.VALIDATION_FAILED';
}

/** First issue per field wins (the form shows one message under each input). */
function collect(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
): FieldErrors {
  const errors: Record<string, LabelKey> = {};
  for (const issue of issues) {
    const field = String(issue.path[0] ?? '');
    if (field && !(field in errors)) errors[field] = issueKey(field, issue.message);
  }
  return errors;
}

/**
 * The profile part of the body, shared by create and update. Host details are sent whenever
 * they are filled in (also with the switch OFF) so turning "Receives visitors" off and on again
 * does not lose the department or manager; the home site is dropped when it is not one of the
 * allowed sites any more.
 */
function profileBody(v: UserFormValues) {
  const homeSiteId =
    v.homeSiteId !== undefined && v.siteIds.includes(v.homeSiteId) ? v.homeSiteId : undefined;
  return {
    name: v.name,
    email: text(v.email),
    phone: text(v.phone),
    employeeCode: text(v.employeeCode),
    roleId: v.roleId ?? '',
    siteIds: v.siteIds,
    receivesVisitors: v.receivesVisitors,
    ...(homeSiteId ? { homeSiteId } : {}),
    department: text(v.department),
    managerId: v.managerId,
  };
}

/**
 * Builds and validates the "create user" body.
 *
 * @param v - Form text.
 * @returns The parsed body (mobile normalised to 10 digits, code upper-cased, email lower-cased by the schema) or field errors.
 */
export function validateUserCreate(v: UserFormValues): Validated<CreateAdminUser> {
  const parsed = CreateAdminUserSchema.safeParse({
    ...profileBody(v),
    password: v.password === '' ? undefined : v.password,
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, errors: collect(parsed.error.issues) };
}

/** Builds and validates the "edit user" body (no secrets; the API replaces the whole profile). */
export function validateUserUpdate(v: UserFormValues): Validated<UpdateAdminUser> {
  const parsed = UpdateAdminUserSchema.safeParse(profileBody(v));
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, errors: collect(parsed.error.issues) };
}

/** One line of the live policy checklist. */
export interface PolicyCheck {
  /** Label key of the rule text. */
  key: LabelKey;
  /** True when the current value satisfies the rule. */
  ok: boolean;
}

/** Rule messages of the password policy, read from the schema itself (an empty string breaks all). */
const PASSWORD_RULES: readonly string[] = [
  ...new Set(NewPasswordSchema.safeParse('').error?.issues.map((i) => i.message) ?? []),
];

/**
 * The password policy as a checklist for the typed value (green ticks while typing).
 *
 * @param value - The password typed so far.
 */
export function passwordChecks(value: string): PolicyCheck[] {
  const failing = new Set(NewPasswordSchema.safeParse(value).error?.issues.map((i) => i.message));
  return PASSWORD_RULES.map((message) => ({
    key: MESSAGE_KEYS[message] ?? 'users.err.password',
    ok: !failing.has(message),
  }));
}

/** True when `value` satisfies the password policy. */
export function isValidPassword(value: string): boolean {
  return NewPasswordSchema.safeParse(value).success;
}

/** Characters without look-alikes (no 0/O, 1/l/I) so a password read aloud or typed is safe. */
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const DIGITS = '23456789';

/** Uniform random index below `max` from Web Crypto (rejection sampling avoids modulo bias). */
function randomBelow(max: number): number {
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  const buf = new Uint32Array(1);
  do {
    crypto.getRandomValues(buf);
  } while ((buf[0] as number) >= limit);
  return (buf[0] as number) % max;
}

/**
 * Generates a strong password that satisfies the policy: 14 characters from letters and digits,
 * always at least two digits and two letters.
 *
 * @param length - Total length (default 14, minimum 10).
 */
export function generatePassword(length = 14): string {
  const size = Math.max(10, length);
  const alphabet = LETTERS + DIGITS;
  const chars: string[] = [];
  for (let i = 0; i < 2; i += 1) chars.push(LETTERS.charAt(randomBelow(LETTERS.length)));
  for (let i = 0; i < 2; i += 1) chars.push(DIGITS.charAt(randomBelow(DIGITS.length)));
  while (chars.length < size) chars.push(alphabet.charAt(randomBelow(alphabet.length)));
  // Fisher-Yates so the guaranteed characters are not always at the start.
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomBelow(i + 1);
    [chars[i], chars[j]] = [chars[j] as string, chars[i] as string];
  }
  return chars.join('');
}

/** Status shown in the users table. */
export type UserStatus = 'active' | 'inactive' | 'locked' | 'noPassword' | 'cannotSignIn';

/**
 * Status from the API flags. A deactivated user is "inactive" even if also locked. An active user
 * with neither an email nor a mobile number "cannot sign in" (typically a host the gate can pick);
 * one with a contact but no password is "no password", so an admin knows to set one.
 */
export function userStatus(
  user: Pick<AdminUser, 'isActive' | 'isLocked' | 'hasPassword' | 'email' | 'phone'>,
): UserStatus {
  if (!user.isActive) return 'inactive';
  if (user.isLocked) return 'locked';
  if (!user.email && !user.phone) return 'cannotSignIn';
  return user.hasPassword ? 'active' : 'noPassword';
}

/**
 * Is this table row the logged-in admin? The API rejects deactivating or changing the role of
 * your own account (409 CANNOT_MODIFY_SELF); the UI disables those actions with a tooltip.
 */
export function isOwnAccount(rowId: string, currentUserId: string | undefined): boolean {
  return currentUserId !== undefined && rowId === currentUserId;
}

/**
 * Can the chosen role answer approval requests? System roles are known from the shared defaults;
 * a custom role keeps the server's answer for the stored role (`canApprove`). Used for the warning
 * on a host whose role cannot approve.
 *
 * @param roleCode - Code of the chosen role.
 * @param roleId - Id of the chosen role.
 * @param saved - The user being edited, if any.
 * @returns True / false when known; undefined for a new custom role (nothing to say yet).
 */
export function roleCanApprove(
  roleCode: string | undefined,
  roleId: string | undefined,
  saved: Pick<AdminUser, 'role' | 'canApprove'> | undefined,
): boolean | undefined {
  const systemPerms = roleCode ? DEFAULT_ROLE_PERMISSIONS[roleCode as RoleCode] : undefined;
  if (systemPerms) return systemPerms.includes('approval.decide');
  return saved && roleId === saved.role.id ? saved.canApprove : undefined;
}

/**
 * Field errors from a server `400 VALIDATION_FAILED` response. Accepts the details shapes the API
 * and the mock use: `[{ path: 'email' | ['email'], message }]`.
 *
 * @returns Field to label key; empty when the error has no usable details.
 */
export function serverFieldErrors(error: unknown): FieldErrors {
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
    if (typeof first !== 'string' && typeof first !== 'number') return [];
    return [{ path: [first], message: typeof message === 'string' ? message : '' }];
  });
  return collect(issues);
}

/**
 * Which form field a business error code belongs to, so the message appears next to the input
 * the admin has to change (instead of only in a banner). Codes not listed show as a banner.
 */
export function fieldOfErrorCode(code: string): string | undefined {
  switch (code) {
    case 'EMAIL_TAKEN':
      return 'email';
    case 'PHONE_TAKEN':
      return 'phone';
    case 'EMPLOYEE_CODE_TAKEN':
      return 'employeeCode';
    case 'ROLE_NOT_ASSIGNABLE':
      return 'roleId';
    case 'SITE_NOT_FOUND':
      return 'siteIds';
    case 'MANAGER_NOT_FOUND':
    case 'MANAGER_CYCLE':
      return 'managerId';
    case 'LOGIN_METHOD_REQUIRED':
    case 'PASSWORD_NEEDS_EMAIL':
      return 'email';
    default:
      return undefined;
  }
}
