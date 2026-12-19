/**
 * @file test/api-rate-limit.int-spec.ts
 * @module api/test
 *
 * The general API rate limit (SECURITY_PLAN A1, ADR-045) with low limits (8 per IP, 4 per user per
 * minute): the user bucket refuses the 5th call with 429 RATE_LIMITED + Retry-After, another user
 * behind the same IP is limited only by the IP bucket, `GET /health` is exempt, and every refusal
 * is audited once per key per window as SECURITY.RATE_LIMITED without personal data.
 *
 * Each case uses its own client IP: the API trusts X-Forwarded-For only from loopback, which is
 * where supertest connects from (the same mechanism nginx uses in production).
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
let tenant: TenantFixture;
let guardToken: string;
let adminToken: string;

const api = (path: string) => `/api/v1${path}`;

async function login(email: string): Promise<string> {
  const res = await request(t.http)
    .post(api('/auth/login'))
    // One login per IP, so set-up never counts against the buckets under test.
    .set('X-Forwarded-For', `10.77.0.${email.startsWith('admin') ? 1 : 2}`)
    .send({ login: email, password: FIXTURE_PASSWORD });
  expect(res.status).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

beforeAll(async () => {
  t = await createTestApp(10_000, { ipPerMinute: 8, userPerMinute: 4 });
  tenant = await createTenantFixture(t.prisma);
  guardToken = await login(tenant.guard.email);
  adminToken = await login(tenant.admin.email);
});

afterAll(async () => {
  await retireFixtures(t.prisma, tenant);
  await t.app.close();
});

const me = (token: string, ip: string) =>
  request(t.http)
    .get(api('/me'))
    .set('Authorization', `Bearer ${token}`)
    .set('X-Forwarded-For', ip);

describe('general API rate limit', () => {
  it('refuses a user over the per-user limit, but not another user on the same IP', async () => {
    const ip = '10.77.1.1';
    for (let i = 0; i < 4; i++) expect((await me(guardToken, ip)).status).toBe(200);
    const limited = await me(guardToken, ip);
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe('RATE_LIMITED');
    expect(limited.body.details.retryAfterSeconds).toBeGreaterThan(0);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect((await me(guardToken, ip)).status).toBe(429);

    // The admin shares the IP (6 hits so far of 8) but has its own user bucket.
    expect((await me(adminToken, ip)).status).toBe(200);
    expect((await me(adminToken, ip)).status).toBe(200);
    // 9th hit from this IP: the IP bucket refuses, whoever the user is.
    const ipLimited = await me(adminToken, ip);
    expect(ipLimited.status).toBe(429);
    expect((await me(adminToken, ip)).status).toBe(429);

    const rows = (await auditRows(t.prisma, tenant.tenantId)).filter(
      (r) => r.action === 'SECURITY.RATE_LIMITED',
    );
    // One row per bucket per window, however many refusals.
    expect(rows.map((r) => (r.meta as { scope: string }).scope).sort()).toEqual(['IP', 'USER']);
    for (const row of rows) {
      expect(row).toMatchObject({ category: 'SECURITY', outcome: 'DENIED' });
      expect(row.meta).toMatchObject({ handler: 'MeController.me', windowSeconds: 60 });
      // No personal data: only handler, scope, limit and window.
      expect(Object.keys(row.meta as object).sort()).toEqual(
        ['handler', 'limit', 'scope', 'windowSeconds'].sort(),
      );
    }
    const userRow = rows.find((r) => (r.meta as { scope: string }).scope === 'USER');
    expect(userRow).toMatchObject({ actorUserId: tenant.guard.id });
    expect(userRow?.meta).toMatchObject({ limit: 4 });
  });

  it('limits unauthenticated calls per IP too, and never limits GET /health', async () => {
    const ip = '10.77.2.1';
    for (let i = 0; i < 20; i++) {
      const res = await request(t.http).get(api('/health')).set('X-Forwarded-For', ip);
      expect(res.status).toBe(200);
    }
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) {
      const res = await request(t.http).get(api('/me')).set('X-Forwarded-For', ip);
      statuses.push(res.status);
    }
    // 8 per minute pass the limiter (and get 401: no token); the rest are refused first.
    expect(statuses.slice(0, 8)).toEqual(Array(8).fill(401));
    expect(statuses.slice(8)).toEqual([429, 429]);
  });
});
