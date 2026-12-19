/**
 * @file features/admin/roles/roleModel.spec.ts
 * @module web/features/admin/roles
 *
 * Unit tests of the role editor rules: grouping the catalogue, locked roles being read-only,
 * "cannot grant a permission you do not hold", group toggles that skip disabled boxes, the
 * suggested code and validation with the shared schemas.
 */
import { describe, expect, it } from 'vitest';
import { PERMISSIONS, type PermissionInfo, type RoleAdmin } from '@entrygate/shared';
import {
  EMPTY_ROLE_FORM,
  deleteBlockedReason,
  groupPermissions,
  groupState,
  isRoleDirty,
  permissionLock,
  roleToForm,
  setGroup,
  suggestRoleCode,
  togglePermission,
  validateRoleCreate,
  validateRoleUpdate,
} from './roleModel';

const catalogue: PermissionInfo[] = PERMISSIONS.map(({ code, group, label, description }) => ({
  code,
  group,
  label,
  description,
}));

const role = (over: Partial<RoleAdmin> = {}): RoleAdmin => ({
  id: '00000000-0000-4000-8000-000000000001',
  code: 'RECEPTION',
  name: 'Reception',
  description: null,
  isSystem: false,
  isLocked: false,
  permissions: ['visit.checkin'],
  userCount: 0,
  ...over,
});

describe('groupPermissions', () => {
  it('keeps the catalogue order of groups and items', () => {
    const groups = groupPermissions(catalogue);
    expect(groups.map((g) => g.group)).toEqual([
      'Visits',
      'Approvals',
      'Reports',
      'Security',
      'Administration',
      'Audit',
    ]);
    expect(groups[0]?.items.map((i) => i.code)).toEqual([
      'visit.checkin',
      'visit.checkout',
      'visit.override',
      'visit.edit',
      'visit.view',
      'visit.view_all_sites',
      'visitor.mobile_view',
      'invite.create',
      'invite.manage',
    ]);
    expect(groups.flatMap((g) => g.items)).toHaveLength(catalogue.length);
  });
});

describe('permissionLock', () => {
  const all = new Set(catalogue.map((p) => p.code));
  it('locks every box of a locked role, even for someone who holds everything', () => {
    expect(permissionLock({ isLocked: true }, 'visit.view', all)).toBe('locked');
  });
  it('disables a permission the admin does not hold', () => {
    expect(permissionLock({ isLocked: false }, 'user.manage', new Set(['visit.view']))).toBe(
      'cannotGrant',
    );
  });
  it('allows a held permission, and every held one when creating', () => {
    expect(permissionLock({ isLocked: false }, 'visit.view', new Set(['visit.view']))).toBeNull();
    expect(permissionLock(undefined, 'visit.view', new Set(['visit.view']))).toBeNull();
  });
});

describe('toggling', () => {
  it('adds and removes a code', () => {
    expect(togglePermission(['a'], 'b')).toEqual(['a', 'b']);
    expect(togglePermission(['a', 'b'], 'a')).toEqual(['b']);
  });

  const visits = groupPermissions(catalogue)[0]?.items ?? [];
  const held = new Set(['visit.checkin', 'visit.view']);
  const lockOf = (code: string) => permissionLock(undefined, code, held);

  it('group state looks only at editable boxes', () => {
    expect(groupState(visits, [], lockOf)).toBe('none');
    expect(groupState(visits, ['visit.checkin'], lockOf)).toBe('some');
    expect(groupState(visits, ['visit.checkin', 'visit.view'], lockOf)).toBe('all');
    expect(groupState(visits, [], () => 'locked')).toBe('disabled');
  });

  it('select-all ticks only what the admin may grant and keeps the rest', () => {
    // visit.edit is already on the role but not held: it must stay as it is.
    const next = setGroup(['visit.edit'], visits, lockOf, true);
    expect(new Set(next)).toEqual(new Set(['visit.edit', 'visit.checkin', 'visit.view']));
    expect(setGroup(next, visits, lockOf, false)).toEqual(['visit.edit']);
  });
});

describe('suggestRoleCode', () => {
  it('turns a name into an upper snake case code', () => {
    expect(suggestRoleCode('Front desk')).toBe('FRONT_DESK');
    expect(suggestRoleCode('  Reception (night) ')).toBe('RECEPTION_NIGHT');
    expect(suggestRoleCode('1st floor')).toBe('ST_FLOOR');
    expect(suggestRoleCode('')).toBe('');
    expect(suggestRoleCode('x'.repeat(50))).toHaveLength(30);
  });
});

describe('validation', () => {
  it('builds the create body with the code normalised and permissions in catalogue order', () => {
    const r = validateRoleCreate(
      {
        code: 'front desk',
        name: 'Front desk',
        description: ' ',
        permissions: ['visit.view', 'visit.checkin'],
      },
      catalogue,
    );
    expect(r).toEqual({
      ok: true,
      data: {
        code: 'FRONT_DESK',
        name: 'Front desk',
        permissions: ['visit.checkin', 'visit.view'],
      },
    });
  });

  it('refuses a reserved system code before calling the server', () => {
    const r = validateRoleCreate({ ...EMPTY_ROLE_FORM, code: 'admin', name: 'Admin 2' }, catalogue);
    expect(r.ok || r.errors.code).toBe('error.ROLE_CODE_TAKEN');
  });

  it('reports a missing name and a bad code in plain language', () => {
    const r = validateRoleCreate({ ...EMPTY_ROLE_FORM, code: '9x' }, catalogue);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.name).toBe('org.err.name');
      expect(r.errors.code).toBe('org.err.roleCodeChars');
    }
  });

  it('keeps an unknown code so the server can answer UNKNOWN_PERMISSION', () => {
    const r = validateRoleUpdate(
      { code: 'X', name: 'Reception', description: '', permissions: ['bogus.perm'] },
      catalogue,
    );
    expect(r).toEqual({
      ok: true,
      data: { name: 'Reception', permissions: ['bogus.perm'] },
    });
  });

  it('detects unsaved changes', () => {
    const r = role({ description: 'Front desk' });
    expect(isRoleDirty(r, roleToForm(r))).toBe(false);
    expect(isRoleDirty(r, { ...roleToForm(r), permissions: ['visit.checkin', 'visit.view'] })).toBe(
      true,
    );
    expect(isRoleDirty(r, { ...roleToForm(r), name: 'Reception desk' })).toBe(true);
  });
});

describe('deleteBlockedReason', () => {
  it('allows only custom roles with no people', () => {
    expect(deleteBlockedReason(role())).toBeNull();
    expect(deleteBlockedReason(role({ userCount: 2 }))).toBe('inUse');
    expect(deleteBlockedReason(role({ isSystem: true }))).toBe('system');
  });
});
