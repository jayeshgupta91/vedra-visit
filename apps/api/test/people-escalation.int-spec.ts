/**
 * @file test/people-escalation.int-spec.ts
 * @module api/test
 *
 * Integration tests of "no escalation" in people administration against entrygate_test:
 *   - a custom role with `user.manage` can neither give a role with permissions it lacks nor
 *     edit, reset, deactivate or unlock a user who has one (403 CANNOT_GRANT_PERMISSION, denied
 *     SECURITY.PERMISSION_DENIED); users within its reach work as before;
 *   - nobody adds sites to their own account except an ADMIN (403 FORBIDDEN);
 *   - the last active ADMIN is neither demoted nor deactivated (409 LAST_ACTIVE_ADMIN), also when
 *     two administrators deactivate each other at the same moment;
 *   - the employee import leaves the user of a stronger role and SUPER_ADMIN alone but still
 *     updates the host record; for an ADMIN it works as before.
 */
import type { AdminUser, AdminUserListResponse, EmployeeImportResult } from '@entrygate/shared';
import request from 'supertest';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FIXTURE_PASSWORD,
  type TenantFixture,
  type TestApp,
  auditRows,
  createTenantFixture,
  createTestApp,
  retireFixtures,
} from './helpers.js';

let t: TestApp;
let a: TenantFixture;
let admin: string;
/** User with the custom PEOPLE role: user.manage, but none of ADMIN's or HOST's permissions. */
let people: string;
let peopleUser: AdminUser;
let clerkRoleId: string;
let branchSiteId: string;
const roleIds: Record<string, string> = {};

const api = (path: string) => `/api/v1${path}`;
const send = (method: 'post' | 'put', path: string, body: object, token: string) =>
  request(t.http)
    [method](api(path))
    .set({ Authorization: `Bearer ${token}` })
    .send(body);

async function login(email: string, password = FIXTURE_PASSWORD): Promise<string> {
  const res = await request(t.http).post(api('/auth/login')).send({ email, password });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

async function makeRole(code: string, permissions: string[]): Promise<string> {
  const res = await send('post', '/admin/roles', { code, name: code, permissions }, admin);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return (res.body as { id: string }).id;
}

let seq = 0;
async function makeUser(roleId: string, token = admin, siteIds = [a.siteId]) {
  seq += 1;
  return send(
    'post',
    '/admin/users',
    {
      name: `Person ${seq}`,
      email: `person${seq}@${a.slug}.test`,
      password: 'People2026secure',
      roleId,
      siteIds,
    },
    token,
  );
}

const body = (u: AdminUser, overrides: Record<string, unknown> = {}) => ({
  name: u.name,
  email: u.email,
  roleId: u.role.id,
  siteIds: u.sites.map((s) => s.id),
  receivesVisitors: u.receivesVisitors,
  ...overrides,
});

/** The fixture admin as the API returns it. */
async function adminUser(): Promise<AdminUser> {
  const res = await request(t.http)
    .get(api(`/admin/users?search=${encodeURIComponent(a.admin.email)}`))
    .set({ Authorization: `Bearer ${admin}` });
  const found = (res.body as AdminUserListResponse).items.find((u) => u.id === a.admin.id);
  if (!found) throw new Error('fixture admin not listed');
  return found;
}

beforeAll(async () => {
  t = await createTestApp();
  a = await createTenantFixture(t.prisma);
  admin = await login(a.admin.email);
  for (const r of await t.prisma.role.findMany({ where: { tenantId: a.tenantId } }))
    roleIds[r.code] = r.id;
  branchSiteId = (
    await t.prisma.site.findFirstOrThrow({ where: { tenantId: a.tenantId, code: 'B2' } })
  ).id;
  const peopleRoleId = await makeRole('PEOPLE', ['user.manage', 'visit.view']);
  clerkRoleId = await makeRole('CLERK', ['visit.view']);
  peopleUser = (await makeUser(peopleRoleId)).body as AdminUser;
  people = await login(peopleUser.email ?? '', 'People2026secure');
});

afterAll(async () => {
  await t.audit.flushAccess();
  await retireFixtures(t.prisma, a);
  await t.app.close();
});

describe('a user manager who is not an administrator', () => {
  it('cannot give a stronger role, to a new or an existing user', async () => {
    const created = await makeUser(roleIds.ADMIN ?? '', people);
    expect([created.status, created.body.code]).toEqual([403, 'CANNOT_GRANT_PERMISSION']);
    expect((created.body.details as { permissions: string[] }).permissions).toContain(
      'config.manage',
    );
    const promote = await send(
      'put',
      `/admin/users/${peopleUser.id}`,
      body(peopleUser, { roleId: roleIds.ADMIN }),
      people,
    );
    // Their own role is refused earlier, as before.
    expect(promote.status).toBe(409);
    const clerk = (await makeUser(clerkRoleId)).body as AdminUser;
    const res = await send(
      'put',
      `/admin/users/${clerk.id}`,
      body(clerk, { roleId: roleIds.ADMIN }),
      people,
    );
    expect([res.status, res.body.code]).toEqual([403, 'CANNOT_GRANT_PERMISSION']);
  });

  it('cannot edit, reset, deactivate or unlock an administrator', async () => {
    const target = await adminUser();
    for (const [method, path, payload] of [
      ['put', '', body(target, { email: 'taken-over@example.com' })],
      ['post', '/password', { password: 'Hacked2026secure' }],
      ['post', '/status', { isActive: false }],
      ['post', '/unlock', {}],
    ] as const) {
      const res = await send(method, `/admin/users/${target.id}${path}`, payload, people);
      expect([path, res.status, res.body.code]).toEqual([path, 403, 'CANNOT_GRANT_PERMISSION']);
    }
    // Nothing changed: the administrator still signs in.
    await login(a.admin.email);
    const denied = (await auditRows(t.prisma, a.tenantId)).filter(
      (r) => r.action === 'SECURITY.PERMISSION_DENIED' && r.entityId === target.id,
    );
    expect(denied).toHaveLength(4);
    expect(denied[0]).toMatchObject({
      outcome: 'DENIED',
      actorUserId: peopleUser.id,
      meta: { reason: 'CANNOT_GRANT_PERMISSION' },
    });
  });

  it('still manages users within reach', async () => {
    const created = await makeUser(clerkRoleId, people);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const clerk = created.body as AdminUser;
    const path = `/admin/users/${clerk.id}`;
    expect((await send('put', path, body(clerk, { name: 'Renamed' }), people)).status).toBe(200);
    expect(
      (await send('post', `${path}/password`, { password: 'Other2026secure' }, people)).status,
    ).toBeLessThan(300);
    expect((await send('post', `${path}/status`, { isActive: false }, people)).status).toBe(200);
    expect((await send('post', `${path}/status`, { isActive: true }, people)).status).toBe(200);
  });

  it('cannot add sites to the own account, but can save it otherwise', async () => {
    const path = `/admin/users/${peopleUser.id}`;
    const wider = await send(
      'put',
      path,
      body(peopleUser, { siteIds: [a.siteId, branchSiteId] }),
      people,
    );
    expect([wider.status, wider.body.code]).toEqual([403, 'FORBIDDEN']);
    expect((await send('put', path, body(peopleUser, { name: 'New Name' }), people)).status).toBe(
      200,
    );
    // An administrator may do it for them.
    expect(
      (await send('put', path, body(peopleUser, { siteIds: [a.siteId, branchSiteId] }), admin))
        .status,
    ).toBe(200);
    expect((await send('put', path, body(peopleUser), admin)).status).toBe(200);
  });
});

describe('the last active administrator', () => {
  it('is neither demoted nor deactivated; with a second one both work', async () => {
    // PEOPLE_PLUS holds every permission of ADMIN, so only the last-admin rule can stop it.
    const all = await t.prisma.rolePermission.findMany({
      where: { tenantId: a.tenantId, roleId: roleIds.ADMIN },
    });
    const plusRoleId = await makeRole(
      'PEOPLE_PLUS',
      all.map((p) => p.permission),
    );
    const plusUser = (await makeUser(plusRoleId)).body as AdminUser;
    const plus = await login(plusUser.email ?? '', 'People2026secure');
    const target = await adminUser();
    const off = await send('post', `/admin/users/${target.id}/status`, { isActive: false }, plus);
    expect([off.status, off.body.code]).toEqual([409, 'LAST_ACTIVE_ADMIN']);
    const demote = await send(
      'put',
      `/admin/users/${target.id}`,
      body(target, { roleId: clerkRoleId }),
      plus,
    );
    expect([demote.status, demote.body.code]).toEqual([409, 'LAST_ACTIVE_ADMIN']);

    const second = (await makeUser(roleIds.ADMIN ?? '')).body as AdminUser;
    expect(
      (await send('post', `/admin/users/${second.id}/status`, { isActive: false }, admin)).status,
    ).toBe(200);
    // Reactivating never needs another administrator.
    expect(
      (await send('post', `/admin/users/${second.id}/status`, { isActive: true }, admin)).status,
    ).toBe(200);
    expect(
      (await send('put', `/admin/users/${second.id}`, body(second, { roleId: clerkRoleId }), admin))
        .status,
    ).toBe(200);
  });

  it('survives two administrators deactivating each other at once', async () => {
    const second = (await makeUser(roleIds.ADMIN ?? '')).body as AdminUser;
    const secondToken = await login(second.email ?? '', 'People2026secure');
    const [x, y] = await Promise.all([
      send('post', `/admin/users/${second.id}/status`, { isActive: false }, admin),
      send('post', `/admin/users/${a.admin.id}/status`, { isActive: false }, secondToken),
    ]);
    const left = await t.prisma.user.findMany({
      where: { tenantId: a.tenantId, isActive: true, role: { code: 'ADMIN' } },
    });
    expect([x.status, y.status]).toContain(200);
    expect(left.length).toBe(1);
    // Restore the fixture admin for the next tests.
    await t.prisma.user.update({ where: { id: a.admin.id }, data: { isActive: true } });
    admin = await login(a.admin.email);
  });
});

describe('employee import', () => {
  const importRow = (row: Record<string, unknown>, token: string) =>
    send('post', '/admin/employees/import', { mode: 'upsert', dryRun: false, rows: [row] }, token);

  /** An employee with a linked user of the given role. */
  async function linked(code: string, roleId: string): Promise<string> {
    const employeeId = uuidv7();
    const userId = uuidv7();
    await t.prisma.employee.create({
      data: {
        id: employeeId,
        tenantId: a.tenantId,
        code,
        name: 'Before',
        siteId: a.siteId,
        isActive: false,
      },
    });
    await t.prisma.user.create({
      data: {
        id: userId,
        tenantId: a.tenantId,
        name: 'Before',
        email: `${code.toLowerCase()}@${a.slug}.test`,
        employeeCode: code,
        employeeId,
        roleId,
        siteIds: [a.siteId],
        isActive: false,
      },
    });
    return userId;
  }
  const row = (code: string) => ({
    code,
    name: 'After',
    email: `attacker-${code.toLowerCase()}@${a.slug}.test`,
    siteCode: 'B2',
  });
  const user = (id: string) => t.prisma.user.findUniqueOrThrow({ where: { id } });

  it('leaves the user of a stronger role and SUPER_ADMIN alone, updates the host record', async () => {
    const superRole = uuidv7();
    await t.prisma.role.create({
      data: {
        id: superRole,
        tenantId: a.tenantId,
        code: 'SUPER_ADMIN',
        name: 'Operator',
        isSystem: true,
      },
    });
    for (const [code, roleId, token] of [
      ['D001', roleIds.ADMIN ?? '', people],
      ['D002', superRole, admin],
    ] as const) {
      const id = await linked(code, roleId);
      const before = await user(id);
      const res = await importRow(row(code), token);
      expect((res.body as EmployeeImportResult).applied, JSON.stringify(res.body)).toBe(true);
      expect(await user(id)).toEqual(before);
      const employee = await t.prisma.employee.findFirstOrThrow({
        where: { tenantId: a.tenantId, code },
      });
      expect(employee).toMatchObject({ name: 'After', siteId: branchSiteId, isActive: true });
    }
    const imports = (await auditRows(t.prisma, a.tenantId)).filter(
      (r) => r.action === 'ADMIN.EMPLOYEES_IMPORTED',
    );
    expect(imports.map((r) => (r.meta as { usersSkipped?: number }).usersSkipped)).toEqual([1, 1]);
  });

  it('updates and re-activates the same kind of user for an administrator, as before', async () => {
    const id = await linked('D003', roleIds.ADMIN ?? '');
    expect((await importRow(row('D003'), admin)).status).toBe(200);
    expect(await user(id)).toMatchObject({
      name: 'After',
      email: `attacker-d003@${a.slug}.test`,
      isActive: true,
      siteIds: [branchSiteId],
    });
  });

  it('does not let the importer reach another site through their own row', async () => {
    const employeeId = uuidv7();
    await t.prisma.employee.create({
      data: { id: employeeId, tenantId: a.tenantId, code: 'D004', name: 'Me', siteId: a.siteId },
    });
    await t.prisma.user.update({
      where: { id: peopleUser.id },
      data: { employeeId, employeeCode: 'D004' },
    });
    const res = await importRow({ code: 'D004', name: 'Me Again', siteCode: 'B2' }, people);
    expect((res.body as EmployeeImportResult).applied, JSON.stringify(res.body)).toBe(true);
    expect(await user(peopleUser.id)).toMatchObject({ name: 'Me Again', siteIds: [a.siteId] });
  });
});
