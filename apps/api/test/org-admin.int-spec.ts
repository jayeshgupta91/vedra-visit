/**
 * @file test/org-admin.int-spec.ts
 * @module api/test
 *
 * Integration tests of the organisation set-up screens (ADR-027, contracts/org-admin.ts)
 * against entrygate_test, on fresh tenants per run:
 *   - sites & gates: tree, create/update, every 409 rule (code taken, last active gate, last
 *     active site, site with visitors inside), invalid time zone; an inactive gate (or a gate of
 *     an inactive site) is hidden from `GET /gates` and `GET /admin/sites`, refuses check-in
 *     with 409 GATE_INACTIVE, yet the device can still load `GET /gates` to pick another;
 *   - roles: catalogue, list, create/update/delete rules (ROLE_LOCKED, ROLE_IS_SYSTEM,
 *     ROLE_IN_USE, reserved and taken codes, unknown permissions), no escalation (a user with
 *     user.manage but not config.manage cannot grant config.manage, can still remove), a
 *     custom-role user signs in and uses exactly its permissions, and a permission change
 *     applies on that user's next request;
 *   - "Import users" (ADR-041): dryRun writes nothing, cross-row errors (codes, emails, mobiles),
 *     all-or-nothing apply, every row becomes a HOST user without a password plus its host
 *     record, create vs upsert, empty cells keep stored values, re-activation of record and
 *     user, IMPORT_TOO_LARGE, guards, one audit row per import with counts only;
 *   - an optional 2000-row timing run (`IMPORT_PERF=1`).
 */
import {
  type EmployeeImportResult,
  type GateAdmin,
  PERMISSION_CODES,
  type PermissionInfo,
  type RoleAdmin,
  type RoleAdminListResponse,
  type RoleOption,
  type SiteAdmin,
  type SiteOption,
  type SiteTreeResponse,
  type VisitorType,
} from '@entrygate/shared';
import request from 'supertest';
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
let perf: TenantFixture;
let admin: string;
let guard: string;
let guest: VisitorType;
let branchSiteId: string;

const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

// Personal values of this file; none may appear in an audit row.
const PERSONAL = [
  'Meera Iyer',
  'Meera I. Iyer',
  'Arjun Rao',
  'Farah Khan',
  'Vikram Sethi',
  '9811100001',
  '9811100002',
  'farah@',
  'Logistics',
];

async function login(email: string, password = FIXTURE_PASSWORD): Promise<string> {
  const res = await request(t.http).post(api('/auth/login')).send({ email, password });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

const get = (path: string, token = admin) => request(t.http).get(api(path)).set(bearer(token));
const post = (path: string, body: object, token = admin) =>
  request(t.http).post(api(path)).set(bearer(token)).send(body);
const put = (path: string, body: object, token = admin) =>
  request(t.http).put(api(path)).set(bearer(token)).send(body);
const del = (path: string, token = admin) => request(t.http).delete(api(path)).set(bearer(token));

function checkIn(token: string, gateId: string, mobile: string) {
  return request(t.http).post(api('/visits')).set(bearer(token)).set('x-gate-id', gateId).send({
    visitorTypeId: guest.id,
    mobile,
    fullName: 'Gate Visitor',
    hostEmployeeId: a.host.employeeId,
    purpose: 'Meeting',
    customData: {},
    formVersionId: guest.form.versionId,
    consent: true,
  });
}

async function tree(): Promise<SiteAdmin[]> {
  const res = await get('/admin/sites/tree');
  expect(res.status).toBe(200);
  return (res.body as SiteTreeResponse).items;
}

async function gateIds(token = guard, gateHeader?: string): Promise<string[]> {
  const req = get('/gates', token);
  if (gateHeader) void req.set('x-gate-id', gateHeader);
  const res = await req;
  expect(res.status).toBe(200);
  return (res.body as { items: { id: string }[] }).items.map((g) => g.id);
}

async function roles(): Promise<RoleAdmin[]> {
  const res = await get('/admin/roles/all');
  expect(res.status).toBe(200);
  return (res.body as RoleAdminListResponse).items;
}

function importRows(body: {
  mode: 'create' | 'upsert';
  dryRun: boolean;
  rows: Record<string, string>[];
}) {
  return post('/admin/employees/import', body);
}

beforeAll(async () => {
  t = await createTestApp();
  a = await createTenantFixture(t.prisma);
  perf = await createTenantFixture(t.prisma);
  [admin, guard] = await Promise.all([login(a.admin.email), login(a.guard.email)]);
  const branch = await t.prisma.site.findFirst({ where: { tenantId: a.tenantId, code: 'B2' } });
  branchSiteId = branch?.id ?? '';
  // The guard also works at the branch, so the branch gate shows in their picker.
  await t.prisma.user.update({
    where: { id: a.guard.id },
    data: { siteIds: [a.siteId, branchSiteId] },
  });

  const created = await post('/admin/visitor-types', {
    code: 'GUEST',
    name: 'Guest',
    color: '#1677FF',
    requiresApproval: false,
    photoRequired: false,
    maxDurationMinutes: 240,
    isActive: true,
    sortOrder: 10,
  });
  expect(created.status).toBe(201);
  const published = await put(`/admin/visitor-types/${(created.body as VisitorType).id}/form`, {
    definition: { consentText: 'I consent.', fields: [] },
  });
  expect(published.status).toBe(200);
  guest = published.body as VisitorType;
});

afterAll(async () => {
  await t.audit.flushAccess();
  await retireFixtures(t.prisma, a, perf);
  await t.app.close();
});

/* ---------------------------------------------------------------------------- sites & gates -- */

describe('sites & gates', () => {
  let warehouse: SiteAdmin;
  let dockGate: GateAdmin;
  let yardGate: GateAdmin;

  it('lists every site with gates and counts; guards are refused', async () => {
    const items = await tree();
    const hq = items.find((s) => s.code === 'HQ');
    expect(hq?.gates.map((g) => g.code)).toEqual(['G1']);
    expect(hq?.employeeCount).toBe(1);
    expect(hq?.activeVisitCount).toBe(0);
    expect(items.map((s) => s.code).sort()).toEqual(['B2', 'HQ']);
    expect((await get('/admin/sites/tree', guard)).status).toBe(403);
    expect(
      (await post('/admin/sites', { code: 'X', name: 'Nope', timezone: 'UTC' }, guard)).status,
    ).toBe(403);
  });

  it('creates a site; code taken → 409, bad time zone → 400', async () => {
    const res = await post('/admin/sites', {
      code: 'wh',
      name: 'Warehouse',
      address: '12 Dock Road',
      timezone: 'Asia/Kolkata',
    });
    expect(res.status).toBe(201);
    warehouse = res.body as SiteAdmin;
    expect(warehouse).toMatchObject({ code: 'WH', isActive: true, gates: [], employeeCount: 0 });

    const dup = await post('/admin/sites', { code: 'HQ', name: 'Again', timezone: 'UTC' });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('SITE_CODE_TAKEN');
    const tz = await post('/admin/sites', { code: 'MB', name: 'Moon Base', timezone: 'Mars/Base' });
    expect(tz.status).toBe(400);
    expect(tz.body.code).toBe('INVALID_TIMEZONE');
  });

  it('updates name and time zone (code fixed); invalid zone → 400; unknown → 404', async () => {
    const res = await put(`/admin/sites/${warehouse.id}`, {
      name: 'Central Warehouse',
      timezone: 'Asia/Dubai',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      code: 'WH',
      name: 'Central Warehouse',
      timezone: 'Asia/Dubai',
      address: null,
    });
    const bad = await put(`/admin/sites/${warehouse.id}`, {
      name: 'Central Warehouse',
      timezone: '+05:30',
    });
    expect(bad.body.code).toBe('INVALID_TIMEZONE');
    const missing = await put('/admin/sites/0190a0a0-0000-7000-8000-000000000000', {
      name: 'Nowhere',
      timezone: 'UTC',
    });
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('SITE_NOT_FOUND');
  });

  it('creates gates; same code at the same site → 409, at another site → fine', async () => {
    const res = await post(`/admin/sites/${warehouse.id}/gates`, { code: 'g1', name: 'Dock Gate' });
    expect(res.status).toBe(201);
    dockGate = res.body as GateAdmin;
    expect(dockGate).toMatchObject({ code: 'G1', siteId: warehouse.id, isActive: true });
    const dup = await post(`/admin/sites/${warehouse.id}/gates`, { code: 'G1', name: 'Other' });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('GATE_CODE_TAKEN');
    const noSite = await post('/admin/sites/0190a0a0-0000-7000-8000-000000000000/gates', {
      code: 'G9',
      name: 'Ghost',
    });
    expect(noSite.status).toBe(404);
    const renamed = await put(`/admin/gates/${dockGate.id}`, { name: 'Loading Dock Gate' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.name).toBe('Loading Dock Gate');
  });

  it('keeps one active gate per active site (409 LAST_ACTIVE_GATE)', async () => {
    const last = await post(`/admin/gates/${dockGate.id}/status`, { isActive: false });
    expect(last.status).toBe(409);
    expect(last.body.code).toBe('LAST_ACTIVE_GATE');
    yardGate = (await post(`/admin/sites/${warehouse.id}/gates`, { code: 'G2', name: 'Yard Gate' }))
      .body as GateAdmin;
    const ok = await post(`/admin/gates/${dockGate.id}/status`, { isActive: false });
    expect(ok.status).toBe(200);
    expect(ok.body.isActive).toBe(false);
    expect((await post(`/admin/gates/${yardGate.id}/status`, { isActive: false })).body.code).toBe(
      'LAST_ACTIVE_GATE',
    );
  });

  it('an inactive site may lose its last gate and disappears from the site picker', async () => {
    const off = await post(`/admin/sites/${warehouse.id}/status`, { isActive: false });
    expect(off.status).toBe(200);
    expect(off.body.isActive).toBe(false);
    expect((await post(`/admin/gates/${yardGate.id}/status`, { isActive: false })).status).toBe(
      200,
    );
    const picker = (await get('/admin/sites')).body as SiteOption[];
    expect(picker.map((s) => s.code)).not.toContain('WH');
    // Still in the admin tree, with both gates.
    const wh = (await tree()).find((s) => s.code === 'WH');
    expect(wh?.gates.map((g) => [g.code, g.isActive])).toEqual([
      ['G1', false],
      ['G2', false],
    ]);
  });

  it('keeps one active site (409 LAST_ACTIVE_SITE)', async () => {
    expect((await post(`/admin/sites/${branchSiteId}/status`, { isActive: false })).status).toBe(
      200,
    );
    const last = await post(`/admin/sites/${a.siteId}/status`, { isActive: false });
    expect(last.status).toBe(409);
    expect(last.body.code).toBe('LAST_ACTIVE_SITE');
  });

  it('hides gates of an inactive site and refuses check-in through them', async () => {
    // The branch site is inactive now: its gate is gone from the picker…
    expect(await gateIds()).toEqual([a.gateId]);
    // …the device can still load the picker with the stale gate header…
    expect(await gateIds(guard, a.foreignGateId)).toEqual([a.gateId]);
    // …and check-in through it is refused.
    const res = await checkIn(guard, a.foreignGateId, '9700000001');
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('GATE_INACTIVE');
    expect((await post(`/admin/sites/${branchSiteId}/status`, { isActive: true })).status).toBe(
      200,
    );
    expect((await gateIds()).sort()).toEqual([a.gateId, a.foreignGateId].sort());
  });

  it('hides an inactive gate and refuses check-in through it (409 GATE_INACTIVE)', async () => {
    const side = (await post(`/admin/sites/${a.siteId}/gates`, { code: 'G3', name: 'Side Gate' }))
      .body as GateAdmin;
    expect(await gateIds()).toContain(side.id);
    expect((await post(`/admin/gates/${side.id}/status`, { isActive: false })).status).toBe(200);
    expect(await gateIds()).not.toContain(side.id);
    const refused = await checkIn(guard, side.id, '9700000002');
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('GATE_INACTIVE');
    // Reactivated, it works again.
    expect((await post(`/admin/gates/${side.id}/status`, { isActive: true })).status).toBe(200);
    expect((await checkIn(guard, side.id, '9700000003')).status).toBe(201);
  });

  it('a site with visitors inside cannot be deactivated (409 SITE_HAS_ACTIVE_VISITS)', async () => {
    const hq = (await tree()).find((s) => s.code === 'HQ');
    expect(hq?.activeVisitCount).toBeGreaterThanOrEqual(1);
    const res = await post(`/admin/sites/${a.siteId}/status`, { isActive: false });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SITE_HAS_ACTIVE_VISITS');
  });

  it('audited every write, without the address', async () => {
    const rows = (await auditRows(t.prisma, a.tenantId)).filter((r) =>
      r.action.match(/^ADMIN\.(SITE|GATE)_/),
    );
    const actions = new Set(rows.map((r) => r.action));
    for (const action of [
      'ADMIN.SITE_CREATED',
      'ADMIN.SITE_UPDATED',
      'ADMIN.SITE_DEACTIVATED',
      'ADMIN.SITE_REACTIVATED',
      'ADMIN.GATE_CREATED',
      'ADMIN.GATE_UPDATED',
      'ADMIN.GATE_DEACTIVATED',
      'ADMIN.GATE_REACTIVATED',
    ]) {
      expect(actions.has(action), action).toBe(true);
    }
    const created = rows.find((r) => r.action === 'ADMIN.SITE_CREATED');
    expect(JSON.stringify(created?.changes)).toContain('"[changed]"');
    for (const r of rows) expect(JSON.stringify(r.changes)).not.toContain('Dock Road');
  });
});

/* ---------------------------------------------------------------------- roles & permissions -- */

describe('roles & permissions', () => {
  let reception: RoleAdmin;
  let gatekeeper: RoleAdmin;
  let gatekeeperToken: string;
  let userAdminToken: string;

  it('serves the permission catalogue and every role', async () => {
    const res = await get('/admin/permissions');
    expect(res.status).toBe(200);
    const list = res.body as PermissionInfo[];
    expect(list.map((p) => p.code)).toEqual(PERMISSION_CODES);
    expect(list.find((p) => p.code === 'visit.checkin')).toMatchObject({ group: 'Visits' });
    const all = await roles();
    expect(all.find((r) => r.code === 'ADMIN')).toMatchObject({
      isSystem: true,
      isLocked: true,
      userCount: 1,
    });
    expect(all.find((r) => r.code === 'GUARD')?.isLocked).toBe(false);
    expect((await get('/admin/roles/all', guard)).status).toBe(403);
  });

  it('creates a custom role; taken, reserved and unknown → refused', async () => {
    const res = await post('/admin/roles', {
      code: 'reception desk',
      name: 'Reception',
      permissions: ['visit.view', 'visit.checkin', 'visit.view'],
    });
    expect(res.status).toBe(201);
    reception = res.body as RoleAdmin;
    expect(reception).toMatchObject({
      code: 'RECEPTION_DESK',
      isSystem: false,
      isLocked: false,
      permissions: ['visit.checkin', 'visit.view'],
      userCount: 0,
    });
    const taken = await post('/admin/roles', {
      code: 'RECEPTION_DESK',
      name: 'Again',
      permissions: [],
    });
    expect([taken.status, taken.body.code]).toEqual([409, 'ROLE_CODE_TAKEN']);
    const reserved = await post('/admin/roles', {
      code: 'HOST',
      name: 'Fake host',
      permissions: [],
    });
    expect([reserved.status, reserved.body.code]).toEqual([409, 'ROLE_CODE_TAKEN']);
    const unknown = await post('/admin/roles', {
      code: 'WEIRD',
      name: 'Weird',
      permissions: ['tenant.destroy'],
    });
    expect([unknown.status, unknown.body.code]).toEqual([400, 'UNKNOWN_PERMISSION']);
  });

  it('custom roles and HOST are offered on the user form; SUPER_ADMIN is not', async () => {
    const options = (await get('/admin/roles')).body as RoleOption[];
    const codes = options.map((r) => r.code);
    expect(codes).toContain('RECEPTION_DESK');
    expect(codes).toContain('HOST');
    expect(codes).not.toContain('SUPER_ADMIN');
  });

  it('ADMIN permissions are locked; its name may change; system roles cannot be deleted', async () => {
    const adminRole = (await roles()).find((r) => r.code === 'ADMIN') as RoleAdmin;
    const locked = await put(`/admin/roles/${adminRole.id}`, {
      name: adminRole.name,
      permissions: adminRole.permissions.filter((p) => p !== 'user.manage'),
    });
    expect([locked.status, locked.body.code]).toEqual([409, 'ROLE_LOCKED']);
    const renamed = await put(`/admin/roles/${adminRole.id}`, {
      name: 'Administrator',
      description: 'Runs the system',
      permissions: adminRole.permissions,
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body.name).toBe('Administrator');
    const guardRole = (await roles()).find((r) => r.code === 'GUARD') as RoleAdmin;
    const sys = await del(`/admin/roles/${guardRole.id}`);
    expect([sys.status, sys.body.code]).toEqual([409, 'ROLE_IS_SYSTEM']);
  });

  it('a custom role with only visit.checkin signs in and can check visitors in', async () => {
    gatekeeper = (
      await post('/admin/roles', {
        code: 'GATEKEEPER',
        name: 'Gatekeeper',
        permissions: ['visit.checkin'],
      })
    ).body as RoleAdmin;
    const email = `gatekeeper@${a.slug}.test`;
    const user = await post('/admin/users', {
      name: 'Gate Keeper',
      email,
      password: 'Keeper2026secure',
      roleId: gatekeeper.id,
      siteIds: [a.siteId],
    });
    expect(user.status, JSON.stringify(user.body)).toBe(201);
    gatekeeperToken = await login(email, 'Keeper2026secure');
    const me = await get('/me', gatekeeperToken);
    expect(me.body.role.code).toBe('GATEKEEPER');
    expect(me.body.permissions).toEqual(['visit.checkin']);
    expect((await checkIn(gatekeeperToken, a.gateId, '9700000010')).status).toBe(201);
    expect((await get('/visits', gatekeeperToken)).status).toBe(403);
    const inUse = await del(`/admin/roles/${gatekeeper.id}`);
    expect([inUse.status, inUse.body.code]).toEqual([409, 'ROLE_IN_USE']);
  });

  it('a permission change applies on the user’s next request (permissions are read per request)', async () => {
    const res = await put(`/admin/roles/${gatekeeper.id}`, {
      name: 'Gatekeeper',
      permissions: ['visit.checkin', 'visit.view'],
    });
    expect(res.status).toBe(200);
    expect((await get('/visits', gatekeeperToken)).status).toBe(200);
  });

  it('no escalation: a user manager without config.manage cannot grant it, but can remove', async () => {
    const userAdminRole = (
      await post('/admin/roles', {
        code: 'PEOPLE_ADMIN',
        name: 'People admin',
        permissions: ['user.manage', 'visit.view'],
      })
    ).body as RoleAdmin;
    const email = `people@${a.slug}.test`;
    expect(
      (
        await post('/admin/users', {
          name: 'People Admin',
          email,
          password: 'People2026secure',
          roleId: userAdminRole.id,
          siteIds: [a.siteId],
        })
      ).status,
    ).toBe(201);
    userAdminToken = await login(email, 'People2026secure');

    const create = await post(
      '/admin/roles',
      { code: 'SNEAKY', name: 'Sneaky', permissions: ['visit.view', 'config.manage'] },
      userAdminToken,
    );
    expect([create.status, create.body.code]).toEqual([403, 'CANNOT_GRANT_PERMISSION']);
    expect(create.body.details).toEqual({ permissions: ['config.manage'] });
    const grant = await put(
      `/admin/roles/${userAdminRole.id}`,
      { name: 'People admin', permissions: ['user.manage', 'visit.view', 'config.manage'] },
      userAdminToken,
    );
    expect([grant.status, grant.body.code]).toEqual([403, 'CANNOT_GRANT_PERMISSION']);
    // Removing a permission the role has is fine, even one the actor lacks.
    const remove = await put(
      `/admin/roles/${reception.id}`,
      { name: 'Reception', permissions: ['visit.view'] },
      userAdminToken,
    );
    expect(remove.status).toBe(200);
    expect(remove.body.permissions).toEqual(['visit.view']);
    // The refusal is on record as a denied permission check.
    const denied = (await auditRows(t.prisma, a.tenantId)).filter(
      (r) =>
        r.action === 'SECURITY.PERMISSION_DENIED' &&
        (r.meta as { reason?: string } | null)?.reason === 'CANNOT_GRANT_PERMISSION',
    );
    expect(denied.length).toBe(2);
  });

  it('deletes an unused custom role and audits the permission changes', async () => {
    const tmp = (
      await post('/admin/roles', { code: 'TEMP', name: 'Temp', permissions: ['report.view'] })
    ).body as RoleAdmin;
    expect((await del(`/admin/roles/${tmp.id}`)).status).toBe(204);
    expect((await roles()).map((r) => r.code)).not.toContain('TEMP');
    const rows = await auditRows(t.prisma, a.tenantId);
    const updated = rows.find(
      (r) => r.action === 'ADMIN.ROLE_UPDATED' && r.entityId === reception.id,
    );
    expect(updated?.changes).toEqual([{ field: 'permissions', from: ['visit.checkin'], to: [] }]);
    const deleted = rows.find((r) => r.action === 'ADMIN.ROLE_DELETED' && r.entityId === tmp.id);
    expect(JSON.stringify(deleted?.changes)).toContain('report.view');
  });
});

/* --------------------------------------------------------------------------- users import -- */

describe('"Import users" CSV', () => {
  const base: Record<string, string>[] = [
    // An old template's `pin` column is ignored (PIN login is gone, ADR-041).
    { code: 'e100', name: 'Meera Iyer', department: 'Logistics', siteCode: 'hq', pin: '482615' },
    { code: 'E101', name: 'Arjun Rao', siteCode: 'HQ', managerCode: 'E100' },
    {
      code: 'E102',
      name: 'Farah Khan',
      phone: '+91 98111 00001',
      email: 'farah@example.com',
      siteCode: 'HQ',
    },
  ];

  const employeeCount = () => t.prisma.employee.count({ where: { tenantId: a.tenantId } });
  const userOf = (code: string) =>
    t.prisma.user.findFirst({
      where: { tenantId: a.tenantId, employeeCode: code },
      include: { role: true },
    });

  it('dryRun validates and writes nothing', async () => {
    const before = await employeeCount();
    const res = await importRows({ mode: 'create', dryRun: true, rows: base });
    expect(res.status).toBe(200);
    const body = res.body as EmployeeImportResult;
    expect(body).toMatchObject({
      dryRun: true,
      applied: false,
      counts: { create: 3, update: 0, error: 0 },
    });
    expect(await employeeCount()).toBe(before);
  });

  it('reports cross-row errors per row', async () => {
    const res = await importRows({
      mode: 'create',
      dryRun: true,
      rows: [
        ...base,
        { code: 'E100', name: 'Again', siteCode: 'HQ' },
        { code: 'E103', name: 'Vikram Sethi', siteCode: 'NOPE' },
        { code: 'E104', name: 'Closed Site', siteCode: 'WH' },
        { code: 'E105', name: 'No Boss', siteCode: 'HQ', managerCode: 'E999' },
        { code: 'E001', name: 'Existing', siteCode: 'HQ' },
        { code: 'E108', name: 'Taken Mail', siteCode: 'HQ', email: a.admin.email },
      ],
    });
    const body = res.body as EmployeeImportResult;
    expect(body.counts).toMatchObject({ create: 3, error: 6 });
    const errors = Object.fromEntries(
      body.rows.filter((r) => r.status === 'error').map((r) => [r.row, r.errors[0]?.message]),
    );
    expect(errors).toEqual({
      4: 'Code E100 is also on row 1',
      5: 'Unknown site NOPE',
      6: 'Site WH is inactive',
      7: 'Unknown manager E999',
      8: 'Employee E001 already exists',
      9: 'Another user already uses this email',
    });
  });

  it('apply with any invalid row writes nothing (all or nothing)', async () => {
    const before = await employeeCount();
    const res = await importRows({
      mode: 'create',
      dryRun: false,
      rows: [...base, { code: 'E106', name: 'Bad', siteCode: 'NOPE' }],
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ dryRun: false, applied: false });
    expect(await employeeCount()).toBe(before);
  });

  it('applies valid rows: host records, manager line, and HOST users without a password', async () => {
    const res = await importRows({ mode: 'create', dryRun: false, rows: base });
    expect(res.body).toMatchObject({ applied: true, counts: { create: 3, update: 0, error: 0 } });
    const e100 = await t.prisma.employee.findFirst({
      where: { tenantId: a.tenantId, code: 'E100' },
    });
    const e101 = await t.prisma.employee.findFirst({
      where: { tenantId: a.tenantId, code: 'E101' },
    });
    expect(e101?.managerId).toBe(e100?.id);
    const u100 = await userOf('E100');
    expect(u100).toMatchObject({ employeeId: e100?.id, passwordHash: null, pinHash: null });
    expect(u100?.role.code).toBe('HOST');
    // The mobile is stored normalised, on the user and the host record.
    const u102 = await userOf('E102');
    expect(u102).toMatchObject({ email: 'farah@example.com', phone: '9811100001' });
    // No password yet: they cannot sign in until an admin sets one.
    const noPassword = await request(t.http)
      .post(api('/auth/login'))
      .send({ login: '9811100001', password: FIXTURE_PASSWORD });
    expect(noPassword.status).toBe(401);
    // The guards' host picker sees them.
    const picker = (await get('/employees?search=E10', guard)).body as { code: string }[];
    expect(picker.map((e) => e.code).sort()).toEqual(['E100', 'E101', 'E102']);
  });

  it('create mode refuses the same codes again', async () => {
    const res = await importRows({ mode: 'create', dryRun: true, rows: base });
    expect((res.body as EmployeeImportResult).counts.error).toBe(3);
  });

  it('upsert updates, keeps empty cells, and re-activates record and user', async () => {
    const u102 = await userOf('E102');
    expect((await post(`/admin/users/${u102?.id}/status`, { isActive: false })).status).toBe(200);

    const res = await importRows({
      mode: 'upsert',
      dryRun: false,
      rows: [
        { code: 'E100', name: 'Meera I. Iyer', siteCode: 'HQ' },
        { code: 'E102', name: 'Farah Khan', siteCode: 'B2' },
        {
          code: 'E107',
          name: 'Vikram Sethi',
          phone: '9811100002',
          siteCode: 'B2',
          managerCode: 'E100',
        },
      ],
    });
    expect(res.body).toMatchObject({ applied: true, counts: { create: 1, update: 2, error: 0 } });
    const e100 = await t.prisma.employee.findFirst({
      where: { tenantId: a.tenantId, code: 'E100' },
    });
    expect(e100?.name).toBe('Meera I. Iyer');
    expect(e100?.department).toBe('Logistics'); // empty cell kept the stored value
    const after102 = await t.prisma.employee.findFirst({
      where: { tenantId: a.tenantId, code: 'E102' },
    });
    expect(after102).toMatchObject({
      isActive: true,
      siteId: branchSiteId,
      phone: '9811100001',
      email: 'farah@example.com',
    });
    expect(await userOf('E102')).toMatchObject({ isActive: true, siteIds: [branchSiteId] });
    expect((await userOf('E100'))?.name).toBe('Meera I. Iyer');
    expect((await userOf('E107'))?.phone).toBe('9811100002');
  });

  it('refuses more than 2000 rows (400 IMPORT_TOO_LARGE) and guards', async () => {
    const rows = Array.from({ length: 2001 }, (_, i) => ({
      code: `X${i}`,
      name: 'Bulk Row',
      siteCode: 'HQ',
    }));
    const res = await importRows({ mode: 'create', dryRun: true, rows });
    expect([res.status, res.body.code]).toEqual([400, 'IMPORT_TOO_LARGE']);
    expect(
      (await post('/admin/employees/import', { mode: 'create', dryRun: true, rows: base }, guard))
        .status,
    ).toBe(403);
  });

  it('writes one audit row per applied import, with counts only', async () => {
    const rows = await auditRows(t.prisma, a.tenantId);
    const imports = rows.filter((r) => r.action === 'ADMIN.EMPLOYEES_IMPORTED');
    expect(imports.map((r) => r.meta)).toEqual([
      { mode: 'create', rows: 3, created: 3, updated: 0, reactivated: 0, usersCreated: 3 },
      { mode: 'upsert', rows: 3, created: 1, updated: 2, reactivated: 1, usersCreated: 1 },
    ]);
    // No per-employee rows for imported people.
    expect(
      rows.filter((r) => r.action === 'ADMIN.EMPLOYEE_CREATED' && r.entityLabel?.includes('E10')),
    ).toEqual([]);
    const text = JSON.stringify(rows.map((r) => [r.changes, r.meta, r.entityLabel, r.reason]));
    for (const value of PERSONAL) expect(text, value).not.toContain(value);
  });
});

/* --------------------------------------------------------------------------- import timing -- */

describe.runIf(process.env.IMPORT_PERF === '1')('users import timing (IMPORT_PERF=1)', () => {
  /** 2000 rows in a 10-wide manager tree. */
  function perfRows(prefix: string): Record<string, string>[] {
    const code = (i: number) => `${prefix}${String(i).padStart(4, '0')}`;
    return Array.from({ length: 2000 }, (_, i) => ({
      code: code(i),
      name: `Perf Person ${i}`,
      department: 'Operations',
      siteCode: 'HQ',
      ...(i > 0 ? { managerCode: code(Math.floor((i - 1) / 10)) } : {}),
    }));
  }

  it('imports 2000 rows', { timeout: 600_000 }, async () => {
    const token = await login(perf.admin.email);
    const started = performance.now();
    const res = await post(
      '/admin/employees/import',
      { mode: 'create', dryRun: false, rows: perfRows('N') },
      token,
    );
    const ms = Math.round(performance.now() - started);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ applied: true, counts: { create: 2000 } });
    process.stderr.write(`IMPORT_PERF: 2000 rows applied in ${ms} ms\n`);
  });
});
