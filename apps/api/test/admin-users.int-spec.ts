/**
 * @file test/admin-users.int-spec.ts
 * @module api/test
 *
 * Integration tests of people administration (ADR-025, contracts/admin-users.ts) against
 * entrygate_test, on a fresh tenant per run:
 *   - staff users: create with a password or a PIN and sign in with it; duplicate email / code
 *     (also an employee's code) → 409; HOST role and unknown site → 400; own deactivation and
 *     own role change → 409 CANNOT_MODIFY_SELF; deactivation ends sessions (access token, refresh
 *     and login all fail) and reactivation restores login; password reset (old fails, new works,
 *     old session gone); PIN without code → 400; unlock after a lockout;
 *   - "Also a host": link on create (employee + canApprove in the response, employeeId on /me),
 *     409 EMPLOYEE_ALREADY_LINKED (another staff user or the host's own login), inactive → 409,
 *     another tenant's employee → 404, PUT without employeeId keeps the link, null unlinks;
 *   - employees: create with a PIN → PIN login works and the host is in the picker; site change
 *     follows to the login; manager checks; deactivation removes the host from the picker and
 *     blocks the PIN login; reactivation restores both; PIN for an employee without a login
 *     creates it;
 *   - audit: every write left its ADMIN.* row, and no row's changes/meta/label holds a secret
 *     or a personal value of the people created here;
 *   - a guard gets 403 on the admin routes.
 */
import type {
  EmployeeAdmin,
  EmployeeAdminListResponse,
  EmployeeSummary,
  RoleOption,
  SiteOption,
  StaffUser,
  StaffUserListResponse,
} from '@entrygate/shared';
import request from 'supertest';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FIXTURE_PASSWORD,
  type TenantFixture,
  type TestApp,
  auditRows,
  cookieHeader,
  createTenantFixture,
  createTestApp,
  refreshCookie,
  retireFixtures,
} from './helpers.js';

let t: TestApp;
let a: TenantFixture;
let admin: string;
let guard: string;
let guardRoleId: string;
let adminRoleId: string;
let hostRoleId: string;
let branchSiteId: string;
/** A second tenant, created by the "Also a host" tests for the cross-tenant check. */
let other: TenantFixture | undefined;

const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

// Personal values and secrets used below; none may appear in an audit row's changes/meta/label.
const STAFF_PASSWORD = 'Gate2026secure';
const NEW_PASSWORD = 'Reset2026secure';
const STAFF_PIN = '582914';
const HOST_PIN = '736251';
const NEW_HOST_PIN = '918273';
const STAFF_NAME = 'Asha Verma';
const STAFF_PHONE = '9811122233';
const PIN_STAFF_NAME = 'Kiran Desai';
const HOST_NAME = 'Neha Kapoor';
const HOST_PHONE = '9822233344';
const HOST_DEPARTMENT = 'Procurement';
let staffEmail: string;
let hostEmail: string;

/** Password login; returns the response. */
function passwordLogin(email: string, password: string) {
  return request(t.http).post(api('/auth/login')).send({ email, password });
}

/** PIN login on the fixture tenant; returns the response. */
function pinLogin(employeeCode: string, pin: string) {
  return request(t.http)
    .post(api('/auth/pin-login'))
    .send({ tenantSlug: a.slug, employeeCode, pin });
}

async function adminLogin(email: string): Promise<string> {
  const res = await passwordLogin(email, FIXTURE_PASSWORD);
  expect(res.status).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

function post(path: string, body: object, token = admin) {
  return request(t.http).post(api(path)).set(bearer(token)).send(body);
}

function put(path: string, body: object, token = admin) {
  return request(t.http).put(api(path)).set(bearer(token)).send(body);
}

function get(path: string, token = admin) {
  return request(t.http).get(api(path)).set(bearer(token));
}

/** Host picker search as the guard. */
async function pickerCodes(search: string): Promise<string[]> {
  const res = await get(`/employees?search=${encodeURIComponent(search)}`, guard);
  expect(res.status).toBe(200);
  return (res.body as EmployeeSummary[]).map((e) => e.code);
}

beforeAll(async () => {
  t = await createTestApp();
  a = await createTenantFixture(t.prisma);
  staffEmail = `asha@${a.slug}.test`;
  hostEmail = `neha@${a.slug}.test`;
  [admin, guard] = await Promise.all([adminLogin(a.admin.email), adminLogin(a.guard.email)]);
  const roles = await t.prisma.role.findMany({ where: { tenantId: a.tenantId } });
  const byCode = (code: string) => roles.find((r) => r.code === code)?.id ?? '';
  guardRoleId = byCode('GUARD');
  adminRoleId = byCode('ADMIN');
  hostRoleId = byCode('HOST');
  const branch = await t.prisma.site.findFirst({ where: { tenantId: a.tenantId, code: 'B2' } });
  branchSiteId = branch?.id ?? '';
});

afterAll(async () => {
  await t.audit.flushAccess();
  await retireFixtures(t.prisma, a, ...(other ? [other] : []));
  await t.app.close();
});

describe('option lists', () => {
  it('GET /admin/roles lists assignable roles only (no HOST, no SUPER_ADMIN)', async () => {
    const res = await get('/admin/roles');
    expect(res.status).toBe(200);
    const codes = (res.body as RoleOption[]).map((r) => r.code).sort();
    expect(codes).toEqual(['ADMIN', 'GUARD']);
  });

  it('GET /admin/sites lists the active sites', async () => {
    const res = await get('/admin/sites');
    expect(res.status).toBe(200);
    expect((res.body as SiteOption[]).map((s) => s.code).sort()).toEqual(['B2', 'HQ']);
  });
});

describe('staff users', () => {
  let staff: StaffUser;
  let pinStaff: StaffUser;

  it('creates a password user who can sign in, and never returns a secret', async () => {
    const res = await post('/admin/users', {
      name: STAFF_NAME,
      email: staffEmail.toUpperCase(),
      phone: STAFF_PHONE,
      password: STAFF_PASSWORD,
      roleId: guardRoleId,
      siteIds: [a.siteId, a.siteId],
    });
    expect(res.status).toBe(201);
    staff = res.body as StaffUser;
    expect(staff).toMatchObject({
      name: STAFF_NAME,
      email: staffEmail,
      role: { code: 'GUARD' },
      isActive: true,
      hasPassword: true,
      hasPin: false,
      isLocked: false,
      employee: null,
    });
    expect(staff.sites.map((s) => s.code)).toEqual(['HQ']);
    expect(JSON.stringify(res.body)).not.toMatch(/argon2|Hash|Gate2026/);

    const login = await passwordLogin(staffEmail, STAFF_PASSWORD);
    expect(login.status).toBe(200);
  });

  it('creates a PIN user (code upper-cased) who can sign in with the PIN', async () => {
    const res = await post('/admin/users', {
      name: PIN_STAFF_NAME,
      employeeCode: 'g-200',
      pin: STAFF_PIN,
      roleId: guardRoleId,
      siteIds: [a.siteId],
    });
    expect(res.status).toBe(201);
    pinStaff = res.body as StaffUser;
    expect(pinStaff).toMatchObject({ employeeCode: 'G-200', hasPin: true, hasPassword: false });
    expect((await pinLogin('G-200', STAFF_PIN)).status).toBe(200);
  });

  it('refuses a create without any login method (validation)', async () => {
    const res = await post('/admin/users', {
      name: 'No Login',
      email: `nologin@${a.slug}.test`,
      roleId: guardRoleId,
      siteIds: [a.siteId],
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });

  it('409 EMAIL_TAKEN and EMPLOYEE_CODE_TAKEN (a user code, or an employee code)', async () => {
    const base = { name: 'Dup User', roleId: guardRoleId, siteIds: [a.siteId] };
    const email = await post('/admin/users', {
      ...base,
      email: staffEmail,
      password: STAFF_PASSWORD,
    });
    expect(email.status).toBe(409);
    expect(email.body.code).toBe('EMAIL_TAKEN');
    const code = await post('/admin/users', { ...base, employeeCode: 'G-200', pin: '1111' });
    expect(code.status).toBe(409);
    expect(code.body.code).toBe('EMPLOYEE_CODE_TAKEN');
    // E001 is the fixture employee's code (its host login holds it too).
    const empCode = await post('/admin/users', { ...base, employeeCode: 'E001', pin: '1111' });
    expect(empCode.status).toBe(409);
    expect(empCode.body.code).toBe('EMPLOYEE_CODE_TAKEN');
  });

  it('400 ROLE_NOT_ASSIGNABLE for HOST and SITE_NOT_FOUND for a foreign site', async () => {
    const base = { name: 'Bad Input', employeeCode: 'BAD-1', pin: '1111', siteIds: [a.siteId] };
    const role = await post('/admin/users', { ...base, roleId: hostRoleId });
    expect(role.status).toBe(400);
    expect(role.body.code).toBe('ROLE_NOT_ASSIGNABLE');
    const site = await post('/admin/users', { ...base, roleId: guardRoleId, siteIds: [uuidv7()] });
    expect(site.status).toBe(400);
    expect(site.body.code).toBe('SITE_NOT_FOUND');
  });

  it('the staff list hides HOST users and filters by search, role and state', async () => {
    const all = (await get('/admin/users')).body as StaffUserListResponse;
    const codes = all.items.map((u) => u.role.code);
    expect(codes).not.toContain('HOST');
    expect(all.items.map((u) => u.id)).toEqual(expect.arrayContaining([staff.id, pinStaff.id]));
    const search = (await get('/admin/users?search=g-2')).body as StaffUserListResponse;
    expect(search.items.map((u) => u.id)).toEqual([pinStaff.id]);
    const admins = (await get(`/admin/users?roleId=${adminRoleId}`)).body as StaffUserListResponse;
    expect(admins.items.map((u) => u.id)).toEqual([a.admin.id]);
    const inactive = (await get('/admin/users?active=false')).body as StaffUserListResponse;
    expect(inactive.items).toEqual([]);
  });

  it('a HOST user is not reachable through the staff routes (404)', async () => {
    const res = await post(`/admin/users/${a.host.id}/unlock`, {});
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('USER_NOT_FOUND');
  });

  it('PUT changes role and sites; removing the email leaves no login → 400', async () => {
    const res = await put(`/admin/users/${staff.id}`, {
      name: STAFF_NAME,
      email: staffEmail,
      phone: STAFF_PHONE,
      roleId: adminRoleId,
      siteIds: [a.siteId, branchSiteId],
    });
    expect(res.status).toBe(200);
    expect((res.body as StaffUser).role.code).toBe('ADMIN');
    expect((res.body as StaffUser).sites).toHaveLength(2);
    const back = await put(`/admin/users/${staff.id}`, {
      name: STAFF_NAME,
      email: staffEmail,
      phone: STAFF_PHONE,
      roleId: guardRoleId,
      siteIds: [a.siteId],
    });
    expect(back.status).toBe(200);

    const noLogin = await put(`/admin/users/${staff.id}`, {
      name: STAFF_NAME,
      roleId: guardRoleId,
      siteIds: [a.siteId],
    });
    expect(noLogin.status).toBe(400);
    expect(noLogin.body.code).toBe('LOGIN_METHOD_REQUIRED');

    const rows = await t.prisma.auditLog.findMany({
      where: { tenantId: a.tenantId, action: 'ADMIN.USER_UPDATED', entityId: staff.id },
      orderBy: { seq: 'asc' },
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]?.changes).toEqual(
      expect.arrayContaining([
        { field: 'roleCode', from: 'GUARD', to: 'ADMIN' },
        { field: 'siteCount', from: 1, to: 2 },
        { field: 'sites', from: '[changed]', to: '[changed]' },
      ]),
    );
  });

  it('409 CANNOT_MODIFY_SELF: own deactivation and own role change', async () => {
    const off = await post(`/admin/users/${a.admin.id}/status`, { isActive: false });
    expect(off.status).toBe(409);
    expect(off.body.code).toBe('CANNOT_MODIFY_SELF');
    const role = await put(`/admin/users/${a.admin.id}`, {
      name: 'Test Admin',
      email: a.admin.email,
      roleId: guardRoleId,
      siteIds: [a.siteId],
    });
    expect(role.status).toBe(409);
    expect(role.body.code).toBe('CANNOT_MODIFY_SELF');
    // Editing the own profile without a role change is fine.
    const ok = await put(`/admin/users/${a.admin.id}`, {
      name: 'Test Admin',
      email: a.admin.email,
      roleId: adminRoleId,
      siteIds: [a.siteId, branchSiteId],
    });
    expect(ok.status).toBe(200);
  });

  it('deactivation ends sessions: access token, refresh and login all fail', async () => {
    const login = await passwordLogin(staffEmail, STAFF_PASSWORD);
    expect(login.status).toBe(200);
    const access = (login.body as { accessToken: string }).accessToken;
    const cookie = refreshCookie(login);
    expect(cookie).toBeDefined();
    expect((await get('/me', access)).status).toBe(200);

    const off = await post(`/admin/users/${staff.id}/status`, { isActive: false });
    expect(off.status).toBe(200);
    expect((off.body as StaffUser).isActive).toBe(false);

    expect((await get('/me', access)).status).toBe(401);
    const refresh = await request(t.http)
      .post(api('/auth/refresh'))
      .set('Cookie', cookieHeader(cookie?.value ?? ''));
    expect(refresh.status).toBe(401);
    expect((await passwordLogin(staffEmail, STAFF_PASSWORD)).status).toBe(401);

    const revoked = await t.prisma.refreshToken.count({
      where: { userId: staff.id, revokedAt: null },
    });
    expect(revoked).toBe(0);

    const on = await post(`/admin/users/${staff.id}/status`, { isActive: true });
    expect(on.status).toBe(200);
    expect((await passwordLogin(staffEmail, STAFF_PASSWORD)).status).toBe(200);
  });

  it('password reset: the old password and session fail, the new password works', async () => {
    const login = await passwordLogin(staffEmail, STAFF_PASSWORD);
    const access = (login.body as { accessToken: string }).accessToken;
    const res = await post(`/admin/users/${staff.id}/password`, { password: NEW_PASSWORD });
    expect(res.status).toBe(204);
    expect((await get('/me', access)).status).toBe(401);
    expect((await passwordLogin(staffEmail, STAFF_PASSWORD)).status).toBe(401);
    expect((await passwordLogin(staffEmail, NEW_PASSWORD)).status).toBe(200);

    const weak = await post(`/admin/users/${staff.id}/password`, { password: 'short' });
    expect(weak.status).toBe(400);
  });

  it('PIN reset needs an employee code; with one, the new PIN works', async () => {
    const noCode = await post(`/admin/users/${staff.id}/pin`, { pin: '2468' });
    expect(noCode.status).toBe(400);
    expect(noCode.body.code).toBe('PIN_NEEDS_EMPLOYEE_CODE');
    const ok = await post(`/admin/users/${pinStaff.id}/pin`, { pin: '24680135' });
    expect(ok.status).toBe(204);
    expect((await pinLogin('G-200', STAFF_PIN)).status).toBe(401);
    expect((await pinLogin('G-200', '24680135')).status).toBe(200);
  });

  it('unlock clears a lockout after failed logins', async () => {
    for (let i = 0; i < 5; i += 1) await passwordLogin(staffEmail, 'wrong-password-1');
    const locked = await passwordLogin(staffEmail, NEW_PASSWORD);
    expect(locked.status).toBe(423);
    const listed = (await get(`/admin/users?search=${staffEmail}`)).body as StaffUserListResponse;
    expect(listed.items[0]?.isLocked).toBe(true);

    const res = await post(`/admin/users/${staff.id}/unlock`, {});
    expect(res.status).toBe(204);
    expect((await passwordLogin(staffEmail, NEW_PASSWORD)).status).toBe(200);
    const row = await t.prisma.user.findUnique({ where: { id: staff.id } });
    expect(row).toMatchObject({ failedLoginCount: 0, lockedUntil: null });
  });
});

describe('employees', () => {
  let host: EmployeeAdmin;
  let plain: EmployeeAdmin;

  it('creates an employee with a PIN: PIN login works and the host is in the picker', async () => {
    const res = await post('/admin/employees', {
      code: 'h-500',
      name: HOST_NAME,
      phone: HOST_PHONE,
      email: hostEmail,
      department: HOST_DEPARTMENT,
      siteId: a.siteId,
      managerId: a.host.employeeId,
      pin: HOST_PIN,
    });
    expect(res.status).toBe(201);
    host = res.body as EmployeeAdmin;
    expect(host).toMatchObject({
      code: 'H-500',
      phone: HOST_PHONE,
      site: { id: a.siteId },
      manager: { code: 'E001' },
      isActive: true,
      canLogin: true,
    });

    const login = await pinLogin('H-500', HOST_PIN);
    expect(login.status).toBe(200);
    expect((login.body as { user: { role: { code: string } } }).user.role.code).toBe('HOST');
    expect(await pickerCodes('H-500')).toEqual(['H-500']);

    const list = (await get('/admin/employees?search=h-500')).body as EmployeeAdminListResponse;
    expect(list.items.map((e) => e.id)).toEqual([host.id]);
  });

  it('409 EMPLOYEE_CODE_TAKEN for an employee code or a staff user code', async () => {
    const base = { name: 'Dup Emp', siteId: a.siteId };
    const emp = await post('/admin/employees', { ...base, code: 'H-500' });
    expect(emp.status).toBe(409);
    expect(emp.body.code).toBe('EMPLOYEE_CODE_TAKEN');
    const user = await post('/admin/employees', { ...base, code: 'G-200' });
    expect(user.status).toBe(409);
    expect(user.body.code).toBe('EMPLOYEE_CODE_TAKEN');
  });

  it('PUT: a site change follows to the login; manager checks', async () => {
    const body = {
      name: HOST_NAME,
      phone: HOST_PHONE,
      email: hostEmail,
      department: HOST_DEPARTMENT,
      managerId: a.host.employeeId,
    };
    const moved = await put(`/admin/employees/${host.id}`, { ...body, siteId: branchSiteId });
    expect(moved.status).toBe(200);
    expect((moved.body as EmployeeAdmin).site.id).toBe(branchSiteId);
    const user = await t.prisma.user.findFirst({ where: { employeeId: host.id } });
    expect(user?.siteIds).toEqual([branchSiteId]);
    expect(await pickerCodes('H-500')).toEqual([]); // guard works at HQ only
    const back = await put(`/admin/employees/${host.id}`, { ...body, siteId: a.siteId });
    expect(back.status).toBe(200);

    const self = await put(`/admin/employees/${host.id}`, {
      ...body,
      siteId: a.siteId,
      managerId: host.id,
    });
    expect(self.status).toBe(400);
    expect(self.body.code).toBe('MANAGER_NOT_FOUND');
    const unknown = await put(`/admin/employees/${host.id}`, {
      ...body,
      siteId: a.siteId,
      managerId: uuidv7(),
    });
    expect(unknown.status).toBe(400);
    expect(unknown.body.code).toBe('MANAGER_NOT_FOUND');
    // E001 reports to nobody; making H-500 (who reports to E001) its manager closes a loop.
    const cycle = await put(`/admin/employees/${a.host.employeeId}`, {
      name: 'Host One',
      siteId: a.siteId,
      managerId: host.id,
    });
    expect(cycle.status).toBe(400);
    expect(cycle.body.code).toBe('MANAGER_CYCLE');
  });

  it('deactivation removes the host from the picker and blocks the PIN login', async () => {
    const login = await pinLogin('H-500', HOST_PIN);
    const access = (login.body as { accessToken: string }).accessToken;

    const off = await post(`/admin/employees/${host.id}/status`, { isActive: false });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ isActive: false, canLogin: false });
    expect(await pickerCodes('H-500')).toEqual([]);
    expect((await pinLogin('H-500', HOST_PIN)).status).toBe(401);
    expect((await get('/me', access)).status).toBe(401);

    const pinWhileInactive = await post(`/admin/employees/${host.id}/pin`, { pin: NEW_HOST_PIN });
    expect(pinWhileInactive.status).toBe(409);
    expect(pinWhileInactive.body.code).toBe('EMPLOYEE_INACTIVE');

    const on = await post(`/admin/employees/${host.id}/status`, { isActive: true });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ isActive: true, canLogin: true });
    expect(await pickerCodes('H-500')).toEqual(['H-500']);
    expect((await pinLogin('H-500', HOST_PIN)).status).toBe(200);
  });

  it('PIN reset on an employee with a login: the old PIN fails, the new one works', async () => {
    const res = await post(`/admin/employees/${host.id}/pin`, { pin: NEW_HOST_PIN });
    expect(res.status).toBe(204);
    expect((await pinLogin('H-500', HOST_PIN)).status).toBe(401);
    expect((await pinLogin('H-500', NEW_HOST_PIN)).status).toBe(200);
  });

  it('PIN for an employee without a login creates the HOST login', async () => {
    const res = await post('/admin/employees', {
      code: 'P-600',
      name: 'Plain Employee',
      siteId: a.siteId,
    });
    expect(res.status).toBe(201);
    plain = res.body as EmployeeAdmin;
    expect(plain.canLogin).toBe(false);
    expect((await pinLogin('P-600', '44559900')).status).toBe(401);

    const pin = await post(`/admin/employees/${plain.id}/pin`, { pin: '44559900' });
    expect(pin.status).toBe(204);
    expect((await pinLogin('P-600', '44559900')).status).toBe(200);
    const list = (await get(`/admin/employees?search=P-600`)).body as EmployeeAdminListResponse;
    expect(list.items[0]?.canLogin).toBe(true);
    const user = await t.prisma.user.findFirst({ where: { employeeId: plain.id } });
    expect(user).toMatchObject({ employeeCode: 'P-600', roleId: hostRoleId, siteIds: [a.siteId] });
  });

  it('PIN for an employee whose code an unlinked login already holds → 409', async () => {
    const res = await post('/admin/employees', {
      code: 'Q-700',
      name: 'Code Clash',
      siteId: a.siteId,
    });
    expect(res.status).toBe(201);
    // Only legacy/seed data can produce this (the API refuses the clash on create), so the
    // clashing staff login is inserted directly.
    await t.prisma.user.create({
      data: {
        id: uuidv7(),
        tenantId: a.tenantId,
        name: 'Legacy Login',
        employeeCode: 'Q-700',
        roleId: guardRoleId,
        siteIds: [a.siteId],
      },
    });
    const pin = await post(`/admin/employees/${(res.body as EmployeeAdmin).id}/pin`, {
      pin: '55667788',
    });
    expect(pin.status).toBe(409);
    expect(pin.body.code).toBe('EMPLOYEE_CODE_TAKEN');
  });
});

describe('employee login role: one code + PIN for admin and host (ADR-041)', () => {
  const DIRECTOR_PIN = '81726354';
  let director: EmployeeAdmin;

  function directorBody(extra: object) {
    return { name: 'Dev Director', siteId: a.siteId, ...extra };
  }

  it('creates with loginRoleId=ADMIN: PIN login works, /me has admin permissions and the employeeId', async () => {
    const res = await post('/admin/employees', directorBody({ code: 'D-900', pin: DIRECTOR_PIN, loginRoleId: adminRoleId }));
    expect(res.status).toBe(201);
    director = res.body as EmployeeAdmin;
    expect(director.canLogin).toBe(true);
    expect(director.login?.role).toMatchObject({ id: adminRoleId, code: 'ADMIN' });

    const login = await pinLogin('D-900', DIRECTOR_PIN);
    expect(login.status).toBe(200);
    const me = await get('/me', (login.body as { accessToken: string }).accessToken);
    expect(me.status).toBe(200);
    expect(me.body.employeeId).toBe(director.id);
    expect(me.body.permissions).toEqual(expect.arrayContaining(['org.manage', 'user.manage']));
  });

  it('a login role needs a PIN on create (validation)', async () => {
    const res = await post('/admin/employees', directorBody({ code: 'D-901', loginRoleId: adminRoleId }));
    expect([res.status, res.body.code]).toEqual([400, 'VALIDATION_FAILED']);
  });

  it('PUT loginRoleId=HOST changes the role back and ends the login\'s sessions', async () => {
    const login = await pinLogin('D-900', DIRECTOR_PIN);
    expect(login.status).toBe(200);
    const access = (login.body as { accessToken: string }).accessToken;
    const res = await put(`/admin/employees/${director.id}`, directorBody({ loginRoleId: hostRoleId }));
    expect(res.status).toBe(200);
    expect((res.body as EmployeeAdmin).login?.role).toMatchObject({ id: hostRoleId, code: 'HOST' });
    const user = await t.prisma.user.findFirst({ where: { employeeId: director.id } });
    expect(user?.roleId).toBe(hostRoleId);
    expect((await get('/me', access)).status).toBe(401);
    const updated = (await auditRows(t.prisma, a.tenantId)).filter(
      (r) => r.action === 'ADMIN.USER_UPDATED' && r.entityId === user?.id,
    );
    expect(updated.at(-1)?.changes).toEqual([{ field: 'roleCode', from: 'ADMIN', to: 'HOST' }]);
  });

  it('409 EMPLOYEE_NO_LOGIN when the employee has no login yet', async () => {
    const plainRes = await post('/admin/employees', directorBody({ code: 'D-902' }));
    const noLogin = await put(`/admin/employees/${(plainRes.body as EmployeeAdmin).id}`, directorBody({ loginRoleId: adminRoleId }));
    expect([noLogin.status, noLogin.body.code]).toEqual([409, 'EMPLOYEE_NO_LOGIN']);
  });

  it('no escalation: an actor with org.manage only cannot give the ADMIN role (403)', async () => {
    const roleId = uuidv7();
    await t.prisma.role.create({ data: { id: roleId, tenantId: a.tenantId, code: 'ORG_ONLY', name: 'Org only' } });
    await t.prisma.rolePermission.create({ data: { tenantId: a.tenantId, roleId, permission: 'org.manage' } });
    const adminRow = await t.prisma.user.findFirst({ where: { id: a.admin.id } });
    const email = `orgonly@${a.slug}.test`;
    await t.prisma.user.create({
      data: { id: uuidv7(), tenantId: a.tenantId, name: 'Org Only', email, passwordHash: adminRow?.passwordHash ?? null, roleId, siteIds: [a.siteId] },
    });
    const limited = await adminLogin(email);

    const create = await post('/admin/employees', directorBody({ code: 'D-903', pin: '19283746', loginRoleId: adminRoleId }), limited);
    expect([create.status, create.body.code]).toEqual([403, 'ROLE_NOT_ASSIGNABLE']);
    expect(await t.prisma.employee.count({ where: { tenantId: a.tenantId, code: 'D-903' } })).toBe(0);
    const change = await put(`/admin/employees/${director.id}`, directorBody({ loginRoleId: adminRoleId }), limited);
    expect([change.status, change.body.code]).toEqual([403, 'ROLE_NOT_ASSIGNABLE']);
    // HOST stays assignable: its permissions are not checked against... they are; the limited
    // actor lacks the host permissions too, so HOST is refused for them as well.
  });
});

describe('"Also a host": linking a staff user to an employee', () => {
  let linkEmployeeId: string;
  let linked: StaffUser;

  function staffBody(email: string, roleId: string, employeeId?: string | null) {
    return {
      name: 'Link Tester',
      email,
      password: STAFF_PASSWORD,
      roleId,
      siteIds: [a.siteId],
      ...(employeeId !== undefined ? { employeeId } : {}),
    };
  }

  beforeAll(async () => {
    linkEmployeeId = uuidv7();
    await t.prisma.employee.createMany({
      data: [
        { id: linkEmployeeId, tenantId: a.tenantId, code: 'L01', name: 'Link Employee', siteId: a.siteId },
        { id: uuidv7(), tenantId: a.tenantId, code: 'L02', name: 'Inactive Employee', siteId: a.siteId, isActive: false },
      ],
    });
  });

  it('links on create: the response has the employee and canApprove; /me has the employeeId', async () => {
    const res = await post('/admin/users', staffBody(`link1@${a.slug}.test`, adminRoleId, linkEmployeeId));
    expect(res.status).toBe(201);
    linked = res.body as StaffUser;
    expect(linked.employee).toEqual({ id: linkEmployeeId, code: 'L01', name: 'Link Employee' });
    expect(linked.canApprove).toBe(true);
    const login = await passwordLogin(`link1@${a.slug}.test`, STAFF_PASSWORD);
    expect(login.status).toBe(200);
    const me = await get('/me', (login.body as { accessToken: string }).accessToken);
    expect(me.body.employeeId).toBe(linkEmployeeId);
  });

  it('409 EMPLOYEE_ALREADY_LINKED: another staff user, or the employee\'s own host login', async () => {
    const taken = await post('/admin/users', staffBody(`link2@${a.slug}.test`, guardRoleId, linkEmployeeId));
    expect([taken.status, taken.body.code, taken.body.details]).toEqual([409, 'EMPLOYEE_ALREADY_LINKED', undefined]);
    const hostOwned = await post('/admin/users', staffBody(`link3@${a.slug}.test`, guardRoleId, a.host.employeeId));
    expect([hostOwned.status, hostOwned.body.code]).toEqual([409, 'EMPLOYEE_ALREADY_LINKED']);
  });

  it('refuses an inactive employee and another tenant\'s employee', async () => {
    const inactive = await t.prisma.employee.findFirstOrThrow({ where: { tenantId: a.tenantId, code: 'L02' } });
    const res = await post('/admin/users', staffBody(`link4@${a.slug}.test`, guardRoleId, inactive.id));
    expect([res.status, res.body.code]).toEqual([409, 'EMPLOYEE_INACTIVE']);
    other = await createTenantFixture(t.prisma);
    const foreign = await post('/admin/users', staffBody(`link5@${a.slug}.test`, guardRoleId, other.host.employeeId));
    expect([foreign.status, foreign.body.code]).toEqual([404, 'EMPLOYEE_NOT_FOUND']);
  });

  it('PUT without employeeId keeps the link, null unlinks, a guard link has canApprove false', async () => {
    const { password: _p, ...profile } = staffBody(`link1@${a.slug}.test`, adminRoleId);
    const kept = await put(`/admin/users/${linked.id}`, { ...profile, name: 'Link Tester Two' });
    expect(kept.status).toBe(200);
    expect((kept.body as StaffUser).employee?.id).toBe(linkEmployeeId);
    const unlinked = await put(`/admin/users/${linked.id}`, { ...profile, name: 'Link Tester Two', employeeId: null });
    expect(unlinked.status).toBe(200);
    expect((unlinked.body as StaffUser).employee).toBeNull();
    const rows = (await auditRows(t.prisma, a.tenantId)).filter(
      (r) => r.action === 'ADMIN.USER_UPDATED' && r.entityId === linked.id,
    );
    expect(rows.at(-1)?.changes).toEqual(
      expect.arrayContaining([{ field: 'linkedEmployeeId', from: linkEmployeeId, to: null }]),
    );
    // Free again: a guard can take it, but a guard cannot decide approvals.
    const guardLink = await post('/admin/users', staffBody(`link6@${a.slug}.test`, guardRoleId, linkEmployeeId));
    expect(guardLink.status).toBe(201);
    expect(guardLink.body).toMatchObject({ employee: { id: linkEmployeeId }, canApprove: false });
  });
});

describe('audit and permissions', () => {
  it('every admin write left its ADMIN.* record', async () => {
    const actions = new Set(
      (await auditRows(t.prisma, a.tenantId))
        .map((r) => r.action)
        .filter((x) => x.startsWith('ADMIN.')),
    );
    for (const action of [
      'ADMIN.USER_CREATED',
      'ADMIN.USER_UPDATED',
      'ADMIN.USER_DEACTIVATED',
      'ADMIN.USER_REACTIVATED',
      'ADMIN.USER_PASSWORD_RESET',
      'ADMIN.USER_PIN_RESET',
      'ADMIN.USER_UNLOCKED',
      'ADMIN.EMPLOYEE_CREATED',
      'ADMIN.EMPLOYEE_UPDATED',
      'ADMIN.EMPLOYEE_DEACTIVATED',
      'ADMIN.EMPLOYEE_REACTIVATED',
    ]) {
      expect(actions.has(action), action).toBe(true);
    }
    const revoked = await t.prisma.auditLog.count({
      where: { tenantId: a.tenantId, action: 'AUTH.SESSION_REVOKED' },
    });
    expect(revoked).toBeGreaterThan(0);
  });

  it('no audit record holds a secret or a personal value of the people managed here', async () => {
    const rows = await auditRows(t.prisma, a.tenantId);
    const forbidden = [
      STAFF_PASSWORD,
      NEW_PASSWORD,
      STAFF_PIN,
      HOST_PIN,
      NEW_HOST_PIN,
      '24680135',
      '44559900',
      STAFF_NAME,
      STAFF_PHONE,
      PIN_STAFF_NAME,
      HOST_NAME,
      HOST_PHONE,
      HOST_DEPARTMENT,
      staffEmail,
      hostEmail,
      'argon2',
    ];
    for (const row of rows) {
      // actor_name is who acted (by design); changes, meta, label and reason are about whom.
      const text = JSON.stringify([row.changes, row.meta, row.entityLabel, row.reason]);
      for (const value of forbidden)
        expect(text, `${row.action} holds a forbidden value`).not.toContain(value);
    }
    const reset = rows.find((r) => r.action === 'ADMIN.USER_PASSWORD_RESET');
    expect(reset?.changes).toEqual([{ field: 'password', from: '[redacted]', to: '[redacted]' }]);
  });

  it('a guard gets 403 on the admin routes', async () => {
    expect((await get('/admin/users', guard)).status).toBe(403);
    expect((await get('/admin/roles', guard)).status).toBe(403);
    expect((await get('/admin/sites', guard)).status).toBe(403);
    expect((await get('/admin/employees', guard)).status).toBe(403);
    const create = await post(
      '/admin/employees',
      { code: 'X-1', name: 'Nope Nope', siteId: a.siteId },
      guard,
    );
    expect(create.status).toBe(403);
    const status = await post(`/admin/users/${a.admin.id}/status`, { isActive: false }, guard);
    expect(status.status).toBe(403);
  });
});
