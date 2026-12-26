/**
 * @file test/site-limits.int-spec.ts
 * @module api/test
 *
 * Integration tests of "approvers and photos of one's own site" against entrygate_test, with two
 * sites (HQ, B2):
 *   - a ROLE approval step rings, lists and accepts only people of that role at the visit's site
 *     (or whose role holds visit.view_all_sites); named users and hosts decide at any site;
 *   - nobody of the role at the site → the policy's final action, with GUARD_OVERRIDE a gate user
 *     may admit and with WAIT only a supervisor;
 *   - photos: 404 for a guard of another site until the visitor has a visit (or invite) there or
 *     the guard looked the visitor up; own uploads, hosts and all-site roles as before;
 *   - a photo of another visitor is refused at check-in, one a colleague just took is accepted.
 */
import type {
  ApprovalChain,
  VisitListResponse,
  VisitSummary,
  VisitorType,
} from '@entrygate/shared';
import sharp from 'sharp';
import request from 'supertest';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FIXTURE_PASSWORD,
  type TenantFixture,
  type TestApp,
  createTenantFixture,
  createTestApp,
  retireFixtures,
} from './helpers.js';

let t: TestApp;
let a: TenantFixture;
let admin: string;
let branchSiteId: string;
let guest: VisitorType;
/** Token and id per test user. */
const users: Record<string, { id: string; token: string }> = {};

const MIN = 60_000;
const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const token = (name: string) => users[name]?.token ?? '';
const id = (name: string) => users[name]?.id ?? '';

async function login(email: string): Promise<string> {
  const res = await request(t.http)
    .post(api('/auth/login'))
    .send({ email, password: FIXTURE_PASSWORD });
  expect(res.status).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

const post = (path: string, body: object, as = admin) =>
  request(t.http).post(api(path)).set(bearer(as)).send(body);
const get = (path: string, as: string) => request(t.http).get(api(path)).set(bearer(as));

async function role(code: string, permissions: string[]): Promise<string> {
  const res = await post('/admin/roles', { code, name: code, permissions });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return (res.body as { id: string }).id;
}

async function user(name: string, roleId: string, siteIds: string[]): Promise<void> {
  const email = `${name}@${a.slug}.test`;
  const res = await post('/admin/users', {
    name,
    email,
    password: FIXTURE_PASSWORD,
    roleId,
    siteIds,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  users[name] = { id: (res.body as { id: string }).id, token: await login(email) };
}

let mobileSeq = 7300000000;
const nextMobile = () => String((mobileSeq += 1));

function checkIn(as: string, gateId: string, extra: Record<string, unknown> = {}) {
  return request(t.http)
    .post(api('/visits'))
    .set(bearer(as))
    .set('x-gate-id', gateId)
    .send({
      visitorTypeId: guest.id,
      mobile: nextMobile(),
      fullName: 'Anil Kapoor',
      hostEmployeeId: a.host.employeeId,
      purpose: 'Meeting',
      customData: {},
      formVersionId: guest.form.versionId,
      consent: true,
      ...extra,
    });
}

/** Makes one policy (single step) the visitor type's approval; null = no approval. */
async function approveWith(approvers: string[] | null, onFinalTimeout = 'WAIT'): Promise<void> {
  let policyId: string | null = null;
  if (approvers) {
    const res = await post('/admin/approval-policies', {
      name: `Policy ${uuidv7()}`,
      onFinalTimeout,
      definition: { steps: [{ approvers, timeoutMinutes: 5 }] },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    policyId = (res.body as { id: string }).id;
  }
  const { code, name, color, photoRequired, maxDurationMinutes } = guest;
  const type = await request(t.http)
    .put(api(`/admin/visitor-types/${guest.id}`))
    .set(bearer(admin))
    .send({
      ...{ code, name, color, photoRequired, maxDurationMinutes },
      requiresApproval: approvers !== null,
      isActive: true,
      sortOrder: 1,
    });
  expect([200, 409]).toContain(type.status);
  const linked = await request(t.http)
    .put(api(`/admin/visitor-types/${guest.id}/approval-policy`))
    .set(bearer(admin))
    .send({ policyId });
  expect(linked.status, JSON.stringify(linked.body)).toBe(200);
}

async function photo(as: string): Promise<string> {
  const png = await sharp({
    create: { width: 32, height: 24, channels: 3, background: { r: 1, g: 2, b: 3 } },
  })
    .png()
    .toBuffer();
  const res = await request(t.http)
    .post(api('/files'))
    .set(bearer(as))
    .attach('file', png, { filename: 'p.png', contentType: 'image/png' });
  expect(res.status).toBe(201);
  return (res.body as { id: string }).id;
}
const see = async (fileId: string, as: string) => (await get(`/files/${fileId}`, as)).status;

beforeAll(async () => {
  t = await createTestApp();
  a = await createTenantFixture(t.prisma);
  admin = await login(a.admin.email);
  branchSiteId = (
    await t.prisma.site.findFirstOrThrow({ where: { tenantId: a.tenantId, code: 'B2' } })
  ).id;
  const guardRole = await t.prisma.role.findFirstOrThrow({
    where: { tenantId: a.tenantId, code: 'GUARD' },
  });
  users.guardHq = { id: a.guard.id, token: await login(a.guard.email) };
  users.host = { id: a.host.id, token: await login(a.host.email) };
  await user('guardB2', guardRole.id, [branchSiteId]);
  await user('guardB2b', guardRole.id, [branchSiteId]);
  const reception = await role('RECEPTION', ['approval.decide', 'visit.view']);
  await user('receptionHq', reception, [a.siteId]);
  const desk = await role('DESK', ['approval.decide', 'visit.view']);
  await user('deskHq', desk, [a.siteId]);
  await user('deskB2', desk, [branchSiteId]);
  const chief = await role('CHIEF', ['approval.decide', 'visit.view', 'visit.view_all_sites']);
  await user('chief', chief, [a.siteId]);
  const type = await post('/admin/visitor-types', {
    code: 'GUEST',
    name: 'Guest',
    color: '#1677FF',
    requiresApproval: false,
    photoRequired: false,
    maxDurationMinutes: 60,
    isActive: true,
    sortOrder: 1,
  });
  expect(type.status).toBe(201);
  guest = type.body as VisitorType;
  await t.prisma.notificationRule.createMany({
    data: [
      { name: 'Ask', event: 'APPROVAL_REQUESTED', recipient: 'CURRENT_APPROVER' },
      { name: 'Copy', event: 'APPROVAL_REQUESTED', recipient: 'ROLE:DESK' },
    ].map((r) => ({
      ...r,
      id: uuidv7(),
      tenantId: a.tenantId,
      definition: { ladder: [{ afterMinutes: 0, channels: ['IN_APP'] }], quietHours: null },
    })),
  });
});

afterAll(async () => {
  await t.audit.flushAccess();
  await retireFixtures(t.prisma, a);
  await t.app.close();
});

describe('ROLE approval steps', () => {
  const mine = async (name: string) =>
    ((await get('/approvals/mine', token(name))).body as VisitListResponse).items.map((v) => v.id);
  const decide = (visitId: string, name: string) =>
    post(`/approvals/${visitId}/decision`, { decision: 'APPROVE' }, token(name));

  it('are for the people of the role at the visit’s site', async () => {
    await approveWith(['ROLE:DESK']);
    const visit = (await checkIn(token('guardB2'), a.foreignGateId)).body as VisitSummary;
    expect(visit.status).toBe('PENDING_APPROVAL');
    const told = await t.prisma.notification.findMany({
      where: { tenantId: a.tenantId, event: 'APPROVAL_REQUESTED', visitId: visit.id },
      select: { recipientUserId: true },
    });
    expect(new Set(told.map((n) => n.recipientUserId))).toEqual(new Set([id('deskB2')]));
    expect(await mine('deskHq')).toEqual([]);
    expect(await mine('deskB2')).toEqual([visit.id]);
    expect((await get(`/approvals/visit/${visit.id}`, token('deskHq'))).status).toBe(404);
    const refused = await decide(visit.id, 'deskHq');
    expect([refused.status, refused.body.code]).toEqual([404, 'VISIT_NOT_FOUND']);
    expect((await decide(visit.id, 'deskB2')).status).toBe(200);
  });

  it('a role that sees all sites decides everywhere', async () => {
    await approveWith(['ROLE:CHIEF']);
    const visit = (await checkIn(token('guardB2'), a.foreignGateId)).body as VisitSummary;
    expect(await mine('chief')).toEqual([visit.id]);
    expect((await decide(visit.id, 'chief')).status).toBe(200);
  });

  it('named users and the host are not limited', async () => {
    await approveWith([`USER:${id('receptionHq')}`]);
    const photoFileId = await photo(token('guardB2'));
    const visit = (await checkIn(token('guardB2'), a.foreignGateId, { photoFileId }))
      .body as VisitSummary;
    expect(await mine('receptionHq')).toEqual([visit.id]);
    // They see the face of the person they decide about, also from another site.
    expect(await see(photoFileId, token('receptionHq'))).toBe(200);
    expect((await decide(visit.id, 'receptionHq')).status).toBe(200);
    await approveWith(['HOST']);
    const hosted = (await checkIn(token('guardB2'), a.foreignGateId)).body as VisitSummary;
    expect((await decide(hosted.id, 'host')).status).toBe(200);
  });

  it('nobody of the role at the site: GUARD_OVERRIDE lets the gate admit', async () => {
    await approveWith(['ROLE:RECEPTION'], 'GUARD_OVERRIDE');
    const visit = (await checkIn(token('guardB2'), a.foreignGateId)).body as VisitSummary;
    expect(visit.status).toBe('PENDING_APPROVAL');
    const chain = (await get(`/approvals/visit/${visit.id}`, token('guardB2')))
      .body as ApprovalChain;
    expect(chain).toMatchObject({
      guardMayAdmit: true,
      onFinalTimeout: 'GUARD_OVERRIDE',
      steps: [],
    });
    // The guard of another site still cannot.
    expect(
      (await post(`/visits/${visit.id}/override`, { reason: 'Nobody to ask' }, token('guardHq')))
        .status,
    ).toBe(404);
    const res = await post(
      `/visits/${visit.id}/override`,
      { reason: 'Nobody to ask' },
      token('guardB2'),
    );
    expect([res.status, (res.body as VisitSummary).status]).toEqual([200, 'CHECKED_IN']);
  });

  it('nobody of the role at the site: WAIT leaves it to a supervisor', async () => {
    await approveWith(['ROLE:RECEPTION'], 'WAIT');
    const visit = (await checkIn(token('guardB2'), a.foreignGateId)).body as VisitSummary;
    expect(visit.status).toBe('PENDING_APPROVAL');
    const chain = (await get(`/approvals/visit/${visit.id}`, token('guardB2')))
      .body as ApprovalChain;
    expect(chain.guardMayAdmit).toBe(false);
    const res = await post(
      `/visits/${visit.id}/override`,
      { reason: 'Nobody to ask' },
      token('guardB2'),
    );
    expect(res.status).toBe(403);
    expect((await post(`/visits/${visit.id}/override`, { reason: 'Nobody to ask' })).status).toBe(
      200,
    );
  });

  it('a gate user still waits while an approver can answer', async () => {
    await approveWith(['ROLE:DESK'], 'GUARD_OVERRIDE');
    const visit = (await checkIn(token('guardB2'), a.foreignGateId)).body as VisitSummary;
    const res = await post(
      `/visits/${visit.id}/override`,
      { reason: 'In a hurry' },
      token('guardB2'),
    );
    expect(res.status).toBe(403);
  });
});

describe('visitor photos', () => {
  beforeAll(() => approveWith(null));

  it('are limited to sites where the visitor has a visit', async () => {
    const mobile = nextMobile();
    const fileId = await photo(token('guardHq'));
    // Before the check-in: only who took it (and all-site roles).
    expect(await see(fileId, token('guardHq'))).toBe(200);
    expect(await see(fileId, token('guardB2'))).toBe(404);
    const visit = await checkIn(token('guardHq'), a.gateId, { mobile, photoFileId: fileId });
    expect(visit.status, JSON.stringify(visit.body)).toBe(201);
    expect(await see(fileId, token('guardHq'))).toBe(200);
    expect(await see(fileId, token('deskHq'))).toBe(200);
    expect(await see(fileId, token('host'))).toBe(200);
    expect(await see(fileId, admin)).toBe(200);
    expect(await see(fileId, token('chief'))).toBe(200);
    for (const other of ['guardB2', 'guardB2b', 'deskB2'])
      expect(await see(fileId, token(other))).toBe(404);

    // A guard at the other site who looks the repeat visitor up sees the face, a colleague not yet.
    const found = await get(`/visitors/lookup?identifier=${mobile}`, token('guardB2'));
    expect((found.body as { visitor: { photoFileId: string } }).visitor.photoFileId).toBe(fileId);
    expect(await see(fileId, token('guardB2'))).toBe(200);
    expect(await see(fileId, token('guardB2b'))).toBe(404);

    // After the check-in there (the stored photo is reused) the whole site sees it.
    expect((await checkIn(token('guardB2'), a.foreignGateId, { mobile })).status).toBe(201);
    expect(await see(fileId, token('guardB2b'))).toBe(200);
  });

  it('of an invited repeat visitor open at the site that expects them', async () => {
    const mobile = nextMobile();
    const fileId = await photo(token('guardHq'));
    expect(
      (await checkIn(token('guardHq'), a.gateId, { mobile, photoFileId: fileId })).status,
    ).toBe(201);
    expect(await see(fileId, token('guardB2'))).toBe(404);
    const invite = await post('/invites', {
      siteId: branchSiteId,
      visitorTypeId: guest.id,
      hostEmployeeId: a.host.employeeId,
      expectedFrom: new Date(Date.now() - 5 * MIN).toISOString(),
      expectedTo: new Date(Date.now() + 60 * MIN).toISOString(),
      purpose: 'Review',
      visitors: [{ name: 'Anil Kapoor', mobile }],
    });
    expect(invite.status, JSON.stringify(invite.body)).toBe(201);
    expect(await see(fileId, token('guardB2'))).toBe(200);
  });

  it('belong to one visitor: refused for another one, fine from a colleague', async () => {
    const fileId = await photo(token('guardHq'));
    // Shift change between photo and check-in: another guard of the site finishes it.
    const first = await checkIn(admin, a.gateId, { photoFileId: fileId });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const second = await checkIn(token('guardHq'), a.gateId, { photoFileId: fileId });
    expect([second.status, second.body.code]).toEqual([400, 'PHOTO_NOT_FOUND']);
  });

  it('may be sent again for the same visitor', async () => {
    const mobile = nextMobile();
    const fileId = await photo(token('guardHq'));
    for (let i = 0; i < 2; i += 1) {
      expect(
        (await checkIn(token('guardHq'), a.gateId, { mobile, photoFileId: fileId })).status,
      ).toBe(201);
    }
  });
});
