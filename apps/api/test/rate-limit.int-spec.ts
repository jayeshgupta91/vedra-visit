/**
 * @file test/rate-limit.int-spec.ts
 * @module api/test
 *
 * The auth rate limits (SYSTEM_DESIGN §10, SECURITY_PLAN A5):
 *   - with a limit of 3 per minute, the 4th login from the same IP gets 429 RATE_LIMITED (with
 *     retryAfterSeconds and Retry-After), recorded once per window as SECURITY.RATE_LIMITED in
 *     the targeted tenant;
 *   - login per ACCOUNT: attempts on one identifier from different IPs are limited too (a spray
 *     spread over many addresses), without limiting other accounts; only clients that already
 *     tried the identifier count (ADR-047);
 *   - refresh has its own bucket, so an exhausted login bucket does not block token refresh.
 * Different client IPs are simulated with X-Forwarded-For, which the API trusts only from
 * loopback (where supertest connects from), like nginx in production.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
let split: TestApp;
let other: TenantFixture;

beforeAll(async () => {
  t = await createTestApp(3);
  tenant = await createTenantFixture(t.prisma);
  // Separate limits per throttler: login 3/IP, 2/account, refresh 5/IP.
  split = await createTestApp({ login: 3, loginAccount: 2, refresh: 5, logout: 5 });
  other = await createTenantFixture(split.prisma);
});

afterAll(async () => {
  await retireFixtures(t.prisma, tenant, other);
  await t.app.close();
  await split.app.close();
});

describe('auth rate limit', () => {
  it('answers 429 RATE_LIMITED after the limit and audits it once per window', async () => {
    const attempt = () =>
      request(t.http)
        .post('/api/v1/auth/login')
        // By mobile: the limiter must map a mobile to its tenant too (ADR-041).
        .send({ login: tenant.host.phone, password: 'wrong-pass-0' });

    for (let i = 0; i < 3; i++) expect((await attempt()).status).toBe(401);
    const limited = await attempt();
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe('RATE_LIMITED');
    expect(limited.body.details.retryAfterSeconds).toBeGreaterThan(0);
    expect(limited.headers['retry-after']).toBeDefined();
    expect((await attempt()).status).toBe(429);

    const rows = (await auditRows(t.prisma, tenant.tenantId)).filter(
      (r) => r.action === 'SECURITY.RATE_LIMITED',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ category: 'SECURITY', outcome: 'DENIED', actorType: 'PUBLIC' });
    expect(rows[0]?.meta).toMatchObject({ handler: 'AuthController.login', limit: 3 });
  });
});

describe('split auth limits (A5)', () => {
  const login = (ip: string, loginId: string, password = 'wrong-pass-0') =>
    request(split.http)
      .post('/api/v1/auth/login')
      .set('X-Forwarded-For', ip)
      .send({ login: loginId, password });

  it('limits one account across many IPs, without limiting other accounts', async () => {
    // Since ADR-047 only clients that already tried this sign-in count (their first try is not
    // counted), so others' wrong passwords never rate-limit the real user (auth.int-spec).
    // The same identifier in different spellings counts as one account.
    expect((await login('10.88.0.1', other.guard.email)).status).toBe(401);
    expect((await login('10.88.0.2', other.guard.email.toUpperCase())).status).toBe(401);
    expect((await login('10.88.0.1', other.guard.email)).status).toBe(401);
    expect((await login('10.88.0.2', ` ${other.guard.email} `)).status).toBe(401);
    const third = await login('10.88.0.1', other.guard.email);
    expect(third.status).toBe(429);
    expect(third.body.code).toBe('RATE_LIMITED');
    // Another account from a fresh IP is not affected.
    expect((await login('10.88.0.4', other.admin.email)).status).toBe(401);

    const rows = (await auditRows(split.prisma, other.tenantId)).filter(
      (r) => r.action === 'SECURITY.RATE_LIMITED',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.meta).toMatchObject({ scope: 'ACCOUNT', limit: 2 });
    // The identifier is never recorded.
    expect(JSON.stringify(rows[0]?.meta)).not.toContain(other.guard.email);
  });

  it('keeps refresh in its own bucket when the login bucket of the IP is used up', async () => {
    const ip = '10.88.1.1';
    const ok = await login(ip, other.host.email, FIXTURE_PASSWORD);
    expect(ok.status).toBe(200);
    let cookie = refreshCookie(ok)?.value ?? '';
    // Two more logins (other accounts) use up the IP's login bucket of 3.
    expect((await login(ip, other.admin.email)).status).toBe(401);
    expect((await login(ip, `nobody@${other.slug}.test`)).status).toBe(401);
    expect((await login(ip, `nobody2@${other.slug}.test`)).status).toBe(429);
    // Refresh from the same IP still works.
    for (let i = 0; i < 3; i++) {
      const res = await request(split.http)
        .post('/api/v1/auth/refresh')
        .set('X-Forwarded-For', ip)
        .set('Cookie', cookieHeader(cookie));
      expect(res.status).toBe(200);
      cookie = refreshCookie(res)?.value ?? '';
    }
  });
});
