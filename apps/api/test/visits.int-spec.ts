/**
 * @file test/visits.int-spec.ts
 * @module api/test
 *
 * Integration tests of the demo-track visit journey (DEMO_PLAN §1, §3) against entrygate_test,
 * through the real HTTP stack:
 *   - admin creates visitor types and publishes forms (audited CONFIG.*);
 *   - check-in without approval → CHECKED_IN + badge + QR + audit row;
 *   - check-in with approval → PENDING; host approves → CHECKED_IN; reject → REJECTED;
 *   - override with a reason; check-out by QR, QR reuse → 404;
 *   - invalid customData → 400; stale form version → 409 FORM_OUTDATED;
 *   - sensitive ID numbers are stored masked + hashed only;
 *   - watchlist BLOCK → 409 and a stored BLOCKED visit;
 *   - photo upload/download, tenant isolation (another tenant's guard sees 404);
 *   - report summary counts, xlsx export + audit row, audit viewer;
 *   - full visitor mobiles only with `visitor.mobile_view` (ADR-049): the guard gets none, admin
 *     and host do; the export is full or masked by the exporter's permission; ADR-053: no guard
 *     route (check-in/out, inside, pending, log, detail, lookup) or SSE payload carries one;
 *   - "Met host" (ADR-050): only the visit's own host marks it, only while CHECKED_IN, once
 *     (idempotent), audited VISIT.HOST_MET + SSE; the guard sees `hostMetAt`; the setting off
 *     hides the field and refuses the call; the register export has the "Met host" column;
 *   - sharing the visitor pass (ADR-064): refused until `badge.shareEnabled` is on, then only for
 *     a visitor inside, only at the user's own tenant and with visit.checkin; audited each time.
 */
import {
  maskMobile,
  type AuditLogPage,
  type VisitDetail,
  type VisitSummary,
  type VisitorType,
} from '@entrygate/shared';
import ExcelJS from 'exceljs';
import sharp from 'sharp';
import request from 'supertest';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { EventsHub } from '../src/modules/events/events-hub.service.js';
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
let adminA: string;
let guardA: string;
let hostA: string;
let guardB: string;
let guest: VisitorType;
let vendor: VisitorType;

const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function login(email: string): Promise<string> {
  const res = await request(t.http)
    .post(api('/auth/login'))
    .send({ email, password: FIXTURE_PASSWORD });
  expect(res.status).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

const TYPE_DEFAULTS = {
  color: '#FA8C16',
  photoRequired: false,
  maxDurationMinutes: 240,
  isActive: true,
  sortOrder: 10,
};

/** Check-in body for a type, with its current published form. */
function visitBody(type: VisitorType, mobile: string, customData: Record<string, unknown>) {
  return {
    visitorTypeId: type.id,
    mobile,
    fullName: 'Ravi Kumar',
    hostEmployeeId: a.host.employeeId,
    purpose: 'Meeting',
    customData,
    formVersionId: type.form.versionId,
    consent: true,
  };
}

async function checkIn(
  body: ReturnType<typeof visitBody> & { photoFileId?: string },
  token = guardA,
  gateId = a.gateId,
) {
  return request(t.http)
    .post(api('/visits'))
    .set(bearer(token))
    .set('x-gate-id', gateId)
    .send(body);
}

beforeAll(async () => {
  t = await createTestApp();
  a = await createTenantFixture(t.prisma);
  b = await createTenantFixture(t.prisma);
  [adminA, guardA, guardB] = await Promise.all([
    login(a.admin.email),
    login(a.guard.email),
    login(b.guard.email),
  ]);
  const hostLogin = await request(t.http)
    .post(api('/auth/login'))
    .send({ login: a.host.email, password: FIXTURE_PASSWORD });
  expect(hostLogin.status).toBe(200);
  hostA = (hostLogin.body as { accessToken: string }).accessToken;

  // Visitor types through the admin API (covers create + publish).
  const g = await request(t.http)
    .post(api('/admin/visitor-types'))
    .set(bearer(adminA))
    .send({ ...TYPE_DEFAULTS, code: 'GUEST', name: 'Guest', requiresApproval: false });
  expect(g.status).toBe(201);
  const v = await request(t.http)
    .post(api('/admin/visitor-types'))
    .set(bearer(adminA))
    .send({ ...TYPE_DEFAULTS, code: 'VENDOR', name: 'Vendor', requiresApproval: true });
  expect(v.status).toBe(201);
  const pg = await request(t.http)
    .put(api(`/admin/visitor-types/${(g.body as VisitorType).id}/form`))
    .set(bearer(adminA))
    .send({
      definition: {
        consentText: 'I consent.',
        fields: [{ key: 'company', label: 'Company', type: 'text', required: false }],
      },
    });
  expect(pg.status).toBe(200);
  guest = pg.body as VisitorType;
  const pv = await request(t.http)
    .put(api(`/admin/visitor-types/${(v.body as VisitorType).id}/form`))
    .set(bearer(adminA))
    .send({
      definition: {
        consentText: 'I consent. Only the last 4 characters of my ID are stored.',
        fields: [
          { key: 'company', label: 'Company', type: 'text', required: true },
          {
            key: 'idNumber',
            label: 'ID number',
            type: 'text',
            required: true,
            sensitive: 'id_number',
          },
        ],
      },
    });
  expect(pv.status).toBe(200);
  vendor = pv.body as VisitorType;
  expect(vendor.form.version).toBe(2);
});

afterAll(async () => {
  await t.audit.flushAccess();
  await retireFixtures(t.prisma, a, b);
  await t.app.close();
});

describe('visitor types', () => {
  it('lists active types for the guard and audits config changes', async () => {
    const res = await request(t.http).get(api('/visitor-types')).set(bearer(guardA));
    expect(res.status).toBe(200);
    expect((res.body as VisitorType[]).map((x) => x.code)).toEqual(['GUEST', 'VENDOR']);
    const actions = (await auditRows(t.prisma, a.tenantId)).map((r) => r.action);
    expect(actions).toContain('CONFIG.VISITOR_TYPE_CREATED');
    const published = (await auditRows(t.prisma, a.tenantId)).filter(
      (r) => r.action === 'CONFIG.FORM_PUBLISHED' && r.entityLabel?.endsWith('v2'),
    );
    expect(published).toHaveLength(2);
    expect(JSON.stringify(published[1]?.changes)).toContain('fields.idNumber');
  });

  it('refuses the admin list to a guard', async () => {
    const res = await request(t.http).get(api('/admin/visitor-types')).set(bearer(guardA));
    expect(res.status).toBe(403);
  });
});

describe('check-in', () => {
  it('without approval → CHECKED_IN with badge, QR and an audit row', async () => {
    const res = await checkIn(visitBody(guest, '9123456780', { company: 'Acme' }));
    expect(res.status).toBe(201);
    const visit = res.body as VisitSummary;
    expect(visit.status).toBe('CHECKED_IN');
    expect(visit.badgeNo).toMatch(/^HQ-\d{6}-0001$/);
    expect(visit.qrToken).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(visit.visitor.mobileMasked).toBe('91xxxxxx80');
    // ADR-049: the guard has no visitor.mobile_view, so the full number is not in the response.
    expect(visit.visitor.mobile).toBeUndefined();
    expect(visit.gateIn?.id).toBe(a.gateId);
    expect(visit.expectedOutAt).not.toBeNull();
    const rows = await auditRows(t.prisma, a.tenantId);
    const row = rows.find((r) => r.action === 'VISIT.CHECKED_IN' && r.entityId === visit.id);
    expect(row?.entityLabel).toBe(`Visit ${visit.badgeNo}`);
    expect(row?.gateId).toBe(a.gateId);

    const lookup = await request(t.http)
      .get(api('/visitors/lookup?mobile=9123456780'))
      .set(bearer(guardA));
    expect(lookup.body).toMatchObject({
      visitor: {
        fullName: 'Ravi Kumar',
        visitCount: 1,
        lastCustomData: { GUEST: { company: 'Acme' } },
      },
      watchlist: 'NONE',
    });
  });

  it('rejects invalid customData with 400 and field paths', async () => {
    const res = await checkIn(visitBody(vendor, '9123456781', { idNumber: '1234' }));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(res.body.details)).toContain('customData.company');
    const extra = await checkIn(visitBody(guest, '9123456781', { company: 'X', hacked: 'y' }));
    expect(extra.status).toBe(400);
  });

  it('stores a sensitive ID only masked + hashed', async () => {
    const res = await checkIn(
      visitBody(vendor, '9123456782', { company: 'ABC Traders', idNumber: '2345 6789 9012' }),
    );
    expect(res.status).toBe(201);
    const id = (res.body as VisitSummary).id;
    const row = await t.prisma.visit.findUniqueOrThrow({ where: { id } });
    expect(row.customData).toEqual({ company: 'ABC Traders', idNumber: 'XXXXXXXX9012' });
    expect(row.idNumberMasked).toBe('XXXXXXXX9012');
    expect(row.idNumberHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain('23456789');
    const visitor = await t.prisma.visitor.findFirstOrThrow({
      where: { tenantId: a.tenantId, mobile: '9123456782' },
    });
    expect(visitor.profile).toEqual({ VENDOR: { company: 'ABC Traders' } });
  });
});

describe('approval flow', () => {
  it('with approval → PENDING; the host approves → CHECKED_IN', async () => {
    const res = await checkIn(
      visitBody(vendor, '9123456783', { company: 'B', idNumber: 'ABCDE1234F' }),
    );
    expect(res.status).toBe(201);
    const pending = res.body as VisitSummary;
    expect(pending.status).toBe('PENDING_APPROVAL');
    expect(pending.badgeNo).toBeNull();
    expect(pending.approvalRequestedAt).not.toBeNull();

    const gateList = await request(t.http).get(api('/visits/pending')).set(bearer(guardA));
    expect((gateList.body.items as VisitSummary[]).map((v) => v.id)).toContain(pending.id);

    const mine = await request(t.http).get(api('/approvals/mine')).set(bearer(hostA));
    expect(mine.status).toBe(200);
    const items = mine.body.items as VisitSummary[];
    expect(items.map((v) => v.id)).toContain(pending.id);
    expect(items[0]?.qrToken).toBeNull();
    // ADR-049: the host holds visitor.mobile_view by default and sees the full number.
    expect(items.find((v) => v.id === pending.id)?.visitor.mobile).toBe('9123456783');
    const gateItem = (gateList.body.items as VisitSummary[]).find((v) => v.id === pending.id);
    expect(gateItem?.visitor.mobileMasked).toBe('91xxxxxx83');
    expect(gateItem?.visitor.mobile).toBeUndefined();

    const decided = await request(t.http)
      .post(api(`/approvals/${pending.id}/decision`))
      .set(bearer(hostA))
      .send({ decision: 'APPROVE' });
    expect(decided.status).toBe(200);
    expect(decided.body.status).toBe('CHECKED_IN');
    expect(decided.body.badgeNo).toMatch(/^HQ-\d{6}-\d{4}$/);

    const again = await request(t.http)
      .post(api(`/approvals/${pending.id}/decision`))
      .set(bearer(hostA))
      .send({ decision: 'REJECT' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('INVALID_STATE');

    const actions = (await auditRows(t.prisma, a.tenantId))
      .filter((r) => r.entityId === pending.id)
      .map((r) => r.action);
    expect(actions).toEqual(['VISIT.APPROVAL_REQUESTED', 'APPROVAL.APPROVED', 'VISIT.CHECKED_IN']);
  });

  it('reject → REJECTED', async () => {
    const res = await checkIn(
      visitBody(vendor, '9123456784', { company: 'C', idNumber: 'X1234567' }),
    );
    const decided = await request(t.http)
      .post(api(`/approvals/${(res.body as VisitSummary).id}/decision`))
      .set(bearer(hostA))
      .send({ decision: 'REJECT', remarks: 'Not expected today' });
    expect(decided.status).toBe(200);
    expect(decided.body.status).toBe('REJECTED');
    const approval = await t.prisma.approval.findFirstOrThrow({
      where: { visitId: (res.body as VisitSummary).id },
    });
    expect(approval).toMatchObject({ status: 'REJECTED', remarks: 'Not expected today' });
  });

  it('override needs a reason and admits the visit', async () => {
    const res = await checkIn(
      visitBody(vendor, '9123456785', { company: 'D', idNumber: 'Y1234567' }),
    );
    const id = (res.body as VisitSummary).id;
    const short = await request(t.http)
      .post(api(`/visits/${id}/override`))
      .set(bearer(adminA))
      .send({ reason: 'ok' });
    expect(short.status).toBe(400);
    const forbidden = await request(t.http)
      .post(api(`/visits/${id}/override`))
      .set(bearer(guardA))
      .send({ reason: 'Host not answering' });
    expect(forbidden.status).toBe(403);
    const ok = await request(t.http)
      .post(api(`/visits/${id}/override`))
      .set(bearer(adminA))
      .send({ reason: 'Host not answering the phone' });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('CHECKED_IN');
    const row = (await auditRows(t.prisma, a.tenantId)).find(
      (r) => r.action === 'VISIT.OVERRIDDEN' && r.entityId === id,
    );
    expect(row?.reason).toBe('Host not answering the phone');
  });
});

describe('check-out', () => {
  it('by QR; reusing the QR answers 404', async () => {
    const res = await checkIn(visitBody(guest, '9123456786', {}));
    const visit = res.body as VisitSummary;
    expect(visit.qrToken).toBeTruthy();
    const out = await request(t.http)
      .post(api('/visits/checkout'))
      .set(bearer(guardA))
      .set('x-gate-id', a.gateId)
      .send({ qrToken: visit.qrToken });
    expect(out.status).toBe(200);
    expect(out.body.status).toBe('CHECKED_OUT');
    expect(out.body.gateOut?.id).toBe(a.gateId);
    const reuse = await request(t.http)
      .post(api('/visits/checkout'))
      .set(bearer(guardA))
      .send({ qrToken: visit.qrToken });
    expect(reuse.status).toBe(404);
    const byId = await request(t.http)
      .post(api('/visits/checkout'))
      .set(bearer(guardA))
      .send({ visitId: visit.id });
    expect(byId.status).toBe(409);
    const inside = await request(t.http).get(api('/visits/inside')).set(bearer(guardA));
    expect((inside.body.items as VisitSummary[]).map((v) => v.id)).not.toContain(visit.id);
  });
});

describe('form versions and watchlist', () => {
  it('refuses a stale form version with 409 FORM_OUTDATED', async () => {
    const publish = await request(t.http)
      .put(api(`/admin/visitor-types/${guest.id}/form`))
      .set(bearer(adminA))
      .send({
        definition: {
          consentText: 'I consent.',
          fields: [
            { key: 'company', label: 'Company', type: 'text', required: false },
            { key: 'laptopSerial', label: 'Laptop serial no.', type: 'text', required: false },
          ],
        },
      });
    expect(publish.status).toBe(200);
    const stale = await checkIn(visitBody(guest, '9123456787', {}));
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('FORM_OUTDATED');
    guest = publish.body as VisitorType;
    const fresh = await checkIn(visitBody(guest, '9123456787', { laptopSerial: 'SN-1' }));
    expect(fresh.status).toBe(201);
  });

  it('BLOCK → 409 WATCHLIST_BLOCKED and a BLOCKED visit', async () => {
    await t.prisma.watchlistEntry.create({
      data: {
        id: uuidv7(),
        tenantId: a.tenantId,
        mobile: '9123456789',
        name: 'Test',
        reason: 'test',
        action: 'BLOCK',
      },
    });
    const lookup = await request(t.http)
      .get(api('/visitors/lookup?mobile=9123456789'))
      .set(bearer(guardA));
    expect(lookup.body.watchlist).toBe('BLOCK');
    const res = await checkIn(visitBody(guest, '9123456789', {}));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('WATCHLIST_BLOCKED');
    const blocked = await t.prisma.visit.findFirstOrThrow({
      where: { tenantId: a.tenantId, status: 'BLOCKED' },
    });
    expect(blocked.badgeNo).toBeNull();
    const actions = (await auditRows(t.prisma, a.tenantId))
      .filter((r) => r.entityId === blocked.id)
      .map((r) => r.action);
    expect(actions).toEqual(['WATCHLIST.MATCHED', 'VISIT.BLOCKED']);
  });
});

describe('photos and tenant isolation', () => {
  it('uploads a photo as a small JPEG and streams it; another tenant gets 404', async () => {
    const png = await sharp({
      create: { width: 1200, height: 900, channels: 3, background: { r: 10, g: 120, b: 200 } },
    })
      .png()
      .toBuffer();
    const up = await request(t.http)
      .post(api('/files?kind=VISITOR_PHOTO'))
      .set(bearer(guardA))
      .attach('file', png, { filename: 'photo.png', contentType: 'image/png' });
    expect(up.status).toBe(201);
    const fileId = (up.body as { id: string }).id;
    const bad = await request(t.http)
      .post(api('/files'))
      .set(bearer(guardA))
      .attach('file', Buffer.from('not an image'), {
        filename: 'x.jpg',
        contentType: 'image/jpeg',
      });
    expect(bad.status).toBe(400);

    const res = await checkIn({ ...visitBody(guest, '9123456788', {}), photoFileId: fileId });
    expect(res.status).toBe(201);
    const visitId = (res.body as VisitSummary).id;

    const get = await request(t.http)
      .get(api(`/files/${fileId}`))
      .set(bearer(guardA))
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(get.status).toBe(200);
    expect(get.headers['content-type']).toContain('image/jpeg');
    expect((await sharp(get.body as Buffer).metadata()).width).toBe(640);

    // The host of the visit may see the photo too (approval ring).
    const host = await request(t.http)
      .get(api(`/files/${fileId}`))
      .set(bearer(hostA));
    expect(host.status).toBe(200);

    const otherFile = await request(t.http)
      .get(api(`/files/${fileId}`))
      .set(bearer(guardB));
    expect(otherFile.status).toBe(404);
    const otherVisit = await request(t.http)
      .get(api(`/visits/${visitId}`))
      .set(bearer(guardB));
    expect(otherVisit.status).toBe(404);
    const otherList = await request(t.http).get(api('/visits/inside')).set(bearer(guardB));
    expect(otherList.body.items).toEqual([]);

    const detail = await request(t.http)
      .get(api(`/visits/${visitId}`))
      .set(bearer(guardA));
    expect(detail.status).toBe(200);
    expect(detail.body.formDefinition.fields).toHaveLength(2);
    await t.audit.flushAccess();
    const actions = (await auditRows(t.prisma, a.tenantId)).map((r) => r.action);
    expect(actions).toContain('DATA_ACCESS.PHOTO_VIEWED');
    expect(actions).toContain('DATA_ACCESS.VISIT_VIEWED');
  });
});

describe('dashboard, reports and audit viewer', () => {
  it('counts today and summarises the range', async () => {
    const dash = await request(t.http).get(api('/dashboard/today')).set(bearer(adminA));
    expect(dash.status).toBe(200);
    // Admitted today: guest, vendor approved, vendor overridden, guest checked out, guest
    // fresh-form, guest with photo = 6; one checked out.
    expect(dash.body).toMatchObject({ checkedInToday: 6, checkedOutToday: 1, insideNow: 5 });
    expect(dash.body.last7Days).toHaveLength(7);

    const summary = await request(t.http).get(api('/reports/summary')).set(bearer(adminA));
    expect(summary.status).toBe(200);
    expect(summary.body.totalVisits).toBe(6);
    expect(summary.body.byHour).toHaveLength(24);
    expect(summary.body.byDay).toHaveLength(30);
    expect(summary.body.topHosts[0]).toEqual({
      id: a.host.employeeId,
      name: 'Host One',
      visits: 6,
    });

    const guard = await request(t.http).get(api('/reports/summary')).set(bearer(guardA));
    expect(guard.status).toBe(403);
  });

  it('exports xlsx and audits the export with the row count', async () => {
    const res = await request(t.http)
      .get(api('/reports/export?format=xlsx'))
      .set(bearer(adminA))
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    expect((res.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    const row = (await auditRows(t.prisma, a.tenantId)).find(
      (r) => r.action === 'DATA_ACCESS.REPORT_EXPORTED',
    );
    expect(row?.meta).toMatchObject({ rowCount: 6, format: 'xlsx' });
  });

  it('shows full mobiles to admins only with visitor.mobile_view (ADR-049)', async () => {
    const inside = await request(t.http).get(api('/visits/inside')).set(bearer(adminA));
    expect(inside.status).toBe(200);
    const ravi = (inside.body.items as VisitSummary[]).find(
      (v) => v.visitor.mobileMasked === '91xxxxxx80',
    );
    expect(ravi?.visitor.mobile).toBe('9123456780');
    const asAdmin = await request(t.http)
      .get(api(`/visits/${ravi?.id}`))
      .set(bearer(adminA));
    expect(asAdmin.body.visitor.mobile).toBe('9123456780');
    const asGuard = await request(t.http)
      .get(api(`/visits/${ravi?.id}`))
      .set(bearer(guardA));
    expect(asGuard.status).toBe(200);
    expect(asGuard.body.visitor).not.toHaveProperty('mobile');
    expect(asGuard.body.visitor.mobileMasked).toBe('91xxxxxx80');
  });

  it('never gives the guard a full visitor mobile: routes and live events (ADR-053)', async () => {
    const full = '9123456791';
    const hub = t.app.get(EventsHub);
    // `publish` is the hub's single exit for every SSE event (private: spied through a cast).
    const spy = vi.spyOn(hub as unknown as { publish: (...a: unknown[]) => void }, 'publish');
    try {
      const created = await checkIn(visitBody(guest, full, {}));
      expect(created.status).toBe(201);
      const visit = created.body as VisitSummary;
      const reads = await Promise.all(
        [
          '/visits/inside',
          '/visits/pending',
          `/visits?q=${full}`,
          `/visits/${visit.id}`,
          `/visitors/lookup?identifier=${full}`,
        ].map((path) => request(t.http).get(api(path)).set(bearer(guardA))),
      );
      const out = await request(t.http)
        .post(api('/visits/checkout'))
        .set(bearer(guardA))
        .set('x-gate-id', a.gateId)
        .send({ visitId: visit.id });
      expect(out.status).toBe(200);
      expect(reads.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
      for (const res of [created, ...reads, out]) {
        expect(JSON.stringify(res.body)).not.toContain(full);
      }
      // The search by the full number still finds the visit (the guard typed it).
      expect((reads[2]?.body.items as VisitSummary[]).map((v) => v.id)).toContain(visit.id);
      expect(spy).toHaveBeenCalled();
      expect(JSON.stringify(spy.mock.calls.map((c) => c.slice(0, 3)))).not.toContain(full);
    } finally {
      spy.mockRestore();
    }
  });

  it('exports full mobiles with visitor.mobile_view and masked ones without (ADR-049)', async () => {
    /** Downloads the register and returns the Mobile column (header excluded). */
    const mobiles = async (): Promise<string[]> => {
      const res = await request(t.http)
        .get(api('/reports/export?format=xlsx'))
        .set(bearer(adminA))
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      expect(res.status).toBe(200);
      const book = new ExcelJS.Workbook();
      // ExcelJS types its input as its own Buffer interface; a Node Buffer is accepted at runtime.
      await book.xlsx.load(res.body as ExcelJS.Buffer);
      const sheet = book.worksheets[0];
      const col = sheet?.getRow(1).values as unknown[];
      const idx = col.indexOf('Mobile');
      const out: string[] = [];
      sheet?.eachRow((row, n) => {
        if (n > 1) out.push(row.getCell(idx).text);
      });
      return out;
    };
    const exportRows = async () =>
      (await auditRows(t.prisma, a.tenantId)).filter(
        (r) => r.action === 'DATA_ACCESS.REPORT_EXPORTED',
      );

    const full = await mobiles();
    expect(full).toContain('9123456780');
    expect(full.every((m) => !m.includes('x'))).toBe(true);
    expect((await exportRows()).at(-1)?.meta).toMatchObject({ fullMobiles: true });

    // An exporter without the permission (an admin edited their role) gets masked numbers.
    const admin = await t.prisma.user.findUniqueOrThrow({ where: { id: a.admin.id } });
    await t.prisma.rolePermission.delete({
      where: { roleId_permission: { roleId: admin.roleId, permission: 'visitor.mobile_view' } },
    });
    try {
      const masked = await mobiles();
      expect(masked).toContain('91xxxxxx80');
      expect(masked).not.toContain('9123456780');
      expect((await exportRows()).at(-1)?.meta).toMatchObject({ fullMobiles: false });
    } finally {
      await t.prisma.rolePermission.create({
        data: { tenantId: a.tenantId, roleId: admin.roleId, permission: 'visitor.mobile_view' },
      });
    }
  });

  it('lists the audit log with a cursor and an entity timeline', async () => {
    const page = await request(t.http).get(api('/audit/logs?limit=5')).set(bearer(adminA));
    expect(page.status).toBe(200);
    const first = page.body as AuditLogPage;
    expect(first.items).toHaveLength(5);
    expect(first.nextCursor).toBeTruthy();
    const cursor = first.nextCursor ?? '';
    const next = await request(t.http)
      .get(api(`/audit/logs?limit=5&cursor=${cursor}`))
      .set(bearer(adminA));
    expect(BigInt((next.body as AuditLogPage).items[0]?.seq ?? '0')).toBeLessThan(BigInt(cursor));

    const visitRow = (await auditRows(t.prisma, a.tenantId)).find(
      (r) => r.action === 'APPROVAL.APPROVED',
    );
    const timeline = await request(t.http)
      .get(api(`/audit/entity/Visit/${visitRow?.entityId}`))
      .set(bearer(adminA));
    expect(timeline.status).toBe(200);
    expect((timeline.body as AuditLogPage).items.map((i) => i.action)).toEqual([
      'VISIT.APPROVAL_REQUESTED',
      'APPROVAL.APPROVED',
      'VISIT.CHECKED_IN',
    ]);
    const filtered = await request(t.http)
      .get(api('/audit/logs?category=CONFIG'))
      .set(bearer(adminA));
    expect(
      (filtered.body.items as Array<{ category: string }>).every((i) => i.category === 'CONFIG'),
    ).toBe(true);
    const guard = await request(t.http).get(api('/audit/logs')).set(bearer(guardA));
    expect(guard.status).toBe(403);
  });
});

describe('mobile number on the visitor pass (ADR-072)', () => {
  it('is masked by default; full or none by setting, only at the gate and while inside', async () => {
    const mobile = '9123456782';
    const checkedIn = await checkIn(visitBody(guest, mobile, {}));
    expect(checkedIn.body.status).toBe('CHECKED_IN');
    const id = checkedIn.body.id as string;
    const open = async (token: string) =>
      (
        await request(t.http)
          .get(api(`/visits/${id}`))
          .set(bearer(token))
      ).body as VisitDetail;
    const scope = { scopeType: 'SITE', scopeId: a.siteId };
    const choose = async (value: string) => {
      const set = await request(t.http)
        .put(api('/admin/config/badge.mobileDisplay'))
        .set(bearer(adminA))
        .send({ ...scope, value, reason: 'Pass number test' });
      expect(set.status).toBe(200);
    };

    expect((await open(guardA)).passMobile).toBe(maskMobile(mobile));
    try {
      await choose('FULL');
      const atGate = await open(guardA);
      expect(atGate.passMobile).toBe(mobile);
      // Only the pass: the visitor block and the lists stay masked for a guard.
      expect(JSON.stringify(atGate.visitor)).not.toContain(mobile);
      const inside = await request(t.http).get(api('/visits/inside')).set(bearer(guardA));
      expect(inside.status).toBe(200);
      expect(JSON.stringify(inside.body)).not.toContain(mobile);
      // No visit.checkin (host): nothing about the pass.
      expect(await open(hostA)).not.toHaveProperty('passMobile');

      await choose('HIDDEN');
      expect((await open(guardA)).passMobile).toBeNull();

      await choose('FULL');
      const out = await request(t.http)
        .post(api('/visits/checkout'))
        .set(bearer(guardA))
        .set('x-gate-id', a.gateId)
        .send({ visitId: id });
      expect(out.status).toBe(200);
      expect(JSON.stringify(await open(guardA))).not.toContain(mobile);
    } finally {
      const reset = await request(t.http)
        .post(api('/admin/config/badge.mobileDisplay/reset'))
        .set(bearer(adminA))
        .send(scope);
      expect(reset.status).toBeLessThan(300);
    }
  });
});

describe('share the visitor pass (ADR-064)', () => {
  const makePdf = (id: string, token: string) =>
    request(t.http)
      .post(api(`/visits/${id}/badge/pdf`))
      .set(bearer(token));
  const pdfRows = async (visitId: string) =>
    (await auditRows(t.prisma, a.tenantId)).filter(
      (r) => r.action === 'VISIT.BADGE_PDF_CREATED' && r.entityId === visitId,
    );

  it('is off by default; when on, allowed for a visitor inside and audited', async () => {
    const checkedIn = await checkIn(visitBody(guest, '9123456781', {}));
    expect(checkedIn.body.status).toBe('CHECKED_IN');
    const id = checkedIn.body.id as string;

    const off = await makePdf(id, guardA);
    expect([off.status, off.body.code]).toEqual([403, 'BADGE_SHARE_DISABLED']);
    expect(await pdfRows(id)).toHaveLength(0);

    const scope = { scopeType: 'SITE', scopeId: a.siteId };
    const set = await request(t.http)
      .put(api('/admin/config/badge.shareEnabled'))
      .set(bearer(adminA))
      .send({ ...scope, value: true, reason: 'Client asked for it' });
    expect(set.status).toBe(200);
    try {
      expect((await makePdf(id, guardA)).status).toBe(204);
      const rows = await pdfRows(id);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.actorUserId).toBe(a.guard.id);
      const recorded = JSON.stringify([rows[0]?.changes, rows[0]?.meta, rows[0]?.entityLabel]);
      expect(recorded).not.toContain('Ravi');
      expect(recorded).not.toContain('9123456781');

      // No visit.checkin (host), another tenant's guard.
      expect((await makePdf(id, hostA)).status).toBe(403);
      expect((await makePdf(id, guardB)).status).toBe(404);

      const out = await request(t.http)
        .post(api('/visits/checkout'))
        .set(bearer(guardA))
        .set('x-gate-id', a.gateId)
        .send({ visitId: id });
      expect(out.status).toBe(200);
      const late = await makePdf(id, guardA);
      expect([late.status, late.body.code]).toEqual([409, 'INVALID_STATE']);
      expect(await pdfRows(id)).toHaveLength(1);
    } finally {
      const reset = await request(t.http)
        .post(api('/admin/config/badge.shareEnabled/reset'))
        .set(bearer(adminA))
        .send(scope);
      expect(reset.status).toBe(200);
    }
  });
});

describe('met host (ADR-050)', () => {
  /** Checks a Guest (no approval) in and returns the CHECKED_IN visit. */
  async function admitted(mobile: string): Promise<VisitSummary> {
    const res = await checkIn(visitBody(guest, mobile, {}));
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('CHECKED_IN');
    return res.body as VisitSummary;
  }
  const markMet = (id: string, token: string) =>
    request(t.http)
      .post(api(`/visits/${id}/met`))
      .set(bearer(token));
  const metRows = async (visitId: string) =>
    (await auditRows(t.prisma, a.tenantId)).filter(
      (r) => r.action === 'VISIT.HOST_MET' && r.entityId === visitId,
    );

  it('lets the host mark their own visitor once; audited, live, visible to the guard', async () => {
    const visit = await admitted('9123456791');
    expect(visit.hostMetAt).toBeNull();
    const hub = t.app.get(EventsHub);
    const spy = vi.spyOn(hub, 'visitUpdated');
    try {
      const res = await markMet(visit.id, hostA);
      expect(res.status).toBe(200);
      const metAt = (res.body as VisitSummary).hostMetAt;
      expect(metAt).toEqual(expect.any(String));
      expect(spy).toHaveBeenCalledWith(
        a.tenantId,
        expect.objectContaining({ visitId: visit.id, status: 'CHECKED_IN' }),
      );

      const rows = await metRows(visit.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.actorUserId).toBe(a.host.id);
      expect(rows[0]?.meta).toMatchObject({ minutesAfterCheckIn: expect.any(Number) });
      // No personal data in the record (CLAUDE.md rule 5).
      const recorded = JSON.stringify([rows[0]?.changes, rows[0]?.meta, rows[0]?.entityLabel]);
      expect(recorded).not.toContain('Ravi');
      expect(recorded).not.toContain('9123456791');
      const stored = await t.prisma.visit.findUniqueOrThrow({ where: { id: visit.id } });
      expect(stored.hostMetBy).toBe(a.host.id);

      // Idempotent: a second tap answers 200 with the same time, writes and sends nothing.
      spy.mockClear();
      const again = await markMet(visit.id, hostA);
      expect(again.status).toBe(200);
      expect(again.body.hostMetAt).toBe(metAt);
      expect(await metRows(visit.id)).toHaveLength(1);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }

    // The guard sees it on Inside now and in the detail.
    const inside = await request(t.http).get(api('/visits/inside')).set(bearer(guardA));
    const row = (inside.body.items as VisitSummary[]).find((v) => v.id === visit.id);
    expect(row?.hostMetAt).toEqual(expect.any(String));
    const detail = await request(t.http)
      .get(api(`/visits/${visit.id}`))
      .set(bearer(guardA));
    expect(detail.body.hostMetAt).toEqual(expect.any(String));
  });

  it('refuses the guard, an admin and another host (403)', async () => {
    const visit = await admitted('9123456792');
    // Guard: no approval.decide at all.
    expect((await markMet(visit.id, guardA)).status).toBe(403);
    // Admin: holds approval.decide but is not this visit's host.
    const asAdmin = await markMet(visit.id, adminA);
    expect([asAdmin.status, asAdmin.body.code]).toEqual([403, 'NOT_YOUR_VISIT']);
    // Another host of the same tenant.
    const hostUser = await t.prisma.user.findUniqueOrThrow({ where: { id: a.host.id } });
    const employeeId = uuidv7();
    await t.prisma.employee.create({
      data: {
        id: employeeId,
        tenantId: a.tenantId,
        code: 'E002',
        name: 'Host Two',
        siteId: a.siteId,
      },
    });
    const otherEmail = `host2@${a.slug}.test`;
    await t.prisma.user.create({
      data: {
        id: uuidv7(),
        tenantId: a.tenantId,
        name: 'Host Two',
        email: otherEmail,
        employeeId,
        passwordHash: hostUser.passwordHash,
        roleId: hostUser.roleId,
        siteIds: [a.siteId],
      },
    });
    const other = await request(t.http)
      .post(api('/auth/login'))
      .send({ login: otherEmail, password: FIXTURE_PASSWORD });
    expect(other.status).toBe(200);
    const asOther = await markMet(visit.id, (other.body as { accessToken: string }).accessToken);
    expect([asOther.status, asOther.body.code]).toEqual([403, 'NOT_YOUR_VISIT']);
    expect(await metRows(visit.id)).toHaveLength(0);
    // Unknown visit: 404.
    expect((await markMet(uuidv7(), hostA)).status).toBe(404);
  });

  it('only while the visitor is inside (409), and check-out is never blocked', async () => {
    const visit = await admitted('9123456793');
    // Not met, but the guard can still check out (the warning is the web app's job).
    const out = await request(t.http)
      .post(api('/visits/checkout'))
      .set(bearer(guardA))
      .set('x-gate-id', a.gateId)
      .send({ visitId: visit.id });
    expect(out.status).toBe(200);
    expect(out.body.hostMetAt).toBeNull();
    const late = await markMet(visit.id, hostA);
    expect([late.status, late.body.code]).toEqual([409, 'INVALID_STATE']);

    const pending = await checkIn({
      ...visitBody(vendor, '9123456794', { company: 'Acme', idNumber: 'ABCD9876' }),
    });
    expect(pending.body.status).toBe('PENDING_APPROVAL');
    expect((await markMet(pending.body.id as string, hostA)).status).toBe(409);
  });

  it('switched off at the site: no hostMetAt in lists and the call is refused', async () => {
    const visit = await admitted('9123456795');
    const set = await request(t.http)
      .put(api('/admin/config/visit.hostConfirmsMeeting'))
      .set(bearer(adminA))
      .send({ scopeType: 'SITE', scopeId: a.siteId, value: false, reason: 'Not used here' });
    expect(set.status).toBe(200);
    try {
      const inside = await request(t.http).get(api('/visits/inside')).set(bearer(guardA));
      const row = (inside.body.items as VisitSummary[]).find((v) => v.id === visit.id);
      expect(row).toBeDefined();
      expect(row).not.toHaveProperty('hostMetAt');
      const off = await markMet(visit.id, hostA);
      expect([off.status, off.body.code]).toEqual([403, 'HOST_MEET_DISABLED']);
    } finally {
      const reset = await request(t.http)
        .post(api('/admin/config/visit.hostConfirmsMeeting/reset'))
        .set(bearer(adminA))
        .send({ scopeType: 'SITE', scopeId: a.siteId });
      expect(reset.status).toBe(200);
    }
    expect((await markMet(visit.id, hostA)).status).toBe(200);
  });

  /** The "Met host" column of the exported register. */
  const metTimes = async (): Promise<string[]> => {
    const res = await request(t.http)
      .get(api('/reports/export?format=xlsx'))
      .set(bearer(adminA))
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
    const header = sheet?.getRow(1).values as unknown[];
    const idx = header.indexOf('Met host');
    expect(idx).toBeGreaterThan(0);
    const times: string[] = [];
    sheet?.eachRow((row, n) => {
      if (n > 1) times.push(row.getCell(idx).text);
    });
    return times;
  };

  it('puts the met time in the register export, in the configured time format (ADR-063)', async () => {
    const times = await metTimes();
    expect(times.some((x) => /^\d{2}:\d{2} [ap]m$/.test(x))).toBe(true);
    expect(times.some((x) => x === '')).toBe(true);
    const set = await request(t.http)
      .put(api('/admin/config/i18n.timeFormat'))
      .set(bearer(adminA))
      .send({ scopeType: 'TENANT', value: '24h' });
    expect(set.status).toBe(200);
    expect((await metTimes()).some((x) => /^\d{2}:\d{2}$/.test(x))).toBe(true);
  });
});
