/**
 * @file test/auth.int-spec.ts
 * @module api/test
 *
 * Integration tests of the auth contract (ROADMAP §3.1, ADR-041) against entrygate_test:
 * login by email or mobile (10-digit and +91 forms), the cross-tenant TENANT_REQUIRED fallback
 * for email and mobile, no PIN route any more, the growing delay after wrong passwords instead of
 * a lock (A6, ADR-047; also under a parallel burst, review #2), refresh rotation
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

/** POST /auth/login from a given client IP (X-Forwarded-For, trusted from loopback only). */
function loginFrom(ip: string, login: string, password: string) {
  return request(t.http)
    .post('/api/v1/auth/login')
    .set('X-Forwarded-For', ip)
    .send({ login, password });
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

/** Pretends a rotated refresh token was rotated `seconds` ago (a late replay, ADR-058). */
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

  // ─── Growing delay instead of a lock (SECURITY_PLAN A6, ADR-047) ──────────────────────────
  // Client IPs are simulated with X-Forwarded-For, which the API trusts only from loopback
  // (where supertest connects from), like nginx in production.

  it('from the 5th wrong password each try waits longer (429 LOGIN_DELAYED); audited once per episode', async () => {
    const f = await createTenantFixture(t.prisma);
    try {
      const ip = '10.71.0.1';
      const statuses: number[] = [];
      for (let i = 0; i < 5; i++) {
        statuses.push((await loginFrom(ip, f.guard.email, `bad-${i}`)).status);
      }
      expect(statuses).toEqual([401, 401, 401, 401, 429]);
      const user = await t.prisma.user.findUniqueOrThrow({ where: { id: f.guard.id } });
      expect(user.failedLoginCount).toBe(5);
      // The first wait is 1 second, never the old 15-minute lock.
      expect(user.lockedUntil?.getTime()).toBeGreaterThan(Date.now() - 1_000);
      expect(user.lockedUntil?.getTime()).toBeLessThanOrEqual(Date.now() + 1_500);

      // While the wait runs, this client is refused even with the right password, without a
      // verification; the refusal is audited once (deduplicated), however often it repeats.
      await t.prisma.user.update({
        where: { id: f.guard.id },
        data: { lockedUntil: new Date(Date.now() + 60_000) },
      });
      for (const password of [FIXTURE_PASSWORD, 'bad-x', FIXTURE_PASSWORD]) {
        const res = await loginFrom(ip, f.guard.email, password);
        expect(res.status).toBe(429);
        expect(res.body.code).toBe('LOGIN_DELAYED');
        expect(res.body.details.retryAfterSeconds).toBeGreaterThan(50);
        expect(res.headers['retry-after']).toBeDefined();
      }

      // After the wait, the next wrong password doubles it (2 s).
      await t.prisma.user.update({
        where: { id: f.guard.id },
        data: { lockedUntil: new Date(Date.now() - 1_000) },
      });
      const sixth = await loginFrom(ip, f.guard.email, 'bad-6');
      expect(sixth.status).toBe(429);
      expect(sixth.body.details.retryAfterSeconds).toBe(2);

      const rows = (await auditRows(t.prisma, f.tenantId)).filter((r) => r.entityId === f.guard.id);
      const failed = rows.filter((r) => r.action === 'AUTH.LOGIN_FAILED' && r.outcome === 'FAILED');
      expect(failed).toHaveLength(6);
      expect(failed[4]?.meta).toMatchObject({ failedAttempts: 5, delaySeconds: 1 });
      expect(failed[5]?.meta).toMatchObject({ failedAttempts: 6, delaySeconds: 2 });
      const delayed = rows.filter((r) => r.action === 'AUTH.LOGIN_DELAYED');
      expect(delayed).toHaveLength(1);
      expect(delayed[0]).toMatchObject({ outcome: 'DENIED', actorType: 'PUBLIC' });
      expect(delayed[0]?.meta).toMatchObject({
        failedAttempts: 5,
        delaySeconds: 1,
        maxDelayMinutes: 5,
      });
      const refused = rows.filter(
        (r) => r.action === 'AUTH.LOGIN_FAILED' && r.outcome === 'DENIED',
      );
      expect(refused).toHaveLength(1);
      expect(refused[0]?.meta).toMatchObject({ reason: 'LOGIN_DELAYED' });
      expect(rows.some((r) => r.action === 'AUTH.ACCOUNT_LOCKED')).toBe(false);
      const serialized = JSON.stringify(rows, (_k, v: unknown) =>
        typeof v === 'bigint' ? v.toString() : v,
      );
      expect(serialized).not.toContain(f.guard.email);
      expect(serialized).not.toContain('bad-');
    } finally {
      await retireFixtures(t.prisma, f);
    }
  });

  it('an attacker who knows the sign-in cannot keep the real guard out (other client gets in)', async () => {
    const f = await createTenantFixture(t.prisma);
    try {
      const attacker = '10.71.1.1';
      const gate = '10.71.1.2';
      for (let i = 0; i < 5; i++) await loginFrom(attacker, f.guard.email, `guess-${i}`);
      // The attacker kept going for a while: the wait is at its 5-minute cap.
      await t.prisma.user.update({
        where: { id: f.guard.id },
        data: { failedLoginCount: 20, lockedUntil: new Date(Date.now() + 5 * 60_000) },
      });
      expect((await loginFrom(attacker, f.guard.email, FIXTURE_PASSWORD)).status).toBe(429);

      // The guard at the gate has not typed those wrong passwords: one verified try, and the
      // right password signs in and resets the delay for everyone.
      const ok = await loginFrom(gate, f.guard.email, FIXTURE_PASSWORD);
      expect(ok.status).toBe(200);
      const user = await t.prisma.user.findUniqueOrThrow({ where: { id: f.guard.id } });
      expect(user.failedLoginCount).toBe(0);
      expect(user.lockedUntil).toBeNull();
    } finally {
      await retireFixtures(t.prisma, f);
    }
  });

  it('a clean client gets exactly one verified try while the wait runs', async () => {
    const f = await createTenantFixture(t.prisma);
    try {
      await t.prisma.user.update({
        where: { id: f.guard.id },
        data: { failedLoginCount: 9, lockedUntil: new Date(Date.now() + 60_000) },
      });
      const ip = '10.71.2.1';
      const wrong = await loginFrom(ip, f.guard.email, 'typo-1');
      // Verified (and counted: attempt 10 → 32 s, but the running 60 s wait is never shortened).
      expect(wrong.status).toBe(429);
      expect(wrong.body.details.retryAfterSeconds).toBeGreaterThan(50);
      const user = await t.prisma.user.findUniqueOrThrow({ where: { id: f.guard.id } });
      expect(user.failedLoginCount).toBe(10);
      // Now this client has tried: the right password must wait too.
      expect((await loginFrom(ip, f.guard.email, FIXTURE_PASSWORD)).status).toBe(429);
    } finally {
      await retireFixtures(t.prisma, f);
    }
  });

  it('the per-account limit counts only clients that already failed; a clean one is never limited', async () => {
    // Separate app: per-account limit 2/min, IP limit high.
    const limited = await createTestApp({ login: 100, loginAccount: 2, refresh: 100, logout: 100 });
    const f = await createTenantFixture(limited.prisma);
    try {
      const send = (ip: string, password: string) =>
        request(limited.http)
          .post('/api/v1/auth/login')
          .set('X-Forwarded-For', ip)
          .send({ login: f.guard.email, password });
      // First tries of two clients are not counted (clean); their second tries are.
      expect((await send('10.71.3.1', 'w1')).status).toBe(401);
      expect((await send('10.71.3.2', 'w2')).status).toBe(401);
      expect((await send('10.71.3.1', 'w3')).status).toBe(401);
      expect((await send('10.71.3.2', 'w4')).status).toBe(401);
      const third = await send('10.71.3.1', 'w5');
      expect(third.status).toBe(429);
      expect(third.body.code).toBe('RATE_LIMITED');
      // The real guard from a clean client is not limited by them.
      expect((await send('10.71.3.9', FIXTURE_PASSWORD)).status).toBe(200);
    } finally {
      await retireFixtures(limited.prisma, f);
      await limited.app.close();
    }
  });

  // Review #2 (ADR-030), kept for the growing delay: a parallel burst must not get around it.
  it('a parallel burst of wrong passwords gets at most 4 verdicts of 401 and one delay episode', async () => {
    const f = await createTenantFixture(t.prisma);
    try {
      const burst = 12;
      const responses = await Promise.all(
        Array.from({ length: burst }, (_, i) =>
          loginFrom('10.71.4.1', f.guard.email, `Burst#Wrong${i}`),
        ),
      );
      const statuses = responses.map((r) => r.status);
      expect(statuses.every((s) => s === 401 || s === 429)).toBe(true);
      expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(4);
      for (const res of responses.filter((r) => r.status === 429)) {
        expect(res.body.code).toBe('LOGIN_DELAYED');
        expect(res.body.details.retryAfterSeconds).toBeLessThanOrEqual(2);
      }
      const rows = (await auditRows(t.prisma, f.tenantId)).filter((r) => r.entityId === f.guard.id);
      expect(rows.filter((r) => r.action === 'AUTH.LOGIN_DELAYED')).toHaveLength(1);
      // Only the free attempts plus one per wait (and the first, clean, request) are verified.
      const verified = rows.filter(
        (r) => r.action === 'AUTH.LOGIN_FAILED' && r.outcome === 'FAILED',
      );
      expect(verified.length).toBeLessThanOrEqual(6);
      // Refusals are audited at most once per account per window.
      const refused = rows.filter(
        (r) => r.action === 'AUTH.LOGIN_FAILED' && r.outcome === 'DENIED',
      );
      expect(refused.length).toBeLessThanOrEqual(1);
    } finally {
      await retireFixtures(t.prisma, f);
    }
  });

  it('the right password inside a burst signs in at most once and is audited', async () => {
    const f = await createTenantFixture(t.prisma);
    try {
      const passwords = Array.from({ length: 10 }, (_, i) =>
        i === 6 ? FIXTURE_PASSWORD : `Burst#Wrong${i}`,
      );
      const responses = await Promise.all(
        passwords.map((password) => loginFrom('10.71.5.1', f.guard.email, password)),
      );
      const ok = responses.filter((r) => r.status === 200).length;
      expect(ok).toBeLessThanOrEqual(1);
      for (const res of responses.filter((r) => r.status === 429)) {
        expect(res.body.details.retryAfterSeconds).toBeLessThanOrEqual(300);
      }
      const rows = (await auditRows(t.prisma, f.tenantId)).filter((r) => r.entityId === f.guard.id);
      expect(rows.filter((r) => r.action === 'AUTH.LOGGED_IN')).toHaveLength(ok);
      expect(rows.filter((r) => r.action === 'AUTH.LOGIN_DELAYED').length).toBeLessThanOrEqual(1);
    } finally {
      await retireFixtures(t.prisma, f);
    }
  });

  // Review #1 (BLOCKER): a shared email must not be a password oracle on a held-back account.
  it('a held-back shared-email account never confirms its password to a client that already tried', async () => {
    const shared = `locked-${tenant.slug}@x.test`;
    const a = await createTenantFixture(t.prisma, { adminEmail: shared });
    const b = await createTenantFixture(t.prisma, { adminEmail: shared });
    try {
      // b has a different password; a is held back. FIXTURE_PASSWORD is a's correct password.
      await t.prisma.user.update({
        where: { id: b.admin.id },
        data: { passwordHash: await argon2.hash('Other#Pass99', ARGON2_OPTIONS) },
      });
      await t.prisma.user.update({
        where: { id: a.admin.id },
        data: { lockedUntil: new Date(Date.now() + 10 * 60_000) },
      });
      const ip = '10.71.6.1';
      const send = (password: string) => loginFrom(ip, shared, password);

      // The client's first (clean) try is verified on both accounts: a wrong guess.
      expect((await send('Wrong#Guess0')).status).toBe(401);
      const right = await send(FIXTURE_PASSWORD);
      const wrong = await send('Wrong#Guess1');
      expect(right.status).toBe(401);
      expect(right.body).toEqual(wrong.body);
      expect(right.body.code).toBe('INVALID_CREDENTIALS');
      // The open account counts all three attempts; the held-back one audits its refusal once.
      const bUser = await t.prisma.user.findUniqueOrThrow({ where: { id: b.admin.id } });
      expect(bUser.failedLoginCount).toBe(3);
      const aDenied = (await auditRows(t.prisma, a.tenantId)).filter(
        (r) =>
          r.action === 'AUTH.LOGIN_FAILED' && r.entityId === a.admin.id && r.outcome === 'DENIED',
      );
      expect(aDenied).toHaveLength(1);
      expect(aDenied[0]?.meta).toMatchObject({ reason: 'LOGIN_DELAYED' });

      // Both held back: 429 whatever the password, never 409.
      await t.prisma.user.update({
        where: { id: b.admin.id },
        data: { lockedUntil: new Date(Date.now() + 5 * 60_000) },
      });
      for (const password of [FIXTURE_PASSWORD, 'Other#Pass99', 'Wrong#Guess2']) {
        const res = await send(password);
        expect(res.status).toBe(429);
        expect(res.body.code).toBe('LOGIN_DELAYED');
        // Earliest end (b, ~5 min), not a's 10 min.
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
    // HOST defaults: approvals, inviting their own visitors (ADR-038) and full visitor mobiles
    // (ADR-049).
    expect(res.body.user.permissions).toEqual([
      'approval.decide',
      'invite.create',
      'visitor.mobile_view',
    ]);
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

    // The legitimate client continues the session with the successor…
    const third = refreshCookie(
      await request(t.http)
        .post('/api/v1/auth/refresh')
        .set('Cookie', cookieHeader(second ?? ''))
        .expect(200),
    )?.value;
    // …then the rotated first token is presented again (as a thief would; its successor is
    // used, ADR-058) → 401 and the family is revoked.
    const reuse = await request(t.http)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookieHeader(first.cookie));
    expect(reuse.status).toBe(401);
    expect(refreshCookie(reuse)?.attributes.expires).toMatch(/1970/);

    // The legitimate newest token is dead too, and so are access tokens of that session.
    await request(t.http)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookieHeader(third ?? ''))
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
  it('replaying a just-rotated token returns the same successor', async () => {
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

  // ADR-058, production 2026-12-22: a phone on mobile data lost a rotation's response and sent
  // the old cookie 85 minutes later; the 30 s window of ADR-019 logged it out as "stolen".
  it('replaying a rotated token hours later still works while its successor is unused', async () => {
    const first = await login(tenant.admin.email);
    const sid = sessionId(first.accessToken);
    const r1 = await refresh(first.cookie);
    expect(r1.status).toBe(200);
    const successor = refreshCookie(r1)?.value;

    // The response of r1 never reached the phone; its next refresh comes 85 minutes later.
    await rotatedAgo(first.cookie, 85 * 60);
    const late = await refresh(first.cookie);
    expect(late.status).toBe(200);
    expect(refreshCookie(late)?.value).toBe(successor);
    expect((await refresh(successor ?? '')).status).toBe(200);
    expect(await reuseRows(sid)).toHaveLength(0);
  });

  it('a replay after the successor was used is reuse, however recent', async () => {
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
    const second = refreshCookie(await refresh(first.cookie))?.value ?? '';
    // Using the successor makes every later replay of the first token reuse (ADR-058).
    expect((await refresh(second)).status).toBe(200);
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
