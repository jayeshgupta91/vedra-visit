/**
 * @file features/admin/users/usersModel.spec.ts
 * @module web/features/admin/users
 *
 * Unit tests of the pure logic behind the Users screen (ADR-041): validation with the shared Zod
 * schemas (the "email or mobile" sign-in rule and "a password needs an email or mobile"), the live policy
 * checklist, the password generator, status derivation, own-row protection, the role-can-approve
 * check and server error mapping.
 */
import { describe, expect, it } from 'vitest';
import { ApiRequestError } from '@/api/client';
import { errorLabelKey } from '@/api/errors';
import {
  EMPTY_USER_FORM,
  fieldOfErrorCode,
  generatePassword,
  isOwnAccount,
  isValidPassword,
  passwordChecks,
  roleCanApprove,
  serverFieldErrors,
  userStatus,
  validateUserCreate,
  validateUserUpdate,
  type UserFormValues,
} from './usersModel';

const ROLE = '00000000-0000-4000-8000-000000000703';
const SITE = '00000000-0000-4000-8000-0000000000b1';
const SITE2 = '00000000-0000-4000-8000-0000000000b2';

const user = (over: Partial<UserFormValues> = {}): UserFormValues => ({
  ...EMPTY_USER_FORM,
  name: 'Gopal Guard',
  roleId: ROLE,
  siteIds: [SITE],
  ...over,
});

describe('validateUserCreate (sign-in rule)', () => {
  it('rejects a user with neither an email nor a mobile number', () => {
    const r = validateUserCreate(user());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.email).toBe('users.err.loginMethod');
  });

  it('accepts an email alone, with no password yet', () => {
    const r = validateUserCreate(user({ email: 'Gopal@Demo.local' }));
    expect(r.ok).toBe(true);
    // The shared schema lower-cases emails.
    if (r.ok) {
      expect(r.data.email).toBe('gopal@demo.local');
      expect(r.data.password).toBeUndefined();
    }
  });

  it('accepts a mobile number alone and normalises it to 10 digits', () => {
    const r = validateUserCreate(user({ phone: '+91 98200 11001' }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.phone).toBe('9820011001');
  });

  it('accepts a user with no email or mobile who receives visitors', () => {
    const r = validateUserCreate(user({ receivesVisitors: true }));
    expect(r.ok).toBe(true);
  });

  it('needs an email or a mobile number when a password is given', () => {
    const r = validateUserCreate(user({ receivesVisitors: true, password: 'Strong#Pass12' }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.email).toBe('users.err.passwordNeedsContact');
    expect(validateUserCreate(user({ phone: '9820011001', password: 'Strong#Pass12' })).ok).toBe(
      true,
    );
  });

  it('applies the password policy when one is given', () => {
    const r = validateUserCreate(user({ email: 'a@demo.local', password: 'short' }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.password).toBe('users.rule.length');
    expect(validateUserCreate(user({ email: 'a@demo.local', password: 'Strong#Pass12' })).ok).toBe(
      true,
    );
  });

  it('needs a name, a role, a site and valid optional contact fields', () => {
    const r = validateUserCreate({
      ...EMPTY_USER_FORM,
      email: 'not-an-email',
      phone: '123',
      employeeCode: 'bad code!',
      receivesVisitors: true,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toMatchObject({
        name: 'users.err.name',
        email: 'users.err.email',
        phone: 'users.err.phone',
        employeeCode: 'users.err.code',
        roleId: 'users.err.role',
        siteIds: 'users.err.sites',
      });
    }
  });

  it('sends host details, and drops a home site that is not an allowed site', () => {
    const host = user({
      employeeCode: 'e006',
      email: 'e6@demo.local',
      receivesVisitors: true,
      homeSiteId: SITE,
      department: ' QA ',
      managerId: '00000000-0000-4000-8000-0000000000e1',
    });
    const ok = validateUserCreate(host);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.data).toMatchObject({ homeSiteId: SITE, department: 'QA', receivesVisitors: true });
    }
    // The home site was removed from the allowed sites: it is dropped (the API defaults it).
    const moved = validateUserCreate({ ...host, homeSiteId: SITE2 });
    expect(moved.ok).toBe(true);
    if (moved.ok) expect(moved.data.homeSiteId).toBeUndefined();
  });
});

describe('validateUserUpdate', () => {
  it('needs no password (it has its own dialog)', () => {
    expect(validateUserUpdate(user({ email: 'g@demo.local' })).ok).toBe(true);
  });

  it('turns blank optional fields into undefined', () => {
    const r = validateUserUpdate(
      user({ receivesVisitors: true, email: '  ', phone: '', department: ' ' }),
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.email).toBeUndefined();
      expect(r.data.phone).toBeUndefined();
      expect(r.data.department).toBeUndefined();
    }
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
});

describe('status and self protection', () => {
  it('derives the status; inactive wins over locked, no password shows as such', () => {
    const base = {
      isActive: true,
      isLocked: false,
      hasPassword: true,
      email: 'a@b.co',
      phone: null,
    };
    expect(userStatus(base)).toBe('active');
    expect(userStatus({ ...base, isLocked: true })).toBe('locked');
    expect(userStatus({ ...base, hasPassword: false })).toBe('noPassword');
    expect(userStatus({ ...base, isActive: false, isLocked: true })).toBe('inactive');
    expect(userStatus({ ...base, email: null, phone: '9820011001' })).toBe('active');
    expect(userStatus({ ...base, email: null })).toBe('cannotSignIn');
  });

  it('recognises your own row', () => {
    expect(isOwnAccount('a', 'a')).toBe(true);
    expect(isOwnAccount('a', 'b')).toBe(false);
    expect(isOwnAccount('a', undefined)).toBe(false);
  });
});

describe('roleCanApprove', () => {
  it('knows system roles from the shared defaults', () => {
    expect(roleCanApprove('HOST', ROLE, undefined)).toBe(true);
    expect(roleCanApprove('GUARD', ROLE, undefined)).toBe(false);
  });

  it('uses the server answer for a custom role of the saved user, and is silent for a new one', () => {
    const saved = { role: { id: ROLE, code: 'PA', name: 'PA' }, canApprove: false };
    expect(roleCanApprove('PA', ROLE, saved)).toBe(false);
    expect(roleCanApprove('PA', SITE, saved)).toBeUndefined();
    expect(roleCanApprove(undefined, undefined, undefined)).toBeUndefined();
  });
});

describe('server errors', () => {
  it('maps VALIDATION_FAILED details (string or array paths) to fields', () => {
    const error = new ApiRequestError(400, 'VALIDATION_FAILED', 'x', [
      { path: 'email', message: 'Invalid email address' },
      { path: ['password'], message: 'At least 10 characters' },
      { path: 'siteIds.0', message: 'Invalid UUID' },
    ]);
    expect(serverFieldErrors(error)).toEqual({
      email: 'users.err.email',
      password: 'users.rule.length',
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
    expect(fieldOfErrorCode('SITE_NOT_FOUND')).toBe('siteIds');
    expect(fieldOfErrorCode('MANAGER_CYCLE')).toBe('managerId');
    expect(fieldOfErrorCode('PHONE_TAKEN')).toBe('phone');
    expect(fieldOfErrorCode('LOGIN_METHOD_REQUIRED')).toBe('email');
    expect(fieldOfErrorCode('PASSWORD_NEEDS_EMAIL')).toBe('email');
    expect(fieldOfErrorCode('CANNOT_MODIFY_SELF')).toBeUndefined();
  });
});

describe('the last active admin', () => {
  it('has its own message', () => {
    const error = new ApiRequestError(409, 'LAST_ACTIVE_ADMIN', 'no');
    expect(errorLabelKey(error)).toBe('error.LAST_ACTIVE_ADMIN');
  });
});
