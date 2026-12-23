/**
 * @file auth/roles.spec.ts
 * @module web/auth
 *
 * Tests for `areasFor` / `areaFor` (ADR-041): which screens the "Switch screen" control offers
 * and where each login lands. HOST role = host screens only; a director (admin who receives
 * visitors) gets admin, host and gate from one login.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { AuthUser, Permission } from '@entrygate/shared';
import { rememberArea } from './lastArea';
import { areaFor, areasFor, canOpenArea, homePathFor } from './roles';

/** A minimal signed-in user for these tests. */
function user(code: string, permissions: Permission[], employeeId?: string): AuthUser {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Test',
    role: { code, name: code },
    permissions,
    ...(employeeId ? { employeeId } : {}),
  } as unknown as AuthUser;
}

const ADMIN_PERMS: Permission[] = [
  'config.manage',
  'user.manage',
  'approval.decide',
  'invite.create',
  'visit.checkin',
  'audit.view',
];

describe('areasFor', () => {
  it('gives an admin who receives visitors (a director) admin, host and gate', () => {
    const director = user('ADMIN', ADMIN_PERMS, '00000000-0000-4000-8000-0000000000e1');
    expect(areasFor(director)).toEqual(['admin', 'host', 'guard']);
  });

  it('hides the host screens from an admin who does not receive visitors', () => {
    expect(areasFor(user('ADMIN', ADMIN_PERMS))).toEqual(['admin', 'guard']);
  });

  it('gives the HOST role the host area only, whatever else the role holds', () => {
    expect(areasFor(user('HOST', ['approval.decide', 'invite.create']))).toEqual(['host']);
    expect(areasFor(user('HOST', ADMIN_PERMS))).toEqual(['host']);
  });

  it('gives a guard only the gate', () => {
    expect(areasFor(user('GUARD', ['visit.checkin', 'visit.checkout', 'visit.view']))).toEqual([
      'guard',
    ]);
  });

  it('hides the auditor area when the admin area is available', () => {
    expect(areasFor(user('AUDITOR', ['audit.view']))).toEqual(['auditor']);
    expect(areasFor(user('X', ['audit.view', 'report.view']))).toEqual(['admin']);
  });
});

describe('canOpenArea', () => {
  it('does not open the host screens for an admin who does not receive visitors', () => {
    expect(canOpenArea(user('ADMIN', ADMIN_PERMS), 'host')).toBe(false);
    expect(
      canOpenArea(user('ADMIN', ADMIN_PERMS, '00000000-0000-4000-8000-0000000000e1'), 'host'),
    ).toBe(true);
  });

  it('keeps a HOST-role login in the host area even with extra permissions', () => {
    const host = user('HOST', ['approval.decide', 'visit.view', 'report.view']);
    expect(canOpenArea(host, 'host')).toBe(true);
    expect(canOpenArea(host, 'guard')).toBe(false);
    expect(canOpenArea(host, 'admin')).toBe(false);
  });

  it('still opens the auditor screens for an admin and the admin audit pages for an auditor', () => {
    expect(canOpenArea(user('ADMIN', ADMIN_PERMS), 'auditor')).toBe(true);
    expect(canOpenArea(user('AUDITOR', ['audit.view']), 'admin')).toBe(true);
  });

  it('opens the admin area (Invites) for a role that only manages invites', () => {
    const reception = user('RECEPTION', ['invite.manage']);
    expect(canOpenArea(reception, 'admin')).toBe(true);
    expect(areasFor(reception)).toEqual(['admin']);
  });
});

describe('areaFor', () => {
  it('lands an admin who also receives visitors on host', () => {
    const emp = '00000000-0000-4000-8000-0000000000e1';
    expect(areaFor(user('ADMIN', ADMIN_PERMS, emp))).toBe('host');
  });

  it('lands on admin, else guard, else host, else auditor', () => {
    const emp = '00000000-0000-4000-8000-0000000000e1';
    expect(areaFor(user('ADMIN', ADMIN_PERMS))).toBe('admin');
    expect(areaFor(user('X', ['visit.checkin', 'approval.decide'], emp))).toBe('guard');
    expect(areaFor(user('X', ['approval.decide'], emp))).toBe('host');
    expect(areaFor(user('AUDITOR', ['audit.view']))).toBe('auditor');
    expect(areaFor(user('X', []))).toBeNull();
  });
});

describe('homePathFor', () => {
  const emp = '00000000-0000-4000-8000-0000000000e1';
  beforeEach(() => localStorage.clear());

  it('uses the default area when nothing is remembered', () => {
    expect(homePathFor(user('ADMIN', ADMIN_PERMS, emp))).toBe('/host');
  });

  it('reopens the area the user was last in', () => {
    const director = user('ADMIN', ADMIN_PERMS, emp);
    rememberArea(director.id, 'guard');
    expect(homePathFor(director)).toBe('/guard');
    rememberArea(director.id, 'admin');
    expect(homePathFor(director)).toBe('/admin');
  });

  it('ignores a remembered area the user may no longer open', () => {
    const admin = user('ADMIN', ADMIN_PERMS);
    rememberArea(admin.id, 'host');
    expect(homePathFor(admin)).toBe('/admin');
  });
});
