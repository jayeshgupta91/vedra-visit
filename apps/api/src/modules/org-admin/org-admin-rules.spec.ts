/**
 * @file org-admin-rules.spec.ts
 * @module org-admin
 *
 * Unit tests of the pure organisation set-up rules (ADR-027): time-zone validation, locked and
 * reserved role codes, the permission catalogue, and the role permission diff with the
 * no-escalation rule.
 */
import { PERMISSION_CODES } from '@entrygate/shared';
import { describe, expect, it } from 'vitest';
import {
  isLockedRoleCode,
  isReservedRoleCode,
  isValidTimeZone,
  permissionCatalogue,
  planRolePermissions,
} from './org-admin-rules.js';

describe('isValidTimeZone', () => {
  it('accepts IANA zones, aliases and UTC', () => {
    expect(isValidTimeZone('Asia/Kolkata')).toBe(true);
    expect(isValidTimeZone('Asia/Calcutta')).toBe(true);
    expect(isValidTimeZone('America/Argentina/Buenos_Aires')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
  });

  it('refuses unknown names, offsets and junk', () => {
    expect(isValidTimeZone('Asia/Atlantis')).toBe(false);
    expect(isValidTimeZone('+05:30')).toBe(false);
    expect(isValidTimeZone('IST')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone('Asia/Kolkata; DROP')).toBe(false);
  });
});

describe('role codes', () => {
  it('locks ADMIN and SUPER_ADMIN only', () => {
    expect(isLockedRoleCode('ADMIN')).toBe(true);
    expect(isLockedRoleCode('SUPER_ADMIN')).toBe(true);
    expect(isLockedRoleCode('SECURITY_ADMIN')).toBe(false);
    expect(isLockedRoleCode('RECEPTION')).toBe(false);
  });

  it('reserves every system role code for custom roles', () => {
    for (const code of ['SUPER_ADMIN', 'ADMIN', 'SECURITY_ADMIN', 'GUARD', 'HOST', 'AUDITOR']) {
      expect(isReservedRoleCode(code), code).toBe(true);
    }
    expect(isReservedRoleCode('RECEPTION')).toBe(false);
  });
});

describe('permissionCatalogue', () => {
  it('lists every catalogue permission once, with group, label and description', () => {
    const list = permissionCatalogue();
    expect(list.map((p) => p.code)).toEqual(PERMISSION_CODES);
    for (const p of list) {
      expect(p.group.length).toBeGreaterThan(0);
      expect(p.label.length).toBeGreaterThan(0);
      expect(p.description.length).toBeGreaterThan(0);
    }
  });
});

describe('planRolePermissions', () => {
  const admin = new Set<string>(PERMISSION_CODES);
  const userManager = new Set(['user.manage', 'visit.checkin', 'visit.view']);

  it('computes added and removed codes, de-duplicated and sorted', () => {
    const plan = planRolePermissions(
      ['visit.view', 'visit.checkin'],
      ['visit.checkout', 'visit.view', 'visit.checkout'],
      admin,
    );
    expect(plan.next).toEqual(['visit.checkout', 'visit.view']);
    expect(plan.added).toEqual(['visit.checkout']);
    expect(plan.removed).toEqual(['visit.checkin']);
    expect(plan.unknown).toEqual([]);
    expect(plan.notHeld).toEqual([]);
  });

  it('reports unknown codes', () => {
    const plan = planRolePermissions([], ['visit.view', 'tenant.destroy'], admin);
    expect(plan.unknown).toEqual(['tenant.destroy']);
    expect(plan.next).toEqual(['visit.view']);
  });

  it('refuses to add a permission the actor does not hold (no escalation)', () => {
    const plan = planRolePermissions([], ['visit.checkin', 'config.manage'], userManager);
    expect(plan.notHeld).toEqual(['config.manage']);
  });

  it('lets the actor keep a permission they do not hold that the role already has', () => {
    const plan = planRolePermissions(
      ['config.manage', 'visit.view'],
      ['config.manage', 'visit.view', 'visit.checkin'],
      userManager,
    );
    expect(plan.added).toEqual(['visit.checkin']);
    expect(plan.notHeld).toEqual([]);
  });

  it('always allows removing permissions, even ones the actor lacks', () => {
    const plan = planRolePermissions(['config.manage', 'audit.export'], [], userManager);
    expect(plan.removed).toEqual(['audit.export', 'config.manage']);
    expect(plan.notHeld).toEqual([]);
  });

  it('is a no-op for the same set in another order', () => {
    const plan = planRolePermissions(
      ['visit.view', 'visit.checkin'],
      ['visit.checkin', 'visit.view'],
      new Set(),
    );
    expect(plan.added).toEqual([]);
    expect(plan.removed).toEqual([]);
  });
});
