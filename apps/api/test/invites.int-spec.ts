/**
 * @file test/invites.int-spec.ts
 * @module api/test
 *
 * Integration tests of Phase 2 Step 8, pre-registration / invites (ADR-038), against
 * entrygate_test through the real HTTP stack:
 *   - a host invites people → one INVITED visit each; audit has no names;
 *   - the guard's expected list (date, `q` search) and arrival via `POST /visits` +
 *     `inviteVisitId`: auto-approve (APPROVAL.AUTO_APPROVED) → CHECKED_IN, invite COMPLETED;
 *   - `invite.autoApprove = false` → the normal approval chain (PENDING_APPROVAL);
 *   - a watchlist BLOCK still blocks an invited visitor;
 *   - window and mismatch errors; editing; cancel one person and the whole invite;
 *   - permissions: a host only sees their own invites, a guard cannot invite;
 *   - tenant isolation; the INVITE_EXPIRY job marks NO_SHOW and expires the invite;
 *   - ADR-053: the guard's expected list carries the invitee's mobile masked only; an arrival
 *     without `mobile` stores the invite's number, a typed number replaces it.
 *   - ADR-055: the host's day PDF (`GET /invites/mine/day-pdf`): only the caller's invites, full
 *     numbers for `visitor.mobile_view`, audited with counts only, refused for a guard and when
 *     `invite.shareDayList` is off.
 *   - ADR-056: the check-in's number lookup (`GET /visitors/lookup`) offers today's invite for
 *     that number (masked for the guard, `canArrive`), never a used, removed or blocked one, nor
 *     another number's; a too-early invite comes with `canArrive: false`.
 */
import type {
  ExpectedVisitList,
  Invite,
  VisitSummary,
  VisitorLookupResponse,
  VisitorType,
} from '@entrygate/shared';
import { inflateSync } from 'node:zlib';
import request from 'supertest';
import { v7 as uuidv7 } from 'uuid';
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
let b: TenantFixture;
let adminA: string;
let guardA: string;
let hostA: string;
let host2A: string;
let guardB: string;
let adminB: string;
let guest: VisitorType;
let vendor: VisitorType;

const MIN = 60_000;
const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const at = (minutes: number) => new Date(Date.now() + minutes * MIN).toISOString();
/** Today's date at the fixture site (Asia/Kolkata), as the expected list expects it. */
const siteDate = (offsetDays = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
    new Date(Date.now() + offsetDays * 86_400_000),
  );

/** The visit id of the i-th person of an invite (fails the test when missing). */
function vid(invite: Invite, i: number): string {
  const id = invite.visitors[i]?.visitId;
  if (!id) throw new Error(`invite has no person ${i}`);
  return id;
}

async function login(email: string): Promise<string> {
  const res = await request(t.http)
    .post(api('/auth/login'))
    .send({ email, password: FIXTURE_PASSWORD });
  expect(res.status).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

/** A published visitor type through the admin API. */
async function makeType(code: string, requiresApproval: boolean): Promise<VisitorType> {
  const created = await request(t.http).post(api('/admin/visitor-types')).set(bearer(adminA)).send({
    code,
    name: code,
    color: '#1677FF',
    photoRequired: false,
    maxDurationMinutes: 240,
    isActive: true,
    sortOrder: 10,
    requiresApproval,
  });
  expect(created.status).toBe(201);
  const published = await request(t.http)
    .put(api(`/admin/visitor-types/${(created.body as VisitorType).id}/form`))
    .set(bearer(adminA))
    .send({
      definition: {
        consentText: 'I consent.',
        fields: [{ key: 'company', label: 'Company', type: 'text', required: false }],
      },
    });
  expect(published.status).toBe(200);
  return published.body as VisitorType;
}

function createInvite(
  token: string,
  people: Array<{ name: string; mobile: string; company?: string }>,
  extra: Record<string, unknown> = {},
) {
  return request(t.http)
    .post(api('/invites'))
    .set(bearer(token))
    .send({
      siteId: a.siteId,
      visitorTypeId: guest.id,
      expectedFrom: at(-5),
      expectedTo: at(120),
      purpose: 'Project review',
      note: 'Escort to floor 3',
      visitors: people,
      ...extra,
    });
}

function arrive(
  visitId: string,
  person: { name: string; mobile?: string },
  type: VisitorType = guest,
  token = guardA,
  gateId = a.gateId,
) {
  return request(t.http)
    .post(api('/visits'))
    .set(bearer(token))
    .set('x-gate-id', gateId)
    .send({
      inviteVisitId: visitId,
      visitorTypeId: type.id,
      // Left out = the guard kept the masked number; the server uses the invite's (ADR-053).
      ...(person.mobile ? { mobile: person.mobile } : {}),
      fullName: person.name,
      hostEmployeeId: a.host.employeeId,
      purpose: 'Project review',
      customData: {},
      formVersionId: type.form.versionId,
      consent: true,
    });
}

function expected(token: string, query: string, gateId = a.gateId) {
  return request(t.http)
    .get(api(`/visits/expected${query}`))
    .set(bearer(token))
    .set('x-gate-id', gateId);
}

function setConfig(key: string, value: unknown) {
  return request(t.http)
    .put(api(`/admin/config/${key}`))
    .set(bearer(adminA))
    .send({ scopeType: 'TENANT', value });
}

beforeAll(async () => {
  t = await createTestApp();
  a = await createTenantFixture(t.prisma);
  b = await createTenantFixture(t.prisma);
  // A second host in tenant A (same HOST role and password as the fixture host).
  const hostRow = await t.prisma.user.findUniqueOrThrow({ where: { id: a.host.id } });
  const employee2 = uuidv7();
  await t.prisma.employee.create({
    data: { id: employee2, tenantId: a.tenantId, code: 'E002', name: 'Host Two', siteId: a.siteId },
  });
  await t.prisma.user.create({
    data: {
      id: uuidv7(),
      tenantId: a.tenantId,
      name: 'Host Two',
      email: `host2@${a.slug}.test`,
      employeeCode: 'E002',
      employeeId: employee2,
      passwordHash: hostRow.passwordHash,
      roleId: hostRow.roleId,
      siteIds: [a.siteId],
    },
  });
  [adminA, guardA, guardB, adminB, hostA, host2A] = await Promise.all([
    login(a.admin.email),
    login(a.guard.email),
    login(b.guard.email),
    login(b.admin.email),
    login(a.host.email),
    login(`host2@${a.slug}.test`),
  ]);
  guest = await makeType('GUEST', false);
  vendor = await makeType('VENDOR', true);
});

afterAll(async () => {
  await t.audit.flushAccess();
  await retireFixtures(t.prisma, a, b);
  await t.app.close();
});

describe('create and the expected list', () => {
  let invite: Invite;

  it('a host invites 3 people → 3 INVITED visits, audited without names', async () => {
    const res = await createInvite(hostA, [
      { name: 'Meera Iyer', mobile: '9811000201', company: 'Acme' },
      { name: 'Rohit Bansal', mobile: '9811000202' },
      { name: 'Divya Menon', mobile: '9811000203' },
    ]);
    expect(res.status).toBe(201);
    invite = res.body as Invite;
    expect(invite).toMatchObject({
      status: 'ACTIVE',
      host: { id: a.host.employeeId },
      counts: { total: 3, invited: 3, arrived: 0 },
      canEdit: true,
    });
    expect(invite.visitors.map((v) => v.state)).toEqual(['INVITED', 'INVITED', 'INVITED']);
    // The host holds visitor.mobile_view: full number (to spot a typo) next to the masked one.
    expect(invite.visitors.find((v) => v.name === 'Meera Iyer')).toMatchObject({
      mobile: '9811000201',
      mobileMasked: '98xxxxxx01',
    });
    const rows = (await auditRows(t.prisma, a.tenantId)).filter((r) => r.entityId === invite.id);
    expect(rows.map((r) => r.action)).toEqual(['INVITE.CREATED']);
    const text = JSON.stringify(rows.map((r) => [r.entityLabel, r.changes, r.meta, r.reason]));
    expect(text).not.toContain('Meera');
    expect(text).not.toContain('9811000201');
    expect(text).not.toContain('Escort');
    // Invited visits stay out of the visit log until they arrive.
    const log = await request(t.http).get(api('/visits')).set(bearer(adminA));
    expect(
      (log.body as { items: VisitSummary[] }).items.some((v) => v.inviteId === invite.id),
    ).toBe(false);
  });

  it('the guard sees today’s details (mobile masked), searchable by name, mobile, company', async () => {
    const res = await expected(guardA, `?siteId=${a.siteId}&date=${siteDate()}`);
    expect(res.status).toBe(200);
    const list = res.body as ExpectedVisitList;
    const mine = list.items.filter((i) => i.inviteId === invite.id);
    expect(mine).toHaveLength(3);
    // ADR-053: masked by the server; the full number is nowhere in the guard's response.
    expect(mine.every((i) => !('mobile' in i))).toBe(true);
    for (const n of ['9811000201', '9811000202', '9811000203']) {
      expect(JSON.stringify(res.body)).not.toContain(n);
    }
    const asAdmin = (await expected(adminA, `?siteId=${a.siteId}&date=${siteDate()}`))
      .body as ExpectedVisitList;
    expect(asAdmin.items.find((i) => i.name === 'Meera Iyer')?.mobile).toBe('9811000201');
    expect(mine.find((i) => i.name === 'Meera Iyer')).toMatchObject({
      mobileMasked: '98xxxxxx01',
      company: 'Acme',
      note: 'Escort to floor 3',
      canArrive: true,
      autoApprove: true,
      arrival: 'ON_TIME',
    });
    for (const q of ['meera', '9811000201', 'acme']) {
      const found = (await expected(guardA, `?siteId=${a.siteId}&q=${q}`))
        .body as ExpectedVisitList;
      expect(found.items.map((i) => i.name)).toEqual(['Meera Iyer']);
    }
    // A later day does not include today's window. Not tomorrow: the window ends 2 hours from now,
    // which is already tomorrow when this runs after 22:00.
    const later = (await expected(guardA, `?siteId=${a.siteId}&date=${siteDate(2)}`))
      .body as ExpectedVisitList;
    expect(later.items.some((i) => i.inviteId === invite.id)).toBe(false);
  });

  it('arrival with auto-approve → CHECKED_IN; all arrived → invite COMPLETED', async () => {
    const people = invite.visitors;
    // Two keep the invite's number (no `mobile`); Rohit's is changed by the guard.
    const typed: Record<string, string> = { 'Rohit Bansal': '9811000299' };
    for (const p of people) {
      const res = await arrive(p.visitId, { name: p.name, mobile: typed[p.name] });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ id: p.visitId, status: 'CHECKED_IN', inviteId: invite.id });
      expect((res.body as VisitSummary).visitor).not.toHaveProperty('mobile');
      expect(JSON.stringify(res.body)).not.toMatch(/98110002\d\d/);
    }
    const stored = await t.prisma.visit.findMany({
      where: { id: { in: people.map((p) => p.visitId) } },
      select: { id: true, visitor: { select: { mobile: true } } },
    });
    const mobileOf = (name: string) => {
      const id = people.find((p) => p.name === name)?.visitId;
      return stored.find((v) => v.id === id)?.visitor.mobile;
    };
    expect(mobileOf('Meera Iyer')).toBe('9811000201');
    expect(mobileOf('Divya Menon')).toBe('9811000203');
    expect(mobileOf('Rohit Bansal')).toBe('9811000299');
    const checkedIn = (await auditRows(t.prisma, a.tenantId)).filter(
      (r) =>
        r.action === 'VISIT.CHECKED_IN' &&
        r.meta &&
        (r.meta as { inviteId?: string }).inviteId === invite.id,
    );
    expect(checkedIn.map((r) => (r.meta as { mobileFrom?: string }).mobileFrom).sort()).toEqual([
      'INPUT',
      'INVITE',
      'INVITE',
    ]);
    const detail = await request(t.http)
      .get(api(`/invites/${invite.id}`))
      .set(bearer(hostA));
    expect(detail.body).toMatchObject({ status: 'COMPLETED', counts: { arrived: 3, invited: 0 } });
    const rows = await auditRows(t.prisma, a.tenantId);
    const auto = rows.filter(
      (r) => r.action === 'APPROVAL.AUTO_APPROVED' && r.entityId === people[0]?.visitId,
    );
    expect(auto).toHaveLength(1);
    expect(auto[0]?.meta).toMatchObject({ rule: 'invite.autoApprove', inviteId: invite.id });
    expect(rows.some((r) => r.action === 'INVITE.COMPLETED' && r.entityId === invite.id)).toBe(
      true,
    );
    // A second arrival of the same person is refused.
    const again = await arrive(people[0]?.visitId ?? '', {
      name: 'Meera Iyer',
      mobile: '9811000201',
    });
    expect([again.status, again.body.code]).toEqual([409, 'INVITE_NOT_ACTIVE']);
  });
});

describe('arrival rules', () => {
  it('autoApprove = false → the approval chain runs (PENDING_APPROVAL)', async () => {
    expect((await setConfig('invite.autoApprove', false)).status).toBe(200);
    const inv = (
      await createInvite(hostA, [{ name: 'Neha Shah', mobile: '9811000211' }], {
        visitorTypeId: vendor.id,
      })
    ).body as Invite;
    const res = await arrive(vid(inv, 0), { name: 'Neha Shah', mobile: '9811000211' }, vendor);
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('PENDING_APPROVAL');
    expect((await setConfig('invite.autoApprove', true)).status).toBe(200);
  });

  it('a watchlist BLOCK still blocks an invited visitor', async () => {
    const inv = (await createInvite(hostA, [{ name: 'Blocked Person', mobile: '9811000221' }]))
      .body as Invite;
    await t.prisma.watchlistEntry.create({
      data: {
        id: uuidv7(),
        tenantId: a.tenantId,
        mobile: '9811000221',
        name: 'Test',
        reason: 'test',
        action: 'BLOCK',
      },
    });
    // No `mobile`: the invite's number is the one matched against the watchlist (ADR-053).
    const res = await arrive(vid(inv, 0), { name: 'Blocked Person' });
    expect([res.status, res.body.code]).toEqual([409, 'WATCHLIST_BLOCKED']);
    const visit = await t.prisma.visit.findUniqueOrThrow({ where: { id: vid(inv, 0) } });
    expect(visit.status).toBe('BLOCKED');
  });

  it('refuses a different visitor type, and arrival long before the window', async () => {
    const inv = (await createInvite(hostA, [{ name: 'Kiran Rao', mobile: '9811000231' }]))
      .body as Invite;
    const wrong = await arrive(vid(inv, 0), { name: 'Kiran Rao', mobile: '9811000231' }, vendor);
    expect([wrong.status, wrong.body.code, wrong.body.details?.field]).toEqual([
      409,
      'INVITE_MISMATCH',
      'visitorTypeId',
    ]);
    const later = (
      await createInvite(hostA, [{ name: 'Later Person', mobile: '9811000232' }], {
        expectedFrom: at(24 * 60),
        expectedTo: at(25 * 60),
      })
    ).body as Invite;
    const early = await arrive(vid(later, 0), { name: 'Later Person', mobile: '9811000232' });
    expect([early.status, early.body.code, early.body.details?.state]).toEqual([
      409,
      'INVITE_NOT_ARRIVABLE',
      'TOO_EARLY',
    ]);
  });

  it('validates the window and invite.maxDaysAhead', async () => {
    const past = await createInvite(hostA, [{ name: 'Past Person', mobile: '9811000241' }], {
      expectedFrom: at(-120),
      expectedTo: at(-60),
    });
    expect([past.status, past.body.code]).toEqual([400, 'INVITE_WINDOW_INVALID']);
    const far = await createInvite(hostA, [{ name: 'Far Person', mobile: '9811000242' }], {
      expectedFrom: at(40 * 1440),
      expectedTo: at(40 * 1440 + 60),
    });
    expect([far.status, far.body.code]).toEqual([400, 'INVITE_TOO_FAR_AHEAD']);
  });
});

describe('edit and cancel', () => {
  it('edits the window, cancels one person, then the whole invite', async () => {
    const inv = (
      await createInvite(hostA, [
        { name: 'Asha One', mobile: '9811000251' },
        { name: 'Asha Two', mobile: '9811000252' },
      ])
    ).body as Invite;
    const edit = await request(t.http)
      .put(api(`/invites/${inv.id}`))
      .set(bearer(hostA))
      .send({ expectedFrom: inv.expectedFrom, expectedTo: at(180), purpose: 'Changed purpose' });
    expect(edit.status).toBe(200);
    const updated = (await auditRows(t.prisma, a.tenantId)).find(
      (r) => r.action === 'INVITE.UPDATED' && r.entityId === inv.id,
    );
    expect(JSON.stringify(updated?.changes)).not.toContain('Changed purpose');

    const one = await request(t.http)
      .post(api(`/invites/${inv.id}/visitors/${vid(inv, 0)}/cancel`))
      .set(bearer(hostA))
      .send({});
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ status: 'ACTIVE', counts: { cancelled: 1, invited: 1 } });

    const all = await request(t.http)
      .post(api(`/invites/${inv.id}/cancel`))
      .set(bearer(hostA))
      .send({ reason: 'Meeting moved' });
    expect(all.status).toBe(200);
    expect(all.body).toMatchObject({ status: 'CANCELLED', counts: { cancelled: 2 } });
    const list = (await expected(guardA, `?siteId=${a.siteId}`)).body as ExpectedVisitList;
    expect(list.items.some((i) => i.inviteId === inv.id)).toBe(false);
    const arrival = await arrive(vid(inv, 1), { name: 'Asha Two', mobile: '9811000252' });
    expect([arrival.status, arrival.body.code]).toEqual([409, 'INVITE_NOT_ACTIVE']);
  });
});

describe('permissions and isolation', () => {
  it('a host only sees their own invites; invite.manage sees all; a guard cannot invite', async () => {
    const inv = (await createInvite(hostA, [{ name: 'Own Guest', mobile: '9811000261' }]))
      .body as Invite;
    expect(
      (
        await request(t.http)
          .get(api(`/invites/${inv.id}`))
          .set(bearer(host2A))
      ).status,
    ).toBe(404);
    const mine2 = await request(t.http).get(api('/invites/mine')).set(bearer(host2A));
    expect((mine2.body as { items: Invite[] }).items).toHaveLength(0);
    const cancel = await request(t.http)
      .post(api(`/invites/${inv.id}/cancel`))
      .set(bearer(host2A))
      .send({});
    expect(cancel.status).toBe(404);
    expect((await request(t.http).get(api('/invites')).set(bearer(host2A))).status).toBe(403);
    // Host two may not invite on host one's behalf.
    const behalf = await createInvite(host2A, [{ name: 'X Person', mobile: '9811000262' }], {
      hostEmployeeId: a.host.employeeId,
    });
    expect(behalf.status).toBe(403);
    const all = await request(t.http).get(api('/invites')).set(bearer(adminA));
    expect((all.body as { items: Invite[] }).items.some((i) => i.id === inv.id)).toBe(true);
    expect((await createInvite(guardA, [{ name: 'G Person', mobile: '9811000263' }])).status).toBe(
      403,
    );
  });

  it('another tenant sees nothing and cannot arrive an invited visitor', async () => {
    const inv = (await createInvite(hostA, [{ name: 'Iso Person', mobile: '9811000271' }]))
      .body as Invite;
    expect(
      (
        await request(t.http)
          .get(api(`/invites/${inv.id}`))
          .set(bearer(adminB))
      ).status,
    ).toBe(404);
    const list = (await expected(guardB, '', b.gateId)).body as ExpectedVisitList;
    expect(list.items).toHaveLength(0);
    const foreignArrival = await request(t.http)
      .post(api('/visits'))
      .set(bearer(guardB))
      .set('x-gate-id', b.gateId)
      .send({
        inviteVisitId: vid(inv, 0),
        visitorTypeId: guest.id,
        mobile: '9811000271',
        fullName: 'Iso Person',
        hostEmployeeId: a.host.employeeId,
        purpose: 'x',
        customData: {},
        formVersionId: guest.form.versionId,
        consent: true,
      });
    expect(foreignArrival.status).toBeGreaterThanOrEqual(400);
    const visit = await t.prisma.visit.findUniqueOrThrow({ where: { id: vid(inv, 0) } });
    expect(visit.status).toBe('INVITED');
  });
});

describe('no-show job', () => {
  it('marks people who never came NO_SHOW and expires the invite after the late grace', async () => {
    const inv = (
      await createInvite(hostA, [{ name: 'Never Came', mobile: '9811000281' }], {
        expectedTo: at(30),
      })
    ).body as Invite;
    const queued = await request(t.http)
      .post(api('/admin/jobs/INVITE_EXPIRY/run'))
      .set(bearer(adminA));
    expect(queued.status).toBeLessThan(300);
    const scheduler = t.app.get(SchedulerService);
    // Past the window + the default 240-minute late grace.
    await scheduler.tick({
      asOf: new Date(Date.now() + (30 + 241) * MIN),
      skipPlan: true,
      tenantId: a.tenantId,
    });
    const visit = await t.prisma.visit.findUniqueOrThrow({ where: { id: vid(inv, 0) } });
    expect(visit.status).toBe('NO_SHOW');
    const row = await t.prisma.invite.findUniqueOrThrow({ where: { id: inv.id } });
    expect(row.status).toBe('EXPIRED');
    const actions = (await auditRows(t.prisma, a.tenantId))
      .filter((r) => r.entityId === inv.id || r.entityId === visit.id)
      .map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['VISIT.MARKED_NO_SHOW', 'INVITE.EXPIRED']));
  });
});

/** Raw response body (supertest does not buffer application/pdf by itself). */
function binary(res: request.Response, cb: (err: Error | null, body: Buffer) => void): void {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
}

/**
 * The text a pdfkit PDF prints: every Flate content stream inflated, then its hex strings
 * (`<4d6565…>`, how pdfkit writes standard-font text) decoded. Enough to assert what is in the file.
 */
function pdfText(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  let out = '';
  for (const m of raw.matchAll(/stream\r?\n/g)) {
    const start = (m.index ?? 0) + m[0].length;
    const end = raw.indexOf('endstream', start);
    try {
      out += inflateSync(pdf.subarray(start, end)).toString('latin1');
    } catch {
      // Not a Flate stream (fonts are built in, so there are none of note).
    }
  }
  return [...out.matchAll(/<([0-9a-fA-F]+)>/g)]
    .map((h) => Buffer.from(h[1] ?? '', 'hex').toString('latin1'))
    .join('');
}

function dayPdf(token: string, date: string) {
  return request(t.http)
    .get(api(`/invites/mine/day-pdf?date=${date}`))
    .set(bearer(token))
    .buffer(true)
    .parse(binary);
}

describe('day PDF to share (ADR-055)', () => {
  it('a host gets their own invites of the day with full details; audited with counts only', async () => {
    const own = await createInvite(hostA, [
      { name: 'Pdf Guest One', mobile: '9811000301', company: 'Pdfco' },
      { name: 'Pdf Guest Two', mobile: '9811000302' },
    ]);
    expect(own.status).toBe(201);
    const other = await createInvite(host2A, [{ name: 'Other Host Guest', mobile: '9811000303' }]);
    expect(other.status).toBe(201);

    const res = await dayPdf(hostA, siteDate());
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.headers['content-disposition']).toBe(
      `attachment; filename="invites_${siteDate()}.pdf"`,
    );
    expect(res.headers['cache-control']).toBe('private, no-store');
    const pdf = res.body as Buffer;
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const text = pdfText(pdf);
    expect(text).toContain('Pdf Guest One');
    // The host holds visitor.mobile_view: the full number is printed.
    expect(text).toContain('9811000301');
    expect(text).toContain('Pdfco');
    // Another host's invite of the same day is not in it.
    expect(text).not.toContain('Other Host Guest');

    const rows = (await auditRows(t.prisma, a.tenantId)).filter(
      (r) => r.action === 'DATA_ACCESS.INVITE_LIST_EXPORTED',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.meta).toMatchObject({
      format: 'pdf',
      date: siteDate(),
      fullMobiles: true,
    });
    const meta = rows[0]?.meta as { inviteCount: number; peopleCount: number };
    expect(meta.inviteCount).toBeGreaterThanOrEqual(1);
    expect(meta.peopleCount).toBeGreaterThanOrEqual(2);
    const audited = JSON.stringify(rows.map((r) => [r.entityLabel, r.changes, r.meta, r.reason]));
    expect(audited).not.toContain('Pdf Guest');
    expect(audited).not.toContain('9811000301');
  });

  it('makes no PDF (and no audit record) for a day without visitors', async () => {
    const exports = async () =>
      (await auditRows(t.prisma, a.tenantId)).filter(
        (r) => r.action === 'DATA_ACCESS.INVITE_LIST_EXPORTED',
      ).length;
    const before = await exports();
    const res = await request(t.http)
      .get(api(`/invites/mine/day-pdf?date=${siteDate(20)}`))
      .set(bearer(host2A));
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'INVITE_DAY_EMPTY' });
    expect(await exports()).toBe(before);
  });

  it('refuses a guard, a bad date, and every host when invite.shareDayList is off', async () => {
    expect((await dayPdf(guardA, siteDate())).status).toBe(403);
    expect((await dayPdf(hostA, '22-12-2026')).status).toBe(400);
    expect((await setConfig('invite.shareDayList', false)).status).toBe(200);
    try {
      const off = await request(t.http)
        .get(api(`/invites/mine/day-pdf?date=${siteDate()}`))
        .set(bearer(hostA));
      expect(off.status).toBe(403);
      expect(off.body).toMatchObject({ code: 'INVITE_SHARE_DISABLED' });
    } finally {
      expect((await setConfig('invite.shareDayList', true)).status).toBe(200);
    }
  });
});

describe('invite found by the number typed at check-in (ADR-056)', () => {
  function lookup(mobile: string, token = guardA) {
    return request(t.http)
      .get(api(`/visitors/lookup?identifier=${mobile}`))
      .set(bearer(token))
      .set('x-gate-id', a.gateId);
  }

  it('offers today’s invite for the number, masked for the guard, and only that number’s', async () => {
    const inv = (
      await createInvite(hostA, [
        { name: 'Lookup Guest', mobile: '9811000401', company: 'Lookco' },
        { name: 'Other Guest', mobile: '9811000402' },
      ])
    ).body as Invite;
    const res = await lookup('9811000401');
    expect(res.status).toBe(200);
    const body = res.body as VisitorLookupResponse;
    expect(body.invites).toHaveLength(1);
    expect(body.invites[0]).toMatchObject({
      visitId: inv.visitors.find((v) => v.name === 'Lookup Guest')?.visitId,
      inviteId: inv.id,
      name: 'Lookup Guest',
      mobileMasked: '98xxxxxx01',
      company: 'Lookco',
      host: { id: a.host.employeeId },
      canArrive: true,
      autoApprove: true,
    });
    // ADR-053: the guard never gets the full number back.
    expect(body.invites[0]).not.toHaveProperty('mobile');
    // The invite also created a visitor row for the number, so the name is known too.
    expect(body.visitor?.fullName).toBe('Lookup Guest');
    expect((await lookup('9811000499')).body).toMatchObject({ invites: [] });
  });

  it('drops the invite once used or the person is removed', async () => {
    const inv = (await createInvite(hostA, [{ name: 'Used Guest', mobile: '9811000411' }]))
      .body as Invite;
    expect((await arrive(vid(inv, 0), { name: 'Used Guest' })).status).toBe(201);
    expect(((await lookup('9811000411')).body as VisitorLookupResponse).invites).toEqual([]);

    const removed = (await createInvite(hostA, [{ name: 'Removed Guest', mobile: '9811000412' }]))
      .body as Invite;
    const cancel = await request(t.http)
      .post(api(`/invites/${removed.id}/visitors/${vid(removed, 0)}/cancel`))
      .set(bearer(hostA))
      .send({});
    expect(cancel.status).toBe(200);
    expect(((await lookup('9811000412')).body as VisitorLookupResponse).invites).toEqual([]);
  });

  it('offers nothing to a blocked visitor', async () => {
    await createInvite(hostA, [{ name: 'Blocked Lookup', mobile: '9811000421' }]);
    await t.prisma.watchlistEntry.create({
      data: {
        id: uuidv7(),
        tenantId: a.tenantId,
        mobile: '9811000421',
        name: 'Test',
        reason: 'test',
        action: 'BLOCK',
      },
    });
    const body = (await lookup('9811000421')).body as VisitorLookupResponse;
    expect(body.watchlist).toBe('BLOCK');
    expect(body.invites).toEqual([]);
  });

  it('a too-early invite is returned with canArrive false', async () => {
    expect((await setConfig('invite.arrivalEarlyMinutes', 0)).status).toBe(200);
    try {
      const from = at(20);
      await createInvite(hostA, [{ name: 'Early Guest', mobile: '9811000431' }], {
        expectedFrom: from,
        expectedTo: at(40),
      });
      const body = (await lookup('9811000431')).body as VisitorLookupResponse;
      // Near midnight the window can fall on tomorrow, where it is (rightly) not offered today.
      const sameDay =
        new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(from)) ===
        siteDate();
      if (sameDay) {
        expect(body.invites).toHaveLength(1);
        expect(body.invites[0]).toMatchObject({ canArrive: false, arrival: 'TOO_EARLY' });
      } else {
        expect(body.invites).toEqual([]);
      }
    } finally {
      expect((await setConfig('invite.arrivalEarlyMinutes', 120)).status).toBe(200);
    }
  });
});

describe('invite without a fixed time (ADR-057)', () => {
  it('takes "any time today" (00:00-23:59 at the site) although 00:00 has passed', async () => {
    const day = siteDate();
    // In the last minute of the site's day the window has ended: nothing to check then.
    if (siteDate(1 / 1440) !== day) return;
    const ok = await createInvite(hostA, [{ name: 'All Day Person', mobile: '9811000251' }], {
      expectedFrom: `${day}T00:00:00+05:30`,
      expectedTo: `${day}T23:59:00+05:30`,
    });
    expect(ok.status).toBe(201);
    // The same past start with any other end is still a start in the past.
    const timed = await createInvite(hostA, [{ name: 'Early Person', mobile: '9811000252' }], {
      expectedFrom: `${day}T00:00:00+05:30`,
      expectedTo: `${day}T23:58:00+05:30`,
    });
    expect([timed.status, timed.body.code]).toEqual([400, 'INVITE_WINDOW_INVALID']);
  });
});
