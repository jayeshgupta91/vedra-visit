/**
 * @file features/admin/users/usersModel.ts
 * @module web/features/admin/users
 *
 * Pure logic behind the Users & hosts screen (ADR-025), kept out of the components so it is unit
 * tested without a DOM:
 *   - turning form text into the request bodies and validating them with the SHARED Zod schemas
 *     (the same ones the API enforces), then mapping every issue to a plain-language label key;
 *   - the live password / PIN policy checklist, derived from `NewPasswordSchema` / `NewPinSchema`;
 *   - mapping server validation details (`400 VALIDATION_FAILED`) back onto form fields;
 *   - the strong-password generator (Web Crypto, no ambiguous characters);
 *   - the status of a staff login and the "is this my own row" protection.
 * Nothing here logs or stores a secret.
 */
import {
  CreateEmployeeSchema,
  CreateStaffUserSchema,
  NewPasswordSchema,
  NewPinSchema,
  UpdateEmployeeSchema,
  UpdateStaffUserSchema,
  type CreateEmployee,
  type CreateStaffUser,
  type StaffUser,
  type UpdateEmployee,
  type UpdateStaffUser,
} from '@entrygate/shared';
import { ApiRequestError } from '@/api/client';
import type { LabelKey } from '@/i18n/en';

/** Text state of the staff form (all strings; empty = not given). */
export interface StaffFormValues {
  name: string;
  email: string;
  phone: string;
  employeeCode: string;
  roleId: string | undefined;
  siteIds: string[];
  /** "Also a host": the linked employee's id, or null for none (ADR-039). */
  employeeId: string | null;
  password: string;
  pin: string;
}

/** Text state of the employee form. */
export interface EmployeeFormValues {
  code: string;
  name: string;
  phone: string;
  email: string;
  department: string;
  siteId: string | undefined;
  managerId: string | undefined;
  pin: string;
}

/** Field name to label key of its error. */
export type FieldErrors = Readonly<Record<string, LabelKey>>;

/** Result of validating a form. */
export type Validated<T> = { ok: true; data: T } | { ok: false; errors: FieldErrors };

/** Empty staff form. */
export const EMPTY_STAFF_FORM: StaffFormValues = {
  name: '',
  email: '',
  phone: '',
  employeeCode: '',
  roleId: undefined,
  siteIds: [],
  employeeId: null,
  password: '',
  pin: '',
};

/** Empty employee form. */
export const EMPTY_EMPLOYEE_FORM: EmployeeFormValues = {
  code: '',
  name: '',
  phone: '',
  email: '',
  department: '',
  siteId: undefined,
  managerId: undefined,
  pin: '',
};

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
  'The PIN is 4 to 8 digits': 'users.rule.pin',
  'Email is needed for a password login': 'users.err.emailForPassword',
  'Employee code is needed for a PIN login': 'users.err.codeForPin',
  'Give email + password, or employee code + PIN': 'users.err.loginMethod',
  'Choose at least one site': 'users.err.sites',
  'Enter a 10-digit mobile number': 'users.err.phone',
  'Letters, digits and dashes only': 'users.err.code',
};

/** Fallback message per field when the issue has no dedicated label (e.g. "too short"). */
const FIELD_KEYS: Readonly<Record<string, LabelKey>> = {
  name: 'users.err.name',
  email: 'users.err.email',
  phone: 'users.err.phone',
  employeeCode: 'users.err.code',
  code: 'users.err.code',
  roleId: 'users.err.role',
  siteIds: 'users.err.sites',
  siteId: 'users.err.site',
  department: 'users.err.department',
  managerId: 'users.err.manager',
  password: 'users.err.password',
  pin: 'users.err.pin',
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
 * Builds and validates the "create staff login" body.
 *
 * @param v - Form text.
 * @returns The parsed body (codes upper-cased, emails lower-cased by the schema) or field errors.
 */
export function validateStaffCreate(v: StaffFormValues): Validated<CreateStaffUser> {
  const parsed = CreateStaffUserSchema.safeParse({
    name: v.name,
    email: text(v.email),
    phone: text(v.phone),
    employeeCode: text(v.employeeCode),
    roleId: v.roleId ?? '',
    siteIds: v.siteIds,
    // Create: only a chosen employee is sent (absent = not a host).
    ...(v.employeeId ? { employeeId: v.employeeId } : {}),
    password: v.password === '' ? undefined : v.password,
    pin: text(v.pin),
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, errors: collect(parsed.error.issues) };
}

/** Builds and validates the "edit staff login" body (no secrets). */
export function validateStaffUpdate(v: StaffFormValues): Validated<UpdateStaffUser> {
  const parsed = UpdateStaffUserSchema.safeParse({
    name: v.name,
    email: text(v.email),
    phone: text(v.phone),
    employeeCode: text(v.employeeCode),
    roleId: v.roleId ?? '',
    siteIds: v.siteIds,
    // Update: always explicit; null unlinks, an id links or keeps the link.
    employeeId: v.employeeId,
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, errors: collect(parsed.error.issues) };
}

/** Builds and validates the "create employee" body. */
export function validateEmployeeCreate(v: EmployeeFormValues): Validated<CreateEmployee> {
  const parsed = CreateEmployeeSchema.safeParse({
    code: v.code,
    name: v.name,
    phone: text(v.phone),
    email: text(v.email),
    department: text(v.department),
    siteId: v.siteId ?? '',
    managerId: v.managerId,
    pin: text(v.pin),
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, errors: collect(parsed.error.issues) };
}

/** Builds and validates the "edit employee" body (the code is the login id and cannot change). */
export function validateEmployeeUpdate(v: EmployeeFormValues): Validated<UpdateEmployee> {
  const parsed = UpdateEmployeeSchema.safeParse({
    name: v.name,
    phone: text(v.phone),
    email: text(v.email),
    department: text(v.department),
    siteId: v.siteId ?? '',
    managerId: v.managerId,
  });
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

/** True when `value` satisfies the PIN policy (4 to 8 digits). */
export function isValidPin(value: string): boolean {
  return NewPinSchema.safeParse(value).success;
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

/** Status shown in the staff table. A deactivated user is "inactive" even if also locked. */
export type StaffStatus = 'active' | 'inactive' | 'locked';

/** Staff status from the API flags. */
export function staffStatus(user: Pick<StaffUser, 'isActive' | 'isLocked'>): StaffStatus {
  if (!user.isActive) return 'inactive';
  return user.isLocked ? 'locked' : 'active';
}

/**
 * Is this table row the logged-in admin? The API rejects deactivating or changing the role of
 * your own account (409 CANNOT_MODIFY_SELF); the UI disables those actions with a tooltip.
 */
export function isOwnAccount(rowId: string, currentUserId: string | undefined): boolean {
  return currentUserId !== undefined && rowId === currentUserId;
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
export function fieldOfErrorCode(
  code: string,
  form: 'staff' | 'employee' = 'staff',
): string | undefined {
  switch (code) {
    case 'EMAIL_TAKEN':
      return 'email';
    case 'EMPLOYEE_CODE_TAKEN':
      return form === 'staff' ? 'employeeCode' : 'code';
    case 'ROLE_NOT_ASSIGNABLE':
      return 'roleId';
    case 'SITE_NOT_FOUND':
      return form === 'staff' ? 'siteIds' : 'siteId';
    case 'MANAGER_NOT_FOUND':
      return 'managerId';
    case 'PIN_NEEDS_EMPLOYEE_CODE':
      return 'pin';
    case 'PASSWORD_NEEDS_EMAIL':
      return 'email';
    case 'MANAGER_CYCLE':
      return 'managerId';
    case 'LOGIN_METHOD_REQUIRED':
      return 'password';
    default:
      return undefined;
  }
}

/**
 * Which logins an edit would remove. The API treats PUT as a full replacement: clearing the email
 * also removes the password login, clearing the employee code removes the PIN login (and the
 * user's sessions are revoked), so the edit drawer warns before it happens.
 *
 * @param user - The saved user.
 * @param values - The form as edited.
 */
export function clearedLogins(
  user: Pick<StaffUser, 'email' | 'employeeCode' | 'hasPassword' | 'hasPin'>,
  values: Pick<StaffFormValues, 'email' | 'employeeCode'>,
): { password: boolean; pin: boolean } {
  return {
    password: user.hasPassword && !!user.email && values.email.trim() === '',
    pin: user.hasPin && !!user.employeeCode && values.employeeCode.trim() === '',
  };
}
