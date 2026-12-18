/**
 * @file test/approvals.int-spec.ts
 * @module api/test
 *
 * Integration tests of ROADMAP Step 5 approvals and the Step 6 check-out additions (ADR-034)
 * against entrygate_test, through the real HTTP stack:
 *   - policy admin: create, publish (version + 1, versions list), unchanged → 409, status,
 *     link to a visitor type (inactive policy → 409), all audited CONFIG.*;
 *   - ESCALATION chain: host step times out (scheduler tick with a simulated clock) → the
 *     ROLE:ADMIN step opens; the host can no longer decide (404 APPROVAL_NOT_YOURS); the admin
 *     approves → CHECKED_IN; the chain view shows TIMED_OUT + APPROVED;
 *   - GUARD_OVERRIDE: a guard without visit.override is refused while the chain runs and
 *     allowed after the last step timed out;
 *   - SEQUENTIAL: host approves → the next step opens (STEP_APPROVED) → admin approves;
 *   - any-of step: two approvers, the first answer decides, the sibling row is SKIPPED;
 *   - checkout undo inside / outside the window, `clientCheckedOutAt` bounds.
 */
import type {
  ApprovalChain,
  ApprovalPolicy,
  VisitDetail,
  VisitSummary,
  VisitorType,
} from '@entrygate/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
let vendor: VisitorType;
let guest: VisitorType;
let scheduler: SchedulerService;

const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function login(email: string): Promise<string> {
  const res = await request(t.http)
    .post(api('/auth/login'))
    .send({ email, password: FIXTURE_PASSWORD });
  expect(res.status).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

let mobileSeq = 9000000000;
async function checkIn(type: VisitorType): Promise<VisitSummary> {
  mobileSeq += 1;
  const res = await request(t.http)
    .post(api('/visits'))
    .set(bearer(guard))
    .set('x-gate-id', a.gateId)
    .send({
      visitorTypeId: type.id,
      mobile: String(mobileSeq),
      fullName: 'Asha Verma',
      hostEmployeeId: a.host.employeeId,
      purpose: 'Meeting',
      customData: {},
      formVersionId: type.form.versionId,
      consent: true,
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as VisitSummary;
}

async function chainOf(visitId: string, token = admin): Promise<ApprovalChain> {
  const res = await request(t.http)
    .get(api(`/approvals/visit/${visitId}`))
    .set(bearer(token));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as ApprovalChain;
}

async function createPolicy(body: Record<string, unknown>): Promise<ApprovalPolicy> {
  const res = await request(t.http)
    .post(api('/admin/approval-policies'))
    .set(bearer(admin))
    .send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as ApprovalPolicy;
}

async function link(typeId: string, policyId: string | null): Promise<void> {
  const res = await request(t.http)
    .put(api(`/admin/visitor-types/${typeId}/approval-policy`))
    .set(bearer(admin))
    .send({ policyId });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

/** Runs the tenant's due tasks as if the clock read `minutes` from now. */
async function advance(minutes: number): Promise<void> {
  await scheduler.tick({
    asOf: new Date(Date.now() + minutes * 60_000),
    skipPlan: true,
    tenantId: a.tenantId,
  });
}

beforeAll(async () => {
  t = await createTestApp();
  scheduler = t.app.get(SchedulerService);
  a = await createTenantFixture(t.prisma);
  [admin, guard] = await Promise.all([login(a.admin.email), login(a.guard.email)]);
  const hostLogin = await request(t.http)
    .post(api('/auth/login'))
    .send({ login: a.host.email, password: FIXTURE_PASSWORD });
  expect(hostLogin.status).toBe(200);
  host = (hostLogin.body as { accessToken: string }).accessToken;
  const types: VisitorType[] = [];
  for (const [code, requiresApproval] of [
    ['VENDOR', true],
    ['GUEST', false],
  ] as const) {
    const res = await request(t.http)
      .post(api('/admin/visitor-types'))
      .set(bearer(admin))
      .send({
        code,
        name: code,
        color: '#FA8C16',
        requiresApproval,
        photoRequired: false,
        maxDurationMinutes: 60,
        isActive: true,
        sortOrder: 1,
      });
    expect(res.status).toBe(201);
    types.push(res.body as VisitorType);
  }
  [vendor, guest] = types as [VisitorType, VisitorType];
});

afterAll(async () => {
  await t.audit.flushAccess();
  await retireFixtures(t.prisma, a);
  await t.app.close();
});

describe('approval policy administration', () => {
  let policy: ApprovalPolicy;

  it('creates, publishes a new version and lists versions', async () => {
    policy = await createPolicy({
      name: 'Host then admin',
      onFinalTimeout: 'GUARD_OVERRIDE',
      definition: {
        steps: [
          { approvers: ['HOST'], timeoutMinutes: 5 },
          { approvers: ['ROLE:ADMIN'], timeoutMinutes: 5 },
        ],
      },
    });
    expect(policy).toMatchObject({
      version: 1,
      isActive: true,
      definition: { mode: 'ESCALATION' },
    });

    const same = await request(t.http)
      .put(api(`/admin/approval-policies/${policy.id}`))
      .set(bearer(admin))
      .send({
        name: policy.name,
        priority: 100,
        onFinalTimeout: 'GUARD_OVERRIDE',
        definition: policy.definition,
      });
    expect(same.status).toBe(409);
    expect((same.body as { code: string }).code).toBe('APPROVAL_POLICY_UNCHANGED');

    const pub = await request(t.http)
      .put(api(`/admin/approval-policies/${policy.id}`))
      .set(bearer(admin))
      .send({
        name: policy.name,
        priority: 50,
        onFinalTimeout: 'GUARD_OVERRIDE',
        definition: policy.definition,
      });
    expect(pub.status).toBe(200);
    expect((pub.body as ApprovalPolicy).version).toBe(2);

    const versions = await request(t.http)
      .get(api(`/admin/approval-policies/${policy.id}/versions`))
      .set(bearer(admin));
    expect(
      (versions.body as { items: Array<{ version: number }> }).items.map((v) => v.version),
    ).toEqual([2, 1]);

    const actions = (await auditRows(t.prisma, a.tenantId)).map((r) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining(['CONFIG.POLICY_CREATED', 'CONFIG.POLICY_PUBLISHED']),
    );
  });

  it('refuses a guard and validates approver references', async () => {
    const res = await request(t.http).get(api('/admin/approval-policies')).set(bearer(guard));
    expect(res.status).toBe(403);
    const bad = await request(t.http)
      .post(api('/admin/approval-policies'))
      .set(bearer(admin))
      .send({
        name: 'Bad',
        onFinalTimeout: 'WAIT',
        definition: { steps: [{ approvers: ['BOSS'], timeoutMinutes: 5 }] },
      });
    expect(bad.status).toBe(400);
  });

  it('links to a visitor type; an inactive policy cannot be linked', async () => {
    const off = await createPolicy({
      name: 'Off',
      onFinalTimeout: 'WAIT',
      definition: { steps: [{ approvers: ['HOST'], timeoutMinutes: 5 }] },
    });
    const status = await request(t.http)
      .post(api(`/admin/approval-policies/${off.id}/status`))
      .set(bearer(admin))
      .send({ isActive: false });
    expect(status.status).toBe(200);
    const refused = await request(t.http)
      .put(api(`/admin/visitor-types/${vendor.id}/approval-policy`))
      .set(bearer(admin))
      .send({ policyId: off.id });
    expect(refused.status).toBe(409);
    await link(vendor.id, policy.id);
    const list = await request(t.http).get(api('/admin/approval-policies')).set(bearer(admin));
    const linked = (list.body as { items: ApprovalPolicy[] }).items.find((p) => p.id === policy.id);
    expect(linked?.visitorTypes.map((v) => v.code)).toEqual(['VENDOR']);
    const actions = (await auditRows(t.prisma, a.tenantId)).map((r) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining(['CONFIG.POLICY_DEACTIVATED', 'CONFIG.VISITOR_TYPE_POLICY_LINKED']),
    );
  });
});

describe('ESCALATION chain with timeouts', () => {
  let visit: VisitSummary;

  it('opens the host step and shows the chain to the guard', async () => {
    visit = await checkIn(vendor);
    expect(visit.status).toBe('PENDING_APPROVAL');
    const chain = await chainOf(visit.id, guard);
    expect(chain.policy).toMatchObject({ name: 'Host then admin', version: 2, mode: 'ESCALATION' });
    expect(chain.steps).toHaveLength(1);
    expect(chain.steps[0]).toMatchObject({
      stepIndex: 0,
      approverType: 'HOST',
      status: 'PENDING',
      canDecide: false,
    });
    expect(chain.steps[0]?.dueAt).not.toBeNull();
  });

  it('a guard without visit.override cannot admit while the chain runs', async () => {
    const res = await request(t.http)
      .post(api(`/visits/${visit.id}/override`))
      .set(bearer(guard))
      .send({ reason: 'Host is not answering' });
    expect(res.status).toBe(403);
  });

  it('escalates to the admin step when the host step times out', async () => {
    await advance(6);
    const chain = await chainOf(visit.id);
    expect(chain.steps.map((s) => [s.stepIndex, s.approverType, s.status])).toEqual([
      [0, 'HOST', 'TIMED_OUT'],
      [1, 'ROLE', 'PENDING'],
    ]);
    expect(chain.steps[1]?.canDecide).toBe(true);
    const rows = await t.prisma.auditLog.findMany({
      where: { tenantId: a.tenantId, entityId: visit.id },
      orderBy: { seq: 'asc' },
    });
    expect(rows.map((r) => r.action)).toEqual(
      expect.arrayContaining([
        'VISIT.APPROVAL_REQUESTED',
        'APPROVAL.TIMED_OUT',
        'APPROVAL.ESCALATED',
      ]),
    );
    // A second tick at the same time finds nothing more to do (the timer ran once).
    await advance(6);
    expect((await chainOf(visit.id)).steps).toHaveLength(2);
  });

  it('the host can no longer decide; the admin approves', async () => {
    const late = await request(t.http)
      .post(api(`/approvals/${visit.id}/decision`))
      .set(bearer(host))
      .send({ decision: 'APPROVE' });
    expect(late.status).toBe(404);
    expect((late.body as { code: string }).code).toBe('APPROVAL_NOT_YOURS');
    const ok = await request(t.http)
      .post(api(`/approvals/${visit.id}/decision`))
      .set(bearer(admin))
      .send({ decision: 'APPROVE' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((ok.body as VisitSummary).status).toBe('CHECKED_IN');
    const chain = await chainOf(visit.id);
    expect(chain.steps.map((s) => s.status)).toEqual(['TIMED_OUT', 'APPROVED']);
  });

  it('after the last step times out (GUARD_OVERRIDE) the guard may admit', async () => {
    const v = await checkIn(vendor);
    await advance(6);
    await advance(12);
    const chain = await chainOf(v.id, guard);
    expect(chain.guardMayAdmit).toBe(true);
    expect(chain.steps.map((s) => s.status)).toEqual(['TIMED_OUT', 'TIMED_OUT']);
    const res = await request(t.http)
      .post(api(`/visits/${v.id}/override`))
      .set(bearer(guard))
      .send({ reason: 'Nobody answered; admitted after checking with reception' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((res.body as VisitSummary).status).toBe('CHECKED_IN');
  });

  it('a WAIT chain that ran out of approvers is not a guard override', async () => {
    // Step 2 (HOST_MANAGER) has nobody: the fixture host has no manager, so it is skipped and
    // no row stays open; WAIT still means "a supervisor decides", never the gate.
    const p = await createPolicy({
      name: 'Host then manager, wait',
      onFinalTimeout: 'WAIT',
      definition: {
        steps: [
          { approvers: ['HOST'], timeoutMinutes: 5 },
          { approvers: ['HOST_MANAGER'], timeoutMinutes: 5 },
        ],
      },
    });
    await link(vendor.id, p.id);
    const v = await checkIn(vendor);
    await advance(6);
    await advance(12);
    const chain = await chainOf(v.id, guard);
    expect(chain.steps.some((s) => s.status === 'PENDING')).toBe(false);
    expect(chain.guardMayAdmit).toBe(false);
    const res = await request(t.http)
      .post(api(`/visits/${v.id}/override`))
      .set(bearer(guard))
      .send({ reason: 'Nobody answered at all' });
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    const sup = await request(t.http)
      .post(api(`/visits/${v.id}/override`))
      .set(bearer(admin))
      .send({ reason: 'Supervisor admits' });
    expect(sup.status, JSON.stringify(sup.body)).toBe(200);
  });
});

describe('SEQUENTIAL chain and any-of step', () => {
  it('needs every step; STEP_APPROVED opens the next one', async () => {
    const p = await createPolicy({
      name: 'Host and admin',
      onFinalTimeout: 'AUTO_REJECT',
      definition: {
        mode: 'SEQUENTIAL',
        steps: [
          { approvers: ['HOST'], timeoutMinutes: 30 },
          { approvers: ['ROLE:ADMIN'], timeoutMinutes: 30 },
        ],
      },
    });
    await link(vendor.id, p.id);
    const v = await checkIn(vendor);
    const first = await request(t.http)
      .post(api(`/approvals/${v.id}/decision`))
      .set(bearer(host))
      .send({ decision: 'APPROVE' });
    expect(first.status).toBe(200);
    expect((first.body as VisitSummary).status).toBe('PENDING_APPROVAL');
    const second = await request(t.http)
      .post(api(`/approvals/${v.id}/decision`))
      .set(bearer(admin))
      .send({ decision: 'APPROVE' });
    expect((second.body as VisitSummary).status).toBe('CHECKED_IN');
    const actions = (
      await t.prisma.auditLog.findMany({
        where: { tenantId: a.tenantId, entityId: v.id },
        orderBy: { seq: 'asc' },
      })
    ).map((r) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining(['APPROVAL.STEP_APPROVED', 'APPROVAL.APPROVED', 'VISIT.CHECKED_IN']),
    );
  });

  it('SEQUENTIAL timeout applies the final action (AUTO_REJECT)', async () => {
    const v = await checkIn(vendor);
    await advance(31);
    const detail = await request(t.http)
      .get(api(`/visits/${v.id}`))
      .set(bearer(admin));
    expect((detail.body as VisitDetail).status).toBe('REJECTED');
  });

  it('any-of: the first answer decides and the sibling row is skipped', async () => {
    const p = await createPolicy({
      name: 'Host or admin',
      onFinalTimeout: 'WAIT',
      definition: { steps: [{ approvers: ['HOST', 'ROLE:ADMIN'], timeoutMinutes: 10 }] },
    });
    await link(vendor.id, p.id);
    const v = await checkIn(vendor);
    const before = await chainOf(v.id);
    expect(before.steps.map((s) => s.approverType).sort()).toEqual(['HOST', 'ROLE']);
    const res = await request(t.http)
      .post(api(`/approvals/${v.id}/decision`))
      .set(bearer(admin))
      .send({ decision: 'REJECT', remarks: 'Not expected' });
    expect((res.body as VisitSummary).status).toBe('REJECTED');
    const after = await chainOf(v.id);
    expect(after.steps.map((s) => s.status).sort()).toEqual(['REJECTED', 'SKIPPED']);
  });
});

describe('check-out undo and offline check-out time', () => {
  it('restores a visit inside the window, audited with the reason', async () => {
    const v = await checkIn(guest);
    const out = await request(t.http)
      .post(api('/visits/checkout'))
      .set(bearer(guard))
      .send({ visitId: v.id });
    expect(out.status).toBe(200);
    const detail = await request(t.http)
      .get(api(`/visits/${v.id}`))
      .set(bearer(guard));
    expect((detail.body as VisitDetail).checkoutUndoUntil).toBeTruthy();
    const short = await request(t.http)
      .post(api(`/visits/${v.id}/checkout/undo`))
      .set(bearer(guard))
      .send({ reason: 'no' });
    expect(short.status).toBe(400);
    const undo = await request(t.http)
      .post(api(`/visits/${v.id}/checkout/undo`))
      .set(bearer(guard))
      .send({ reason: 'Scanned the wrong badge' });
    expect(undo.status, JSON.stringify(undo.body)).toBe(200);
    expect((undo.body as VisitSummary).status).toBe('CHECKED_IN');
    const row = await t.prisma.auditLog.findFirst({
      where: { tenantId: a.tenantId, entityId: v.id, action: 'VISIT.CHECKOUT_UNDONE' },
    });
    expect(row?.reason).toBe('Scanned the wrong badge');
    // Its QR works again for the real check-out.
    const again = await request(t.http)
      .post(api('/visits/checkout'))
      .set(bearer(guard))
      .send({ qrToken: v.qrToken });
    expect(again.status).toBe(200);
  });

  it('refuses after the window', async () => {
    const v = await checkIn(guest);
    await request(t.http).post(api('/visits/checkout')).set(bearer(guard)).send({ visitId: v.id });
    // Simulate an old check-out (check-in moved back too: CHECK check_out_at >= check_in_at).
    await t.prisma.visit.update({
      where: { id: v.id },
      data: {
        checkInAt: new Date(Date.now() - 60 * 60_000),
        checkOutAt: new Date(Date.now() - 10 * 60_000),
      },
    });
    const res = await request(t.http)
      .post(api(`/visits/${v.id}/checkout/undo`))
      .set(bearer(guard))
      .send({ reason: 'Too late now' });
    expect(res.status).toBe(409);
  });

  it('records a plausible offline check-out time and ignores an absurd one', async () => {
    const v1 = await checkIn(guest);
    // The device queued the check-out a minute ago; the visitor came in an hour before that.
    await t.prisma.visit.update({
      where: { id: v1.id },
      data: { checkInAt: new Date(Date.now() - 60 * 60_000) },
    });
    const at = new Date(Date.now() - 60_000).toISOString();
    await request(t.http)
      .post(api('/visits/checkout'))
      .set(bearer(guard))
      .send({ visitId: v1.id, clientCheckedOutAt: at });
    const s1 = await t.prisma.visit.findUniqueOrThrow({ where: { id: v1.id } });
    expect(s1.checkOutAt?.toISOString()).toBe(at);

    const v2 = await checkIn(guest);
    const future = new Date(Date.now() + 3 * 3_600_000).toISOString();
    await request(t.http)
      .post(api('/visits/checkout'))
      .set(bearer(guard))
      .send({ visitId: v2.id, clientCheckedOutAt: future });
    const s2 = await t.prisma.visit.findUniqueOrThrow({ where: { id: v2.id } });
    expect(s2.checkOutAt && s2.checkOutAt.getTime() <= Date.now()).toBe(true);
  });
});
