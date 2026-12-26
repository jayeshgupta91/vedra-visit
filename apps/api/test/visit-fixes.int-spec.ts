/**
 * @file test/visit-fixes.int-spec.ts
 * @module api/test
 *
 * Regression tests of the visit and job bugs found in the 2026-12-26 review, through the real HTTP
 * stack against entrygate_test:
 *   - a visit counts for the visitor only once admitted (direct, approved, override, timeout,
 *     invite), so a rejected visitor is not "repeat" for `autoApproveIf`;
 *   - two gates registering the same new visitor at the same moment both succeed;
 *   - an offline check-out of a visit that is already checked out → 409, an online scan → 404;
 *   - editing answers with an unchanged masked ID works for a field with a pattern; a corrected ID
 *     on the watchlist is audited and alerts the supervisors;
 *   - a deadlock is retried (real one in PostgreSQL) and its effects happen once;
 *   - overstay: more than 200 flagged visits do not hide a new one, an extended stay alerts again;
 *   - expected list: around midnight it also has who may arrive now from the neighbouring day;
 *   - photo purge: 5,000 photos kept longer do not hide a due one.
 */
import type {
  ApprovalPolicy,
  ExpectedVisitList,
  VisitSummary,
  VisitorType,
} from '@entrygate/shared';
import request from 'supertest';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RequestContext } from '../src/common/context/request-context.js';
import { TenantPrismaService } from '../src/common/prisma/tenant-prisma.service.js';
import { EventsHub } from '../src/modules/events/events-hub.service.js';
import { MaintenanceService } from '../src/modules/maintenance/maintenance.service.js';
import { NotificationRouter } from '../src/modules/notifications/notification-router.service.js';
import { SchedulerService } from '../src/modules/scheduler/scheduler.service.js';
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
let guard: string;
let host: string;
/** No approval; an ID field with a pattern. */
let guest: VisitorType;
/** Approval by policy: host, auto-approve repeat visitors, admit after the last timeout. */
let vendor: VisitorType;

const MIN = 60_000;
const DAY = 86_400_000;
const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const asSystem = <T>(fn: () => Promise<T>) =>
  RequestContext.runAsSystem(fn, { tenantId: a.tenantId });

async function login(email: string): Promise<string> {
  const res = await request(t.http)
    .post(api('/auth/login'))
    .send({ email, password: FIXTURE_PASSWORD });
  expect(res.status).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

const post = (path: string, body: object, token = admin) =>
  request(t.http).post(api(path)).set(bearer(token)).send(body);

async function makeType(
  code: string,
  requiresApproval: boolean,
  fields: object[],
): Promise<VisitorType> {
  const created = await post('/admin/visitor-types', {
    code,
    name: code,
    color: '#1677FF',
    photoRequired: false,
    maxDurationMinutes: 60,
    isActive: true,
    sortOrder: 10,
    requiresApproval,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const published = await request(t.http)
    .put(api(`/admin/visitor-types/${(created.body as VisitorType).id}/form`))
    .set(bearer(admin))
    .send({ definition: { consentText: 'I consent.', fields } });
  expect(published.status, JSON.stringify(published.body)).toBe(200);
  return published.body as VisitorType;
}

const company = { key: 'company', label: 'Company', type: 'text', required: false };

function checkIn(type: VisitorType, mobile: string, extra: Record<string, unknown> = {}) {
  return request(t.http)
    .post(api('/visits'))
    .set(bearer(guard))
    .set('x-gate-id', a.gateId)
    .send({
      visitorTypeId: type.id,
      mobile,
      fullName: 'Kiran Rao',
      hostEmployeeId: a.host.employeeId,
      purpose: 'Meeting',
      customData: {},
      formVersionId: type.form.versionId,
      consent: true,
      ...extra,
    });
}

const decide = (id: string, decision: 'APPROVE' | 'REJECT') =>
  post(`/approvals/${id}/decision`, { decision }, host);

const visitorOf = (mobile: string) =>
  t.prisma.visitor.findFirstOrThrow({ where: { tenantId: a.tenantId, mobile } });

beforeAll(async () => {
  t = await createTestApp();
  a = await createTenantFixture(t.prisma);
  [admin, guard, host] = await Promise.all([
    login(a.admin.email),
    login(a.guard.email),
    login(a.host.email),
  ]);
  guest = await makeType('GUEST', false, [
    company,
    {
      key: 'idNumber',
      label: 'ID number',
      type: 'text',
      required: true,
      sensitive: 'id_number',
      pattern: '[0-9]{12}',
      maxLength: 12,
    },
  ]);
  vendor = await makeType('VENDOR', true, [company]);
  const policy = await post('/admin/approval-policies', {
    name: 'Host, repeat visitors walk in',
    onFinalTimeout: 'AUTO_APPROVE',
    definition: {
      autoApproveIf: { '==': [{ var: 'visitor.isRepeat' }, true] },
      steps: [{ approvers: ['HOST'], timeoutMinutes: 5 }],
    },
  });
  expect(policy.status, JSON.stringify(policy.body)).toBe(201);
  const linked = await request(t.http)
    .put(api(`/admin/visitor-types/${vendor.id}/approval-policy`))
    .set(bearer(admin))
    .send({ policyId: (policy.body as ApprovalPolicy).id });
  expect(linked.status).toBe(200);
  await t.prisma.notificationRule.createMany({
    data: ['OVERSTAY', 'WATCHLIST_HIT'].map((event) => ({
      id: uuidv7(),
      tenantId: a.tenantId,
      name: event,
      event,
      recipient: 'ROLE:ADMIN',
      definition: { ladder: [{ afterMinutes: 0, channels: ['IN_APP'] }], quietHours: null },
    })),
  });
});

afterAll(async () => {
  await t.audit.flushAccess();
  await retireFixtures(t.prisma, a);
  await t.app.close();
});

describe('visit count', () => {
  it('a rejected visitor is not a repeat visitor; an approved one is, counted once', async () => {
    const mobile = '9100000001';
    const first = (await checkIn(vendor, mobile)).body as VisitSummary;
    expect(first.status).toBe('PENDING_APPROVAL');
    expect((await visitorOf(mobile)).visitCount).toBe(0);
    expect((await decide(first.id, 'REJECT')).status).toBe(200);
    expect(await visitorOf(mobile)).toMatchObject({ visitCount: 0, lastVisitAt: null });
    // The answers are still remembered for the auto-fill.
    expect(await visitorOf(mobile)).toMatchObject({ lastVisitorTypeId: vendor.id });

    const second = (await checkIn(vendor, mobile)).body as VisitSummary;
    expect(second.status).toBe('PENDING_APPROVAL');
    expect((await decide(second.id, 'APPROVE')).status).toBe(200);
    const admitted = await visitorOf(mobile);
    expect(admitted.visitCount).toBe(1);
    expect(admitted.lastVisitAt).not.toBeNull();

    const third = (await checkIn(vendor, mobile)).body as VisitSummary;
    expect(third.status).toBe('CHECKED_IN');
    expect((await visitorOf(mobile)).visitCount).toBe(2);
  });

  it('counts a direct check-in, an override and an automatic admission once each', async () => {
    expect(
      (await checkIn(guest, '9100000002', { customData: { idNumber: '111122223333' } })).status,
    ).toBe(201);
    expect((await visitorOf('9100000002')).visitCount).toBe(1);

    const waiting = (await checkIn(vendor, '9100000003')).body as VisitSummary;
    const res = await post(`/visits/${waiting.id}/override`, { reason: 'Known to the director' });
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    expect((await visitorOf('9100000003')).visitCount).toBe(1);

    const timedOut = (await checkIn(vendor, '9100000004')).body as VisitSummary;
    await t.app
      .get(SchedulerService)
      .tick({ asOf: new Date(Date.now() + 6 * MIN), skipPlan: true, tenantId: a.tenantId });
    const row = await t.prisma.visit.findUniqueOrThrow({ where: { id: timedOut.id } });
    expect(row.status).toBe('CHECKED_IN');
    expect((await visitorOf('9100000004')).visitCount).toBe(1);
  });

  it('counts the arrival of an invited person, not the invite', async () => {
    const mobile = '9100000005';
    const invite = await post(
      '/invites',
      {
        siteId: a.siteId,
        visitorTypeId: vendor.id,
        expectedFrom: new Date(Date.now() - 5 * MIN).toISOString(),
        expectedTo: new Date(Date.now() + 120 * MIN).toISOString(),
        purpose: 'Review',
        visitors: [{ name: 'Kiran Rao', mobile }],
      },
      host,
    );
    expect(invite.status, JSON.stringify(invite.body)).toBe(201);
    expect((await visitorOf(mobile)).visitCount).toBe(0);
    const visitId = (invite.body as { visitors: { visitId: string }[] }).visitors[0]?.visitId;
    const arrival = await checkIn(vendor, mobile, { inviteVisitId: visitId });
    expect((arrival.body as VisitSummary).status).toBe('CHECKED_IN');
    expect((await visitorOf(mobile)).visitCount).toBe(1);
  });
});

describe('the same new visitor at two gates', () => {
  it('both check-ins succeed with one visitor row', async () => {
    for (let i = 0; i < 5; i += 1) {
      const mobile = `920000000${i}`;
      const both = await Promise.all(
        [1, 2, 3].map(() => checkIn(guest, mobile, { customData: { idNumber: '111122223333' } })),
      );
      expect(both.map((r) => r.status)).toEqual([201, 201, 201]);
      const rows = await t.prisma.visitor.findMany({ where: { tenantId: a.tenantId, mobile } });
      expect(rows).toHaveLength(1);
      expect(rows[0]?.visitCount).toBe(3);
    }
  });
});

describe('offline check-out of a visit that is already out', () => {
  it('answers 409 INVALID_STATE; an online scan and an unknown badge stay 404', async () => {
    const visit = (await checkIn(guest, '9300000001', { customData: { idNumber: '111122223333' } }))
      .body as VisitSummary;
    const qrToken = visit.qrToken;
    const clientCheckedOutAt = new Date().toISOString();
    expect((await post('/visits/checkout', { qrToken, clientCheckedOutAt }, guard)).status).toBe(
      200,
    );
    const again = await post('/visits/checkout', { qrToken, clientCheckedOutAt }, guard);
    expect([again.status, again.body.code]).toEqual([409, 'INVALID_STATE']);
    const online = await post('/visits/checkout', { qrToken }, guard);
    expect([online.status, online.body.code]).toEqual([404, 'VISIT_NOT_FOUND']);
    const unknown = await post(
      '/visits/checkout',
      { qrToken: `${qrToken?.slice(0, -4)}zzzz`, clientCheckedOutAt },
      guard,
    );
    expect([unknown.status, unknown.body.code]).toEqual([404, 'VISIT_NOT_FOUND']);
  });
});

describe('visit edit', () => {
  const edit = (id: string, body: object) =>
    request(t.http)
      .patch(api(`/visits/${id}`))
      .set(bearer(admin))
      .send(body);

  it('accepts an unchanged masked ID, and checks a corrected one against the watchlist', async () => {
    const blocked = await post('/watchlist', {
      idNumber: '999988887777',
      name: 'Listed Person',
      reason: 'Theft in 2025',
      action: 'BLOCK',
    });
    expect(blocked.status, JSON.stringify(blocked.body)).toBe(201);
    const visit = (await checkIn(guest, '9400000001', { customData: { idNumber: '111122223333' } }))
      .body as VisitSummary;
    const masked = (
      (await t.prisma.visit.findUniqueOrThrow({ where: { id: visit.id } })).customData as {
        idNumber: string;
      }
    ).idNumber;
    const hits = async () =>
      (await auditRows(t.prisma, a.tenantId)).filter(
        (r) => r.action === 'WATCHLIST.MATCHED' && r.entityId === visit.id,
      );

    const same = await edit(visit.id, {
      customData: { company: 'Globex', idNumber: masked },
      reason: 'Company was missing',
    });
    expect(same.status, JSON.stringify(same.body)).toBe(200);
    expect(await hits()).toHaveLength(0);

    const other = await edit(visit.id, {
      customData: { idNumber: '444455556666' },
      reason: 'Typing mistake',
    });
    expect(other.status).toBe(200);
    expect(await hits()).toHaveLength(0);

    const listed = await edit(visit.id, {
      customData: { idNumber: '999988887777' },
      reason: 'Typing mistake',
    });
    expect(listed.status).toBe(200);
    expect((listed.body as { status: string }).status).toBe('CHECKED_IN');
    const [hit, ...more] = await hits();
    expect(more).toHaveLength(0);
    expect(hit?.meta).toEqual({
      action: 'BLOCK',
      watchlistEntryId: (blocked.body as { id: string }).id,
      via: 'EDIT',
    });
    expect(
      await t.prisma.notification.count({
        where: {
          tenantId: a.tenantId,
          event: 'WATCHLIST_HIT',
          visitId: visit.id,
          recipientUserId: a.admin.id,
        },
      }),
    ).toBe(1);
    const text = JSON.stringify(await auditRows(t.prisma, a.tenantId), (_k, v: unknown) =>
      typeof v === 'bigint' ? String(v) : v,
    );
    expect(text).not.toContain('999988887777');
  });
});

describe('deadlocks', () => {
  it('a real deadlock is retried until both transactions commit', async () => {
    const db = t.app.get(TenantPrismaService);
    const [x, y] = await Promise.all(
      ['9500000001', '9500000002'].map(async (mobile) => {
        await checkIn(guest, mobile, { customData: { idNumber: '111122223333' } });
        return (await visitorOf(mobile)).id;
      }),
    );
    let attempts = 0;
    let holding = 0;
    let bothHold: () => void = () => undefined;
    const met = new Promise<void>((resolve) => (bothHold = resolve));
    const rename = (first: string, second: string, name: string) =>
      db.write(async (tx) => {
        attempts += 1;
        await tx.visitor.update({ where: { id: first }, data: { fullName: name } });
        holding += 1;
        if (holding === 2) bothHold();
        // Each now waits for the row the other one holds: PostgreSQL cancels one with 40P01.
        await met;
        await tx.visitor.update({ where: { id: second }, data: { fullName: name } });
        return name;
      });
    const done = await asSystem(() =>
      Promise.all([rename(x ?? '', y ?? '', 'One'), rename(y ?? '', x ?? '', 'Two')]),
    );
    expect(done).toEqual(['One', 'Two']);
    expect(attempts).toBe(3);
    const rows = await t.prisma.visitor.findMany({ where: { id: { in: [x ?? '', y ?? ''] } } });
    expect(new Set(rows.map((r) => r.fullName)).size).toBe(1);
  });

  it('a decision that hit a conflict admits, audits and announces once', async () => {
    const visit = (await checkIn(vendor, '9500000003')).body as VisitSummary;
    const published = vi.spyOn(t.app.get(EventsHub), 'visitUpdated');
    const dispatch = vi
      .spyOn(t.app.get(NotificationRouter), 'dispatch')
      .mockRejectedValueOnce(Object.assign(new Error('deadlock'), { code: 'P2034' }));
    try {
      const res = await decide(visit.id, 'APPROVE');
      expect([res.status, (res.body as VisitSummary).status]).toEqual([200, 'CHECKED_IN']);
      expect(published).toHaveBeenCalledTimes(1);
    } finally {
      dispatch.mockRestore();
      published.mockRestore();
    }
    const actions = (await auditRows(t.prisma, a.tenantId))
      .filter((r) => r.entityId === visit.id)
      .map((r) => r.action);
    expect(actions.filter((x) => x === 'VISIT.CHECKED_IN')).toHaveLength(1);
    expect(actions.filter((x) => x === 'APPROVAL.APPROVED')).toHaveLength(1);
    expect((await visitorOf('9500000003')).visitCount).toBe(1);
  });
});

describe('overstay scan', () => {
  const alerts = (visitId: string) =>
    t.prisma.notification.count({ where: { tenantId: a.tenantId, event: 'OVERSTAY', visitId } });

  it('alerts again after an extended stay runs out', async () => {
    const visit = (await checkIn(guest, '9600000001', { customData: { idNumber: '111122223333' } }))
      .body as VisitSummary;
    const jobs = t.app.get(MaintenanceService);
    for (const [minutes, expected] of [
      [50, 1],
      [50, 1],
      [20, 2],
    ] as const) {
      // A fixed moment per value: the second round is the same expected time again.
      const expectedOutAt = new Date(Math.floor(Date.now() / DAY) * DAY - minutes * MIN);
      await t.prisma.visit.update({ where: { id: visit.id }, data: { expectedOutAt } });
      await asSystem(() => jobs.overstayScan(new Date()));
      expect(await alerts(visit.id)).toBe(expected);
    }
    await post('/visits/checkout', { visitId: visit.id }, guard);
  });

  it('200 visits flagged long ago do not hide a new one', async () => {
    const template = await t.prisma.visit.findFirstOrThrow({
      where: { tenantId: a.tenantId, visitorTypeId: guest.id, status: 'CHECKED_OUT' },
    });
    const long = (id: string, hoursAgo: number) => ({
      id,
      tenantId: a.tenantId,
      siteId: a.siteId,
      visitorId: template.visitorId,
      visitorTypeId: guest.id,
      formVersionId: template.formVersionId,
      hostEmployeeId: a.host.employeeId,
      purpose: 'Long stay',
      status: 'CHECKED_IN',
      customData: {},
      consentAt: template.consentAt,
      consentTextHash: template.consentTextHash,
      checkInAt: new Date(Date.now() - (hoursAgo + 1) * 60 * MIN),
      expectedOutAt: new Date(Date.now() - hoursAgo * 60 * MIN),
    });
    await t.prisma.visit.createMany({
      data: Array.from({ length: 200 }, () => long(uuidv7(), 48)),
    });
    const jobs = t.app.get(MaintenanceService);
    expect(await asSystem(() => jobs.overstayScan(new Date()))).toEqual({ flagged: 200 });
    const late = uuidv7();
    await t.prisma.visit.create({ data: long(late, 1) });
    expect(await asSystem(() => jobs.overstayScan(new Date()))).toEqual({ flagged: 1 });
    expect(await alerts(late)).toBe(1);
    expect(await asSystem(() => jobs.overstayScan(new Date()))).toEqual({ flagged: 0 });
  });
});

describe('expected list around midnight', () => {
  /** Local time at the site (Asia/Kolkata), far ahead so other tests' invites do not show. */
  const ist = (local: string) => new Date(`${local}+05:30`);
  /** Names on the list when the clock reads `now` (default grace: 120 minutes early, 240 late). */
  const listed = async (now: Date, query = '') => {
    vi.setSystemTime(now);
    const token = await login(a.guard.email);
    const res = await request(t.http)
      .get(api(`/visits/expected${query}`))
      .set(bearer(token));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body as ExpectedVisitList).items.map((i) => [i.name, i.canArrive]);
  };

  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: ist('2027-03-10T12:00:00') });
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  it('lists who may arrive now from yesterday’s and tomorrow’s invites', async () => {
    const token = await login(a.admin.email);
    for (const [name, mobile, from, to] of [
      ['Late Lata', '9100000071', '2027-03-10T22:00:00', '2027-03-10T23:30:00'],
      ['Early Esha', '9100000072', '2027-03-11T00:30:00', '2027-03-11T02:00:00'],
    ] as const) {
      const res = await post(
        '/invites',
        {
          siteId: a.siteId,
          visitorTypeId: guest.id,
          hostEmployeeId: a.host.employeeId,
          expectedFrom: ist(from).toISOString(),
          expectedTo: ist(to).toISOString(),
          purpose: 'Night shift',
          visitors: [{ name, mobile }],
        },
        token,
      );
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    }
    // 22:00 on the 10th: tomorrow's 00:30 is not yet open (from 22:30).
    expect(await listed(ist('2027-03-10T22:00:00'))).toEqual([['Late Lata', true]]);
    expect(await listed(ist('2027-03-10T23:00:00'))).toEqual([
      ['Late Lata', true],
      ['Early Esha', true],
    ]);
    // After midnight: yesterday's invite is still good until 03:30.
    expect(await listed(ist('2027-03-11T01:00:00'))).toEqual([
      ['Late Lata', true],
      ['Early Esha', true],
    ]);
    expect(await listed(ist('2027-03-11T01:00:00'), '?q=lata')).toEqual([['Late Lata', true]]);
    // Another day asked for by date stays that calendar day.
    expect(await listed(ist('2027-03-11T01:00:00'), '?date=2027-03-10')).toEqual([
      ['Late Lata', true],
    ]);
    expect(await listed(ist('2027-03-11T04:00:00'))).toEqual([['Early Esha', true]]);
  });
});

describe('photo purge', () => {
  it(
    'deletes a due photo behind 5,000 photos that are kept longer',
    { timeout: 120_000 },
    async () => {
      // Vendors' photos are kept for a year, everybody else's for the default 90 days.
      const set = await request(t.http)
        .put(api('/admin/config/retention.imageDays'))
        .set(bearer(admin))
        .send({ scopeType: 'VISITOR_TYPE', scopeId: vendor.id, value: 365 });
      expect(set.status, JSON.stringify(set.body)).toBeLessThan(300);
      const createdAt = new Date(Date.now() - 100 * DAY);
      const file = (id: string) => ({
        id,
        tenantId: a.tenantId,
        kind: 'VISITOR_PHOTO',
        path: `${a.tenantId}/none/${id}.jpg`,
        mime: 'image/jpeg',
        sizeBytes: 1,
        sha256: '0'.repeat(64),
        createdAt,
      });
      const kept = Array.from({ length: 5_000 }, () => uuidv7());
      await t.prisma.storedFile.createMany({ data: kept.map(file) });
      await t.prisma.visitor.createMany({
        data: kept.map((photoFileId, i) => ({
          id: uuidv7(),
          tenantId: a.tenantId,
          mobile: `98${String(i).padStart(8, '0')}`,
          identifierType: 'MOBILE',
          identifierValue: `98${String(i).padStart(8, '0')}`,
          identifierDisplay: 'x',
          fullName: 'Kept Longer',
          photoFileId,
          lastVisitorTypeId: vendor.id,
        })),
      });
      const due = uuidv7();
      await t.prisma.storedFile.create({ data: file(due) });
      const result = await asSystem(() => t.app.get(MaintenanceService).purgePhotos(new Date()));
      expect(result).toMatchObject({ purged: 1 });
      expect(
        (await t.prisma.storedFile.findUniqueOrThrow({ where: { id: due } })).purgedAt,
      ).not.toBeNull();
      expect(
        await t.prisma.storedFile.count({ where: { id: { in: kept }, purgedAt: { not: null } } }),
      ).toBe(0);
    },
  );
});
