/**
 * @file test/rate-limit.int-spec.ts
 * @module api/test
 *
 * The auth rate limit (SYSTEM_DESIGN §10): with a limit of 3 per minute, the 4th login
 * from the same IP gets 429 RATE_LIMITED (with retryAfterSeconds and Retry-After), recorded once
 * per window as SECURITY.RATE_LIMITED in the targeted tenant.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type TenantFixture,
  type TestApp,
  auditRows,
  createTenantFixture,
  createTestApp,
  retireFixtures,
} from './helpers.js';

let t: TestApp;
let tenant: TenantFixture;

beforeAll(async () => {
  t = await createTestApp(3);
  tenant = await createTenantFixture(t.prisma);
});

afterAll(async () => {
  await retireFixtures(t.prisma, tenant);
  await t.app.close();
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
