/**
 * @file api/mock/mockAdminUsers.ts
 * @module web/api/mock
 *
 * DEV ONLY. A mock of the people-admin API (packages/shared/src/contracts/admin-users.ts):
 * staff users, roles, sites and employees, with the contract's validation (the SAME shared Zod
 * schemas the real API uses) and business errors (EMAIL_TAKEN, EMPLOYEE_CODE_TAKEN,
 * CANNOT_MODIFY_SELF, PIN_NEEDS_EMPLOYEE_CODE, ...). Seeded like `npm run db:seed`: the four
 * demo staff logins (the guard also has employee code G001 + PIN) and hosts E001 to E005.
 *
 * It also answers the guard's host picker (`GET /employees`) from the same state, so an employee
 * added or deactivated here shows up (or disappears) at the gate in mock mode.
 *
 * Passwords and PINs are accepted and validated but never stored or echoed: only the "has a
 * password / PIN" flags change. They do not change what the mock LOGIN accepts (that is
 * `mockData.ts`). State lives in localStorage (`eg.mock.adminUsers`, demo data only).
 * Reached only through `mockServer.ts` (DEV).
 */
import {
  CreateEmployeeSchema,
  CreateStaffUserSchema,
  DEFAULT_ROLE_PERMISSIONS,
  ResetPasswordSchema,
  ResetPinSchema,
  SetActiveSchema,
  UpdateEmployeeSchema,
  UpdateStaffUserSchema,
  type EmployeeAdmin,
  type Permission,
  type RoleCode,
  type SiteOption,
  type StaffUser,
} from '@entrygate/shared';
import { MOCK_ACCOUNTS } from './mockData';
import { activeSiteOptions, allRoles, allSiteOptions, assignableRoles } from './mockOrgStore';
import { addAudit, load as loadVisits, save as saveVisits, type MockRequest } from './mockVisits';

const KEY = 'eg.mock.adminUsers';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const err = (status: number, code: string, message: string) => json(status, { code, message });

/**
 * Writes one audit record for a staff user or employee change into the visits mock's audit log, so
 * the "History" tab of the drawers has something to show. Like the real API the record carries
 * field NAMES, never values (CLAUDE.md rule 5).
 */
function audit(
  req: MockRequest,
  action: string,
  entity: 'User' | 'Employee',
  id: string,
  label: string,
  changes: Record<string, unknown>,
): void {
  const visits = loadVisits();
  addAudit(visits, { action, entity, entityId: id, entityLabel: label, changes }, req);
  saveVisits(visits);
}

/** An employee of the mock (exported for the import mock). */
export interface MockEmployee {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  email: string | null;
  department: string | null;
  siteId: string;
  managerId: string | null;
  isActive: boolean;
  canLogin: boolean;
  createdAt: string;
}

/** A staff login of the mock. */
export interface MockStaff {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  employeeCode: string | null;
  roleId: string;
  siteIds: string[];
  /** Linked employee ("Also a host"); undefined in older saved state = matched by employee code. */
  employeeId?: string | null;
  isActive: boolean;
  hasPassword: boolean;
  hasPin: boolean;
  isLocked: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

/** The people-admin mock state. */
export interface State {
  staff: MockStaff[];
  employees: MockEmployee[];
}

function seed(): State {
  const site = allSiteOptions()[0]?.id as string;
  const roleOf = (code: string) => (allRoles().find((r) => r.code === code) as { id: string }).id;
  const account = (email: string) => MOCK_ACCOUNTS.find((a) => a.email === email);
  const staff = (
    email: string,
    roleCode: string,
    phone: string,
    lastLogin: number | null,
    code: string | null = null,
  ): MockStaff => {
    const a = account(email);
    return {
      id: a?.id ?? uuid(0),
      name: a?.name ?? email,
      email,
      phone,
      employeeCode: code,
      roleId: roleOf(roleCode),
      siteIds: [site],
      isActive: true,
      hasPassword: true,
      hasPin: code !== null,
      isLocked: false,
      lastLoginAt: lastLogin === null ? null : minutesAgo(lastLogin),
      createdAt: minutesAgo(60 * 24 * 30),
    };
  };
  const hosts: [string, string, string, string | null][] = [
    ['E001', 'Asha Rao', 'Management', null],
    ['E002', 'Vikram Singh', 'Engineering', 'E001'],
    ['E003', 'Priya Nair', 'Finance', 'E001'],
    ['E004', 'Rahul Mehta', 'HR', 'E001'],
    ['E005', 'Neha Kapoor', 'Sales', 'E002'],
  ];
  const employees = hosts.map<MockEmployee>(([code, name, department, manager], i) => ({
    id: uuid(301 + i),
    code,
    name,
    phone: `981100000${i + 1}`,
    email: `${name.split(' ')[0]?.toLowerCase()}@demo.local`,
    department,
    siteId: site,
    managerId: manager ? uuid(301 + hosts.findIndex((h) => h[0] === manager)) : null,
    isActive: true,
    canLogin: true,
    createdAt: minutesAgo(60 * 24 * 30),
  }));
  return {
    staff: [
      staff('admin@demo.local', 'ADMIN', '9822000001', 5),
      staff('security@demo.local', 'SECURITY_ADMIN', '9822000002', 240),
      staff('guard@demo.local', 'GUARD', '9822000003', 35, 'G001'),
      staff('auditor@demo.local', 'AUDITOR', '9822000004', 60 * 26),
    ],
    employees,
  };
}

/** Loads the people-admin state (seeded on first use). */
export function load(): State {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as State;
  } catch {
    // Corrupt or unavailable storage: start from the seed.
  }
  return seed();
}

/** Saves the people-admin state. */
export function save(state: State): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Storage full or blocked: the changes last for this page load only.
  }
}

const roleById = (id: string) => allRoles().find((r) => r.id === id);

/**
 * "Also a host" link checks (contract: 404 EMPLOYEE_NOT_FOUND, 409 EMPLOYEE_INACTIVE, 409
 * EMPLOYEE_ALREADY_LINKED). The mock only counts other staff users as links: the seeded hosts'
 * own PIN logins are not, so the demo has employees to link.
 *
 * @param state - People-admin state.
 * @param employeeId - Requested employee, or null / undefined for none.
 * @param selfId - The staff user being updated (its own link is not a conflict).
 * @returns An error Response, or null when the link is allowed.
 */
function checkLink(state: State, employeeId: string | null | undefined, selfId?: string) {
  if (!employeeId) return null;
  const employee = state.employees.find((e) => e.id === employeeId);
  if (!employee) return err(404, 'EMPLOYEE_NOT_FOUND', 'Employee not found');
  if (!employee.isActive) return err(409, 'EMPLOYEE_INACTIVE', 'The employee is inactive');
  if (state.staff.some((s) => s.id !== selfId && s.employeeId === employeeId))
    return err(409, 'EMPLOYEE_ALREADY_LINKED', 'Another login is linked to this employee');
  return null;
}

function toStaff(s: MockStaff, state: State): StaffUser {
  const role = roleById(s.roleId) as { id: string; code: string; name: string };
  // An explicit link (or explicit null) wins; older saved state falls back to the employee code.
  const employee =
    s.employeeId !== undefined
      ? state.employees.find((e) => e.id === s.employeeId)
      : s.employeeCode
        ? state.employees.find((e) => e.code === s.employeeCode)
        : undefined;
  const perms = DEFAULT_ROLE_PERMISSIONS[role.code as RoleCode];
  return {
    id: s.id,
    name: s.name,
    email: s.email,
    phone: s.phone,
    employeeCode: s.employeeCode,
    role: { id: role.id, code: role.code, name: role.name },
    sites: allSiteOptions().filter((x) => s.siteIds.includes(x.id)),
    isActive: s.isActive,
    hasPassword: s.hasPassword,
    hasPin: s.hasPin,
    isLocked: s.isLocked,
    lastLoginAt: s.lastLoginAt,
    employee: employee ? { id: employee.id, code: employee.code, name: employee.name } : null,
    // Custom roles are not modelled in the mock: assume they can approve.
    canApprove: perms ? perms.includes('approval.decide') : true,
    createdAt: s.createdAt,
  };
}

function toEmployee(e: MockEmployee, state: State): EmployeeAdmin {
  const manager = e.managerId ? state.employees.find((m) => m.id === e.managerId) : undefined;
  return {
    id: e.id,
    code: e.code,
    name: e.name,
    phone: e.phone,
    email: e.email,
    department: e.department,
    site: allSiteOptions().find((s) => s.id === e.siteId) ?? (allSiteOptions()[0] as SiteOption),
    manager: manager ? { id: manager.id, code: manager.code, name: manager.name } : null,
    isActive: e.isActive,
    canLogin: e.canLogin && e.isActive,
    createdAt: e.createdAt,
  };
}

function validationError(issues: readonly { path: readonly PropertyKey[]; message: string }[]) {
  return json(400, {
    code: 'VALIDATION_FAILED',
    message: 'Validation failed',
    details: issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })),
  });
}

const has = (req: MockRequest, permission: Permission): boolean =>
  (DEFAULT_ROLE_PERMISSIONS[req.account.roleCode as RoleCode] ?? []).includes(permission);

/**
 * Handles one people-admin request.
 *
 * @returns A Response, or `null` when the path is not part of this mock.
 */
export function handleAdminUsersApi(req: MockRequest): Response | null {
  const { method, path, query, body, account } = req;
  const m = (re: RegExp) => re.exec(path);

  // The guard's host picker reads the same employees (active ones only).
  if (method === 'GET' && path === '/employees') {
    const q = (query.get('search') ?? '').toLowerCase();
    const state = load();
    const items = state.employees
      .filter((e) => e.isActive)
      .filter((e) => !q || `${e.name} ${e.code} ${e.department ?? ''}`.toLowerCase().includes(q))
      .map((e) => ({
        id: e.id,
        code: e.code,
        name: e.name,
        department: e.department,
        phone: e.phone,
      }));
    return json(200, { items });
  }

  if (!path.startsWith('/admin/')) return null;

  // ---- pickers -------------------------------------------------------------------------
  if (method === 'GET' && path === '/admin/roles') {
    return has(req, 'user.manage')
      ? json(200, assignableRoles())
      : err(403, 'FORBIDDEN', 'Forbidden');
  }
  if (method === 'GET' && path === '/admin/sites') {
    return has(req, 'user.manage') || has(req, 'org.manage')
      ? json(200, activeSiteOptions())
      : err(403, 'FORBIDDEN', 'Forbidden');
  }

  // ---- staff users ---------------------------------------------------------------------
  if (path === '/admin/users' || path.startsWith('/admin/users/')) {
    if (!has(req, 'user.manage')) return err(403, 'FORBIDDEN', 'Forbidden');
    const state = load();

    if (method === 'GET' && path === '/admin/users') {
      const q = (query.get('search') ?? '').toLowerCase();
      const roleId = query.get('roleId');
      const active = query.get('active');
      const items = state.staff
        .filter(
          (s) =>
            !q || `${s.name} ${s.email ?? ''} ${s.employeeCode ?? ''}`.toLowerCase().includes(q),
        )
        .filter((s) => !roleId || s.roleId === roleId)
        .filter((s) => !active || String(s.isActive) === active)
        .map((s) => toStaff(s, state));
      return json(200, { items });
    }

    if (method === 'POST' && path === '/admin/users') {
      const parsed = CreateStaffUserSchema.safeParse(body);
      if (!parsed.success) return validationError(parsed.error.issues);
      const v = parsed.data;
      if (!roleById(v.roleId)) return err(400, 'ROLE_NOT_ASSIGNABLE', 'Role not assignable');
      if (v.siteIds.some((id) => !activeSiteOptions().some((s) => s.id === id)))
        return err(400, 'SITE_NOT_FOUND', 'Site not found');
      if (v.email && state.staff.some((s) => s.email === v.email))
        return err(409, 'EMAIL_TAKEN', 'Email already used');
      if (v.employeeCode && state.staff.some((s) => s.employeeCode === v.employeeCode))
        return err(409, 'EMPLOYEE_CODE_TAKEN', 'Employee code already used');
      const link = checkLink(state, v.employeeId, undefined);
      if (link) return link;
      const created: MockStaff = {
        id: uuid(800 + state.staff.length + Math.floor(Math.random() * 100000)),
        name: v.name,
        email: v.email ?? null,
        phone: v.phone ?? null,
        employeeCode: v.employeeCode ?? null,
        roleId: v.roleId,
        siteIds: v.siteIds,
        employeeId: v.employeeId ?? null,
        isActive: true,
        hasPassword: v.password !== undefined,
        hasPin: v.pin !== undefined,
        isLocked: false,
        lastLoginAt: null,
        createdAt: new Date().toISOString(),
      };
      state.staff.push(created);
      save(state);
      audit(req, 'ADMIN.USER_CREATED', 'User', created.id, 'Staff user', {
        role: { from: null, to: v.roleId },
      });
      return json(201, toStaff(created, state));
    }

    const idMatch = m(/^\/admin\/users\/([\w-]+)(?:\/(password|pin|status|unlock))?$/);
    if (!idMatch) return null;
    const target = state.staff.find((s) => s.id === idMatch[1]);
    if (!target) return err(404, 'NOT_FOUND', 'User not found');
    const action = idMatch[2];
    const isSelf = target.id === account.id;

    if (method === 'PUT' && !action) {
      const parsed = UpdateStaffUserSchema.safeParse(body);
      if (!parsed.success) return validationError(parsed.error.issues);
      const v = parsed.data;
      if (isSelf && v.roleId !== target.roleId)
        return err(409, 'CANNOT_MODIFY_SELF', 'You cannot change your own role');
      if (!roleById(v.roleId)) return err(400, 'ROLE_NOT_ASSIGNABLE', 'Role not assignable');
      if (v.siteIds.some((id) => !activeSiteOptions().some((s) => s.id === id)))
        return err(400, 'SITE_NOT_FOUND', 'Site not found');
      if (v.email && state.staff.some((s) => s.id !== target.id && s.email === v.email))
        return err(409, 'EMAIL_TAKEN', 'Email already used');
      if (
        v.employeeCode &&
        state.staff.some((s) => s.id !== target.id && s.employeeCode === v.employeeCode)
      )
        return err(409, 'EMPLOYEE_CODE_TAKEN', 'Employee code already used');
      const link = checkLink(state, v.employeeId, target.id);
      if (link) return link;
      // PUT replaces the whole user: clearing the email drops the password login, clearing the
      // code drops the PIN login; with no login method left the API refuses (LOGIN_METHOD_REQUIRED).
      const hasPassword = target.hasPassword && v.email !== undefined;
      const hasPin = target.hasPin && v.employeeCode !== undefined;
      if (!hasPassword && !hasPin)
        return err(400, 'LOGIN_METHOD_REQUIRED', 'The user would have no way to log in');
      target.hasPassword = hasPassword;
      target.hasPin = hasPin;
      Object.assign(target, {
        name: v.name,
        email: v.email ?? null,
        phone: v.phone ?? null,
        employeeCode: v.employeeCode ?? null,
        roleId: v.roleId,
        siteIds: v.siteIds,
        // Omitted keeps the link; null unlinks.
        ...(v.employeeId !== undefined ? { employeeId: v.employeeId } : {}),
      });
      save(state);
      audit(req, 'ADMIN.USER_UPDATED', 'User', target.id, 'Staff user', {
        fields: ['name', 'email', 'phone', 'role', 'sites'],
      });
      return json(200, toStaff(target, state));
    }

    if (method === 'POST' && action === 'password') {
      const parsed = ResetPasswordSchema.safeParse(body);
      if (!parsed.success) return validationError(parsed.error.issues);
      target.hasPassword = true;
      save(state);
      return new Response(null, { status: 204 });
    }

    if (method === 'POST' && action === 'pin') {
      const parsed = ResetPinSchema.safeParse(body);
      if (!parsed.success) return validationError(parsed.error.issues);
      if (!target.employeeCode)
        return err(400, 'PIN_NEEDS_EMPLOYEE_CODE', 'A PIN login needs an employee code');
      target.hasPin = true;
      save(state);
      return new Response(null, { status: 204 });
    }

    if (method === 'POST' && action === 'status') {
      const parsed = SetActiveSchema.safeParse(body);
      if (!parsed.success) return validationError(parsed.error.issues);
      if (isSelf && !parsed.data.isActive)
        return err(409, 'CANNOT_MODIFY_SELF', 'You cannot deactivate your own account');
      target.isActive = parsed.data.isActive;
      save(state);
      audit(req, 'ADMIN.USER_STATUS_CHANGED', 'User', target.id, 'Staff user', {
        isActive: { from: !parsed.data.isActive, to: parsed.data.isActive },
      });
      return json(200, toStaff(target, state));
    }

    if (method === 'POST' && action === 'unlock') {
      target.isLocked = false;
      save(state);
      return new Response(null, { status: 204 });
    }
    return null;
  }

  // ---- employees -----------------------------------------------------------------------
  if (path === '/admin/employees' || path.startsWith('/admin/employees/')) {
    if (!has(req, 'org.manage')) return err(403, 'FORBIDDEN', 'Forbidden');
    const state = load();

    if (method === 'GET' && path === '/admin/employees') {
      const q = (query.get('search') ?? '').toLowerCase();
      const siteId = query.get('siteId');
      const active = query.get('active');
      const items = state.employees
        .filter((e) => !q || `${e.name} ${e.code} ${e.department ?? ''}`.toLowerCase().includes(q))
        .filter((e) => !siteId || e.siteId === siteId)
        .filter((e) => !active || String(e.isActive) === active)
        .map((e) => toEmployee(e, state));
      return json(200, { items });
    }

    if (method === 'POST' && path === '/admin/employees') {
      const parsed = CreateEmployeeSchema.safeParse(body);
      if (!parsed.success) return validationError(parsed.error.issues);
      const v = parsed.data;
      if (!activeSiteOptions().some((s) => s.id === v.siteId))
        return err(400, 'SITE_NOT_FOUND', 'Site not found');
      if (v.managerId && !state.employees.some((e) => e.id === v.managerId))
        return err(400, 'MANAGER_NOT_FOUND', 'Manager not found');
      if (state.employees.some((e) => e.code === v.code))
        return err(409, 'EMPLOYEE_CODE_TAKEN', 'Employee code already used');
      const created: MockEmployee = {
        id: uuid(900 + state.employees.length + Math.floor(Math.random() * 100000)),
        code: v.code,
        name: v.name,
        phone: v.phone ?? null,
        email: v.email ?? null,
        department: v.department ?? null,
        siteId: v.siteId,
        managerId: v.managerId ?? null,
        isActive: true,
        canLogin: v.pin !== undefined,
        createdAt: new Date().toISOString(),
      };
      state.employees.push(created);
      save(state);
      audit(req, 'ADMIN.EMPLOYEE_CREATED', 'Employee', created.id, 'Employee', {
        site: { from: null, to: v.siteId },
      });
      return json(201, toEmployee(created, state));
    }

    const idMatch = m(/^\/admin\/employees\/([\w-]+)(?:\/(pin|status))?$/);
    if (!idMatch) return null;
    const target = state.employees.find((e) => e.id === idMatch[1]);
    if (!target) return err(404, 'NOT_FOUND', 'Employee not found');
    const action = idMatch[2];

    if (method === 'PUT' && !action) {
      const parsed = UpdateEmployeeSchema.safeParse(body);
      if (!parsed.success) return validationError(parsed.error.issues);
      const v = parsed.data;
      if (!activeSiteOptions().some((s) => s.id === v.siteId))
        return err(400, 'SITE_NOT_FOUND', 'Site not found');
      if (v.managerId && !state.employees.some((e) => e.id === v.managerId && e.id !== target.id))
        return err(400, 'MANAGER_NOT_FOUND', 'Manager not found');
      Object.assign(target, {
        name: v.name,
        phone: v.phone ?? null,
        email: v.email ?? null,
        department: v.department ?? null,
        siteId: v.siteId,
        managerId: v.managerId ?? null,
      });
      save(state);
      audit(req, 'ADMIN.EMPLOYEE_UPDATED', 'Employee', target.id, 'Employee', {
        fields: ['name', 'phone', 'email', 'department', 'site', 'manager'],
      });
      return json(200, toEmployee(target, state));
    }

    if (method === 'POST' && action === 'pin') {
      const parsed = ResetPinSchema.safeParse(body);
      if (!parsed.success) return validationError(parsed.error.issues);
      target.canLogin = true;
      save(state);
      return new Response(null, { status: 204 });
    }

    if (method === 'POST' && action === 'status') {
      const parsed = SetActiveSchema.safeParse(body);
      if (!parsed.success) return validationError(parsed.error.issues);
      target.isActive = parsed.data.isActive;
      save(state);
      audit(req, 'ADMIN.EMPLOYEE_STATUS_CHANGED', 'Employee', target.id, 'Employee', {
        isActive: { from: !parsed.data.isActive, to: parsed.data.isActive },
      });
      return json(200, toEmployee(target, state));
    }
    return null;
  }

  return null;
}
