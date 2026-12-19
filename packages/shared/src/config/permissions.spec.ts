/**
 * @file config/permissions.spec.ts
 * @module shared/config
 *
 * Guards the permission catalogue: codes are unique, every default role set only uses known
 * codes, and the role defaults match SYSTEM_DESIGN §8 / §11.7.
 */
import { describe, expect, it } from 'vitest';
import { ROLE_CODES, RoleCode } from '../enums.js';
import { DEFAULT_ROLE_PERMISSIONS, PERMISSION_CODES, isPermission } from './permissions.js';

describe('permission catalogue', () => {
  it('has unique codes in the `area.action` format', () => {
    expect(new Set(PERMISSION_CODES).size).toBe(PERMISSION_CODES.length);
    for (const code of PERMISSION_CODES) expect(code).toMatch(/^[a-z]+\.[a-z_]+$/);
  });

  it('contains the 15 MVP permissions, the 2 invite permissions and visitor.mobile_view', () => {
    expect(PERMISSION_CODES).toHaveLength(18);
    expect(PERMISSION_CODES).toEqual(expect.arrayContaining(['invite.create', 'invite.manage']));
  });

  it('recognises catalogue codes and rejects unknown ones', () => {
    expect(isPermission('visit.checkin')).toBe(true);
    expect(isPermission('visit.delete')).toBe(false);
  });

  it('defines defaults for every system role using only catalogue codes', () => {
    for (const role of ROLE_CODES) {
      const perms = DEFAULT_ROLE_PERMISSIONS[role];
      expect(perms.length).toBeGreaterThan(0);
      for (const p of perms) expect(isPermission(p)).toBe(true);
    }
  });

  it('keeps the auditor read-only and the host limited to approvals and own invites', () => {
    expect(DEFAULT_ROLE_PERMISSIONS[RoleCode.AUDITOR]).toEqual([
      'audit.view',
      'audit.export',
      'visitor.mobile_view',
    ]);
    // ADR-038: a host may invite their own visitors but never manage other hosts' invites.
    expect(DEFAULT_ROLE_PERMISSIONS[RoleCode.HOST]).toEqual([
      'approval.decide',
      'invite.create',
      'visitor.mobile_view',
    ]);
    expect(DEFAULT_ROLE_PERMISSIONS[RoleCode.GUARD]).not.toContain('visit.override');
    expect(DEFAULT_ROLE_PERMISSIONS[RoleCode.GUARD]).not.toContain('invite.create');
  });

  it('shows full visitor mobiles to every system role except the guard (ADR-049)', () => {
    for (const role of ROLE_CODES) {
      expect(DEFAULT_ROLE_PERMISSIONS[role].includes('visitor.mobile_view')).toBe(
        role !== RoleCode.GUARD,
      );
    }
  });
});
