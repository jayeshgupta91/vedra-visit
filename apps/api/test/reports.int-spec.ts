/**
 * @file test/reports.int-spec.ts
 * @module api/test
 *
 * Integration tests of the reports on screen against entrygate_test:
 *   - register: paging without gaps or repeats (equal check-in times included), row contents;
 *   - every filter alone and combined gives the same number of visits in summary, register, Excel;
 *   - search: names, badge numbers, literal `%` `_` `\`, a part of a mobile only with
 *     `visitor.mobile_view`; masking;
 *   - sites and tenants never mix, also in the filter choices; 403 without `report.view`;
 *   - DATA_ACCESS.REPORT_VIEWED once per filter set, without personal data;
 *   - saved reports keep the host and department filters.
 */
import type {
  ReportFilterOptions,
  ReportHosts,
  ReportRegisterPage,
  ReportSummary,
  SavedReport,
  VisitorType,
} from '@entrygate/shared';
import ExcelJS from 'exceljs';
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
let b: TenantFixture;
/** Every site, full mobile numbers. */
let admin: string;
/** Head office only, masked numbers, may export. */
let reporter: string;
let guard: string;
let adminB: string;
let branchId: string;
const hosts: Record<'asha' | 'bala' | 'chitra', string> = { asha: '', bala: '', chitra: '' };

const RANGE = 'from=2026-11-01&to=2026-11-30';
const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const get = (path: string, token: string) => request(t.http).get(api(path)).set(bearer(token));

async function login(email: string): Promise<string> {
  const res = await request(t.http)
    .post(api('/auth/login'))
    .send({ email, password: FIXTURE_PASSWORD });
  expect(res.status).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

async function makeType(token: string, code: string): Promise<VisitorType> {
  const res = await request(t.http)
    .post(api('/admin/visitor-types'))
    .set(bearer(token))
    .send({
      code,
      name: `Type ${code}`,
      color: '#1677FF',
      requiresApproval: false,
      photoRequired: false,
      maxDurationMinutes: 60,
      isActive: true,
      sortOrder: 1,
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as VisitorType;
}

/** One admitted visit, written directly (the check-in itself is tested elsewhere). */
interface Seed {
  f: TenantFixture;
  name: string;
  mobile: string;
  type: VisitorType;
  siteId: string;
  gateId: string;
  hostId: string;
  /** Site-local (Asia/Kolkata) check-in. */
  at: string;
  /** Minutes until the check-out; none = still inside. */
  stay?: number;
  badge: string;
}

async function seed(v: Seed): Promise<string> {
  const visitorId = uuidv7();
  const id = uuidv7();
  const checkInAt = new Date(`${v.at}+05:30`);
  await t.prisma.visitor.create({
    data: {
      id: visitorId,
      tenantId: v.f.tenantId,
      mobile: v.mobile,
      identifierValue: v.mobile,
      identifierDisplay: v.mobile,
      fullName: v.name,
    },
  });
  await t.prisma.visit.create({
    data: {
      id,
      tenantId: v.f.tenantId,
      siteId: v.siteId,
      visitorId,
      visitorTypeId: v.type.id,
      formVersionId: v.type.form.versionId,
      hostEmployeeId: v.hostId,
      purpose: 'Meeting',
      status: v.stay === undefined ? 'CHECKED_IN' : 'CHECKED_OUT',
      badgeNo: v.badge,
      customData: {},
      consentAt: checkInAt,
      consentTextHash: 'x'.repeat(64),
      checkInAt,
      checkInGateId: v.gateId,
      ...(v.stay === undefined
        ? {}
        : {
            checkOutAt: new Date(checkInAt.getTime() + v.stay * 60_000),
            checkOutGateId: v.gateId,
          }),
    },
  });
  return id;
}

const register = async (query: string, token = admin): Promise<ReportRegisterPage> => {
  const res = await get(`/reports/register?${RANGE}&${query}`, token);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as ReportRegisterPage;
};
const names = (page: ReportRegisterPage) => page.items.map((i) => i.visitorName).sort();

/** The exported rows, one record (header → text) per line. */
async function exported(query: string, token = admin): Promise<Array<Record<string, string>>> {
  const res = await get(`/reports/export?${RANGE}&${query}`, token)
    .buffer(true)
    .parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  expect(res.status).toBe(200);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(res.body as ExcelJS.Buffer);
  const sheet = book.worksheets[0];
  const headers = (sheet?.getRow(1).values as string[]).slice(1);
  const out: Array<Record<string, string>> = [];
  sheet?.eachRow((row, n) => {
    if (n > 1) out.push(Object.fromEntries(headers.map((h, i) => [h, row.getCell(i + 1).text])));
  });
  return out;
}

beforeAll(async () => {
  t = await createTestApp();
  a = await createTenantFixture(t.prisma);
  b = await createTenantFixture(t.prisma);
  [admin, guard, adminB] = await Promise.all([
    login(a.admin.email),
    login(a.guard.email),
    login(b.admin.email),
  ]);
  branchId = (await t.prisma.site.findFirstOrThrow({ where: { tenantId: a.tenantId, code: 'B2' } }))
    .id;

  const roleRes = await request(t.http)
    .post(api('/admin/roles'))
    .set(bearer(admin))
    .send({
      code: 'REPORTER',
      name: 'Reporter',
      permissions: ['report.view', 'report.export', 'visit.view'],
    });
  expect(roleRes.status, JSON.stringify(roleRes.body)).toBe(201);
  const email = `reporter@${a.slug}.test`;
  const userRes = await request(t.http)
    .post(api('/admin/users'))
    .set(bearer(admin))
    .send({
      name: 'Reporter',
      email,
      password: FIXTURE_PASSWORD,
      roleId: (roleRes.body as { id: string }).id,
      siteIds: [a.siteId],
    });
  expect(userRes.status, JSON.stringify(userRes.body)).toBe(201);
  reporter = await login(email);

  for (const [key, name, department, siteId, isActive] of [
    ['asha', 'Asha 100% Sales', 'Sales', a.siteId, true],
    ['bala', 'Bala Stores', 'Stores ', branchId, true],
    ['chitra', 'Chitra Accounts', 'Accounts', branchId, false],
  ] as const) {
    hosts[key] = uuidv7();
    await t.prisma.employee.create({
      data: { id: hosts[key], tenantId: a.tenantId, code: key, name, department, siteId, isActive },
    });
  }
  const guest = await makeType(admin, 'GUEST');
  const vendor = await makeType(admin, 'VENDOR');
  const guestB = await makeType(adminB, 'GUEST');

  const hq = { f: a, siteId: a.siteId, gateId: a.gateId };
  const branch = { f: a, siteId: branchId, gateId: a.foreignGateId };
  const rows: Seed[] = [
    {
      ...hq,
      name: 'Ravi_Kumar',
      mobile: '9811100001',
      type: guest,
      hostId: hosts.asha,
      at: '2026-11-02T09:15:00',
      stay: 45,
      badge: 'HQ-1',
    },
    {
      ...hq,
      name: 'RaviXKumar',
      mobile: '9811100002',
      type: vendor,
      hostId: hosts.asha,
      at: '2026-11-02T09:15:00',
      stay: 30,
      badge: 'HQ-2',
    },
    {
      ...hq,
      name: 'Offer 50% Ltd',
      mobile: '9811100003',
      type: vendor,
      hostId: hosts.asha,
      at: '2026-11-02T09:15:00',
      badge: 'HQ-3',
    },
    {
      ...hq,
      name: 'Back\\slash',
      mobile: '9822200004',
      type: guest,
      hostId: hosts.bala,
      at: '2026-11-03T10:00:00',
      stay: 10,
      badge: 'HQ-4',
    },
    // First and last minute of the local range.
    {
      ...hq,
      name: 'First Minute',
      mobile: '9822200005',
      type: guest,
      hostId: hosts.asha,
      at: '2026-11-01T00:00:00',
      stay: 10,
      badge: 'HQ-5',
    },
    {
      ...hq,
      name: 'Last Minute',
      mobile: '9822200006',
      type: guest,
      hostId: hosts.asha,
      at: '2026-11-30T23:59:59',
      stay: 10,
      badge: 'HQ-6',
    },
    {
      ...hq,
      name: 'Day Before',
      mobile: '9822200007',
      type: guest,
      hostId: hosts.asha,
      at: '2026-10-31T23:59:59',
      stay: 10,
      badge: 'HQ-7',
    },
    {
      ...hq,
      name: 'Day After',
      mobile: '9822200008',
      type: guest,
      hostId: hosts.asha,
      at: '2026-12-01T00:00:00',
      stay: 10,
      badge: 'HQ-8',
    },
    {
      ...branch,
      name: 'Branch Guest',
      mobile: '9811100009',
      type: guest,
      hostId: hosts.bala,
      at: '2026-11-05T11:00:00',
      stay: 20,
      badge: 'B2-1',
    },
    {
      ...branch,
      name: 'Branch Vendor',
      mobile: '9811100010',
      type: vendor,
      hostId: hosts.chitra,
      at: '2026-11-05T12:00:00',
      stay: 20,
      badge: 'B2-2',
    },
    {
      f: b,
      siteId: b.siteId,
      gateId: b.gateId,
      name: 'Other Tenant',
      mobile: '9811100001',
      type: guestB,
      hostId: b.host.employeeId,
      at: '2026-11-02T09:15:00',
      stay: 5,
      badge: 'HQ-1',
    },
  ];
  for (const row of rows) await seed(row);
});

afterAll(async () => {
  await t.audit.flushAccess();
  await retireFixtures(t.prisma, a, b);
  await t.app.close();
});

describe('GET /reports/register', () => {
  it('lists the admitted visits of the local period, newest first', async () => {
    const page = await register('');
    expect(page).toMatchObject({ timezone: 'Asia/Kolkata', total: 8, page: 1, pageSize: 25 });
    const times = page.items.map((i) => i.checkInAt);
    expect(times).toEqual([...times].sort().reverse());
    expect(page.items[0]?.visitorName).toBe('Last Minute');
    expect(page.items.at(-1)?.visitorName).toBe('First Minute');
    expect(page.items.find((i) => i.badgeNo === 'HQ-1')).toEqual({
      id: expect.any(String) as string,
      badgeNo: 'HQ-1',
      checkInAt: '2026-11-02T03:45:00.000Z',
      checkOutAt: '2026-11-02T04:30:00.000Z',
      minutes: 45,
      visitorName: 'Ravi_Kumar',
      mobile: '9811100001',
      typeName: 'Type GUEST',
      typeColor: '#1677FF',
      hostName: 'Asha 100% Sales',
      department: 'Sales',
      purpose: 'Meeting',
      status: 'CHECKED_OUT',
      siteName: 'Head Office',
      gateIn: 'Main Gate',
      gateOut: 'Main Gate',
      hostMetAt: null,
    });
    expect(page.items.find((i) => i.badgeNo === 'HQ-3')).toMatchObject({
      checkOutAt: null,
      minutes: null,
      gateOut: null,
      status: 'CHECKED_IN',
    });
  });

  it('pages without gaps or repeats, also inside equal check-in times', async () => {
    // 43 visits, 30 of them in the same millisecond; page borders fall inside the tie.
    const f = await createTenantFixture(t.prisma);
    const token = await login(f.admin.email);
    const type = await makeType(token, 'GUEST');
    const ids: string[] = [];
    for (let i = 0; i < 43; i += 1) {
      const minute = i < 30 ? 0 : i;
      ids.push(
        await seed({
          f,
          siteId: f.siteId,
          gateId: f.gateId,
          name: `Visitor ${i}`,
          mobile: `98${String(i).padStart(8, '0')}`,
          type,
          hostId: f.host.employeeId,
          at: `2026-11-10T10:${String(minute).padStart(2, '0')}:00`,
          stay: 5,
          badge: `P-${i}`,
        }),
      );
    }
    const seen: string[] = [];
    for (let page = 1; page <= 5; page += 1) {
      const res = await register(`page=${page}&pageSize=10`, token);
      expect(res).toMatchObject({ total: 43, page, pageSize: 10 });
      expect(res.items).toHaveLength(page === 5 ? 3 : 10);
      seen.push(...res.items.map((i) => i.id));
    }
    expect(new Set(seen).size).toBe(43);
    expect([...seen].sort()).toEqual([...ids].sort());
    expect((await register('page=6&pageSize=10', token)).items).toEqual([]);
    await retireFixtures(t.prisma, f);
  });

  it('refuses a bad range or page size', async () => {
    const range = await get('/reports/register?from=2026-11-30&to=2026-11-01', admin);
    expect([range.status, range.body.code]).toEqual([400, 'INVALID_RANGE']);
    expect((await get('/reports/register?pageSize=101', admin)).status).toBe(400);
    expect((await get('/reports/register?page=0', admin)).status).toBe(400);
  });

  it('uses the local days of a chosen site', async () => {
    const siteId = uuidv7();
    await t.prisma.site.create({
      data: {
        id: siteId,
        tenantId: a.tenantId,
        code: 'NY',
        name: 'New York',
        timezone: 'America/New_York',
      },
    });
    expect((await register(`siteId=${siteId}`)).timezone).toBe('America/New_York');
    // Not the caller's site: its timezone is not told either.
    expect((await register(`siteId=${siteId}`, reporter)).timezone).toBe('Asia/Kolkata');
  });
});

describe('filters', () => {
  const cases = (): Array<[string, string, string[]]> => [
    ['nothing', '', ['HQ-1', 'HQ-2', 'HQ-3', 'HQ-4', 'HQ-5', 'HQ-6', 'B2-1', 'B2-2']],
    ['site', `siteId=${branchId}`, ['B2-1', 'B2-2']],
    ['type', 'visitorTypeCode=VENDOR', ['HQ-2', 'HQ-3', 'B2-2']],
    ['host', `hostEmployeeId=${hosts.bala}`, ['HQ-4', 'B2-1']],
    ['department', 'department=Stores', ['HQ-4', 'B2-1']],
    ['status', 'status=CHECKED_IN', ['HQ-3']],
    ['search', 'q=ravi', ['HQ-1', 'HQ-2']],
    ['badge', 'q=b2-', ['B2-1', 'B2-2']],
    ['type + search', 'visitorTypeCode=VENDOR&q=ravi', ['HQ-2']],
    [
      'site + type + host',
      `siteId=${branchId}&visitorTypeCode=GUEST&hostEmployeeId=${hosts.bala}`,
      ['B2-1'],
    ],
    [
      'department + status',
      'department=Sales&status=CHECKED_OUT',
      ['HQ-1', 'HQ-2', 'HQ-5', 'HQ-6'],
    ],
    ['no match', `hostEmployeeId=${uuidv7()}`, []],
  ];

  it('give the same visits in the register, the summary and the Excel file', async () => {
    for (const [label, query, badges] of cases()) {
      const page = await register(query);
      expect(page.items.map((i) => i.badgeNo).sort(), label).toEqual([...badges].sort());
      expect(page.total, label).toBe(badges.length);
      const summary = (await get(`/reports/summary?${RANGE}&${query}`, admin))
        .body as ReportSummary;
      const sum = (list: Array<{ visits: number }>) => list.reduce((n, x) => n + x.visits, 0);
      expect(
        [
          summary.totalVisits,
          sum(summary.byType),
          sum(summary.byDay),
          sum(summary.byHour),
          sum(summary.topHosts),
        ],
        label,
      ).toEqual(Array(5).fill(badges.length));
      expect(summary.byDay, label).toHaveLength(30);
      expect(summary.byHour, label).toHaveLength(24);
      const rows = await exported(query);
      expect(rows.map((r) => r['Badge no.']).sort(), label).toEqual([...badges].sort());
    }
  });

  it('the top hosts carry the id the register filters by', async () => {
    const summary = (await get(`/reports/summary?${RANGE}`, admin)).body as ReportSummary;
    expect(summary.topHosts[0]).toEqual({ id: hosts.asha, name: 'Asha 100% Sales', visits: 5 });
    expect((await register(`hostEmployeeId=${summary.topHosts[0]?.id}`)).total).toBe(5);
  });

  it('refuse a state an admitted visit cannot have, and a bad id', async () => {
    expect((await get('/reports/register?status=REJECTED', admin)).status).toBe(400);
    expect((await get('/reports/register?siteId=x', admin)).status).toBe(400);
  });
});

describe('search', () => {
  it('takes %, _ and \\ literally', async () => {
    expect(names(await register(`q=${encodeURIComponent('%')}`))).toEqual(['Offer 50% Ltd']);
    expect(names(await register('q=_'))).toEqual(['Ravi_Kumar']);
    expect(names(await register(`q=${encodeURIComponent('\\')}`))).toEqual(['Back\\slash']);
    expect((await register(`q=${encodeURIComponent("' OR 1=1 --")}`)).total).toBe(0);
  });

  it('finds a part of a mobile only for callers who see full numbers', async () => {
    expect(names(await register('q=98222'))).toEqual([
      'Back\\slash',
      'First Minute',
      'Last Minute',
    ]);
    for (const part of ['98222', '982220000', '00004']) {
      expect((await register(`q=${part}`, reporter)).total, part).toBe(0);
      const summary = await get(`/reports/summary?${RANGE}&q=${part}`, reporter);
      expect((summary.body as ReportSummary).totalVisits, part).toBe(0);
      expect(await exported(`q=${part}`, reporter), part).toEqual([]);
    }
    for (const full of ['9822200004', encodeURIComponent('+91 98222-00004')]) {
      expect(names(await register(`q=${full}`, reporter)), full).toEqual(['Back\\slash']);
    }
  });

  it('masks the number without visitor.mobile_view, on screen and in the file', async () => {
    const page = await register('q=HQ-4', reporter);
    expect(page.items.map((i) => i.mobile)).toEqual(['98xxxxxx04']);
    expect((await exported('q=HQ-4', reporter)).map((r) => r.Mobile)).toEqual(['98xxxxxx04']);
    expect((await exported('q=HQ-4')).map((r) => r.Mobile)).toEqual(['9822200004']);
  });
});

describe('isolation', () => {
  it('shows only the caller’s sites, whatever the filter says', async () => {
    const page = await register('', reporter);
    expect(page.total).toBe(6);
    expect(new Set(page.items.map((i) => i.siteName))).toEqual(new Set(['Head Office']));
    for (const query of [
      `siteId=${branchId}`,
      `hostEmployeeId=${hosts.chitra}`,
      'q=Branch',
      'q=9811100009',
    ]) {
      expect(await register(query, reporter), query).toMatchObject({ total: 0, items: [] });
      const summary = (await get(`/reports/summary?${RANGE}&${query}`, reporter))
        .body as ReportSummary;
      expect([summary.totalVisits, summary.topHosts], query).toEqual([0, []]);
      expect(await exported(query, reporter), query).toEqual([]);
    }
  });

  it('never mixes tenants', async () => {
    const own = await register('', adminB);
    expect(names(own)).toEqual(['Other Tenant']);
    for (const query of [
      `siteId=${a.siteId}`,
      `hostEmployeeId=${hosts.asha}`,
      'department=Sales',
      'q=Ravi',
    ]) {
      expect((await register(query, adminB)).total, query).toBe(0);
    }
    expect((await register('q=9811100001')).items.map((i) => i.visitorName)).toEqual([
      'Ravi_Kumar',
    ]);
    const options = (await get('/reports/filter-options', adminB)).body as ReportFilterOptions;
    expect(options.departments).toEqual([]);
    expect(options.sites.map((s) => s.id)).not.toContain(a.siteId);
    const found = (await get(`/reports/hosts?id=${hosts.asha}`, adminB)).body as ReportHosts;
    expect(found.items).toEqual([]);
  });

  it('needs report.view (403), the export report.export', async () => {
    for (const path of ['register', 'summary', 'filter-options', 'hosts', 'export']) {
      expect((await get(`/reports/${path}`, guard)).status, path).toBe(403);
    }
  });
});

describe('filter choices', () => {
  it('lists the caller’s sites, the types and the departments', async () => {
    const all = (await get('/reports/filter-options', admin)).body as ReportFilterOptions;
    expect(all.sites.map((s) => s.name)).toEqual(expect.arrayContaining(['Branch', 'Head Office']));
    expect(all.types.map((x) => x.code)).toEqual(['GUEST', 'VENDOR']);
    expect(all.departments).toEqual(['Accounts', 'Sales', 'Stores']);
    const own = (await get('/reports/filter-options', reporter)).body as ReportFilterOptions;
    expect(own.sites).toEqual([{ id: a.siteId, name: 'Head Office' }]);
    // Bala works at the branch but received a visitor at the head office; Chitra did not.
    expect(own.departments).toEqual(['Sales', 'Stores']);
  });

  it('finds hosts by a part of the name or by id, inactive ones included', async () => {
    const find = async (query: string, token = admin) =>
      ((await get(`/reports/hosts?${query}`, token)).body as ReportHosts).items.map((h) => h.name);
    expect(await find('q=chitra')).toEqual(['Chitra Accounts']);
    expect(await find(`q=${encodeURIComponent('%')}`)).toEqual(['Asha 100% Sales']);
    expect(await find('q=_')).toEqual([]);
    expect(await find(`id=${hosts.bala}`)).toEqual(['Bala Stores']);
    expect(await find('', reporter)).toEqual(['Asha 100% Sales', 'Bala Stores', 'Host One']);
    expect(await find(`id=${hosts.chitra}`, reporter)).toEqual([]);
  });
});

describe('audit', () => {
  const viewed = async () => {
    await t.audit.flushAccess();
    return (await auditRows(t.prisma, a.tenantId)).filter(
      (r) => r.action === 'DATA_ACCESS.REPORT_VIEWED' && r.actorUserId === a.admin.id,
    );
  };

  it('records opening the register once per filter set, without the search text', async () => {
    const before = (await viewed()).length;
    const query = 'from=2026-11-02&to=2026-11-20&visitorTypeCode=GUEST';
    for (const extra of ['&q=ravi', '&q=ravi_k', '&q=ravi&page=2', '&q=9811100001']) {
      expect((await get(`/reports/register?${query}${extra}`, admin)).status).toBe(200);
    }
    const rows = (await viewed()).slice(before);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      entity: 'Report',
      entityLabel: 'Visitor register',
      changes: null,
    });
    expect(rows[0]?.meta).toEqual({
      report: 'VISITOR_REGISTER',
      from: '2026-11-02',
      to: '2026-11-20',
      filters: ['visitorTypeCode', 'q'],
      total: 1,
      fullMobiles: true,
      accessedAt: expect.any(String) as string,
    });
    // Another filter value is another report.
    await get('/reports/register?from=2026-11-02&to=2026-11-20&visitorTypeCode=VENDOR', admin);
    expect(await viewed()).toHaveLength(before + 2);
  });

  it('names the filters of an export, without values', async () => {
    await exported(`q=Ravi&department=Sales&siteId=${a.siteId}`);
    const row = (await auditRows(t.prisma, a.tenantId))
      .filter((r) => r.action === 'DATA_ACCESS.REPORT_EXPORTED')
      .at(-1);
    expect(row?.meta).toMatchObject({ rowCount: 2, filters: ['siteId', 'department', 'q'] });
    expect(JSON.stringify([row?.meta, row?.changes, row?.entityLabel])).not.toMatch(/Ravi|Sales/);
  });
});

describe('Excel file', () => {
  it('has the site as its last column', async () => {
    const [row] = await exported('q=B2-1');
    expect(Object.keys(row ?? {}).slice(-2)).toEqual(['Met host', 'Site']);
    expect(Object.keys(row ?? {})[0]).toBe('Badge no.');
    expect(row).toMatchObject({ Site: 'Branch', Visitor: 'Branch Guest', Minutes: '20' });
  });
});

describe('saved reports', () => {
  it('keep the host and department filters', async () => {
    const filters = { hostEmployeeId: hosts.asha, department: 'Sales' };
    const definition = { report: 'VISITS', range: { lastDays: 7 }, filters };
    const created = await request(t.http)
      .post(api('/reports/saved'))
      .set(bearer(admin))
      .send({ name: 'Sales visitors', definition });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect((created.body as SavedReport).definition.filters).toEqual(filters);
    const list = await get('/reports/saved', admin);
    expect((list.body as { items: SavedReport[] }).items[0]?.definition.filters).toEqual(filters);
  });
});
