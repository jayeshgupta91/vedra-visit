/**
 * @file test/pending-expiry.int-spec.ts
 * @module api/test
 *
 * Integration tests of the PENDING_EXPIRY job (`visit.expirePendingAtDayEnd`) against
 * entrygate_test, sites in Asia/Kolkata (+05:30):
 *   - only requests of an earlier local day that waited at least 60 minutes become EXPIRED;
 *   - the switch works per site; a second run changes nothing; an earlier decision wins;
 *   - open approvals and timers are cancelled, `VISIT.PENDING_EXPIRED` is audited by SYSTEM
 *     without personal data, `visit.updated` is sent, nobody is notified;
 *   - an expired visit cannot be decided or admitted (409), is not a visit for the visitor, does
 *     not block closing the site, is found by the EXPIRED filter and is anonymised.
 */
import type {
  HostVisitPage,
  VisitListResponse,
  VisitSummary,
  VisitorType,
} from '@entrygate/shared';
import request from 'supertest';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RequestContext } from '../src/common/context/request-context.js';
import { EventsHub } from '../src/modules/events/events-hub.service.js';
import { MaintenanceService } from '../src/modules/maintenance/maintenance.service.js';
import { SchedulerService } from '../src/modules/scheduler/scheduler.service.js';
import { VisitsService } from '../src/modules/visits/visits.service.js';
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
let branchGuard: string;
let guest: VisitorType;
let branchSiteId: string;

const DAY = 86_400_000;
const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
/** A moment in site-local time. */
const ist = (local: string) => new Date(`${local}+05:30`);

async function login(email: string): Promise<string> {
  const res = await request(t.http)
    .post(api('/auth/login'))
    .send({ email, password: FIXTURE_PASSWORD });
  expect(res.status).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

const post = (path: string, body: object, token = admin) =>
  request(t.http).post(api(path)).set(bearer(token)).send(body);

let mobileSeq = 8100000000;
/** A visitor waiting for approval since `requestedAt`. */
async function waiting(requestedAt: Date, gateId = a.gateId, token = guard): Promise<VisitSummary> {
  mobileSeq += 1;
  const res = await request(t.http)
    .post(api('/visits'))
    .set(bearer(token))
    .set('x-gate-id', gateId)
    .send({
      visitorTypeId: guest.id,
      mobile: String(mobileSeq),
      fullName: 'Leela Menon',
      hostEmployeeId: a.host.employeeId,
      purpose: 'Interview',
      customData: {},
      formVersionId: guest.form.versionId,
      consent: true,
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const visit = res.body as VisitSummary;
  expect(visit.status).toBe('PENDING_APPROVAL');
  await t.prisma.visit.update({
    where: { id: visit.id },
    data: { approvalRequestedAt: requestedAt, createdAt: requestedAt },
  });
  return visit;
}

/** Runs the job for this tenant as if the clock read `now`. */
const expire = (now: Date) =>
  RequestContext.runAsSystem(() => t.app.get(VisitsService).expirePending(now), {
    tenantId: a.tenantId,
    name: 'job:PENDING_EXPIRY',
  });
const statusOf = async (v: VisitSummary) =>
  (await t.prisma.visit.findUniqueOrThrow({ where: { id: v.id } })).status;

beforeAll(async () => {
  t = await createTestApp();
  a = await createTenantFixture(t.prisma);
  [admin, guard, host] = await Promise.all([
    login(a.admin.email),
    login(a.guard.email),
    login(a.host.email),
  ]);
  branchSiteId = (
    await t.prisma.site.findFirstOrThrow({ where: { tenantId: a.tenantId, code: 'B2' } })
  ).id;
  const guardRole = await t.prisma.role.findFirstOrThrow({
    where: { tenantId: a.tenantId, code: 'GUARD' },
  });
  const email = `branch@${a.slug}.test`;
  const created = await post('/admin/users', {
    name: 'Branch guard',
    email,
    password: FIXTURE_PASSWORD,
    roleId: guardRole.id,
    siteIds: [branchSiteId],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  branchGuard = await login(email);
  const type = await post('/admin/visitor-types', {
    code: 'GUEST',
    name: 'Guest',
    color: '#1677FF',
    requiresApproval: true,
    photoRequired: false,
    maxDurationMinutes: 60,
    isActive: true,
    sortOrder: 1,
  });
  expect(type.status).toBe(201);
  guest = type.body as VisitorType;
  // A timer to cancel, and a notification rule that must stay silent.
  const timeout = await request(t.http)
    .put(api('/admin/config/approval.defaultTimeoutMinutes'))
    .set(bearer(admin))
    .send({ scopeType: 'TENANT', value: 30 });
  expect(timeout.status, JSON.stringify(timeout.body)).toBeLessThan(300);
  await t.prisma.notificationRule.create({
    data: {
      id: uuidv7(),
      tenantId: a.tenantId,
      name: 'Decided',
      event: 'APPROVAL_DECIDED',
      recipient: 'HOST',
      definition: { ladder: [{ afterMinutes: 0, channels: ['IN_APP'] }], quietHours: null },
    },
  });
});

afterAll(async () => {
  await t.audit.flushAccess();
  await retireFixtures(t.prisma, a);
  await t.app.close();
});

describe('which requests expire', () => {
  it('keeps today’s, ends yesterday’s after local midnight and at least 60 minutes', async () => {
    const afternoon = await waiting(ist('2026-12-20T15:00:00'));
    const late = await waiting(ist('2026-12-20T23:50:00'));

    expect(await expire(ist('2026-12-20T23:59:00'))).toEqual({ expired: 0 });
    expect(await expire(ist('2026-12-21T00:00:00'))).toEqual({ expired: 1 });
    expect([await statusOf(afternoon), await statusOf(late)]).toEqual([
      'EXPIRED',
      'PENDING_APPROVAL',
    ]);
    expect(await expire(ist('2026-12-21T00:49:00'))).toEqual({ expired: 0 });
    expect(await expire(ist('2026-12-21T00:50:00'))).toEqual({ expired: 1 });
    expect(await statusOf(late)).toBe('EXPIRED');
    // Idempotent.
    expect(await expire(ist('2026-12-22T09:00:00'))).toEqual({ expired: 0 });
  });

  it('can be switched off for one site', async () => {
    const off = await request(t.http)
      .put(api('/admin/config/visit.expirePendingAtDayEnd'))
      .set(bearer(admin))
      .send({ scopeType: 'SITE', scopeId: branchSiteId, value: false });
    expect(off.status, JSON.stringify(off.body)).toBeLessThan(300);
    const here = await waiting(ist('2026-12-20T15:00:00'));
    const branch = await waiting(ist('2026-12-20T15:00:00'), a.foreignGateId, branchGuard);
    expect(await expire(ist('2026-12-21T09:00:00'))).toEqual({ expired: 1 });
    expect([await statusOf(here), await statusOf(branch)]).toEqual(['EXPIRED', 'PENDING_APPROVAL']);
    // On again: closes it, so the branch can be deactivated below.
    await request(t.http)
      .put(api('/admin/config/visit.expirePendingAtDayEnd'))
      .set(bearer(admin))
      .send({ scopeType: 'SITE', scopeId: branchSiteId, value: true });
    const closed = await post(`/admin/sites/${branchSiteId}/status`, { isActive: false });
    expect([closed.status, closed.body.code]).toEqual([409, 'SITE_HAS_ACTIVE_VISITS']);
    expect(await expire(ist('2026-12-21T09:00:00'))).toEqual({ expired: 1 });
    expect((await post(`/admin/sites/${branchSiteId}/status`, { isActive: false })).status).toBe(
      200,
    );
    expect((await post(`/admin/sites/${branchSiteId}/status`, { isActive: true })).status).toBe(
      200,
    );
  });

  it('closes a backlog larger than one page', { timeout: 120_000 }, async () => {
    const first = await waiting(ist('2026-12-01T10:00:00'));
    const row = await t.prisma.visit.findUniqueOrThrow({ where: { id: first.id } });
    await t.prisma.visit.createMany({
      data: Array.from({ length: 230 }, () => ({
        id: uuidv7(),
        tenantId: a.tenantId,
        siteId: a.siteId,
        visitorId: row.visitorId,
        visitorTypeId: row.visitorTypeId,
        formVersionId: row.formVersionId,
        hostEmployeeId: row.hostEmployeeId,
        purpose: 'Backlog',
        status: 'PENDING_APPROVAL',
        customData: {},
        consentAt: row.consentAt,
        consentTextHash: row.consentTextHash,
        approvalRequestedAt: row.approvalRequestedAt,
      })),
    });
    expect(await expire(ist('2026-12-21T09:00:00'))).toEqual({ expired: 231 });
  });
});

describe('what expiring does', () => {
  it('cancels the approval, audits as SYSTEM, updates the screens and notifies nobody', async () => {
    const visit = await waiting(ist('2026-12-20T15:00:00'));
    const published = vi.spyOn(t.app.get(EventsHub), 'visitUpdated');
    const before = await t.prisma.notification.count({ where: { tenantId: a.tenantId } });
    expect(await expire(ist('2026-12-21T00:10:00'))).toEqual({ expired: 1 });
    expect(published).toHaveBeenCalledExactlyOnceWith(a.tenantId, {
      visitId: visit.id,
      siteId: a.siteId,
      status: 'EXPIRED',
      hostEmployeeId: a.host.employeeId,
      approvers: { employeeIds: [a.host.employeeId], userIds: [a.host.id] },
    });
    published.mockRestore();
    expect(await t.prisma.notification.count({ where: { tenantId: a.tenantId } })).toBe(before);

    const approvals = await t.prisma.approval.findMany({ where: { visitId: visit.id } });
    expect(approvals.map((r) => r.status)).toEqual(['CANCELLED']);
    const timers = await t.prisma.scheduledTask.findMany({
      where: { tenantId: a.tenantId, type: 'APPROVAL_TIMEOUT', dedupeKey: { contains: visit.id } },
    });
    expect(timers.map((r) => r.status)).toEqual(['CANCELLED']);

    const rows = (await auditRows(t.prisma, a.tenantId)).filter(
      (r) => r.action === 'VISIT.PENDING_EXPIRED' && r.entityId === visit.id,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorType: 'SYSTEM',
      outcome: 'SUCCESS',
      changes: null,
      meta: {
        requestedAt: ist('2026-12-20T15:00:00').toISOString(),
        waitedMinutes: 550,
        approvalsCancelled: 1,
      },
    });
  });

  it('a decided or overridden request is final: 409 INVALID_STATE, no visit counted', async () => {
    const visit = await waiting(ist('2026-12-20T15:00:00'));
    await expire(ist('2026-12-21T09:00:00'));
    for (const res of [
      await post(`/approvals/${visit.id}/decision`, { decision: 'APPROVE' }, host),
      await post(`/visits/${visit.id}/override`, { reason: 'Came back today' }),
      await post('/visits/checkout', { visitId: visit.id }, guard),
    ]) {
      expect([res.status, res.body.code]).toEqual([409, 'INVALID_STATE']);
    }
    const visitor = await t.prisma.visitor.findUniqueOrThrow({ where: { id: visit.visitor.id } });
    expect(visitor).toMatchObject({ visitCount: 0, lastVisitAt: null });
  });

  it('a decision taken before the job runs stays', async () => {
    const visit = await waiting(ist('2026-12-20T15:00:00'));
    expect(
      (await post(`/approvals/${visit.id}/decision`, { decision: 'REJECT' }, host)).status,
    ).toBe(200);
    expect(await expire(ist('2026-12-21T09:00:00'))).toEqual({ expired: 0 });
    expect(await statusOf(visit)).toBe('REJECTED');
  });

  it('shows in the log and in the host’s list, also with the EXPIRED filter', async () => {
    const visit = await waiting(ist('2026-12-19T15:00:00'));
    await expire(ist('2026-12-20T09:00:00'));
    const log = await request(t.http)
      .get(api('/visits?from=2026-12-19&to=2026-12-19&status=EXPIRED'))
      .set(bearer(guard));
    expect(log.status).toBe(200);
    expect((log.body as VisitListResponse).items.map((v) => v.id)).toEqual([visit.id]);
    const mine = await request(t.http)
      .get(api('/visits/mine?status=EXPIRED&limit=5'))
      .set(bearer(host));
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    expect((mine.body as HostVisitPage).items.every((v) => v.status === 'EXPIRED')).toBe(true);
    expect((mine.body as HostVisitPage).items.length).toBeGreaterThan(0);
    const pending = await request(t.http).get(api('/visits/pending')).set(bearer(guard));
    expect((pending.body as VisitListResponse).items.some((v) => v.id === visit.id)).toBe(false);
  });

  it('is anonymised by retention like any finished visit', async () => {
    const visit = await waiting(ist('2026-12-20T15:00:00'));
    await expire(ist('2026-12-21T09:00:00'));
    await RequestContext.runAsSystem(
      () => t.app.get(MaintenanceService).anonymise(new Date(Date.now() + 4000 * DAY)),
      { tenantId: a.tenantId },
    );
    const row = await t.prisma.visit.findUniqueOrThrow({ where: { id: visit.id } });
    expect(row.anonymisedAt).not.toBeNull();
  });
});

describe('the scheduler', () => {
  it('plans the job for every tenant and runs it on demand', async () => {
    const scheduler = t.app.get(SchedulerService);
    await scheduler.planRecurring(new Date());
    expect(
      await t.prisma.scheduledTask.count({
        where: { tenantId: a.tenantId, type: 'PENDING_EXPIRY' },
      }),
    ).toBe(1);
    const visit = await waiting(new Date(Date.now() - 2 * DAY));
    const queued = await post('/admin/jobs/PENDING_EXPIRY/run', {});
    expect(queued.status, JSON.stringify(queued.body)).toBe(202);
    await scheduler.tick({
      asOf: new Date(Date.now() + 1000),
      skipPlan: true,
      tenantId: a.tenantId,
    });
    expect(await statusOf(visit)).toBe('EXPIRED');
  });
});
