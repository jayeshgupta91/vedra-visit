/**
 * @file auth/roles.spec.ts
 * @module web/auth
 *
 * Tests for `areasFor`: which screens the "Switch screen" control offers. The case that
 * matters most is a director who is an admin and is also linked to an employee: they get
 * both the admin and host screens from one login.
 */
import { describe, expect, it } from 'vitest';
import type { AuthUser, Permission } from '@entrygate/shared';
import { areasFor } from './roles';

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
  it('gives an admin linked to an employee (a director) admin, host and gate', () => {
    const director = user('ADMIN', ADMIN_PERMS, '00000000-0000-4000-8000-0000000000e1');
    expect(areasFor(director)).toEqual(['admin', 'host', 'guard']);
  });

  it('hides the host screens from an admin who is not linked to an employee', () => {
    expect(areasFor(user('ADMIN', ADMIN_PERMS))).toEqual(['admin', 'guard']);
  });

  it('gives a plain host only the host area (nothing to switch)', () => {
    expect(areasFor(user('HOST', ['approval.decide', 'invite.create']))).toEqual(['host']);
  });

  it('gives a guard only the gate', () => {
    expect(areasFor(user('GUARD', ['visit.checkin', 'visit.checkout', 'visit.view']))).toEqual([
      'guard',
    ]);
  });
});
