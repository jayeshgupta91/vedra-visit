/**
 * @file test/auth.int-spec.ts
 * @module api/test
 *
 * Integration tests of the auth contract (ROADMAP §3.1, ADR-041) against entrygate_test:
 * login by email or mobile (10-digit and +91 forms), the cross-tenant TENANT_REQUIRED fallback
 * for email and mobile, no PIN route any more, lockout (also under a parallel burst, review #2), refresh rotation
 * with reuse detection (recorded once per dead session, n2), logout, `/me`,
 * the global JWT guard, the permission guard (403 + audit row), the gate header, tenant
 * isolation of the scoped client, and the audit rows each step writes.
 */
import { AuthTokenResponseSchema } from '@entrygate/shared';
import argon2 from 'argon2';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RequestContext, createContextStore } from '../src/common/context/request-context.js';
import { ARGON2_OPTIONS } from '../src/modules/auth/auth.constants.js';
import { AuthService } from '../src/modules/auth/auth.service.js';
import { RefreshTokenCrypto } from '../src/modules/auth/credentials.js';
import { UsersService } from '../src/modules/users/users.service.js';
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
let tenant: TenantFixture;
let other: TenantFixture;

beforeAll(async () => {
  t = await createTestApp();
  tenant = await createTenantFixture(t.prisma);
  other = await createTenantFixture(t.prisma);
});

afterAll(async () => {
  await retireFixtures(t.prisma, tenant, other);
  await t.app.close();
});

/** Logs in and returns the access token and refresh cookie. */
async function login(email: string, password = FIXTURE_PASSWORD) {
  const res = await request(t.http).post('/api/v1/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  const cookie = refreshCookie(res);
  if (!cookie) throw new Error('no refresh cookie');
  return {
    accessToken: (res.body as { accessToken: string }).accessToken,
    cookie: cookie.value,
    res,
  };
}

/** POST /auth/refresh with a cookie. */
function refresh(cookie: string) {
  return request(t.http).post('/api/v1/auth/refresh').set('Cookie', cookieHeader(cookie));
}

/** The session (`sid`) claim of an access token. */
function sessionId(accessToken: string): string {
  const payload = JSON.parse(
    Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString(),
  ) as { sid: string };
  return payload.sid;
}

/** Pretends a rotated refresh token was rotated `seconds` ago (outside the grace window). */
async function rotatedAgo(cookie: string, seconds: number): Promise<void> {
  await t.prisma.refreshToken.update({
    where: { tokenHash: t.app.get(RefreshTokenCrypto).hash(cookie) },
    data: { revokedAt: new Date(Date.now() - seconds * 1000) },
  });
}

/** SECURITY.REFRESH_TOKEN_REUSED rows of one session. */
async function reuseRows(sid: string) {
  return (await auditRows(t.prisma, tenant.tenantId)).filter(
    (r) =>
      r.action === 'SECURITY.REFRESH_TOKEN_REUSED' &&
      (r.meta as { sessionId?: string } | null)?.sessionId === sid,
  );
}

describe('POST /auth/login', () => {
  it('logs in, sets the refresh cookie and audits AUTH.LOGGED_IN', async () => {
    const { res, accessToken } = await login(tenant.admin.email.toUpperCase());
    const body = AuthTokenResponseSchema.parse(res.body);
    expect(body.expiresIn).toBe(900);
    expect(body.user).toMatchObject({
      id: tenant.admin.id,
      role: { code: 'ADMIN' },
      tenant: { id: tenant.tenantId, slug: tenant.slug },
      sites: [{ id: tenant.siteId, code: 'HQ' }],
    });
    expect(body.user.permissions).toContain('audit.view');
    expect(res.headers['cache-control']).toBe('no-store');

    const cookie = refreshCookie(res);
    expect(cookie?.attributes).toMatchObject({
      path: '/api/v1/auth',
      httponly: true,
      samesite: 'Strict',
    });
    // NODE_ENV=test over plain http: no Secure flag (production always sets it).
    expect(cookie?.attributes.secure).toBeUndefined();

    // JWT claims: sub, tid, rol, sid (ADR-017).
    const payload = JSON.parse(
      Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString(),
    ) as Record<string, unknown>;
    expect(payload).toMatchObject({
      sub: tenant.admin.id,
      tid: tenant.tenantId,
      rol: 'ADMIN',
      iss: 'entrygate',
      aud: 'entrygate-api',
    });
    expect(payload).not.toHaveProperty('permissions');

    const user = await t.prisma.user.findUniqueOrThrow({ where: { id: tenant.admin.id } });
    expect(user.lastLoginAt).not.toBeNull();
    const rows = await auditRows(t.prisma, tenant.tenantId);
    const loggedIn = rows.find(
      (r) => r.action === 'AUTH.LOGGED_IN' && r.entityId === tenant.admin.id,
    );
    expect(loggedIn).toMatchObject({
      category: 'AUTH',
      outcome: 'SUCCESS',
      actorType: 'USER',
      actorUserId: tenant.admin.id,
      actorName: 'Test Admin',
      actorRole: 'ADMIN',
      entity: 'User',
    });
    expect(loggedIn?.meta).toMatchObject({ method: 'PASSWORD' });
    expect(loggedIn?.requestId).toBeTruthy();
  });

  it('rejects a wrong password with 401 and audits it without the secret or email', async () => {
    const res = await request(t.http)
      .post('/api/v1/auth/login')
      .send({ email: tenant.guard.email, password: 'Wrong#Secret1' });
    expect(res.status).toBe(401);
    expect(res.body).toEqual({
      code: 'INVALID_CREDENTIALS',
      message: 'Email, mobile number or password is incorrect.',
    });
    const rows = await auditRows(t.prisma, tenant.tenantId);
    const failed = rows.filter(
      (r) => r.action === 'AUTH.LOGIN_FAILED' && r.entityId === tenant.guard.id,
    );
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ outcome: 'FAILED', actorType: 'PUBLIC', actorUserId: null });
    const serialized = JSON.stringify(rows, (_k, v: unknown) =>
      typeof v === 'bigint' ? v.toString() : v,
    );
    expect(serialized).not.toContain('Wrong#Secret1');
    expect(serialized).not.toContain(tenant.guard.email);
    // Reset the counter for the lockout test below.
    await login(tenant.guard.email);
  });

  it('rejects an unknown email with the same 401', async () => {
    const res = await request(t.http)
      .post('/api/v1/auth/login')
      .send({ email: `nobody-${tenant.slug}@x.test`, password: 'whatever' });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('validates the body (400 VALIDATION_FAILED)', async () => {
    const res = await request(t.http).post('/api/v1/auth/login').send({ email: 'x' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });

  it('locks the account after 5 failures (423), refuses the right password, unlocks after expiry', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await request(t.http)
        .post('/api/v1/auth/login')
        .send({ email: tenant.guard.email, password: `bad-${i}` });
      statuses.push(res.status);
      if (i === 4) {
        expect(res.body.code).toBe('ACCOUNT_LOCKED');
        expect(res.body.details.retryAfterSeconds).toBeGreaterThan(890);
      }
    }
    expect(statuses).toEqual([401, 401, 401, 401, 423]);

    const locked = await request(t.http)
      .post('/api/v1/auth/login')
      .send({ email: tenant.guard.email, password: FIXTURE_PASSWORD });
    expect(locked.status).toBe(423);

    const user = await t.prisma.user.findUniqueOrThrow({ where: { id: tenant.guard.id } });
    expect(user.lockedUntil?.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
    expect(user.failedLoginCount).toBe(0);

    const rows = (await auditRows(t.prisma, tenant.tenantId)).filter(
      (r) => r.entityId === tenant.guard.id,
    );
    const lockedRow = rows.find((r) => r.action === 'AUTH.ACCOUNT_LOCKED');
    expect(lockedRow).toMatchObject({ outcome: 'DENIED' });
    expect(lockedRow?.meta).toMatchObject({ failedAttempts: 5, lockMinutes: 15 });
    expect(rows.at(-1)).toMatchObject({ action: 'AUTH.LOGIN_FAILED', outcome: 'DENIED' });
    expect(rows.at(-1)?.meta).toMatchObject({ reason: 'ACCOUNT_LOCKED' });

    // Simulate the 15 minutes passing.
    await t.prisma.user.update({
      where: { id: tenant.guard.id },
      data: { lockedUntil: new Date(Date.now() - 1000) },
    });
    await login(tenant.guard.email);
    const after = await t.prisma.user.findUniqueOrThrow({ where: { id: tenant.guard.id } });
    expect(after.lockedUntil).toBeNull();
  });

  it('refuses an email that exists in two tenants (409) unless tenantSlug is given', async () => {
    const shared = `shared-${tenant.slug}@x.test`;
    const a = await createTenantFixture(t.prisma, { adminEmail: shared });
    const b = await createTenantFixture(t.prisma, { adminEmail: shared });
    try {
      const wrong = await request(t.http)
        .post('/api/v1/auth/login')
        .send({ email: shared, password: 'nope' });
      expect(wrong.status).toBe(401);

      const ambiguous = await request(t.http)
        .post('/api/v1/auth/login')
        .send({ email: shared, password: FIXTURE_PASSWORD });
      expect(ambiguous.status).toBe(409);
      expect(ambiguous.body.code).toBe('TENANT_REQUIRED');
      // The organisations are never listed.
      expect(ambiguous.body.details).toBeUndefined();
      expect(refreshCookie(ambiguous)).toBeUndefined();

      const scoped = await request(t.http)
        .post('/api/v1/auth/login')
        .send({ email: shared, password: FIXTURE_PASSWORD, tenantSlug: b.slug });
      expect(scoped.status).toBe(200);
      expect(scoped.body.user.tenant.id).toBe(b.tenantId);
    } finally {
      await retireFixtures(t.prisma, a, b);
    }
  });

  // Review #2: concurrent wrong logins used to get ~2 tries per allowed one (the counter
  // restarted at 0 while the burst was still running) and two locks.
  it('a parallel burst of wrong passwords gets at most 4 verdicts of 401 and exactly one lock', async () => {
    const f = await createTenantFixture(t.prisma);
    try {
      const burst = 12;
      const responses = await Promise.all(
        Array.from({ length: burst }, (_, i) =>
          request(t.http)
            .post('/api/v1/auth/login')
            .send({ email: f.guard.email, password: `Burst#Wrong${i}` }),
        ),
      );
      const statuses = responses.map((r) => r.status);
      expect(statuses.every((s) => s === 401 || s === 423)).toBe(true);
      expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(4);
      for (const res of responses.filter((r) => r.status === 423)) {
        // The real 15-minute lock, never a made-up short one.
        expect(res.body.details.retryAfterSeconds).toBeGreaterThan(800);
      }
      const rows = (await auditRows(t.prisma, f.tenantId)).filter((r) => r.entityId === f.guard.id);
      expect(rows.filter((r) => r.action === 'AUTH.ACCOUNT_LOCKED')).toHaveLength(1);
      // Every attempt is audited, whichever way it was refused.
      expect(rows.filter((r) => r.action === 'AUTH.LOGIN_FAILED')).toHaveLength(burst);
      const user = await t.prisma.user.findUniqueOrThrow({ where: { id: f.guard.id } });
      expect(user.lockedUntil?.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
    } finally {
      await retireFixtures(t.prisma, f);
    }
  });

  it('the right password inside a locking burst is never an unaudited or made-up 423', async () => {
    const f = await createTenantFixture(t.prisma);
    try {
      const passwords = Array.from({ length: 10 }, (_, i) =>
        i === 6 ? FIXTURE_PASSWORD : `Burst#Wrong${i}`,
      );
      const responses = await Promise.all(
        passwords.map((password) =>
          request(t.http).post('/api/v1/auth/login').send({ email: f.guard.email, password }),
        ),
      );
      const ok = responses.filter((r) => r.status === 200).length;
      const refused = responses.length - ok;
      expect(ok).toBeLessThanOrEqual(1);
      for (const res of responses.filter((r) => r.status === 423)) {
        expect(res.body.details.retryAfterSeconds).toBeGreaterThan(800);
      }
      const rows = (await auditRows(t.prisma, f.tenantId)).filter((r) => r.entityId === f.guard.id);
      expect(rows.filter((r) => r.action === 'AUTH.LOGIN_FAILED')).toHaveLength(refused);
      expect(rows.filter((r) => r.action === 'AUTH.LOGGED_IN')).toHaveLength(ok);
      expect(rows.filter((r) => r.action === 'AUTH.ACCOUNT_LOCKED').length).toBeLessThanOrEqual(1);
    } finally {
      await retireFixtures(t.prisma, f);
    }
  });

  it('attempts above the limit fail even with the right password (attempts are counted first)', async () => {
    const f = await createTenantFixture(t.prisma);
    try {
      // Five attempts of a burst already counted (still being verified): a sixth one, even with
      // the right password, is over the limit, so it must fail and lock the account.
      await t.prisma.user.update({ where: { id: f.guard.id }, data: { failedLoginCount: 5 } });
      const res = await request(t.http)
        .post('/api/v1/auth/login')
        .send({ email: f.guard.email, password: FIXTURE_PASSWORD });
      expect(res.status).toBe(423);
      expect(res.body.details.retryAfterSeconds).toBeGreaterThan(800);
      const failed = (await auditRows(t.prisma, f.tenantId)).findLast(
        (r) => r.action === 'AUTH.LOGIN_FAILED',
      );
      expect(failed?.meta).toMatchObject({ reason: 'ATTEMPT_LIMIT_EXCEEDED', failedAttempts: 6 });
    } finally {
      await retireFixtures(t.prisma, f);
    }
  });

  // Review #1 (BLOCKER): a shared email must not be a password oracle on a locked account.
  it('a locked shared-email account never confirms its password (no 409 oracle)', async () => {
    const shared = `locked-${tenant.slug}@x.test`;
    const a = await createTenantFixture(t.prisma, { adminEmail: shared });
    const b = await createTenantFixture(t.prisma, { adminEmail: shared });
    try {
      // b has a different password; a is locked. FIXTURE_PASSWORD is a's correct password.
      await t.prisma.user.update({
        where: { id: b.admin.id },
        data: { passwordHash: await argon2.hash('Other#Pass99', ARGON2_OPTIONS) },
      });
      await t.prisma.user.update({
        where: { id: a.admin.id },
        data: { lockedUntil: new Date(Date.now() + 10 * 60_000) },
      });
      const send = (password: string) =>
        request(t.http).post('/api/v1/auth/login').send({ email: shared, password });

      const right = await send(FIXTURE_PASSWORD);
      const wrong = await send('Wrong#Guess1');
      expect(right.status).toBe(401);
      expect(right.body).toEqual(wrong.body);
      expect(right.body.code).toBe('INVALID_CREDENTIALS');
      // The open account counts both attempts; the locked one audits both as DENIED.
      const bUser = await t.prisma.user.findUniqueOrThrow({ where: { id: b.admin.id } });
      expect(bUser.failedLoginCount).toBe(2);
      const aDenied = (await auditRows(t.prisma, a.tenantId)).filter(
        (r) => r.action === 'AUTH.LOGIN_FAILED' && r.entityId === a.admin.id,
      );
      expect(aDenied).toHaveLength(2);
      expect(aDenied.every((r) => r.outcome === 'DENIED')).toBe(true);
      expect(aDenied[0]?.meta).toMatchObject({ reason: 'ACCOUNT_LOCKED' });

      // Both locked: 423 whatever the password, never 409.
      await t.prisma.user.update({
        where: { id: b.admin.id },
        data: { lockedUntil: new Date(Date.now() + 5 * 60_000) },
      });
      for (const password of [FIXTURE_PASSWORD, 'Other#Pass99', 'Wrong#Guess2']) {
        const res = await send(password);
        expect(res.status).toBe(423);
        expect(res.body.code).toBe('ACCOUNT_LOCKED');
        // Earliest unlock (b, ~5 min), not a's 10 min.
        expect(res.body.details.retryAfterSeconds).toBeLessThanOrEqual(300);
      }
    } finally {
      await retireFixtures(t.prisma, a, b);
    }
  });
});

describe('host login by email or mobile (ADR-041)', () => {
  it.each([
    ['email', () => tenant.host.email],
    ['10-digit mobile', () => tenant.host.phone],
    ['+91 mobile', () => `+91 ${tenant.host.phone.slice(0, 5)} ${tenant.host.phone.slice(5)}`],
  ])('logs a host in with the %s + password', async (_kind, login) => {
    const res = await request(t.http)
      .post('/api/v1/auth/login')
      .send({ login: login(), password: FIXTURE_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({
      id: tenant.host.id,
      role: { code: 'HOST' },
      employeeId: tenant.host.employeeId,
    });
    // HOST defaults: approvals plus inviting their own visitors (ADR-038).
    expect(res.body.user.permissions).toEqual(['approval.decide', 'invite.create']);
    const row = (await auditRows(t.prisma, tenant.tenantId)).findLast(
      (r) => r.action === 'AUTH.LOGGED_IN',
    );
    expect(row?.meta).toMatchObject({ method: 'PASSWORD' });
    expect(row?.entityLabel).toBe('User E001');
  });

  it('a wrong password by mobile is a 401 audited without the number', async () => {
    const res = await request(t.http)
      .post('/api/v1/auth/login')
      .send({ login: tenant.host.phone, password: 'Wrong#Secret1' });
    expect(res.status).toBe(401);
    const rows = (await auditRows(t.prisma, tenant.tenantId)).filter(
      (r) => r.action === 'AUTH.LOGIN_FAILED' && r.entityId === tenant.host.id,
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows.map((r) => r.meta))).not.toContain(tenant.host.phone);
    // Clear the failure counter.
    await request(t.http)
      .post('/api/v1/auth/login')
      .send({ login: tenant.host.email, password: FIXTURE_PASSWORD })
      .expect(200);
  });

  it('refuses a mobile shared by two tenants (409 TENANT_REQUIRED) unless tenantSlug is given', async () => {
    const a = await createTenantFixture(t.prisma);
    const b = await createTenantFixture(t.prisma);
    try {
      await t.prisma.user.update({ where: { id: b.host.id }, data: { phone: a.host.phone } });
      const ambiguous = await request(t.http)
        .post('/api/v1/auth/login')
        .send({ login: a.host.phone, password: FIXTURE_PASSWORD });
      expect(ambiguous.status).toBe(409);
      expect(ambiguous.body.code).toBe('TENANT_REQUIRED');
      const scoped = await request(t.http)
        .post('/api/v1/auth/login')
        .send({ login: a.host.phone, password: FIXTURE_PASSWORD, tenantSlug: b.slug });
      expect(scoped.status).toBe(200);
      expect(scoped.body.user.id).toBe(b.host.id);
    } finally {
      await retireFixtures(t.prisma, a, b);
    }
  });

  it('rejects something that is neither an email nor a mobile with 400', async () => {
    const res = await request(t.http)
      .post('/api/v1/auth/login')
      .send({ login: 'E\u0000\ud800', password: 'x' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });

  it('PIN login is gone (404)', async () => {
    const res = await request(t.http)
      .post('/api/v1/auth/pin-login')
      .send({ tenantSlug: tenant.slug, employeeCode: 'E001', pin: '1234' });
    expect(res.status).toBe(404);
  });
});

describe('refresh, reuse detection and logout', () => {
  it('rotates the refresh token; reusing an old one revokes the whole session', async () => {
    const first = await login(tenant.admin.email);

    const refreshed = await request(t.http)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookieHeader(first.cookie));
    expect(refreshed.status).toBe(200);
    AuthTokenResponseSchema.parse(refreshed.body);
    const second = refreshCookie(refreshed)?.value;
    expect(second).toBeTruthy();
    expect(second).not.toBe(first.cookie);
    const newAccess = (refreshed.body as { accessToken: string }).accessToken;
    await request(t.http).get('/api/v1/me').set('Authorization', `Bearer ${newAccess}`).expect(200);

    // Reuse of the rotated token (as a thief would), outside the grace window (ADR-019)
    // → 401 and the family is revoked.
    await rotatedAgo(first.cookie, 60);
    const reuse = await request(t.http)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookieHeader(first.cookie));
    expect(reuse.status).toBe(401);
    expect(refreshCookie(reuse)?.attributes.expires).toMatch(/1970/);

    // The legitimate newest token is dead too, and so are access tokens of that session.
    await request(t.http)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookieHeader(second ?? ''))
      .expect(401);
    await request(t.http).get('/api/v1/me').set('Authorization', `Bearer ${newAccess}`).expect(401);

    const rows = await auditRows(t.prisma, tenant.tenantId);
    const reused = rows.findLast((r) => r.action === 'SECURITY.REFRESH_TOKEN_REUSED');
    expect(reused).toMatchObject({
      category: 'SECURITY',
      outcome: 'DENIED',
      entityId: tenant.admin.id,
    });
    expect((reused?.meta as { revokedTokens: number }).revokedTokens).toBe(1);
  });

  // Review #4: a lost refresh response (flaky Wi-Fi) must not log the guard out.
  it('replaying a just-rotated token within the grace window returns the same successor', async () => {
    const first = await login(tenant.admin.email);
    const sid = sessionId(first.accessToken);
    const r1 = await refresh(first.cookie);
    expect(r1.status).toBe(200);
    const successor = refreshCookie(r1)?.value;

    // The response of r1 "was lost": the client retries with the old cookie.
    const r2 = await refresh(first.cookie);
    expect(r2.status).toBe(200);
    expect(refreshCookie(r2)?.value).toBe(successor);
    await request(t.http)
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${(r2.body as { accessToken: string }).accessToken}`)
      .expect(200);
    // The session goes on normally.
    expect((await refresh(successor ?? '')).status).toBe(200);
    expect(await reuseRows(sid)).toHaveLength(0);
  });

  it('a replay after the successor was used is reuse, even within the grace window', async () => {
    const first = await login(tenant.admin.email);
    const sid = sessionId(first.accessToken);
    const second = refreshCookie(await refresh(first.cookie))?.value ?? '';
    const third = refreshCookie(await refresh(second))?.value ?? '';
    expect((await refresh(first.cookie)).status).toBe(401);
    expect((await refresh(third)).status).toBe(401);
    expect(await reuseRows(sid)).toHaveLength(1);
  });

  // Review n2: a script replaying a dead session's cookie must not flood the audit trail.
  it('replaying a token of an already revoked session is recorded only once', async () => {
    const first = await login(tenant.admin.email);
    const sid = sessionId(first.accessToken);
    expect((await refresh(first.cookie)).status).toBe(200);
    await rotatedAgo(first.cookie, 60);
    for (let i = 0; i < 3; i++) expect((await refresh(first.cookie)).status).toBe(401);
    const rows = await reuseRows(sid);
    expect(rows).toHaveLength(1);
    expect((rows[0]?.meta as { revokedTokens: number }).revokedTokens).toBe(1);
  });

  // Review #9 (server part): two tabs refreshing with the same cookie at the same moment.
  it('two concurrent refreshes with the same cookie both succeed with one identical cookie', async () => {
    for (let round = 0; round < 3; round++) {
      const s = await login(tenant.admin.email);
      const sid = sessionId(s.accessToken);
      const [a, b] = await Promise.all([refresh(s.cookie), refresh(s.cookie)]);
      expect([a.status, b.status]).toEqual([200, 200]);
      const cookie = refreshCookie(a)?.value;
      expect(refreshCookie(b)?.value).toBe(cookie);
      expect((await refresh(cookie ?? '')).status).toBe(200);
      expect(await reuseRows(sid)).toHaveLength(0);
    }
  });

  // Review #3: a DB blip during refresh must not log every device out.
  it('keeps the refresh cookie when refresh fails with a 5xx', async () => {
    const s = await login(tenant.admin.email);
    const spy = vi
      .spyOn(t.app.get(AuthService), 'refresh')
      .mockRejectedValueOnce(new Error('simulated database outage'));
    try {
      const res = await refresh(s.cookie);
      expect(res.status).toBe(500);
      expect(refreshCookie(res)).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
    // The untouched cookie still works.
    expect((await refresh(s.cookie)).status).toBe(200);
  });

  it('logout revokes the session, clears the cookie and is audited', async () => {
    const s = await login(tenant.admin.email);
    const out = await request(t.http)
      .post('/api/v1/auth/logout')
      .set('Cookie', cookieHeader(s.cookie));
    expect(out.status).toBe(204);
    expect(refreshCookie(out)?.attributes.expires).toMatch(/1970/);
    await request(t.http)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookieHeader(s.cookie))
      .expect(401);
    await request(t.http)
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${s.accessToken}`)
      .expect(401);
    const row = (await auditRows(t.prisma, tenant.tenantId)).findLast(
      (r) => r.action === 'AUTH.LOGGED_OUT',
    );
    expect(row).toMatchObject({
      actorType: 'USER',
      actorUserId: tenant.admin.id,
      outcome: 'SUCCESS',
    });
    // Idempotent.
    await request(t.http)
      .post('/api/v1/auth/logout')
      .set('Cookie', cookieHeader(s.cookie))
      .expect(204);
    await request(t.http).post('/api/v1/auth/logout').expect(204);
  });

  it('refresh without a cookie is 401 UNAUTHENTICATED', async () => {
    const res = await request(t.http).post('/api/v1/auth/refresh');
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('UNAUTHENTICATED');
  });
});

describe('guards', () => {
  it('requires a valid bearer token on non-public routes', async () => {
    await request(t.http).get('/api/v1/me').expect(401);
    await request(t.http).get('/api/v1/me').set('Authorization', 'Bearer not.a.jwt').expect(401);
    await request(t.http).get('/api/v1/health').expect(200);
  });

  it('returns 403 FORBIDDEN without the permission and records SECURITY.PERMISSION_DENIED', async () => {
    const guard = await login(tenant.guard.email);
    const res = await request(t.http)
      .get('/api/v1/audit/integrity')
      .set('Authorization', `Bearer ${guard.accessToken}`);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
    const row = (await auditRows(t.prisma, tenant.tenantId)).findLast(
      (r) => r.action === 'SECURITY.PERMISSION_DENIED',
    );
    expect(row).toMatchObject({
      category: 'SECURITY',
      outcome: 'DENIED',
      actorType: 'USER',
      actorUserId: tenant.guard.id,
      actorRole: 'GUARD',
    });
    expect(row?.meta).toMatchObject({ missing: ['audit.view'], handler: 'AuditController.latest' });

    const admin = await login(tenant.admin.email);
    await request(t.http)
      .get('/api/v1/audit/integrity')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);
  });

  it('accepts an x-gate-id of the user’s site and refuses another one (403 GATE_NOT_ALLOWED)', async () => {
    const guard = await login(tenant.guard.email);
    await request(t.http)
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${guard.accessToken}`)
      .set('x-gate-id', tenant.gateId)
      .expect(200);
    for (const gate of [tenant.foreignGateId, other.gateId]) {
      const res = await request(t.http)
        .get('/api/v1/me')
        .set('Authorization', `Bearer ${guard.accessToken}`)
        .set('x-gate-id', gate);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('GATE_NOT_ALLOWED');
    }
  });

  it('records gate and site of a validated x-gate-id in audit rows', async () => {
    const admin = await login(tenant.admin.email);
    await request(t.http)
      .post('/api/v1/audit/integrity/verify')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('x-gate-id', tenant.gateId)
      .set('x-device-id', 'test-device-1')
      .expect(200);
    const row = (await auditRows(t.prisma, tenant.tenantId)).findLast(
      (r) => r.action === 'SYSTEM.AUDIT_CHAIN_VERIFIED',
    );
    expect(row).toMatchObject({
      gateId: tenant.gateId,
      siteId: tenant.siteId,
      deviceId: 'test-device-1',
      actorType: 'USER',
    });
  });

  // Review n6: a gate that was deactivated, or whose site was, is not refused (the device must
  // be able to pick a new gate), but it is never recorded as the request's location.
  it('does not record a gate of an inactive site (or an inactive gate) in audit rows', async () => {
    const f = await createTenantFixture(t.prisma);
    try {
      const { accessToken } = await login(f.admin.email);
      const verifyAt = async () => {
        await request(t.http)
          .post('/api/v1/audit/integrity/verify')
          .set('Authorization', `Bearer ${accessToken}`)
          .set('x-gate-id', f.gateId)
          .expect(200);
        return (await auditRows(t.prisma, f.tenantId)).findLast(
          (r) => r.action === 'SYSTEM.AUDIT_CHAIN_VERIFIED',
        );
      };
      await t.prisma.gate.update({ where: { id: f.gateId }, data: { isActive: false } });
      expect(await verifyAt()).toMatchObject({ gateId: null, siteId: null });

      await t.prisma.gate.update({ where: { id: f.gateId }, data: { isActive: true } });
      await t.prisma.site.update({ where: { id: f.siteId }, data: { isActive: false } });
      await request(t.http)
        .get('/api/v1/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .set('x-gate-id', f.gateId)
        .expect(200);
      expect(await verifyAt()).toMatchObject({ gateId: null, siteId: null });

      // Control: active gate at an active site is recorded.
      await t.prisma.site.update({ where: { id: f.siteId }, data: { isActive: true } });
      expect(await verifyAt()).toMatchObject({ gateId: f.gateId, siteId: f.siteId });
    } finally {
      await retireFixtures(t.prisma, f);
    }
  });
});

describe('GET /me and tenant isolation', () => {
  it('returns the current user', async () => {
    const s = await login(tenant.admin.email);
    const res = await request(t.http)
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${s.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: tenant.admin.id, tenant: { slug: tenant.slug } });
  });

  it('the tenant-scoped client cannot read another tenant’s user', async () => {
    const users = t.app.get(UsersService);
    await RequestContext.run(createContextStore({ tenantId: tenant.tenantId }), async () => {
      expect(await users.findActiveWithAccess(tenant.admin.id)).not.toBeNull();
      expect(await users.findActiveWithAccess(other.admin.id)).toBeNull();
    });
  });
});
