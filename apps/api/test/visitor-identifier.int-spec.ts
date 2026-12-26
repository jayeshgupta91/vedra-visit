/**
 * @file test/visitor-identifier.int-spec.ts
 * @module api/test
 *
 * Integration tests of the configurable visitor identifier (ADR-024) and the D2b gaps:
 *   - the setting defaults to MOBILE; changing it is audited, bumps config_version and refuses
 *     an unchanged value (409 SETTING_UNCHANGED) or a non-admin (403);
 *   - CUSTOM (pattern ^EMP\d{4}$): check-in requires and validates `identifier`, a repeat
 *     check-in finds the visitor (photo reused, contact mobile updated), lookup finds it;
 *   - ID_NUMBER: only the HMAC and the masked value are stored; watchlist matches on the hash;
 *   - switching back to MOBILE still finds the old mobile visitors;
 *   - `GET /visits/mine` for the host and `hostPhone` in the visit detail;
 *   - ADR-053: the lookup masks the stored mobile (and a MOBILE identifier display) for the
 *     guard; a check-in without `mobile` keeps the known visitor's stored number, a typed one
 *     replaces it, and no number at all → 400 MOBILE_REQUIRED.
 */
import type {
  HostVisitPage,
  VisitDetail,
  VisitSummary,
  VisitorIdentifierConfig,
  VisitorLookupResponse,
  VisitorType,
} from '@entrygate/shared';
import sharp from 'sharp';
import request from 'supertest';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadEnv } from '../src/common/config/env.js';
import { hashIdNumber } from '../src/common/privacy/pii.js';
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
let guest: VisitorType;
let photoId: string;

const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function login(email: string): Promise<string> {
  const res = await request(t.http)
    .post(api('/auth/login'))
    .send({ email, password: FIXTURE_PASSWORD });
  expect(res.status).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

function setIdentifier(body: Partial<VisitorIdentifierConfig>) {
  return request(t.http)
    .put(api('/admin/settings/visitor-identifier'))
    .set(bearer(admin))
    .send(body);
}

function checkIn(extra: { mobile?: string; identifier?: string; photoFileId?: string }) {
  return request(t.http)
    .post(api('/visits'))
    .set(bearer(guard))
    .set('x-gate-id', a.gateId)
    .send({
      visitorTypeId: guest.id,
      fullName: 'Priya Nair',
      hostEmployeeId: a.host.employeeId,
      purpose: 'Meeting',
      customData: {},
      formVersionId: guest.form.versionId,
      consent: true,
      ...extra,
    });
}

function lookup(query: string, token = guard) {
  return request(t.http)
    .get(api(`/visitors/lookup?${query}`))
    .set(bearer(token));
}

beforeAll(async () => {
  t = await createTestApp();
  a = await createTenantFixture(t.prisma);
  [admin, guard] = await Promise.all([login(a.admin.email), login(a.guard.email)]);
  const hostLogin = await request(t.http)
    .post(api('/auth/login'))
    .send({ login: a.host.email, password: FIXTURE_PASSWORD });
  host = (hostLogin.body as { accessToken: string }).accessToken;
  const created = await request(t.http).post(api('/admin/visitor-types')).set(bearer(admin)).send({
    code: 'GUEST',
    name: 'Guest',
    color: '#1677FF',
    requiresApproval: false,
    photoRequired: true,
    maxDurationMinutes: 240,
    isActive: true,
    sortOrder: 10,
  });
  expect(created.status).toBe(201);
  guest = created.body as VisitorType;
  photoId = await newPhoto();
});

/** Uploads a photo (a photo belongs to one visitor, so every new person needs their own). */
async function newPhoto(): Promise<string> {
  const png = await sharp({
    create: { width: 320, height: 240, channels: 3, background: { r: 1, g: 2, b: 3 } },
  })
    .png()
    .toBuffer();
  const up = await request(t.http)
    .post(api('/files'))
    .set(bearer(guard))
    .attach('file', png, { filename: 'p.png', contentType: 'image/png' });
  return (up.body as { id: string }).id;
}

afterAll(async () => {
  await t.audit.flushAccess();
  await retireFixtures(t.prisma, a);
  await t.app.close();
});

describe('visitor identifier setting', () => {
  it('defaults to MOBILE and the mobile flow works', async () => {
    const res = await request(t.http).get(api('/settings/visitor-identifier')).set(bearer(guard));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ type: 'MOBILE', label: 'Mobile number' });
    // MOBILE: the number is the identifier, so it cannot be left out (ADR-053).
    const none = await checkIn({ photoFileId: photoId });
    expect(none.status).toBe(400);
    expect(none.body.code).toBe('MOBILE_REQUIRED');
    const visit = await checkIn({ mobile: '9000000001', photoFileId: photoId });
    expect(visit.status).toBe(201);
    // The guard (no visitor.mobile_view) gets the number masked only, display included.
    const found = await lookup('identifier=%2B91%2090000%2000001');
    const seen = (found.body as VisitorLookupResponse).visitor;
    expect(seen?.identifier).toEqual({ type: 'MOBILE', display: '90xxxxxx01' });
    expect(seen?.mobileMasked).toBe('90xxxxxx01');
    expect(seen).not.toHaveProperty('mobile');
    expect(JSON.stringify(found.body)).not.toContain('9000000001');
    // An admin holds the permission: full number and display.
    const asAdmin = (await lookup('identifier=9000000001', admin)).body as VisitorLookupResponse;
    expect(asAdmin.visitor).toMatchObject({
      mobile: '9000000001',
      mobileMasked: '90xxxxxx01',
      identifier: { type: 'MOBILE', display: '9000000001' },
    });
  });

  it('changes to CUSTOM: audited, config version bumped, unchanged → 409, guard → 403', async () => {
    const before = await t.prisma.tenant.findUniqueOrThrow({ where: { id: a.tenantId } });
    const custom = { type: 'CUSTOM', label: 'Employee code', pattern: '^EMP\\d{4}$' } as const;
    const res = await setIdentifier(custom);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ...custom, uppercase: true });
    const after = await t.prisma.tenant.findUniqueOrThrow({ where: { id: a.tenantId } });
    expect(after.configVersion).toBe(before.configVersion + 1);
    expect((await setIdentifier(custom)).status).toBe(409);
    const forbidden = await request(t.http)
      .put(api('/admin/settings/visitor-identifier'))
      .set(bearer(guard))
      .send(custom);
    expect(forbidden.status).toBe(403);
    const bad = await setIdentifier({ type: 'MOBILE', label: 'X', pattern: '^1$' });
    expect(bad.status).toBe(400);
    const row = (await auditRows(t.prisma, a.tenantId)).find(
      (r) => r.action === 'CONFIG.VISITOR_IDENTIFIER_CHANGED',
    );
    expect(row?.changes).toEqual(
      expect.arrayContaining([
        { field: 'type', from: 'MOBILE', to: 'CUSTOM' },
        { field: 'pattern', from: null, to: '^EMP\\d{4}$' },
      ]),
    );
  });

  it('CUSTOM: check-in needs a valid identifier; a repeat visit reuses the photo', async () => {
    const missing = await checkIn({ mobile: '9000000002', photoFileId: photoId });
    expect(missing.status).toBe(400);
    expect(missing.body.code).toBe('IDENTIFIER_REQUIRED');
    const invalid = await checkIn({ mobile: '9000000002', identifier: 'emp12' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe('IDENTIFIER_INVALID');

    // The first visitor's photo is refused for somebody else.
    const taken = await checkIn({
      mobile: '9000000002',
      identifier: 'emp 0042',
      photoFileId: photoId,
    });
    expect([taken.status, taken.body.code]).toEqual([400, 'PHOTO_NOT_FOUND']);
    photoId = await newPhoto();
    const first = await checkIn({
      mobile: '9000000002',
      identifier: 'emp 0042',
      photoFileId: photoId,
    });
    expect(first.status).toBe(201);
    const found = await lookup('identifier=EMP0042');
    const visitor = (found.body as VisitorLookupResponse).visitor;
    expect(visitor).toMatchObject({
      photoFileId: photoId,
      visitCount: 1,
      mobileMasked: '90xxxxxx02',
      identifier: { type: 'CUSTOM', display: 'EMP0042' },
    });
    // ADR-053: the stored contact number never reaches the guard in full.
    expect(visitor).not.toHaveProperty('mobile');
    expect(JSON.stringify(found.body)).not.toContain('9000000002');
    // No new photo although the type requires one: the stored photo is reused.
    const second = await checkIn({ mobile: '9000000003', identifier: 'EMP0042' });
    expect(second.status).toBe(201);
    expect((second.body as VisitSummary).visitor.photoFileId).toBe(photoId);
    const row = await t.prisma.visitor.findUniqueOrThrow({ where: { id: visitor?.id } });
    expect(row).toMatchObject({ mobile: '9000000003', visitCount: 2 });
    expect(JSON.stringify(second.body)).not.toContain('9000000003');
    const invalidLookup = await lookup('identifier=XYZ');
    expect(invalidLookup.status).toBe(400);

    // ADR-053: a known visitor without `mobile` in the body keeps the stored number.
    const third = await checkIn({ identifier: 'EMP0042' });
    expect(third.status).toBe(201);
    expect(JSON.stringify(third.body)).not.toContain('9000000003');
    const kept = await t.prisma.visitor.findUniqueOrThrow({ where: { id: visitor?.id } });
    expect(kept).toMatchObject({ mobile: '9000000003', visitCount: 3 });
    const thirdVisit = await t.prisma.visit.findUniqueOrThrow({
      where: { id: (third.body as VisitSummary).id },
      select: { visitorId: true },
    });
    expect(thirdVisit.visitorId).toBe(visitor?.id);
    const audit = (await auditRows(t.prisma, a.tenantId)).find(
      (r) => r.action === 'VISIT.CHECKED_IN' && r.entityId === (third.body as VisitSummary).id,
    );
    expect(audit?.meta).toMatchObject({ mobileFrom: 'VISITOR' });
    expect(JSON.stringify([audit?.meta, audit?.changes])).not.toContain('9000000003');
    // A new visitor (unknown identifier) without a number: nothing to fall back on.
    const unknown = await checkIn({ identifier: 'EMP0999', photoFileId: photoId });
    expect(unknown.status).toBe(400);
    expect(unknown.body.code).toBe('MOBILE_REQUIRED');
    expect(
      await t.prisma.visitor.count({ where: { tenantId: a.tenantId, identifierValue: 'EMP0999' } }),
    ).toBe(0);
  });

  it('ID_NUMBER: stores only the HMAC and a masked display; watchlist matches the hash', async () => {
    expect((await setIdentifier({ type: 'ID_NUMBER', label: 'ID number' })).status).toBe(200);
    const res = await checkIn({
      mobile: '9000000004',
      identifier: 'abcde 1234-f',
      photoFileId: await newPhoto(),
    });
    expect(res.status).toBe(201);
    const visitor = await t.prisma.visitor.findFirstOrThrow({
      where: { tenantId: a.tenantId, identifierType: 'ID_NUMBER' },
    });
    expect(visitor.identifierValue).toMatch(/^[0-9a-f]{64}$/);
    expect(visitor.identifierDisplay).toBe('xxxxxx234F');
    const visit = await t.prisma.visit.findUniqueOrThrow({
      where: { id: (res.body as VisitSummary).id },
    });
    expect(visit.idNumberHash).toBe(visitor.identifierValue);
    expect(JSON.stringify([visitor, visit])).not.toContain('ABCDE1234F');

    const found = await lookup('identifier=ABCDE-1234-F');
    expect((found.body as VisitorLookupResponse).visitor?.id).toBe(visitor.id);

    await t.prisma.watchlistEntry.create({
      data: {
        id: uuidv7(),
        tenantId: a.tenantId,
        idNumberHash: hashIdNumber(loadEnv().ID_HASH_KEY, 'ZZZZ9999'),
        name: 'Test',
        reason: 'test',
        action: 'BLOCK',
      },
    });
    expect((await lookup('identifier=zzzz-9999')).body.watchlist).toBe('BLOCK');
    const blocked = await checkIn({
      mobile: '9000000005',
      identifier: 'ZZZZ9999',
      photoFileId: await newPhoto(),
    });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('WATCHLIST_BLOCKED');
  });

  it('switching back to MOBILE still finds the old mobile visitors', async () => {
    expect((await setIdentifier({ type: 'MOBILE', label: 'Mobile number' })).status).toBe(200);
    const found = await lookup('mobile=9000000001');
    expect((found.body as VisitorLookupResponse).visitor).toMatchObject({
      fullName: 'Priya Nair',
      identifier: { type: 'MOBILE', display: '90xxxxxx01' },
    });
  });
});

describe('host visits and host phone', () => {
  it('GET /visits/mine lists the host’s recent visits', async () => {
    const res = await request(t.http).get(api('/visits/mine')).set(bearer(host));
    expect(res.status).toBe(200);
    const items = (res.body as HostVisitPage).items;
    expect(items.length).toBeGreaterThanOrEqual(4);
    expect(items.every((v) => v.host.id === a.host.employeeId)).toBe(true);
    expect((await request(t.http).get(api('/visits/mine')).set(bearer(guard))).status).toBe(403);
  });

  it('GET /visits/mine pages through all visits, older than 7 days and same-instant ones too', async () => {
    const mine = (query = '') =>
      request(t.http)
        .get(api(`/visits/mine${query}`))
        .set(bearer(host));
    const before = (await mine('?limit=100')).body as HostVisitPage;
    // Two visits of the same old instant: the id must break the tie across pages.
    const old = new Date('2026-01-05T06:00:00.000Z');
    const moved = before.items.slice(0, 2).map((v) => v.id);
    await t.prisma.visit.updateMany({ where: { id: { in: moved } }, data: { createdAt: old } });

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await mine(`?limit=1${cursor ? `&cursor=${cursor}` : ''}`);
      expect(res.status).toBe(200);
      const page = res.body as HostVisitPage;
      seen.push(...page.items.map((v) => v.id));
      cursor = page.nextCursor;
    } while (cursor && seen.length <= before.items.length);
    expect(seen).toHaveLength(before.items.length);
    expect(new Set(seen)).toEqual(new Set(before.items.map((v) => v.id)));
    expect(new Set(seen.slice(-2))).toEqual(new Set(moved));

    // A cursor that is not the host's visit gives nothing; a malformed one is refused.
    expect((await mine(`?cursor=${uuidv7()}`)).body).toEqual({ items: [], nextCursor: null });
    expect((await mine('?cursor=abc')).status).toBe(400);
  });

  it('GET /visits/mine searches by name or number and filters by status and date', async () => {
    const mine = async (query: string): Promise<HostVisitPage['items']> => {
      const res = await request(t.http)
        .get(api(`/visits/mine?limit=100${query}`))
        .set(bearer(host));
      expect(res.status).toBe(200);
      return (res.body as HostVisitPage).items;
    };
    const all = await mine('');
    expect(await mine('&q=priya')).toHaveLength(all.length);
    expect(await mine('&q=nobody')).toHaveLength(0);
    const byNumber = await mine('&q=9000000004');
    expect(byNumber).toHaveLength(1);
    // The same number as people type it.
    expect(await mine(`&q=${encodeURIComponent('+91 90000 00004')}`)).toEqual(byNumber);
    // One visitor was blocked, the others are inside; two visits were moved to 5 Jan 2026 by the test above.
    expect(await mine('&status=CHECKED_IN')).toHaveLength(all.length - 1);
    expect(await mine('&status=BLOCKED')).toHaveLength(1);
    expect(await mine('&status=CHECKED_OUT')).toHaveLength(0);
    expect(await mine('&status=INVITED')).toHaveLength(0);
    expect(await mine('&from=2026-01-05&to=2026-01-05')).toHaveLength(2);
    expect(await mine('&to=2026-01-04')).toHaveLength(0);
    expect(await mine('&from=2026-01-06')).toHaveLength(all.length - 2);
  });

  it('visit detail carries the dialable host phone for gate users', async () => {
    await t.prisma.employee.update({
      where: { id: a.host.employeeId },
      data: { phone: '9820011001' },
    });
    const visit = await t.prisma.visit.findFirstOrThrow({ where: { tenantId: a.tenantId } });
    const res = await request(t.http)
      .get(api(`/visits/${visit.id}`))
      .set(bearer(guard));
    expect(res.status).toBe(200);
    expect((res.body as VisitDetail).hostPhone).toBe('9820011001');
    expect(JSON.stringify((res.body as VisitDetail).host)).not.toContain('9820011001');
  });
});
