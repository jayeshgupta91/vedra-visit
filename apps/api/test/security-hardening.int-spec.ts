/**
 * @file test/security-hardening.int-spec.ts
 * @module api/test
 *
 * Security hardening batch 1 (docs/SECURITY_PLAN.md), through the real HTTP stack:
 *   - A2: a decompression-bomb photo is refused with 400 INVALID_IMAGE and audited once per user
 *     per 10 minutes as SECURITY.UPLOAD_BLOCKED (reason only); parallel uploads are processed at
 *     most PHOTO_JOBS_MAX_ACTIVE at a time and the rest wait instead of failing.
 *   - A4: a second heavy job of the same kind for the same tenant is refused with
 *     429 BUSY_TRY_LATER + Retry-After while the first runs; the slot is freed afterwards.
 */
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HeavyJobGate } from '../src/common/concurrency/heavy-job.gate.js';
import { RequestContext } from '../src/common/context/request-context.js';
import { PHOTO_JOBS, PHOTO_JOBS_MAX_ACTIVE } from '../src/modules/files/files.service.js';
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
let guard: string;
let admin: string;

const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function login(email: string): Promise<string> {
  const res = await request(t.http)
    .post(api('/auth/login'))
    .send({ login: email, password: FIXTURE_PASSWORD });
  expect(res.status).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

beforeAll(async () => {
  t = await createTestApp();
  a = await createTenantFixture(t.prisma);
  guard = await login(a.guard.email);
  admin = await login(a.admin.email);
});

afterAll(async () => {
  await retireFixtures(t.prisma, a);
  await t.app.close();
});

describe('A2: photo uploads cannot exhaust memory', () => {
  it('refuses a decompression bomb and audits it once per user per window', async () => {
    // ~90 KB on the wire, 28 megapixels (~84 MB) once decoded.
    const bomb = await sharp({
      create: { width: 7000, height: 4000, channels: 3, background: { r: 1, g: 2, b: 3 } },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    for (let i = 0; i < 2; i++) {
      const res = await request(t.http)
        .post(api('/files?kind=VISITOR_PHOTO'))
        .set(bearer(guard))
        .attach('file', bomb, { filename: 'photo.png', contentType: 'image/png' });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_IMAGE');
    }
    const rows = (await auditRows(t.prisma, a.tenantId)).filter(
      (r) => r.action === 'SECURITY.UPLOAD_BLOCKED',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      category: 'SECURITY',
      outcome: 'DENIED',
      actorUserId: a.guard.id,
    });
    expect(rows[0]?.meta).toEqual({
      kind: 'VISITOR_PHOTO',
      reason: 'TOO_MANY_PIXELS',
      sizeBytes: bomb.length,
    });
  });

  it('processes parallel uploads at most PHOTO_JOBS_MAX_ACTIVE at a time; the rest wait', async () => {
    const photo = await sharp({
      create: { width: 3000, height: 2000, channels: 3, background: { r: 40, g: 90, b: 160 } },
    })
      .jpeg({ quality: 95 })
      .toBuffer();
    let peak = 0;
    const sampler = setInterval(() => {
      peak = Math.max(peak, PHOTO_JOBS.activeCount);
    }, 1);
    try {
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          request(t.http)
            .post(api('/files?kind=VISITOR_PHOTO'))
            .set(bearer(guard))
            .attach('file', photo, { filename: 'p.jpg', contentType: 'image/jpeg' }),
        ),
      );
      expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    } finally {
      clearInterval(sampler);
    }
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(PHOTO_JOBS_MAX_ACTIVE);
    expect(PHOTO_JOBS.activeCount).toBe(0);
  });
});

describe('A4: heavy jobs run one per tenant and kind', () => {
  it('refuses a second report export of the tenant while one runs, then allows it', async () => {
    const gate = t.app.get(HeavyJobGate);
    let finish: () => void = () => undefined;
    const running = new Promise<void>((resolve) => {
      finish = resolve;
    });
    // Hold the tenant's REPORT_EXPORT slot, as a long export would.
    const held = RequestContext.runAsSystem(() => gate.run('REPORT_EXPORT', () => running), {
      tenantId: a.tenantId,
    });
    try {
      const busy = await request(t.http).get(api('/reports/export')).set(bearer(admin));
      expect(busy.status).toBe(429);
      expect(busy.body.code).toBe('BUSY_TRY_LATER');
      expect(busy.body.details.retryAfterSeconds).toBe(10);
      expect(busy.headers['retry-after']).toBe('10');
      // Another kind for the same tenant is not blocked by it.
      const verify = await request(t.http).post(api('/audit/integrity/verify')).set(bearer(admin));
      expect(verify.status).toBe(200);
    } finally {
      finish();
      await held;
    }
    expect(gate.activeCount).toBe(0);
    const ok = await request(t.http).get(api('/reports/export')).set(bearer(admin));
    expect(ok.status).toBe(200);
  });
});
