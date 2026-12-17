/**
 * @file features/admin/roles/roleModel.ts
 * @module web/features/admin/roles
 *
 * Pure logic behind Roles & permissions (ADR-027), unit tested without a DOM:
 *   - grouping the permission catalogue by its `group` heading (display order kept);
 *   - the editing rules of one permission checkbox: a LOCKED role (ADMIN, SUPER_ADMIN) is
 *     read-only, and a permission the logged-in admin does not hold cannot be granted or
 *     removed (the API refuses with 403 CANNOT_GRANT_PERMISSION; the UI disables it first);
 *   - toggling one permission or a whole group while skipping the disabled ones;
 *   - the role form state, a suggested role code from the name, and validation with the SHARED
 *     Zod schemas.
 */
import {
  CreateRoleSchema,
  LOCKED_ROLE_CODES,
  UpdateRoleSchema,
  type CreateRole,
  type PermissionInfo,
  type RoleAdmin,
  type UpdateRole,
} from '@entrygate/shared';
import { collectIssues, optionalText, type OrgValidated } from '../org/orgForm';

/** Text state of the role form. */
export interface RoleFormValues {
  code: string;
  name: string;
  description: string;
  /** Permission codes currently ticked. */
  permissions: string[];
}

/** Empty role form (a new custom role). */
export const EMPTY_ROLE_FORM: RoleFormValues = {
  code: '',
  name: '',
  description: '',
  permissions: [],
};

/** The form values of an existing role. */
export function roleToForm(role: RoleAdmin): RoleFormValues {
  return {
    code: role.code,
    name: role.name,
    description: role.description ?? '',
    permissions: [...role.permissions],
  };
}

/** One heading of the checklist with its permissions. */
export interface PermissionGroup {
  group: string;
  items: PermissionInfo[];
}

/** Groups the catalogue by `group`, keeping the catalogue's own order for groups and items. */
export function groupPermissions(catalogue: readonly PermissionInfo[]): PermissionGroup[] {
  const groups: PermissionGroup[] = [];
  for (const info of catalogue) {
    const existing = groups.find((g) => g.group === info.group);
    if (existing) existing.items.push(info);
    else groups.push({ group: info.group, items: [info] });
  }
  return groups;
}

/** Why a permission checkbox cannot be changed, or null when it can. */
export type PermissionLock = 'locked' | 'cannotGrant' | null;

/**
 * Whether one permission checkbox is editable.
 *
 * @param role - The role being edited; `undefined` (or an unlocked role) for a new role.
 * @param code - The permission code.
 * @param held - Permission codes the logged-in admin holds.
 * @returns `'locked'` for a locked role, `'cannotGrant'` when the admin lacks the permission,
 *   else null.
 */
export function permissionLock(
  role: Pick<RoleAdmin, 'isLocked'> | undefined,
  code: string,
  held: ReadonlySet<string>,
): PermissionLock {
  if (role?.isLocked) return 'locked';
  return held.has(code) ? null : 'cannotGrant';
}

/** Adds or removes one code, keeping the order stable (catalogue order is applied on save). */
export function togglePermission(selected: readonly string[], code: string): string[] {
  return selected.includes(code) ? selected.filter((c) => c !== code) : [...selected, code];
}

/** State of a group's "select all" checkbox over its editable permissions. */
export type GroupState = 'all' | 'some' | 'none' | 'disabled';

/**
 * State of the group checkbox, looking only at permissions the admin may change.
 *
 * @param items - The group's permissions.
 * @param selected - Codes currently ticked.
 * @param lockOf - Lock state of a code (see {@link permissionLock}).
 */
export function groupState(
  items: readonly PermissionInfo[],
  selected: readonly string[],
  lockOf: (code: string) => PermissionLock,
): GroupState {
  const editable = items.filter((i) => lockOf(i.code) === null);
  if (editable.length === 0) return 'disabled';
  const ticked = editable.filter((i) => selected.includes(i.code)).length;
  if (ticked === 0) return 'none';
  return ticked === editable.length ? 'all' : 'some';
}

/**
 * Ticks (or clears) every editable permission of a group. Disabled ones keep their value.
 *
 * @param on - True to tick them all, false to clear them.
 */
export function setGroup(
  selected: readonly string[],
  items: readonly PermissionInfo[],
  lockOf: (code: string) => PermissionLock,
  on: boolean,
): string[] {
  const editable = new Set(items.filter((i) => lockOf(i.code) === null).map((i) => i.code));
  const kept = selected.filter((c) => !editable.has(c));
  return on ? [...kept, ...editable] : kept;
}

/**
 * Suggests a role code from a name: "Front desk" becomes `FRONT_DESK`. Used until the admin
 * types a code of their own.
 */
export function suggestRoleCode(name: string): string {
  return name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^[^A-Z]+/, '')
    .replace(/_+$/, '')
    .slice(0, 30);
}

/** Orders `selected` like the catalogue and drops anything that is not in it. */
function inCatalogueOrder(
  selected: readonly string[],
  catalogue: readonly PermissionInfo[],
): string[] {
  const set = new Set(selected);
  const known = catalogue.filter((p) => set.has(p.code)).map((p) => p.code);
  // Codes the catalogue does not list are sent as they are, so the server reports UNKNOWN_PERMISSION.
  return [...known, ...selected.filter((c) => !catalogue.some((p) => p.code === c))];
}

/** Builds and validates the "create role" body. */
export function validateRoleCreate(
  v: RoleFormValues,
  catalogue: readonly PermissionInfo[],
): OrgValidated<CreateRole> {
  const parsed = CreateRoleSchema.safeParse({
    code: v.code,
    name: v.name,
    description: optionalText(v.description),
    permissions: inCatalogueOrder(v.permissions, catalogue),
  });
  if (!parsed.success) return { ok: false, errors: collectIssues(parsed.error.issues) };
  // ADMIN and SUPER_ADMIN are reserved system codes (the server answers ROLE_CODE_TAKEN as well).
  if (LOCKED_ROLE_CODES.includes(parsed.data.code)) {
    return { ok: false, errors: { code: 'error.ROLE_CODE_TAKEN' } };
  }
  return { ok: true, data: parsed.data };
}

/** Builds and validates the "update role" body (the code is fixed). */
export function validateRoleUpdate(
  v: RoleFormValues,
  catalogue: readonly PermissionInfo[],
): OrgValidated<UpdateRole> {
  const parsed = UpdateRoleSchema.safeParse({
    name: v.name,
    description: optionalText(v.description),
    permissions: inCatalogueOrder(v.permissions, catalogue),
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, errors: collectIssues(parsed.error.issues) };
}

/** True when the form differs from the saved role (enables Save). */
export function isRoleDirty(role: RoleAdmin, v: RoleFormValues): boolean {
  const same = [...role.permissions].sort().join('|') === [...v.permissions].sort().join('|');
  return !(
    same &&
    role.name === v.name.trim() &&
    (role.description ?? '') === v.description.trim()
  );
}

/** Can this role be deleted from the list? Only custom roles that nobody has. */
export function deleteBlockedReason(role: RoleAdmin): 'system' | 'inUse' | null {
  if (role.isSystem) return 'system';
  return role.userCount > 0 ? 'inUse' : null;
}
