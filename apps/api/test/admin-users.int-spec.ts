/**
 * @file test/admin-users.int-spec.ts
 * @module api/test
 *
 * Integration tests of the one Users screen (ADR-041, contracts/admin-users.ts) against
 * entrygate_test, on a fresh tenant per run:
 *   - users: create with an email or a mobile and a password, and sign in with either (the
 *     mobile in 10-digit and +91 forms); a user without a password exists but cannot sign in;
 *     duplicate email / mobile → 409 EMAIL_TAKEN / PHONE_TAKEN; unknown site → 400; SUPER_ADMIN
 *     is not listed; own deactivation and own role change → 409 CANNOT_MODIFY_SELF;
 *     deactivation ends sessions and reactivation restores login; password reset; a password
 *     needs an email or a mobile; removing both clears the password; unlock clears the growing
 *     sign-in delay (ADR-047);
 *   - "Receives visitors": the HOST role forces it (host record created, code made up when
 *     none given, the host in the gate's picker); a director (ADMIN + receives visitors) gets
 *     admin permissions AND the employeeId on /me; switching it off deactivates the host record
 *     (out of the picker, no employeeId on /me) without deleting it; on again reactivates it;
 *     manager checks; deactivating a host user takes them out of the picker;
 *   - audit: every write left its ADMIN.* row, and no row's changes/meta/label holds a secret or
 *     a personal value of the people created here;
 *   - a guard gets 403 on the admin routes; the old employee routes are gone (404).
 */
import type {
  AdminUser,
  AdminUserListResponse,
  EmployeeSummary,
  RoleOption,
} from '@entrygate/shared';
import request from 'supertest';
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

const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

// Personal values and secrets used below; none may appear in an audit row's changes/meta/label.
const STAFF_PASSWORD = 'Gate2026secure';
const NEW_PASSWORD = 'Reset2026secure';
const STAFF_NAME = 'Asha Verma';
const STAFF_PHONE = '9811122233';
const HOST_NAME = 'Neha Kapoor';
const HOST_PHONE = '9822233344';
const HOST_DEPARTMENT = 'Procurement';
const DIRECTOR_NAME = 'Dev Malhotra';
const DIRECTOR_PHONE = '9833344455';
let staffEmail: string;
let directorEmail: string;

/** Login with an email or a mobile; returns the response. */
function signIn(login: string, password: string) {
  return request(t.http).post(api('/auth/login')).send({ login, password });
}

async function token(login: string, password = FIXTURE_PASSWORD): Promise<string> {
  const res = await signIn(login, password);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

function post(path: string, body: object, as = admin) {
  return request(t.http).post(api(path)).set(bearer(as)).send(body);
}

function put(path: string, body: object, as = admin) {
  return request(t.http).put(api(path)).set(bearer(as)).send(body);
}

function get(path: string, as = admin) {
  return request(t.http).get(api(path)).set(bearer(as));
}

/** Host picker search as the guard. */
async function pickerCodes(search: string): Promise<string[]> {
  const res = await get(`/employees?search=${encodeURIComponent(search)}`, guard);
  expect(res.status).toBe(200);
  return (res.body as EmployeeSummary[]).map((e) => e.code);
}

/** The PUT body that keeps a user as it is, with overrides. */
function asBody(u: AdminUser, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: u.name,
    ...(u.email ? { email: u.email } : {}),
    ...(u.phone ? { phone: u.phone } : {}),
    ...(u.employeeCode && u.receivesVisitors ? { employeeCode: u.employeeCode } : {}),
    roleId: u.role.id,
    siteIds: u.sites.map((s) => s.id),
    receivesVisitors: u.receivesVisitors,
    ...(u.homeSite ? { homeSiteId: u.homeSite.id } : {}),
    ...(u.department ? { department: u.department } : {}),
    ...(u.manager ? { managerId: u.manager.id } : {}),
    ...overrides,
  };
}

beforeAll(async () => {
  t = await createTestApp();
  a = await createTenantFixture(t.prisma);
  staffEmail = `asha@${a.slug}.test`;
  directorEmail = `dev@${a.slug}.test`;
  [admin, guard] = await Promise.all([token(a.admin.email), token(a.guard.email)]);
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
  await retireFixtures(t.prisma, a);
  await t.app.close();
});

describe('option lists', () => {
  it('GET /admin/roles lists the assignable roles, HOST included', async () => {
    const res = await get('/admin/roles');
    expect(res.status).toBe(200);
    const codes = (res.body as RoleOption[]).map((r) => r.code).sort();
    expect(codes).toEqual(['ADMIN', 'GUARD', 'HOST']);
  });
});

describe('users', () => {
  let staff: AdminUser;

  it('creates a user who signs in with the email or the mobile, and never returns a secret', async () => {
    const res = await post('/admin/users', {
      name: STAFF_NAME,
      email: staffEmail.toUpperCase(),
      phone: `+91 ${STAFF_PHONE}`,
      password: STAFF_PASSWORD,
      roleId: guardRoleId,
      siteIds: [a.siteId, a.siteId],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    staff = res.body as AdminUser;
    expect(staff).toMatchObject({
      name: STAFF_NAME,
      email: staffEmail,
      phone: STAFF_PHONE,
      role: { code: 'GUARD' },
      isActive: true,
      hasPassword: true,
      isLocked: false,
      receivesVisitors: false,
      employeeId: null,
    });
    expect(staff.sites.map((s) => s.code)).toEqual(['HQ']);
    expect(JSON.stringify(res.body)).not.toMatch(/argon2|Hash|Gate2026/);

    expect((await signIn(staffEmail, STAFF_PASSWORD)).status).toBe(200);
    expect((await signIn(STAFF_PHONE, STAFF_PASSWORD)).status).toBe(200);
    expect((await signIn(`+91-${STAFF_PHONE}`, STAFF_PASSWORD)).status).toBe(200);
  });

  it('validation: a password needs an email or a mobile; nobody without any identifier', async () => {
    const noId = await post('/admin/users', {
      name: 'No Body',
      password: STAFF_PASSWORD,
      roleId: guardRoleId,
      siteIds: [a.siteId],
    });
    expect([noId.status, noId.body.code]).toEqual([400, 'VALIDATION_FAILED']);
  });

  it('409 EMAIL_TAKEN and PHONE_TAKEN (also in another spelling of the mobile)', async () => {
    const base = { name: 'Dup Person', roleId: guardRoleId, siteIds: [a.siteId] };
    const email = await post('/admin/users', { ...base, email: staffEmail });
    expect([email.status, email.body.code]).toEqual([409, 'EMAIL_TAKEN']);
    const phone = await post('/admin/users', { ...base, phone: `0${STAFF_PHONE}` });
    expect([phone.status, phone.body.code]).toEqual([409, 'PHONE_TAKEN']);
  });

  it('400 SITE_NOT_FOUND for a foreign site', async () => {
    const res = await post('/admin/users', {
      name: 'Far Away',
      email: `far@${a.slug}.test`,
      roleId: guardRoleId,
      siteIds: ['0193f5d2-7c1a-7b3e-9f00-0000000000ff'],
    });
    expect([res.status, res.body.code]).toEqual([400, 'SITE_NOT_FOUND']);
  });

  it('a user without a password exists but cannot sign in', async () => {
    const email = `nopass@${a.slug}.test`;
    const res = await post('/admin/users', {
      name: 'No Password',
      email,
      roleId: guardRoleId,
      siteIds: [a.siteId],
    });
    expect(res.status).toBe(201);
    expect((res.body as AdminUser).hasPassword).toBe(false);
    expect((await signIn(email, 'anything-at-all-1')).status).toBe(401);
  });

  it('the list filters by search, role, state and receives visitors', async () => {
    const all = (await get('/admin/users')).body as AdminUserListResponse;
    // The fixture HOST user is listed too (one list, ADR-041).
    expect(all.items.some((u) => u.id === a.host.id && u.receivesVisitors)).toBe(true);
    const byRole = (await get(`/admin/users?roleId=${guardRoleId}`)).body as AdminUserListResponse;
    expect(byRole.items.every((u) => u.role.code === 'GUARD')).toBe(true);
    const byPhone = (await get(`/admin/users?search=${STAFF_PHONE}`)).body as AdminUserListResponse;
    expect(byPhone.items.map((u) => u.id)).toEqual([staff.id]);
    const hosts = (await get('/admin/users?receivesVisitors=true')).body as AdminUserListResponse;
    expect(hosts.items.map((u) => u.id)).toEqual([a.host.id]);
  });

  it('PUT changes role and sites; removing email and mobile clears the password', async () => {
    const moved = await put(
      `/admin/users/${staff.id}`,
      asBody(staff, { siteIds: [a.siteId, branchSiteId] }),
    );
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect((moved.body as AdminUser).sites).toHaveLength(2);

    const email = `temp@${a.slug}.test`;
    const temp = (
      await post('/admin/users', {
        name: 'Temp Person',
        email,
        password: STAFF_PASSWORD,
        roleId: guardRoleId,
        siteIds: [a.siteId],
      })
    ).body as AdminUser;
    const noIds = await put(`/admin/users/${temp.id}`, {
      name: 'Temp Person',
      roleId: guardRoleId,
      siteIds: [a.siteId],
    });
    // Neither an identifier nor "receives visitors": refused by the schema.
    expect(noIds.status).toBe(400);
    const host = await put(`/admin/users/${temp.id}`, {
      name: 'Temp Person',
      roleId: guardRoleId,
      siteIds: [a.siteId],
      receivesVisitors: true,
    });
    expect(host.status, JSON.stringify(host.body)).toBe(200);
    expect(host.body).toMatchObject({ hasPassword: false, receivesVisitors: true, email: null });
    expect((await signIn(email, STAFF_PASSWORD)).status).toBe(401);
    const pw = await post(`/admin/users/${temp.id}/password`, { password: NEW_PASSWORD });
    expect([pw.status, pw.body.code]).toEqual([400, 'PASSWORD_NEEDS_EMAIL']);
  });

  it('409 CANNOT_MODIFY_SELF: own deactivation and own role change', async () => {
    const off = await post(`/admin/users/${a.admin.id}/status`, { isActive: false });
    expect([off.status, off.body.code]).toEqual([409, 'CANNOT_MODIFY_SELF']);
    const self = ((await get(`/admin/users?search=${a.admin.email}`)).body as AdminUserListResponse)
      .items[0] as AdminUser;
    const role = await put(`/admin/users/${a.admin.id}`, asBody(self, { roleId: guardRoleId }));
    expect([role.status, role.body.code]).toEqual([409, 'CANNOT_MODIFY_SELF']);
  });

  it('deactivation ends sessions: access token, refresh and login all fail', async () => {
    const login = await signIn(staffEmail, STAFF_PASSWORD);
    expect(login.status).toBe(200);
    const access = (login.body as { accessToken: string }).accessToken;
    const cookie = refreshCookie(login);
    expect((await get('/me', access)).status).toBe(200);

    const off = await post(`/admin/users/${staff.id}/status`, { isActive: false });
    expect(off.status).toBe(200);
    expect((off.body as AdminUser).isActive).toBe(false);
    expect((await get('/me', access)).status).toBe(401);
    const refresh = await request(t.http)
      .post(api('/auth/refresh'))
      .set('Cookie', cookieHeader(cookie?.value ?? ''));
    expect(refresh.status).toBe(401);
    expect((await signIn(staffEmail, STAFF_PASSWORD)).status).toBe(401);

    const on = await post(`/admin/users/${staff.id}/status`, { isActive: true });
    expect(on.status).toBe(200);
    expect((await signIn(staffEmail, STAFF_PASSWORD)).status).toBe(200);
  });

  it('password reset: the old password and session fail, the new password works', async () => {
    const login = await signIn(staffEmail, STAFF_PASSWORD);
    const access = (login.body as { accessToken: string }).accessToken;
    const res = await post(`/admin/users/${staff.id}/password`, { password: NEW_PASSWORD });
    expect(res.status).toBe(204);
    expect((await get('/me', access)).status).toBe(401);
    expect((await signIn(staffEmail, STAFF_PASSWORD)).status).toBe(401);
    expect((await signIn(STAFF_PHONE, NEW_PASSWORD)).status).toBe(200);
    const weak = await post(`/admin/users/${staff.id}/password`, { password: 'short' });
    expect(weak.status).toBe(400);
  });

  it('unlock clears the growing delay after failed logins (ADR-047)', async () => {
    for (let i = 0; i < 5; i += 1) await signIn(staffEmail, 'wrong-password-1');
    // An attacker kept going: the wait is at its cap (the first wait alone is only 1 s).
    await t.prisma.user.update({
      where: { id: staff.id },
      data: { lockedUntil: new Date(Date.now() + 5 * 60_000) },
    });
    const held = await signIn(staffEmail, NEW_PASSWORD);
    expect(held.status).toBe(429);
    expect(held.body.code).toBe('LOGIN_DELAYED');
    const listed = (await get(`/admin/users?search=${staffEmail}`)).body as AdminUserListResponse;
    expect(listed.items[0]?.isLocked).toBe(true);
    expect((await post(`/admin/users/${staff.id}/unlock`, {})).status).toBe(204);
    expect((await signIn(staffEmail, NEW_PASSWORD)).status).toBe(200);
  });
});

describe('"Receives visitors"', () => {
  let host: AdminUser;
  let director: AdminUser;

  it('the HOST role forces it: host record with a made-up code, in the picker', async () => {
    const res = await post('/admin/users', {
      name: HOST_NAME,
      phone: HOST_PHONE,
      password: STAFF_PASSWORD,
      roleId: hostRoleId,
      siteIds: [a.siteId],
      receivesVisitors: false,
      department: HOST_DEPARTMENT,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    host = res.body as AdminUser;
    expect(host).toMatchObject({
      receivesVisitors: true,
      department: HOST_DEPARTMENT,
      homeSite: { id: a.siteId },
    });
    expect(host.employeeCode).toMatch(/^H-[0-9A-F]{8}$/);
    expect(await pickerCodes(HOST_NAME)).toEqual([host.employeeCode]);
    const me = await get('/me', await token(HOST_PHONE, STAFF_PASSWORD));
    expect(me.body).toMatchObject({ role: { code: 'HOST' }, employeeId: host.employeeId });
  });

  it('409 EMPLOYEE_CODE_TAKEN for a code another host has', async () => {
    const res = await post('/admin/users', {
      name: 'Code Clash',
      email: `clash@${a.slug}.test`,
      roleId: hostRoleId,
      siteIds: [a.siteId],
      employeeCode: 'e001',
    });
    expect([res.status, res.body.code]).toEqual([409, 'EMPLOYEE_CODE_TAKEN']);
  });

  it('a director (ADMIN + receives visitors) has admin permissions and the employeeId on /me', async () => {
    const res = await post('/admin/users', {
      name: DIRECTOR_NAME,
      email: directorEmail,
      phone: DIRECTOR_PHONE,
      password: STAFF_PASSWORD,
      roleId: adminRoleId,
      siteIds: [a.siteId, branchSiteId],
      receivesVisitors: true,
      employeeCode: 'd001',
      homeSiteId: a.siteId,
      managerId: a.host.employeeId,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    director = res.body as AdminUser;
    expect(director).toMatchObject({
      employeeCode: 'D001',
      receivesVisitors: true,
      canApprove: true,
      homeSite: { id: a.siteId },
      manager: { id: a.host.employeeId },
    });
    const me = await get('/me', await token(directorEmail, STAFF_PASSWORD));
    expect(me.body.employeeId).toBe(director.employeeId);
    expect(me.body.permissions).toEqual(expect.arrayContaining(['user.manage', 'approval.decide']));
  });

  it('manager checks: unknown → 400, a cycle → 400', async () => {
    const unknown = await put(
      `/admin/users/${director.id}`,
      asBody(director, { managerId: '0193f5d2-7c1a-7b3e-9f00-0000000000ee' }),
    );
    expect([unknown.status, unknown.body.code]).toEqual([400, 'MANAGER_NOT_FOUND']);
    // The director reports to the fixture host, so the fixture host cannot report to them.
    const listed = (await get(`/admin/users?search=${a.host.email}`)).body as AdminUserListResponse;
    const fixtureHost = listed.items[0] as AdminUser;
    const cycle = await put(
      `/admin/users/${a.host.id}`,
      asBody(fixtureHost, { managerId: director.employeeId }),
    );
    expect([cycle.status, cycle.body.code]).toEqual([400, 'MANAGER_CYCLE']);
    // No manager for the rest of the run.
    const reset = await put(
      `/admin/users/${director.id}`,
      asBody(director, { managerId: undefined }),
    );
    expect(reset.status).toBe(200);
    director = reset.body as AdminUser;
    expect(director.manager).toBeNull();
  });

  it('off deactivates the host record (kept, out of the picker, no employeeId); on restores it', async () => {
    const off = await put(
      `/admin/users/${director.id}`,
      asBody(director, { receivesVisitors: false }),
    );
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body).toMatchObject({ receivesVisitors: false, employeeId: director.employeeId });
    expect(await pickerCodes('D001')).toEqual([]);
    const record = await t.prisma.employee.findUnique({ where: { id: director.employeeId ?? '' } });
    expect(record?.isActive).toBe(false);
    const me = await get('/me', await token(directorEmail, STAFF_PASSWORD));
    expect(me.body.employeeId).toBeUndefined();

    const on = await put(
      `/admin/users/${director.id}`,
      asBody(director, { receivesVisitors: true }),
    );
    expect(on.status).toBe(200);
    expect((on.body as AdminUser).employeeId).toBe(director.employeeId);
    expect(await pickerCodes('D001')).toEqual(['D001']);
  });

  it('deactivating a host user takes them out of the picker; reactivating a HOST restores them', async () => {
    expect((await post(`/admin/users/${host.id}/status`, { isActive: false })).status).toBe(200);
    expect(await pickerCodes(HOST_NAME)).toEqual([]);
    expect((await post(`/admin/users/${host.id}/status`, { isActive: true })).status).toBe(200);
    expect(await pickerCodes(HOST_NAME)).toEqual([host.employeeCode]);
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
      STAFF_NAME,
      STAFF_PHONE,
      HOST_NAME,
      HOST_PHONE,
      HOST_DEPARTMENT,
      DIRECTOR_NAME,
      DIRECTOR_PHONE,
      staffEmail,
      directorEmail,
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

  it('a guard gets 403 on the admin routes; the old employee and PIN routes are gone', async () => {
    expect((await get('/admin/users', guard)).status).toBe(403);
    expect((await get('/admin/roles', guard)).status).toBe(403);
    expect((await get('/admin/sites', guard)).status).toBe(403);
    const status = await post(`/admin/users/${a.admin.id}/status`, { isActive: false }, guard);
    expect(status.status).toBe(403);
    expect((await get('/admin/employees')).status).toBe(404);
    expect((await post(`/admin/users/${a.admin.id}/pin`, { pin: '1234' })).status).toBe(404);
  });
});
