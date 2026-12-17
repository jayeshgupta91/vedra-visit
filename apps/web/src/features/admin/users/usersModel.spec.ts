/**
 * @file features/admin/users/usersModel.spec.ts
 * @module web/features/admin/users
 *
 * Unit tests of the pure logic behind the Users & hosts screen: validation with the shared Zod
 * schemas (including the "at least one login method" rule), the live policy checklist, the
 * password generator, status derivation, own-row protection and server error mapping.
 */
import { describe, expect, it } from 'vitest';
import { ApiRequestError } from '@/api/client';
import {
  EMPTY_EMPLOYEE_FORM,
  EMPTY_STAFF_FORM,
  clearedLogins,
  fieldOfErrorCode,
  generatePassword,
  isOwnAccount,
  isValidPassword,
  isValidPin,
  passwordChecks,
  serverFieldErrors,
  staffStatus,
  validateEmployeeCreate,
  validateEmployeeUpdate,
  validateStaffCreate,
  validateStaffUpdate,
  type EmployeeFormValues,
  type StaffFormValues,
} from './usersModel';

const ROLE = '00000000-0000-4000-8000-000000000703';
const SITE = '00000000-0000-4000-8000-0000000000b1';

const staff = (over: Partial<StaffFormValues> = {}): StaffFormValues => ({
  ...EMPTY_STAFF_FORM,
  name: 'Gopal Guard',
  roleId: ROLE,
  siteIds: [SITE],
  ...over,
});

const employee = (over: Partial<EmployeeFormValues> = {}): EmployeeFormValues => ({
  ...EMPTY_EMPLOYEE_FORM,
  code: 'e006',
  name: 'Karan Joshi',
  siteId: SITE,
  ...over,
});

describe('validateStaffCreate (login-method rule)', () => {
  it('rejects a user with no way to log in', () => {
    const r = validateStaffCreate(staff());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.password).toBe('users.err.loginMethod');
  });

  it('accepts email + password', () => {
    const r = validateStaffCreate(staff({ email: 'Gopal@Demo.local', password: 'Strong#Pass12' }));
    expect(r.ok).toBe(true);
    // The shared schema lower-cases emails.
    if (r.ok) expect(r.data.email).toBe('gopal@demo.local');
  });

  it('accepts employee code + PIN and upper-cases the code', () => {
    const r = validateStaffCreate(staff({ employeeCode: 'g001', pin: '4821' }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.employeeCode).toBe('G001');
  });

  it('says a password needs an email, and a PIN needs a code', () => {
    const noEmail = validateStaffCreate(staff({ password: 'Strong#Pass12' }));
    expect(noEmail.ok).toBe(false);
    if (!noEmail.ok) expect(noEmail.errors.email).toBe('users.err.emailForPassword');
    const noCode = validateStaffCreate(staff({ pin: '4821' }));
    expect(noCode.ok).toBe(false);
    if (!noCode.ok) expect(noCode.errors.employeeCode).toBe('users.err.codeForPin');
  });

  it('applies the password and PIN policies', () => {
    const weak = validateStaffCreate(staff({ email: 'a@b.in', password: 'short1' }));
    expect(weak.ok).toBe(false);
    if (!weak.ok) expect(weak.errors.password).toBe('users.rule.length');
    const badPin = validateStaffCreate(staff({ employeeCode: 'G001', pin: '12' }));
    expect(badPin.ok).toBe(false);
    if (!badPin.ok) expect(badPin.errors.pin).toBe('users.rule.pin');
  });

  it('needs a name, a role, a site and valid optional contact fields', () => {
    const r = validateStaffCreate({
      ...EMPTY_STAFF_FORM,
      email: 'not-an-email',
      phone: '12345',
      password: 'Strong#Pass12',
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.name).toBe('users.err.name');
      expect(r.errors.roleId).toBe('users.err.role');
      expect(r.errors.siteIds).toBe('users.err.sites');
      expect(r.errors.email).toBe('users.err.email');
      expect(r.errors.phone).toBe('users.err.phone');
    }
  });
});

describe('validateStaffUpdate', () => {
  it('needs no login method (secrets have their own dialogs)', () => {
    expect(validateStaffUpdate(staff()).ok).toBe(true);
  });

  it('turns blank optional fields into undefined', () => {
    const r = validateStaffUpdate(staff({ email: '  ', phone: '' }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.email).toBeUndefined();
      expect(r.data.phone).toBeUndefined();
    }
  });
});

describe('employee validation', () => {
  it('creates with an upper-cased code and an optional PIN', () => {
    const r = validateEmployeeCreate(employee({ pin: '4821', department: 'Sales' }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.code).toBe('E006');
      expect(r.data.pin).toBe('4821');
    }
  });

  it('flags a bad code, a missing site and a bad PIN', () => {
    const r = validateEmployeeCreate(employee({ code: 'E 6!', siteId: undefined, pin: 'abc' }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.code).toBe('users.err.code');
      expect(r.errors.siteId).toBe('users.err.site');
      expect(r.errors.pin).toBe('users.rule.pin');
    }
  });

  it('update ignores the code (it is the login id)', () => {
    const r = validateEmployeeUpdate(employee({ code: '' }));
    expect(r.ok).toBe(true);
    if (r.ok) expect('code' in r.data).toBe(false);
  });
});

describe('policy checklist and generator', () => {
  it('lists the three password rules from the schema and ticks them as they are met', () => {
    expect(passwordChecks('').map((c) => c.ok)).toEqual([false, false, false]);
    expect(passwordChecks('abcdefghij').map((c) => [c.key, c.ok])).toEqual([
      ['users.rule.length', true],
      ['users.rule.letter', true],
      ['users.rule.digit', false],
    ]);
    expect(passwordChecks('abcdefghi1').every((c) => c.ok)).toBe(true);
  });

  it('generates passwords that satisfy the policy and differ each time', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 25; i += 1) {
      const p = generatePassword();
      expect(p).toHaveLength(14);
      expect(isValidPassword(p)).toBe(true);
      expect(p).not.toMatch(/[0OIl1]/);
      seen.add(p);
    }
    expect(seen.size).toBe(25);
  });

  it('checks PINs', () => {
    expect(isValidPin('1234')).toBe(true);
    expect(isValidPin('12345678')).toBe(true);
    expect(isValidPin('123')).toBe(false);
    expect(isValidPin('123456789')).toBe(false);
    expect(isValidPin('12a4')).toBe(false);
  });
});

describe('status and self protection', () => {
  it('derives the status; inactive wins over locked', () => {
    expect(staffStatus({ isActive: true, isLocked: false })).toBe('active');
    expect(staffStatus({ isActive: true, isLocked: true })).toBe('locked');
    expect(staffStatus({ isActive: false, isLocked: true })).toBe('inactive');
  });

  it('recognises your own row', () => {
    expect(isOwnAccount('a', 'a')).toBe(true);
    expect(isOwnAccount('a', 'b')).toBe(false);
    expect(isOwnAccount('a', undefined)).toBe(false);
  });
});

describe('clearedLogins (PUT replaces the whole user)', () => {
  const user = { email: 'a@b.in', employeeCode: 'G001', hasPassword: true, hasPin: true };
  it('warns when the email or code is cleared', () => {
    expect(clearedLogins(user, { email: '', employeeCode: 'G001' })).toEqual({
      password: true,
      pin: false,
    });
    expect(clearedLogins(user, { email: 'a@b.in', employeeCode: ' ' })).toEqual({
      password: false,
      pin: true,
    });
    expect(clearedLogins(user, { email: 'a@b.in', employeeCode: 'G001' })).toEqual({
      password: false,
      pin: false,
    });
  });
  it('does not warn when there was no such login', () => {
    expect(
      clearedLogins(
        { ...user, hasPassword: false, hasPin: false },
        { email: '', employeeCode: '' },
      ),
    ).toEqual({ password: false, pin: false });
  });
});

describe('server errors', () => {
  it('maps VALIDATION_FAILED details (string or array paths) to fields', () => {
    const error = new ApiRequestError(400, 'VALIDATION_FAILED', 'x', [
      { path: 'email', message: 'Invalid email address' },
      { path: ['pin'], message: 'The PIN is 4 to 8 digits' },
      { path: 'siteIds.0', message: 'Invalid UUID' },
    ]);
    expect(serverFieldErrors(error)).toEqual({
      email: 'users.err.email',
      pin: 'users.rule.pin',
      siteIds: 'users.err.sites',
    });
  });

  it('ignores other errors', () => {
    expect(serverFieldErrors(new ApiRequestError(409, 'EMAIL_TAKEN', 'x'))).toEqual({});
    expect(serverFieldErrors(new Error('boom'))).toEqual({});
  });

  it('puts business errors next to the right field', () => {
    expect(fieldOfErrorCode('EMAIL_TAKEN')).toBe('email');
    expect(fieldOfErrorCode('EMPLOYEE_CODE_TAKEN')).toBe('employeeCode');
    expect(fieldOfErrorCode('EMPLOYEE_CODE_TAKEN', 'employee')).toBe('code');
    expect(fieldOfErrorCode('SITE_NOT_FOUND', 'employee')).toBe('siteId');
    expect(fieldOfErrorCode('MANAGER_NOT_FOUND', 'employee')).toBe('managerId');
    expect(fieldOfErrorCode('PASSWORD_NEEDS_EMAIL')).toBe('email');
    expect(fieldOfErrorCode('MANAGER_CYCLE', 'employee')).toBe('managerId');
    expect(fieldOfErrorCode('CANNOT_MODIFY_SELF')).toBeUndefined();
  });
});
