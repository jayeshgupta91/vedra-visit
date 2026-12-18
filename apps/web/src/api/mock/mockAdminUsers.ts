/**
 * @file api/mock/mockAdminUsers.ts
 * @module web/api/mock
 *
 * DEV ONLY. A mock of the admin Users API (packages/shared/src/contracts/admin-users.ts,
 * ADR-041): ONE list of people who can sign in, roles, sites, with the contract's validation (the
 * SAME shared Zod schemas the real API uses) and business errors (EMAIL_TAKEN,
 * PHONE_TAKEN, EMPLOYEE_CODE_TAKEN, CANNOT_MODIFY_SELF, MANAGER_CYCLE, ...). Seeded like `npm run db:seed`: the
 * four demo logins (each with a mobile number too), hosts E001 to E005 (role HOST, receive
 * visitors) and the director D001 (role ADMIN, also receives visitors).
 *
 * "Receives visitors" keeps a host-directory entry in step with the user, like the real API: the
 * mock answers the guard's host picker (`GET /employees`) from the users that receive visitors and
 * are active, so a host added, switched off or deactivated here shows up (or disappears) at the
 * gate in mock mode.
 *
 * Passwords are accepted and validated but never stored or echoed: only the "has a password" flag
 * changes. They do not change what the mock LOGIN accepts (that is `mockServer.ts`). State lives
 * in localStorage (`eg.mock.adminUsers`, demo data only). Reached only through `mockServer.ts`.
 */
import {
  CreateAdminUserSchema,
  DEFAULT_ROLE_PERMISSIONS,
  ResetPasswordSchema,
  SetActiveSchema,
  UpdateAdminUserSchema,
  type AdminUser,
  type Permission,
  type RoleCode,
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
 * Writes one audit record for a user change into the visits mock's audit log, so the "History"
 * tab of the drawer has something to show. Like the real API the record carries field NAMES,
 * never values (CLAUDE.md rule 5).
 */
function audit(
  req: MockRequest,
  action: string,
  id: string,
  changes: Record<string, unknown>,
): void {
  const visits = loadVisits();
  addAudit(visits, { action, entity: 'User', entityId: id, entityLabel: 'User', changes }, req);
  saveVisits(visits);
}

/** A user of the mock, with the host details of its linked host-directory row. */
export interface MockUser {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  /** Employee (HR) code of the host record; display only, not a login. */
  employeeCode: string | null;
  roleId: string;
  siteIds: string[];
  isActive: boolean;
  hasPassword: boolean;
  isLocked: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  /** The "Receives visitors" switch. */
  receivesVisitors: boolean;
  /** Linked host-directory row; kept (inactive) when the switch is turned off. */
  employeeId: string | null;
  homeSiteId: string | null;
  department: string | null;
  /** Manager's employee id. */
  managerId: string | null;
}

/** The users mock state. */
export interface State {
  users: MockUser[];
}

function seed(): State {
  const site = allSiteOptions()[0]?.id as string;
  const roleOf = (code: string) => (allRoles().find((r) => r.code === code) as { id: string }).id;
  const base = (over: Partial<MockUser> & Pick<MockUser, 'id' | 'name' | 'roleId'>): MockUser => ({
    email: null,
    phone: null,
    employeeCode: null,
    siteIds: [site],
    isActive: true,
    hasPassword: true,
    isLocked: false,
    lastLoginAt: null,
    createdAt: minutesAgo(60 * 24 * 30),
    receivesVisitors: false,
    employeeId: null,
    homeSiteId: null,
    department: null,
    managerId: null,
    ...over,
  });
  const login = (
    email: string,
    roleCode: string,
    phone: string,
    lastLogin: number | null,
  ): MockUser => {
    const a = MOCK_ACCOUNTS.find((x) => x.email === email);
    return base({
      id: a?.id ?? uuid(0),
      name: a?.name ?? email,
      email,
      phone,
      roleId: roleOf(roleCode),
      lastLoginAt: lastLogin === null ? null : minutesAgo(lastLogin),
    });
  };
  const hosts: [string, string, string, string | null][] = [
    ['E001', 'Asha Rao', 'Management', null],
    ['E002', 'Vikram Singh', 'Engineering', 'E001'],
    ['E003', 'Priya Nair', 'Finance', 'E001'],
    ['E004', 'Rahul Mehta', 'HR', 'E001'],
    ['E005', 'Neha Kapoor', 'Sales', 'E002'],
  ];
  const hostUsers = hosts.map(([code, name, department, manager], i) =>
    base({
      id: uuid(201 + i),
      name,
      phone: `982001100${i + 1}`,
      email: `${name.split(' ')[0]?.toLowerCase()}@demo.local`,
      employeeCode: code,
      roleId: roleOf('HOST'),
      receivesVisitors: true,
      employeeId: uuid(301 + i),
      homeSiteId: site,
      department,
      managerId: manager ? uuid(301 + hosts.findIndex((h) => h[0] === manager)) : null,
      lastLoginAt: i === 0 ? minutesAgo(12) : null,
    }),
  );
  // A director: an admin who also receives visitors (admin + host screens from one login).
  const director = base({
    id: uuid(106),
    name: 'Demo Director',
    email: 'director@demo.local',
    phone: '9820011006',
    employeeCode: 'D001',
    roleId: roleOf('ADMIN'),
    receivesVisitors: true,
    employeeId: uuid(306),
    homeSiteId: site,
    department: 'Management',
  });
  return {
    users: [
      login('admin@demo.local', 'ADMIN', '9822000001', 5),
      login('security@demo.local', 'SECURITY_ADMIN', '9822000002', 240),
      login('guard@demo.local', 'GUARD', '9820011010', 35),
      login('auditor@demo.local', 'AUDITOR', '9822000004', 60 * 26),
      director,
      ...hostUsers,
    ],
  };
}

/** Loads the users state (seeded on first use, and when an older saved shape is found). */
export function load(): State {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<State>;
      if (Array.isArray(parsed.users)) return parsed as State;
    }
  } catch {
    // Corrupt or unavailable storage: start from the seed.
  }
  return seed();
}

/** Saves the users state. */
export function save(state: State): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Storage full or blocked: the changes last for this page load only.
  }
}

const roleById = (id: string) => allRoles().find((r) => r.id === id);

/** Is the user's host-directory row active (offered at the gate)? */
const isHostActive = (u: MockUser) => u.receivesVisitors && u.isActive && u.employeeId !== null;

function toAdminUser(u: MockUser, state: State): AdminUser {
  const role = roleById(u.roleId) as { id: string; code: string; name: string };
  const perms = DEFAULT_ROLE_PERMISSIONS[role.code as RoleCode];
  const manager = u.managerId ? state.users.find((m) => m.employeeId === u.managerId) : undefined;
  const sites = allSiteOptions();
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    phone: u.phone,
    employeeCode: u.employeeCode,
    role: { id: role.id, code: role.code, name: role.name },
    sites: sites.filter((x) => u.siteIds.includes(x.id)),
    isActive: u.isActive,
    hasPassword: u.hasPassword,
    isLocked: u.isLocked,
    lastLoginAt: u.lastLoginAt,
    receivesVisitors: isHostActive(u),
    employeeId: u.employeeId,
    homeSite: u.employeeId ? (sites.find((x) => x.id === u.homeSiteId) ?? null) : null,
    department: u.employeeId ? u.department : null,
    manager:
      manager?.employeeId && u.employeeId
        ? { id: manager.employeeId, code: manager.employeeCode ?? '', name: manager.name }
        : null,
    // Custom roles are not modelled in the mock: assume they can approve.
    canApprove: perms ? perms.includes('approval.decide') : true,
    createdAt: u.createdAt,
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

/** True when `candidate` (an employee id) reports, directly or not, to `userEmployeeId`. */
function reportsTo(state: State, candidate: string, userEmployeeId: string): boolean {
  const seen = new Set<string>();
  let cur: string | null = candidate;
  while (cur && !seen.has(cur)) {
    if (cur === userEmployeeId) return true;
    seen.add(cur);
    cur = state.users.find((u) => u.employeeId === cur)?.managerId ?? null;
  }
  return false;
}

/**
 * Handles one Users request.
 *
 * @returns A Response, or `null` when the path is not part of this mock.
 */
export function handleAdminUsersApi(req: MockRequest): Response | null {
  const { method, path, query, body, account } = req;

  // The guard's host picker reads the users that receive visitors (active ones only).
  if (method === 'GET' && path === '/employees') {
    const q = (query.get('search') ?? '').toLowerCase();
    const items = load()
      .users.filter(isHostActive)
      .filter(
        (u) =>
          !q || `${u.name} ${u.employeeCode ?? ''} ${u.department ?? ''}`.toLowerCase().includes(q),
      )
      .map((u) => ({
        id: u.employeeId as string,
        code: u.employeeCode ?? '',
        name: u.name,
        department: u.department,
        phone: u.phone,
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

  // ---- users ---------------------------------------------------------------------------
  if (!(path === '/admin/users' || path.startsWith('/admin/users/'))) return null;
  if (!has(req, 'user.manage')) return err(403, 'FORBIDDEN', 'Forbidden');
  const state = load();

  if (method === 'GET' && path === '/admin/users') {
    const q = (query.get('search') ?? '').toLowerCase();
    const roleId = query.get('roleId');
    const active = query.get('active');
    const receives = query.get('receivesVisitors');
    const items = state.users
      .filter(
        (u) => !q || `${u.name} ${u.email ?? ''} ${u.employeeCode ?? ''}`.toLowerCase().includes(q),
      )
      .filter((u) => !roleId || u.roleId === roleId)
      .filter((u) => !active || String(u.isActive) === active)
      .filter((u) => !receives || String(isHostActive(u)) === receives)
      .map((u) => toAdminUser(u, state));
    return json(200, { items });
  }

  /** Shared checks of create and update; returns an error Response or null. */
  const check = (
    v: {
      roleId: string;
      siteIds: string[];
      email?: string;
      phone?: string;
      employeeCode?: string;
      managerId?: string;
    },
    self?: MockUser,
  ) => {
    if (!roleById(v.roleId)) return err(400, 'ROLE_NOT_ASSIGNABLE', 'Role not assignable');
    if (v.siteIds.some((id) => !activeSiteOptions().some((s) => s.id === id)))
      return err(400, 'SITE_NOT_FOUND', 'Site not found');
    const others = state.users.filter((u) => u.id !== self?.id);
    if (v.email && others.some((u) => u.email === v.email))
      return err(409, 'EMAIL_TAKEN', 'Email already used');
    if (v.phone && others.some((u) => u.phone === v.phone))
      return err(409, 'PHONE_TAKEN', 'Mobile number already used');
    if (v.employeeCode && others.some((u) => u.employeeCode === v.employeeCode))
      return err(409, 'EMPLOYEE_CODE_TAKEN', 'Employee code already used');
    if (v.managerId) {
      const manager = state.users.find((u) => u.employeeId === v.managerId);
      if (!manager || manager.id === self?.id)
        return err(400, 'MANAGER_NOT_FOUND', 'Manager not found');
      if (self?.employeeId && reportsTo(state, v.managerId, self.employeeId))
        return err(400, 'MANAGER_CYCLE', 'The manager reports to this user');
    }
    return null;
  };

  /** Applies host details; the HOST role always receives visitors. */
  const applyHost = (
    target: MockUser,
    v: {
      roleId: string;
      siteIds: string[];
      receivesVisitors: boolean;
      homeSiteId?: string;
      department?: string;
      managerId?: string;
    },
  ) => {
    const isHostRole = roleById(v.roleId)?.code === 'HOST';
    target.receivesVisitors = v.receivesVisitors || isHostRole;
    // Details are kept while the switch is OFF so turning it on again restores them.
    if (target.receivesVisitors || target.employeeId) {
      target.homeSiteId = v.homeSiteId ?? v.siteIds[0] ?? null;
      target.department = v.department ?? null;
      target.managerId = v.managerId ?? null;
    }
    if (target.receivesVisitors && !target.employeeId) {
      target.employeeId = uuid(950 + state.users.length + Math.floor(Math.random() * 100000));
    }
    // Like the API: a host without an employee code gets one made up.
    if (target.receivesVisitors) {
      target.employeeCode ??= `H${String(Math.floor(Math.random() * 9000) + 1000)}`;
    }
  };

  if (method === 'POST' && path === '/admin/users') {
    const parsed = CreateAdminUserSchema.safeParse(body);
    if (!parsed.success) return validationError(parsed.error.issues);
    const v = parsed.data;
    const bad = check(v);
    if (bad) return bad;
    const created: MockUser = {
      id: uuid(800 + state.users.length + Math.floor(Math.random() * 100000)),
      name: v.name,
      email: v.email ?? null,
      phone: v.phone ?? null,
      employeeCode: v.employeeCode ?? null,
      roleId: v.roleId,
      siteIds: v.siteIds,
      isActive: true,
      hasPassword: v.password !== undefined,
      isLocked: false,
      lastLoginAt: null,
      createdAt: new Date().toISOString(),
      receivesVisitors: false,
      employeeId: null,
      homeSiteId: null,
      department: null,
      managerId: null,
    };
    applyHost(created, v);
    state.users.push(created);
    save(state);
    audit(req, 'ADMIN.USER_CREATED', created.id, { role: { from: null, to: v.roleId } });
    return json(201, toAdminUser(created, state));
  }

  const idMatch = /^\/admin\/users\/([\w-]+)(?:\/(password|status|unlock))?$/.exec(path);
  if (!idMatch) return null;
  const target = state.users.find((u) => u.id === idMatch[1]);
  if (!target) return err(404, 'USER_NOT_FOUND', 'User not found');
  const action = idMatch[2];
  const isSelf = target.id === account.id;

  if (method === 'PUT' && !action) {
    const parsed = UpdateAdminUserSchema.safeParse(body);
    if (!parsed.success) return validationError(parsed.error.issues);
    const v = parsed.data;
    if (isSelf && v.roleId !== target.roleId)
      return err(409, 'CANNOT_MODIFY_SELF', 'You cannot change your own role');
    const bad = check(v, target);
    if (bad) return bad;
    Object.assign(target, {
      name: v.name,
      email: v.email ?? null,
      phone: v.phone ?? null,
      // An omitted code keeps the host record's code.
      employeeCode: v.employeeCode ?? (target.employeeId ? target.employeeCode : null),
      roleId: v.roleId,
      siteIds: v.siteIds,
    });
    applyHost(target, v);
    save(state);
    audit(req, 'ADMIN.USER_UPDATED', target.id, {
      fields: ['name', 'email', 'phone', 'role', 'sites', 'receivesVisitors'],
    });
    return json(200, toAdminUser(target, state));
  }

  if (method === 'POST' && action === 'password') {
    const parsed = ResetPasswordSchema.safeParse(body);
    if (!parsed.success) return validationError(parsed.error.issues);
    if (!target.email && !target.phone)
      return err(400, 'PASSWORD_NEEDS_EMAIL', 'Add an email or a mobile number first');
    target.hasPassword = true;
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
    audit(req, 'ADMIN.USER_STATUS_CHANGED', target.id, {
      isActive: { from: !parsed.data.isActive, to: parsed.data.isActive },
    });
    return json(200, toAdminUser(target, state));
  }

  if (method === 'POST' && action === 'unlock') {
    target.isLocked = false;
    save(state);
    return new Response(null, { status: 204 });
  }
  return null;
}
