/**
 * @file people-rules.spec.ts
 * @module admin-users
 *
 * Unit tests of the pure people-admin rules (ADR-025): assignable roles, login-method planning
 * on update, the audit snapshots (no personal values or secrets once diffed), and the
 * manager-cycle check.
 */
import { RoleCode } from '@entrygate/shared';
import { describe, expect, it } from 'vitest';
import { diff } from '../audit/audit-diff.js';
import {
  EMPLOYEE_REDACTED_FIELDS,
  STAFF_REDACTED_FIELDS,
  distinct,
  employeeAuditSnapshot,
  isAssignableRoleCode,
  linkedUserSiteIds,
  loginMethods,
  planLoginMethods,
  staffAuditSnapshot,
  wouldCreateManagerCycle,
} from './people-rules.js';

describe('isAssignableRoleCode', () => {
  it('refuses SUPER_ADMIN and HOST, allows the staff roles', () => {
    expect(isAssignableRoleCode(RoleCode.SUPER_ADMIN)).toBe(false);
    expect(isAssignableRoleCode(RoleCode.HOST)).toBe(false);
    for (const code of [
      RoleCode.ADMIN,
      RoleCode.SECURITY_ADMIN,
      RoleCode.GUARD,
      RoleCode.AUDITOR,
    ]) {
      expect(isAssignableRoleCode(code)).toBe(true);
    }
  });
});

describe('planLoginMethods', () => {
  const both = { email: 'a@x.test', passwordHash: 'H1', employeeCode: 'G1', pinHash: 'H2' };

  it('keeps both methods when the identifiers stay', () => {
    const plan = planLoginMethods(both, { email: 'b@x.test', employeeCode: 'G2' });
    expect(plan).toMatchObject({
      passwordHash: 'H1',
      pinHash: 'H2',
      passwordLogin: true,
      pinLogin: true,
      methodRemoved: false,
    });
  });

  it('clears the password when the email is removed and reports the removal', () => {
    const plan = planLoginMethods(both, { email: null, employeeCode: 'G1' });
    expect(plan.passwordHash).toBeNull();
    expect(plan.passwordLogin).toBe(false);
    expect(plan.pinLogin).toBe(true);
    expect(plan.methodRemoved).toBe(true);
  });

  it('clears the PIN when the code is removed', () => {
    const plan = planLoginMethods(both, { email: 'a@x.test', employeeCode: null });
    expect(plan.pinHash).toBeNull();
    expect(plan.methodRemoved).toBe(true);
  });

  it('leaves no method when both identifiers go (caller answers LOGIN_METHOD_REQUIRED)', () => {
    const plan = planLoginMethods(both, { email: null, employeeCode: null });
    expect(plan.passwordLogin || plan.pinLogin).toBe(false);
  });

  it('adding an email to a PIN-only user does not create a password login', () => {
    const pinOnly = { email: null, passwordHash: null, employeeCode: 'G1', pinHash: 'H2' };
    const plan = planLoginMethods(pinOnly, { email: 'n@x.test', employeeCode: 'G1' });
    expect(plan.passwordLogin).toBe(false);
    expect(plan.methodRemoved).toBe(false);
  });
});

describe('loginMethods', () => {
  it('needs both the identifier and the hash', () => {
    expect(
      loginMethods({ email: null, passwordHash: 'H', employeeCode: 'E1', pinHash: null }),
    ).toEqual({ passwordLogin: false, pinLogin: false });
  });
});

describe('audit snapshots', () => {
  const staff = {
    name: 'Ravi Kumar',
    email: 'ravi@x.test',
    phone: '9876543210',
    employeeCode: 'G7',
    passwordHash: '$argon2id$secret',
    pinHash: null,
    roleCode: RoleCode.GUARD,
    siteIds: ['s2', 's1'],
    isActive: true,
  };

  it('a created staff user records no personal value and no hash', () => {
    const changes = diff(null, staffAuditSnapshot(staff), { redact: STAFF_REDACTED_FIELDS });
    const text = JSON.stringify(changes);
    for (const value of ['Ravi', 'ravi@x.test', '9876543210', 'argon2', 's1', 's2']) {
      expect(text).not.toContain(value);
    }
    const byField = Object.fromEntries(changes.map((c) => [c.field, c.to]));
    expect(byField).toMatchObject({
      name: '[changed]',
      email: '[changed]',
      phone: '[changed]',
      employeeCode: 'G7',
      roleCode: 'GUARD',
      siteCount: 2,
      isActive: true,
      passwordLoginEnabled: true,
      pinLoginEnabled: false,
    });
  });

  it('a role change shows the role codes from → to', () => {
    const changes = diff(
      staffAuditSnapshot(staff),
      staffAuditSnapshot({ ...staff, roleCode: RoleCode.SECURITY_ADMIN }),
      { redact: STAFF_REDACTED_FIELDS },
    );
    expect(changes).toEqual([{ field: 'roleCode', from: 'GUARD', to: 'SECURITY_ADMIN' }]);
  });

  it('the site order alone is not a change', () => {
    const changes = diff(
      staffAuditSnapshot(staff),
      staffAuditSnapshot({ ...staff, siteIds: ['s1', 's2'] }),
      { redact: STAFF_REDACTED_FIELDS },
    );
    expect(changes).toEqual([]);
  });

  it('a host link records only the employee id', () => {
    const changes = diff(
      staffAuditSnapshot(staff),
      staffAuditSnapshot({ ...staff, employeeId: 'emp-1' }),
      { redact: STAFF_REDACTED_FIELDS },
    );
    expect(changes).toEqual([{ field: 'linkedEmployeeId', from: null, to: 'emp-1' }]);
  });

  it('an employee snapshot masks name, contact and department', () => {
    const e = {
      code: 'E9',
      name: 'Meera Shah',
      phone: '9123456780',
      email: 'meera@x.test',
      department: 'Finance',
      siteId: 'site-1',
      managerId: null,
      isActive: true,
    };
    const changes = diff(null, employeeAuditSnapshot(e), { redact: EMPLOYEE_REDACTED_FIELDS });
    const text = JSON.stringify(changes);
    for (const value of ['Meera', '9123456780', 'meera@x.test', 'Finance']) {
      expect(text).not.toContain(value);
    }
    expect(text).toContain('E9');
  });
});

describe('wouldCreateManagerCycle', () => {
  // C reports to B, B reports to A, A has no manager.
  const managerOf = new Map<string, string | null>([
    ['A', null],
    ['B', 'A'],
    ['C', 'B'],
  ]);

  it('detects self and indirect loops', () => {
    expect(wouldCreateManagerCycle('A', 'A', managerOf)).toBe(true);
    expect(wouldCreateManagerCycle('A', 'C', managerOf)).toBe(true);
    expect(wouldCreateManagerCycle('A', 'B', managerOf)).toBe(true);
  });

  it('allows a manager higher up the line', () => {
    expect(wouldCreateManagerCycle('C', 'A', managerOf)).toBe(false);
  });

  it('terminates on a loop that already exists elsewhere', () => {
    const broken = new Map<string, string | null>([
      ['X', 'Y'],
      ['Y', 'X'],
    ]);
    expect(wouldCreateManagerCycle('Z', 'X', broken)).toBe(false);
  });
});

describe('distinct', () => {
  it('keeps first-seen order', () => {
    expect(distinct(['b', 'a', 'b'])).toEqual(['b', 'a']);
  });
});

describe('linkedUserSiteIds', () => {
  it('gives a HOST login exactly the new employee site', () => {
    expect(linkedUserSiteIds(RoleCode.HOST, ['a', 'b'], 'a', 'c')).toEqual(['c']);
  });

  it('replaces only the old employee site of another role', () => {
    expect(linkedUserSiteIds(RoleCode.SECURITY_ADMIN, ['a', 'b'], 'a', 'c')).toEqual(['b', 'c']);
    expect(linkedUserSiteIds(RoleCode.ADMIN, ['a', 'b'], 'a', 'b')).toEqual(['b']);
  });
});
