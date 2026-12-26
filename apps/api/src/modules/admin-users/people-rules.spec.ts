/**
 * @file people-rules.spec.ts
 * @module admin-users
 *
 * Unit tests of the pure people-admin rules (ADR-025, ADR-041): assignable roles, "receives
 * visitors" for the HOST role, what an email/mobile change does to the password, the audit
 * snapshots (no personal values or secrets once diffed), the made-up employee code and the
 * manager-cycle check.
 */
import { RoleCode } from '@entrygate/shared';
import { describe, expect, it } from 'vitest';
import { diff } from '../audit/audit-diff.js';
import {
  EMPLOYEE_REDACTED_FIELDS,
  USER_REDACTED_FIELDS,
  canSignIn,
  distinct,
  employeeAuditSnapshot,
  generatedEmployeeCode,
  isAssignableRoleCode,
  linkedUserSiteIds,
  permissionsBeyond,
  planPasswordLogin,
  receivesVisitors,
  userAuditSnapshot,
  widensOwnSites,
  wouldCreateManagerCycle,
} from './people-rules.js';

describe('isAssignableRoleCode', () => {
  it('refuses only SUPER_ADMIN (HOST is assignable since ADR-041)', () => {
    expect(isAssignableRoleCode(RoleCode.SUPER_ADMIN)).toBe(false);
    for (const code of [RoleCode.ADMIN, RoleCode.GUARD, RoleCode.HOST, 'DIRECTOR']) {
      expect(isAssignableRoleCode(code)).toBe(true);
    }
  });
});

describe('receivesVisitors', () => {
  it('is forced on for HOST and follows the switch otherwise', () => {
    expect(receivesVisitors(RoleCode.HOST, false)).toBe(true);
    expect(receivesVisitors(RoleCode.ADMIN, true)).toBe(true);
    expect(receivesVisitors(RoleCode.ADMIN, false)).toBe(false);
  });
});

describe('sign-in', () => {
  const user = { email: 'a@x.test', phone: '9820011001', passwordHash: 'h' };

  it('needs a password and an email or a mobile', () => {
    expect(canSignIn(user)).toBe(true);
    expect(canSignIn({ ...user, email: null })).toBe(true);
    expect(canSignIn({ ...user, passwordHash: null })).toBe(false);
    expect(canSignIn({ ...user, email: null, phone: null })).toBe(false);
  });

  it('keeps the password while one identifier stays', () => {
    expect(planPasswordLogin(user, { email: null, phone: '9820011001' })).toEqual({
      passwordHash: 'h',
      loginRemoved: false,
    });
  });

  it('clears the password and reports the loss when both identifiers go', () => {
    expect(planPasswordLogin(user, { email: null, phone: null })).toEqual({
      passwordHash: null,
      loginRemoved: true,
    });
  });

  it('a user without a password loses nothing', () => {
    expect(
      planPasswordLogin({ ...user, passwordHash: null }, { email: null, phone: null }).loginRemoved,
    ).toBe(false);
  });
});

describe('generatedEmployeeCode', () => {
  it('uses the tail of the record id, longer on request', () => {
    const id = '0193f5d2-7c1a-7b3e-9f00-00000a1b2c3d';
    expect(generatedEmployeeCode(id)).toBe('H-0A1B2C3D');
    expect(generatedEmployeeCode(id, 12)).toBe('H-00000A1B2C3D');
  });
});

describe('audit snapshots', () => {
  const staff = {
    name: 'Ravi Kumar',
    email: 'ravi@x.test',
    phone: '9876543210',
    employeeCode: 'G7',
    passwordHash: '$argon2id$secret',
    roleCode: RoleCode.GUARD,
    siteIds: ['s2', 's1'],
    isActive: true,
  };

  it('a created user records no personal value and no hash', () => {
    const changes = diff(null, userAuditSnapshot(staff), { redact: USER_REDACTED_FIELDS });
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
      signInEnabled: true,
    });
  });

  it('a role change shows the role codes from → to', () => {
    const changes = diff(
      userAuditSnapshot(staff),
      userAuditSnapshot({ ...staff, roleCode: RoleCode.SECURITY_ADMIN }),
      { redact: USER_REDACTED_FIELDS },
    );
    expect(changes).toEqual([{ field: 'roleCode', from: 'GUARD', to: 'SECURITY_ADMIN' }]);
  });

  it('the site order alone is not a change', () => {
    const changes = diff(
      userAuditSnapshot(staff),
      userAuditSnapshot({ ...staff, siteIds: ['s1', 's2'] }),
      { redact: USER_REDACTED_FIELDS },
    );
    expect(changes).toEqual([]);
  });

  it('a host link records only the employee id', () => {
    const changes = diff(
      userAuditSnapshot(staff),
      userAuditSnapshot({ ...staff, employeeId: 'emp-1' }),
      { redact: USER_REDACTED_FIELDS },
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

describe('no escalation', () => {
  const manager = {
    userId: 'u1',
    roleCode: 'HR_MANAGER',
    permissions: new Set(['user.manage', 'visit.view']),
  };
  const admin = { ...manager, roleCode: RoleCode.ADMIN };

  it('lists the permissions of a role the acting user lacks', () => {
    expect(permissionsBeyond(manager, ['visit.view', 'user.manage'])).toEqual([]);
    expect(permissionsBeyond(manager, ['visit.view', 'config.manage', 'audit.view'])).toEqual([
      'audit.view',
      'config.manage',
    ]);
    // A code that is no longer in the catalogue grants nothing.
    expect(permissionsBeyond(manager, ['gone.permission'])).toEqual([]);
  });

  it('never limits a full administrator', () => {
    expect(permissionsBeyond(admin, ['config.manage'])).toEqual([]);
    expect(widensOwnSites(admin, 'u1', ['a'], ['a', 'b'])).toBe(false);
  });

  it('notices more sites on the own account only', () => {
    expect(widensOwnSites(manager, 'u1', ['a'], ['a', 'b'])).toBe(true);
    expect(widensOwnSites(manager, 'u1', ['a', 'b'], ['b'])).toBe(false);
    expect(widensOwnSites(manager, 'u2', ['a'], ['a', 'b'])).toBe(false);
  });
});
