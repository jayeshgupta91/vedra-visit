/**
 * @file test/security-batch2.int-spec.ts
 * @module api/test
 *
 * Security hardening batch 2 (docs/SECURITY_PLAN.md, ADR-047), through the real HTTP stack:
 *   - A8: only JPEG, PNG and WebP photos are accepted (by magic bytes, not the client's MIME
 *     type); another image format is 400 UNSUPPORTED_IMAGE_FORMAT, audited SECURITY.UPLOAD_BLOCKED
 *     with reason UNSUPPORTED_FORMAT.
 *   - A12: a user keeps at most 10 push devices; the least recently seen is removed and audited.
 *   - A13: a session ends `auth.sessionMaxDays` after the password was entered, however often it
 *     is refreshed: the start is copied on rotation, the cookie never outlives it, and a refresh
 *     after it is refused (401, cookie cleared, AUTH.SESSION_REVOKED once). ROLE scope wins.
 *   - B9: the runtime role has a 120 s statement and idle-in-transaction timeout (db:setup).
 * The growing login delay (A6) is tested in auth.int-spec.ts, the slow-request timeouts (A14)
 * in app.setup.spec.ts.
 */
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_PUSH_DEVICES_PER_USER } from '../src/modules/notifications/push.service.js';
import {
  FIXTURE_PASSWORD,
  type TenantFixture,
  type TestApp,
  auditRows,
  cookieHeader,
  createTenantFixture,
  createTestApp,
  refreshCookie,
  retireFixtures,
} from './helpers.js';

let t: TestApp;
let a: TenantFixture;
let guard: string;
let admin: string;

const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const DAY_MS = 86_400_000;

async function login(email: string) {
  const res = await request(t.http)
    .post(api('/auth/login'))
    .send({ login: email, password: FIXTURE_PASSWORD });
  expect(res.status).toBe(200);
  return res;
}

beforeAll(async () => {
  t = await createTestApp();
  a = await createTenantFixture(t.prisma);
  guard = (await login(a.guard.email)).body.accessToken as string;
  admin = (await login(a.admin.email)).body.accessToken as string;
});

afterAll(async () => {
  await retireFixtures(t.prisma, a);
  await t.app.close();
});

/** A small solid-colour test image. */
function canvas() {
  return sharp({
    create: { width: 80, height: 60, channels: 3, background: { r: 30, g: 140, b: 90 } },
  });
}

describe('A8: JPEG, PNG and WebP only', () => {
  it('accepts a WebP photo', async () => {
    const res = await request(t.http)
      .post(api('/files?kind=VISITOR_PHOTO'))
      .set(bearer(guard))
      .attach('file', await canvas().webp().toBuffer(), {
        filename: 'p.webp',
        contentType: 'image/webp',
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it('refuses a GIF sent as image/jpeg with UNSUPPORTED_IMAGE_FORMAT and audits the reason', async () => {
    const gif = await canvas().gif().toBuffer();
    const res = await request(t.http)
      .post(api('/files?kind=VISITOR_PHOTO'))
      .set(bearer(guard))
      // The client's MIME type and file name are lies; the magic bytes decide.
      .attach('file', gif, { filename: 'photo.jpg', contentType: 'image/jpeg' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('UNSUPPORTED_IMAGE_FORMAT');
    expect(res.body.message).toContain('JPEG, PNG or WebP');
    const rows = (await auditRows(t.prisma, a.tenantId)).filter(
      (r) => r.action === 'SECURITY.UPLOAD_BLOCKED',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.meta).toEqual({
      kind: 'VISITOR_PHOTO',
      reason: 'UNSUPPORTED_FORMAT',
      sizeBytes: gif.length,
    });
  });
});

describe('A12: push devices per user are capped', () => {
  it(`keeps the ${MAX_PUSH_DEVICES_PER_USER} most recently seen devices`, async () => {
    const keys = { p256dh: `B${'A'.repeat(86)}`, auth: 'abcdefghijklmnopqrstuv' };
    const endpoint = (i: number) => `https://fcm.googleapis.com/fcm/send/cap-${a.slug}-${i}`;
    for (let i = 0; i <= MAX_PUSH_DEVICES_PER_USER; i++) {
      const res = await request(t.http)
        .post(api('/push/subscriptions'))
        .set(bearer(guard))
        .send({ endpoint: endpoint(i), keys });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      if (i === 0) {
        // Device 0 is the least recently seen one.
        await t.prisma.pushSubscription.update({
          where: { endpoint: endpoint(0) },
          data: { lastSeenAt: new Date(Date.now() - DAY_MS) },
        });
      }
    }
    const rows = await t.prisma.pushSubscription.findMany({ where: { userId: a.guard.id } });
    expect(rows).toHaveLength(MAX_PUSH_DEVICES_PER_USER);
    expect(rows.map((r) => r.endpoint)).not.toContain(endpoint(0));
    expect(rows.map((r) => r.endpoint)).toContain(endpoint(MAX_PUSH_DEVICES_PER_USER));
    const removed = (await auditRows(t.prisma, a.tenantId)).filter(
      (r) =>
        r.action === 'NOTIFY.DEVICE_UNSUBSCRIBED' &&
        (r.meta as { reason?: string } | null)?.reason === 'DEVICE_LIMIT',
    );
    expect(removed).toHaveLength(1);
    expect(removed[0]?.meta).toMatchObject({ by: 'SYSTEM', limit: MAX_PUSH_DEVICES_PER_USER });
    expect(JSON.stringify(removed[0]?.meta)).not.toContain('/fcm/send/');
  });
});

describe('A13: absolute session lifetime (auth.sessionMaxDays)', () => {
  /** The refresh token row of a raw cookie value. */
  async function tokenOf(userId: string) {
    return t.prisma.refreshToken.findFirstOrThrow({
      where: { userId, revokedAt: null },
      orderBy: { createdAt: 'desc' },
    });
  }

  function refresh(cookie: string) {
    return request(t.http).post(api('/auth/refresh')).set('Cookie', cookieHeader(cookie));
  }

  it('keeps the session start on rotation and never lets the cookie outlive it', async () => {
    const f = await createTenantFixture(t.prisma);
    try {
      const res = await request(t.http)
        .post(api('/auth/login'))
        .send({ login: f.host.email, password: FIXTURE_PASSWORD });
      const first = await tokenOf(f.host.id);
      expect(Math.abs(first.sessionStartedAt.getTime() - Date.now())).toBeLessThan(60_000);

      // 29.5 days into a 30-day session: the new token ends with the session, not 7 days later.
      const started = new Date(Date.now() - 29.5 * DAY_MS);
      await t.prisma.refreshToken.update({
        where: { id: first.id },
        data: { sessionStartedAt: started },
      });
      const rotated = await refresh(refreshCookie(res)?.value ?? '');
      expect(rotated.status).toBe(200);
      const second = await tokenOf(f.host.id);
      expect(second.id).not.toBe(first.id);
      expect(second.sessionStartedAt.toISOString()).toBe(started.toISOString());
      expect(second.expiresAt.getTime()).toBe(started.getTime() + 30 * DAY_MS);
      const expires = refreshCookie(rotated)?.attributes.expires;
      expect(typeof expires).toBe('string');
      expect(new Date(String(expires)).getTime()).toBeLessThanOrEqual(
        started.getTime() + 30 * DAY_MS,
      );
    } finally {
      await retireFixtures(t.prisma, f);
    }
  });

  it('refuses a refresh after the lifetime (401, cookie cleared, audited once)', async () => {
    const f = await createTenantFixture(t.prisma);
    try {
      const res = await request(t.http)
        .post(api('/auth/login'))
        .send({ login: f.host.email, password: FIXTURE_PASSWORD });
      const cookie = refreshCookie(res)?.value ?? '';
      const token = await tokenOf(f.host.id);
      await t.prisma.refreshToken.update({
        where: { id: token.id },
        data: { sessionStartedAt: new Date(Date.now() - 31 * DAY_MS) },
      });
      const refused = await refresh(cookie);
      expect(refused.status).toBe(401);
      expect(refused.body.code).toBe('UNAUTHENTICATED');
      // The cookie is cleared (expired in the past).
      const cleared = refreshCookie(refused);
      expect(cleared?.value ?? '').toBe('');
      // The whole session is revoked.
      expect(
        await t.prisma.refreshToken.count({ where: { familyId: token.familyId, revokedAt: null } }),
      ).toBe(0);
      expect((await refresh(cookie)).status).toBe(401);
      const rows = (await auditRows(t.prisma, f.tenantId)).filter(
        (r) => r.action === 'AUTH.SESSION_REVOKED',
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]?.meta).toEqual({
        sessionId: token.familyId,
        reason: 'SESSION_MAX_AGE',
        maxDays: 30,
      });
    } finally {
      await retireFixtures(t.prisma, f);
    }
  });

  it('a ROLE value (guards: 90 days) beats the default', async () => {
    const guardRole = await t.prisma.role.findFirstOrThrow({
      where: { tenantId: a.tenantId, code: 'GUARD' },
    });
    const set = await request(t.http)
      .put(api('/admin/config/auth.sessionMaxDays'))
      .set(bearer(admin))
      .send({ scopeType: 'ROLE', scopeId: guardRole.id, value: 90, reason: 'Gate devices' });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    try {
      const res = await login(a.guard.email);
      const token = await tokenOf(a.guard.id);
      // 60 days in: past the 30-day default, inside the guards' 90 days.
      await t.prisma.refreshToken.update({
        where: { id: token.id },
        data: { sessionStartedAt: new Date(Date.now() - 60 * DAY_MS) },
      });
      expect((await refresh(refreshCookie(res)?.value ?? '')).status).toBe(200);
    } finally {
      await request(t.http)
        .post(api('/admin/config/auth.sessionMaxDays/reset'))
        .set(bearer(admin))
        .send({ scopeType: 'ROLE', scopeId: guardRole.id });
    }
  });
});

describe('B9: database session limits of the runtime role', () => {
  it('has a 120 s statement and idle-in-transaction timeout', async () => {
    const [row] = await t.prisma.$queryRaw<
      Array<{ statement_timeout: string; idle_in_transaction_session_timeout: string }>
    >`SELECT current_setting('statement_timeout') AS statement_timeout,
             current_setting('idle_in_transaction_session_timeout') AS idle_in_transaction_session_timeout`;
    expect(row).toEqual({ statement_timeout: '2min', idle_in_transaction_session_timeout: '2min' });
  });
});
