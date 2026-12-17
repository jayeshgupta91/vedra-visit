/**
 * @file test/security-features.int-spec.ts
 * @module api/test
 *
 * Integration tests of the security supervisor and auditor features (ADR-026,
 * contracts/security.ts) through the real HTTP stack against entrygate_test:
 *   - watchlist CRUD by SECURITY_ADMIN: create, 400 WATCHLIST_IDENTIFIER_REQUIRED, 409
 *     WATCHLIST_DUPLICATE (also on reactivation), update, status with a mandatory reason, list
 *     filters, tenant isolation; the guard gets 403;
 *   - the gate honours entries created through the API: a new BLOCK refuses check-in, an ALERT
 *     shows in the lookup, a deactivated entry stops matching, an ID-number entry matches a
 *     check-in carrying the same ID (stored only as HMAC + masked);
 *   - visit edit (`PATCH /visits/:id`): purpose and extend-stay are audited on the visit
 *     timeline with the reason; reason required; 409 on a checked-out visit; guard 403;
 *   - audit export as AUDITOR: csv (BOM, headers, Content-Disposition, no-store) and xlsx,
 *     `DATA_ACCESS.AUDIT_EXPORTED` with the exact row count, 400 INVALID_RANGE, 403 for a guard
 *     and for SECURITY_ADMIN (no audit.export), 200 for ADMIN (has every permission);
 *   - no personal data (names, mobiles, ID numbers) in any of the new audit rows.
 * 413 EXPORT_TOO_LARGE needs > 100 000 rows and is not exercised here (limit constant is unit-
 * level; the check runs before anything is sent, like INVALID_RANGE, which is tested).
 */
import {
  type AuditLogPage,
  RoleCode,
  type VisitDetail,
  type VisitSummary,
  type VisitorLookupResponse,
  type VisitorType,
  type WatchlistEntry,
  type WatchlistListResponse,
} from '@entrygate/shared';
import ExcelJS from 'exceljs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadEnv } from '../src/common/config/env.js';
import { hashIdNumber } from '../src/common/privacy/pii.js';
import { addDays, localDate } from '../src/common/time/zoned.js';
import {
  FIXTURE_PASSWORD,
  type TenantFixture,
  type TestApp,
  addRoleUser,
  auditRows,
  createTenantFixture,
  createTestApp,
  retireFixtures,
} from './helpers.js';

let t: TestApp;
let a: TenantFixture;
let b: TenantFixture;
let admin: string;
let guard: string;
let security: string;
let auditor: string;
let adminB: string;
let guest: VisitorType;

const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const today = () => localDate(new Date(), 'Asia/Kolkata');

/** Personal values used in this file; none may appear in a new audit row. */
const PERSONAL = [
  'Suresh',
  'Ravi Malhotra',
  'Idris',
  '9000000001',
  '9000000002',
  '9000000003',
  '9000000004',
  'ABCDE1234F',
  'abcde',
  'Globex',
];

async function login(email: string): Promise<string> {
  const res = await request(t.http)
    .post(api('/auth/login'))
    .send({ email, password: FIXTURE_PASSWORD });
  expect(res.status).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

function addEntry(body: Record<string, unknown>, token = security) {
  return request(t.http).post(api('/watchlist')).set(bearer(token)).send(body);
}

function setStatus(id: string, body: Record<string, unknown>, token = security) {
  return request(t.http)
    .post(api(`/watchlist/${id}/status`))
    .set(bearer(token))
    .send(body);
}

function checkIn(mobile: string, customData: Record<string, unknown> = {}) {
  return request(t.http).post(api('/visits')).set(bearer(guard)).set('x-gate-id', a.gateId).send({
    visitorTypeId: guest.id,
    mobile,
    fullName: 'Test Visitor',
    hostEmployeeId: a.host.employeeId,
    purpose: 'Meeting',
    customData,
    formVersionId: guest.form.versionId,
    consent: true,
  });
}

function lookup(mobile: string) {
  return request(t.http)
    .get(api(`/visitors/lookup?mobile=${mobile}`))
    .set(bearer(guard));
}

function editVisit(id: string, body: Record<string, unknown>, token = security) {
  return request(t.http)
    .patch(api(`/visits/${id}`))
    .set(bearer(token))
    .send(body);
}

beforeAll(async () => {
  t = await createTestApp();
  a = await createTenantFixture(t.prisma);
  b = await createTenantFixture(t.prisma);
  const sec = await addRoleUser(t.prisma, a, RoleCode.SECURITY_ADMIN);
  const aud = await addRoleUser(t.prisma, a, RoleCode.AUDITOR);
  [admin, guard, security, auditor, adminB] = await Promise.all([
    login(a.admin.email),
    login(a.guard.email),
    login(sec.email),
    login(aud.email),
    login(b.admin.email),
  ]);

  const created = await request(t.http).post(api('/admin/visitor-types')).set(bearer(admin)).send({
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
  const published = await request(t.http)
    .put(api(`/admin/visitor-types/${(created.body as VisitorType).id}/form`))
    .set(bearer(admin))
    .send({
      definition: {
        consentText: 'I consent. Only the last 4 characters of my ID are stored.',
        fields: [
          { key: 'company', label: 'Company', type: 'text', required: false },
          {
            key: 'idNumber',
            label: 'ID number',
            type: 'text',
            required: false,
            sensitive: 'id_number',
          },
        ],
      },
    });
  expect(published.status).toBe(200);
  guest = published.body as VisitorType;
});

afterAll(async () => {
  await t.audit.flushAccess();
  await retireFixtures(t.prisma, a, b);
  await t.app.close();
});

describe('watchlist management', () => {
  let alertEntry: WatchlistEntry;

  it('the supervisor adds an entry (audited without personal data)', async () => {
    const res = await addEntry({
      name: 'Suresh Kumar',
      mobile: '9000000001',
      action: 'ALERT',
      reason: 'Misbehaved with staff on last visit',
    });
    expect(res.status).toBe(201);
    alertEntry = res.body as WatchlistEntry;
    expect(alertEntry).toMatchObject({
      name: 'Suresh Kumar',
      mobile: '9000000001',
      idNumberMasked: null,
      action: 'ALERT',
      isActive: true,
      createdBy: { name: 'Test SECURITY_ADMIN' },
    });
    const row = (await auditRows(t.prisma, a.tenantId)).find(
      (r) => r.action === 'WATCHLIST.ENTRY_ADDED' && r.entityId === alertEntry.id,
    );
    expect(row?.entity).toBe('WatchlistEntry');
    expect(row?.entityLabel).toBe('Watchlist entry (ALERT)');
    expect(row?.changes).toEqual(
      expect.arrayContaining([
        { field: 'action', from: null, to: 'ALERT' },
        { field: 'name', from: null, to: '[changed]' },
        { field: 'mobile', from: null, to: '[changed]' },
      ]),
    );
  });

  it('refuses an entry without mobile or ID (400 WATCHLIST_IDENTIFIER_REQUIRED)', async () => {
    const res = await addEntry({ name: 'Nobody', action: 'ALERT', reason: 'No identifier' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'WATCHLIST_IDENTIFIER_REQUIRED' });
  });

  it('refuses a second active entry for the same mobile (409 WATCHLIST_DUPLICATE)', async () => {
    const res = await addEntry({
      name: 'Suresh K',
      mobile: '9000000001',
      action: 'BLOCK',
      reason: 'Duplicate attempt',
    });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: 'WATCHLIST_DUPLICATE',
      details: { entryId: alertEntry.id },
    });
  });

  it('updates name/action/reason and audits the action change with values', async () => {
    const res = await request(t.http)
      .put(api(`/watchlist/${alertEntry.id}`))
      .set(bearer(security))
      .send({ name: 'Suresh Kumar', action: 'BLOCK', reason: 'Threatened the receptionist' });
    expect(res.status).toBe(200);
    expect((res.body as WatchlistEntry).action).toBe('BLOCK');
    const row = (await auditRows(t.prisma, a.tenantId)).find(
      (r) => r.action === 'WATCHLIST.ENTRY_UPDATED' && r.entityId === alertEntry.id,
    );
    expect(row?.changes).toEqual([
      { field: 'action', from: 'ALERT', to: 'BLOCK' },
      { field: 'reason', from: '[changed]', to: '[changed]' },
    ]);
  });

  it('deactivation needs a reason, which goes into the audit record', async () => {
    const missing = await setStatus(alertEntry.id, { isActive: false });
    expect(missing.status).toBe(400);
    const res = await setStatus(alertEntry.id, {
      isActive: false,
      reason: 'Cleared by HR after review',
    });
    expect(res.status).toBe(200);
    expect((res.body as WatchlistEntry).isActive).toBe(false);
    const row = (await auditRows(t.prisma, a.tenantId)).find(
      (r) => r.action === 'WATCHLIST.ENTRY_DEACTIVATED' && r.entityId === alertEntry.id,
    );
    expect(row?.reason).toBe('Cleared by HR after review');
    expect(row?.changes).toEqual([{ field: 'isActive', from: true, to: false }]);
  });

  it('a new entry for the mobile is allowed once the old one is inactive; reactivating the old one is then a duplicate', async () => {
    const again = await addEntry({
      name: 'Suresh Kumar',
      mobile: '9000000001',
      action: 'ALERT',
      reason: 'Seen again near the gate',
    });
    expect(again.status).toBe(201);
    const reactivate = await setStatus(alertEntry.id, {
      isActive: true,
      reason: 'Put back on the list',
    });
    expect(reactivate.status).toBe(409);
    expect(reactivate.body).toMatchObject({ code: 'WATCHLIST_DUPLICATE' });
  });

  it('lists with search, action and active filters', async () => {
    const all = await request(t.http).get(api('/watchlist?search=suresh')).set(bearer(security));
    expect(all.status).toBe(200);
    expect((all.body as WatchlistListResponse).items).toHaveLength(2);
    // Active entries first.
    expect((all.body as WatchlistListResponse).items[0]?.isActive).toBe(true);
    const inactive = await request(t.http)
      .get(api('/watchlist?active=false&action=BLOCK'))
      .set(bearer(security));
    expect((inactive.body as WatchlistListResponse).items.map((e) => e.id)).toEqual([
      alertEntry.id,
    ]);
  });

  it('is tenant-isolated: another tenant sees nothing and gets 404 on the id', async () => {
    const list = await request(t.http).get(api('/watchlist')).set(bearer(adminB));
    expect(list.status).toBe(200);
    expect((list.body as WatchlistListResponse).items).toEqual([]);
    const put = await request(t.http)
      .put(api(`/watchlist/${alertEntry.id}`))
      .set(bearer(adminB))
      .send({ name: 'Hijack', action: 'ALERT', reason: 'Cross-tenant write' });
    expect(put.status).toBe(404);
    expect(put.body).toMatchObject({ code: 'WATCHLIST_NOT_FOUND' });
  });

  it('refuses the guard (403) on list and create', async () => {
    const list = await request(t.http).get(api('/watchlist')).set(bearer(guard));
    expect(list.status).toBe(403);
    const create = await addEntry(
      { name: 'Guard Added', mobile: '9000000009', action: 'ALERT', reason: 'Not allowed' },
      guard,
    );
    expect(create.status).toBe(403);
  });
});

describe('the gate check honours entries managed through the API', () => {
  it('a new BLOCK entry refuses check-in; after deactivation the visitor is admitted', async () => {
    const entry = await addEntry({
      name: 'Ravi Malhotra',
      mobile: '9000000002',
      action: 'BLOCK',
      reason: 'Terminated contractor: entry not allowed',
    });
    expect(entry.status).toBe(201);
    const refused = await checkIn('9000000002');
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'WATCHLIST_BLOCKED' });

    const off = await setStatus((entry.body as WatchlistEntry).id, {
      isActive: false,
      reason: 'Reinstated by management',
    });
    expect(off.status).toBe(200);
    const admitted = await checkIn('9000000002');
    expect(admitted.status).toBe(201);
  });

  it('an ALERT shows in the lookup and stops matching once deactivated', async () => {
    const entry = await addEntry({
      name: 'Idris Khan',
      mobile: '9000000003',
      action: 'ALERT',
      reason: 'Argued at reception',
    });
    expect(entry.status).toBe(201);
    const hit = await lookup('9000000003');
    expect((hit.body as VisitorLookupResponse).watchlist).toBe('ALERT');
    await setStatus((entry.body as WatchlistEntry).id, {
      isActive: false,
      reason: 'Apologised in writing',
    });
    const miss = await lookup('9000000003');
    expect((miss.body as VisitorLookupResponse).watchlist).toBe('NONE');
  });

  it('an ID-number entry is stored as HMAC + masked and matches a check-in carrying that ID', async () => {
    const res = await addEntry({
      name: 'Idris Khan',
      idNumber: 'ABCDE 1234-F',
      action: 'BLOCK',
      reason: 'Fake contractor pass',
    });
    expect(res.status).toBe(201);
    const entry = res.body as WatchlistEntry;
    expect(entry).toMatchObject({ mobile: null, idNumberMasked: 'XXXXXX234F' });
    const row = await t.prisma.watchlistEntry.findUnique({ where: { id: entry.id } });
    expect(row?.idNumberHash).toBe(hashIdNumber(loadEnv().ID_HASH_KEY, 'ABCDE1234F'));
    expect(JSON.stringify(row)).not.toContain('ABCDE1234F');

    // Same ID typed differently at the gate, by a person with an unlisted mobile.
    const refused = await checkIn('9000000004', { idNumber: 'abcde-1234f' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'WATCHLIST_BLOCKED' });
  });
});

describe('visit edit (PATCH /visits/:id)', () => {
  let visit: VisitSummary;

  beforeAll(async () => {
    const res = await checkIn('9123400001', { company: 'Acme' });
    expect(res.status).toBe(201);
    visit = res.body as VisitSummary;
  });

  it('requires a reason (400)', async () => {
    const res = await editVisit(visit.id, { purpose: 'Audit' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('refuses the guard (403): no visit.edit', async () => {
    const res = await editVisit(visit.id, { purpose: 'Audit', reason: 'Guard tries' }, guard);
    expect(res.status).toBe(403);
  });

  it('corrects purpose and answers, and extends the stay; both are on the visit timeline', async () => {
    const first = await editVisit(visit.id, {
      purpose: 'Quarterly audit',
      customData: { company: 'Globex' },
      reason: 'Wrong company typed at the gate',
    });
    expect(first.status).toBe(200);
    const detail = first.body as VisitDetail;
    expect(detail.purpose).toBe('Quarterly audit');
    expect(detail.customData).toMatchObject({ company: 'Globex' });

    const checkInAt = new Date(visit.checkInAt ?? '');
    const until = new Date(checkInAt.getTime() + 6 * 3_600_000).toISOString();
    const second = await editVisit(visit.id, {
      expectedOutAt: until,
      reason: 'Meeting extended by the host',
    });
    expect(second.status).toBe(200);
    expect((second.body as VisitDetail).expectedOutAt).toBe(until);

    const early = await editVisit(visit.id, {
      expectedOutAt: new Date(checkInAt.getTime() - 60_000).toISOString(),
      reason: 'Before check-in',
    });
    expect(early.status).toBe(400);
    expect(early.body).toMatchObject({ code: 'INVALID_EXPECTED_OUT' });

    const timeline = await request(t.http)
      .get(api(`/audit/entity/Visit/${visit.id}`))
      .set(bearer(security));
    expect(timeline.status).toBe(200);
    const edits = (timeline.body as AuditLogPage).items.filter((i) => i.action === 'VISIT.EDITED');
    expect(edits.map((e) => e.reason)).toEqual([
      'Wrong company typed at the gate',
      'Meeting extended by the host',
    ]);
    expect(edits[0]?.changes).toEqual([
      { field: 'customData.company', from: '[changed]', to: '[changed]' },
      { field: 'purpose', from: '[changed]', to: '[changed]' },
    ]);
    expect(edits[1]?.changes).toEqual([
      { field: 'expectedOutAt', from: visit.expectedOutAt, to: until },
    ]);
  });

  it('refuses a checked-out visit (409 INVALID_STATE)', async () => {
    const out = await request(t.http)
      .post(api('/visits/checkout'))
      .set(bearer(guard))
      .set('x-gate-id', a.gateId)
      .send({ visitId: visit.id });
    expect(out.status).toBe(200);
    const res = await editVisit(visit.id, { purpose: 'Too late', reason: 'After check-out' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'INVALID_STATE' });
  });
});

describe('audit export (GET /audit/export)', () => {
  it('auditor downloads CSV with BOM, headers and the AUDIT_EXPORTED record', async () => {
    const d = today();
    const res = await request(t.http)
      .get(api(`/audit/export?from=${d}&to=${d}&format=csv`))
      .set(bearer(auditor));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toBe(
      `attachment; filename="vedra-visit-audit-${d}-${d}.csv"`,
    );
    expect(res.headers['cache-control']).toBe('no-store');
    const text = res.text;
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const lines = text.slice(1).split('\r\n').filter(Boolean);
    expect(lines[0]?.startsWith('seq,time_utc,time_local,actor,role')).toBe(true);
    expect(text).toContain('WATCHLIST.ENTRY_ADDED');
    expect(text).toContain('VISIT.EDITED');

    const exported = (await auditRows(t.prisma, a.tenantId)).filter(
      (r) => r.action === 'DATA_ACCESS.AUDIT_EXPORTED',
    );
    const last = exported.at(-1);
    // Multi-line cells are quoted, but our rows have none, so data lines = records.
    expect(last?.meta).toMatchObject({ format: 'csv', from: d, to: d, rowCount: lines.length - 1 });
    // The file stops at the chain head read before the export record was written.
    expect(text).not.toContain('DATA_ACCESS.AUDIT_EXPORTED');
  });

  it('auditor downloads xlsx (same rows, ordered by seq)', async () => {
    const d = today();
    const res = await request(t.http)
      .get(api(`/audit/export?from=${d}&to=${d}&format=xlsx`))
      .set(bearer(auditor))
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toContain(`vedra-visit-audit-${d}-${d}.xlsx`);
    const book = new ExcelJS.Workbook();
    // ExcelJS's typings predate the generic Buffer of current @types/node.
    await book.xlsx.load(res.body as Parameters<typeof book.xlsx.load>[0]);
    const sheet = book.getWorksheet('Audit trail');
    expect(sheet?.getRow(1).getCell(1).value).toBe('seq');
    const seqs: number[] = [];
    sheet?.eachRow((row, n) => {
      if (n > 1) seqs.push(Number(row.getCell(1).value));
    });
    expect(seqs.length).toBeGreaterThan(5);
    expect([...seqs].sort((x, y) => x - y)).toEqual(seqs);
    const last = (await auditRows(t.prisma, a.tenantId))
      .filter((r) => r.action === 'DATA_ACCESS.AUDIT_EXPORTED')
      .at(-1);
    expect(last?.meta).toMatchObject({ format: 'xlsx', rowCount: seqs.length });
  });

  it('refuses more than 366 days (400 INVALID_RANGE)', async () => {
    const d = today();
    const res = await request(t.http)
      .get(api(`/audit/export?from=${addDays(d, -400)}&to=${d}&format=csv`))
      .set(bearer(auditor));
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_RANGE' });
  });

  it('refuses the guard and the security admin (no audit.export); allows the admin', async () => {
    const d = today();
    const path = api(`/audit/export?from=${d}&to=${d}&format=csv`);
    expect((await request(t.http).get(path).set(bearer(guard))).status).toBe(403);
    expect((await request(t.http).get(path).set(bearer(security))).status).toBe(403);
    expect((await request(t.http).get(path).set(bearer(admin))).status).toBe(200);
  });
});

describe('privacy of the new audit rows', () => {
  it('no name, mobile or ID number in changes, meta, labels or reasons', async () => {
    await t.audit.flushAccess();
    const rows = (await auditRows(t.prisma, a.tenantId)).filter(
      (r) =>
        r.action.startsWith('WATCHLIST.') ||
        r.action === 'VISIT.EDITED' ||
        r.action === 'DATA_ACCESS.AUDIT_EXPORTED',
    );
    expect(rows.length).toBeGreaterThan(10);
    const text = JSON.stringify(
      rows.map((r) => [r.changes, r.meta, r.entityLabel, r.reason, r.entityId]),
    );
    for (const value of PERSONAL) expect(text, value).not.toContain(value);
  });
});
