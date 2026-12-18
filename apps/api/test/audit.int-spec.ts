/**
 * @file test/audit.int-spec.ts
 * @module api/test
 *
 * Integration tests of AuditService against entrygate_test (SYSTEM_DESIGN §11.3, §11.6):
 *   - record() writes inside the caller's transaction: a failure after record() rolls back both
 *     the change and the audit row; a failing record() aborts the change;
 *   - concurrent appends to one tenant produce a gap-free, correctly linked chain;
 *   - batched access records are chained too, with the real access time in meta.accessedAt;
 *   - lone surrogates / NUL are stored as U+FFFD and the chain still verifies (review #7);
 *   - `POST /audit/integrity/verify` is rate-limited per tenant (review n3);
 *   - verifyChain() writes an OK checkpoint for an intact chain, and detects tampering:
 *       (a) in memory: rows read from the DB, one field changed in a copy;
 *       (b) in the DB: a forged row INSERTed by the app role with a wrong hash (the only kind of
 *           tampering the app role can do, since UPDATE/DELETE are revoked and trigger-blocked);
 *   - the app role cannot UPDATE or DELETE audit rows.
 */
import request from 'supertest';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RequestContext, createContextStore } from '../src/common/context/request-context.js';
import { ChainVerifier } from '../src/modules/audit/audit-chain.js';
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

beforeAll(async () => {
  t = await createTestApp();
  tenant = await createTenantFixture(t.prisma);
});

afterAll(async () => {
  await retireFixtures(t.prisma, tenant);
  await t.app.close();
});

/** Runs `fn` as the SYSTEM actor of the fixture tenant. */
function asSystem<T>(fn: () => Promise<T>, tenantId = tenant.tenantId): Promise<T> {
  return RequestContext.runAsSystem(fn, { tenantId, name: 'integration-test' });
}

describe('AuditService.record (same transaction)', () => {
  it('writes the audit row with the context actor and links the chain', async () => {
    const seq = await asSystem(() =>
      t.prisma.$transaction((tx) =>
        t.audit.record(tx, {
          action: 'SYSTEM.APP_STARTED',
          meta: { version: 'test', nodeEnv: 'test' },
        }),
      ),
    );
    expect(seq).toBe(1n);
    const [row] = await auditRows(t.prisma, tenant.tenantId);
    expect(row).toMatchObject({
      seq: 1n,
      category: 'SYSTEM',
      action: 'SYSTEM.APP_STARTED',
      actorType: 'SYSTEM',
      actorName: 'integration-test',
      outcome: 'SUCCESS',
      prevHash: null,
    });
    expect(row?.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rolls back the change AND the audit row when the transaction fails after record()', async () => {
    const before = await auditRows(t.prisma, tenant.tenantId);
    const siteId = uuidv7();
    await expect(
      asSystem(() =>
        t.prisma.$transaction(async (tx) => {
          await tx.site.create({
            data: {
              id: siteId,
              tenantId: tenant.tenantId,
              code: 'RB',
              name: 'Rollback',
              timezone: 'UTC',
            },
          });
          await t.audit.record(tx, {
            action: 'SYSTEM.APP_STARTED',
            entity: 'Site',
            entityId: siteId,
          });
          throw new Error('forced failure after audit.record()');
        }),
      ),
    ).rejects.toThrow('forced failure');
    expect(await t.prisma.site.findUnique({ where: { id: siteId } })).toBeNull();
    expect(await auditRows(t.prisma, tenant.tenantId)).toHaveLength(before.length);
  });

  it('aborts the change when the audit write itself fails', async () => {
    const siteId = uuidv7();
    await expect(
      asSystem(() =>
        t.prisma.$transaction(async (tx) => {
          await tx.site.create({
            data: {
              id: siteId,
              tenantId: tenant.tenantId,
              code: 'AF',
              name: 'Audit fails',
              timezone: 'UTC',
            },
          });
          // A tenant different from the context's is refused by AuditService.
          await t.audit.record(tx, { action: 'SYSTEM.APP_STARTED', tenantId: uuidv7() });
        }),
      ),
    ).rejects.toThrow(/differs/);
    expect(await t.prisma.site.findUnique({ where: { id: siteId } })).toBeNull();
  });

  it('keeps the chain gap-free under concurrent appends', async () => {
    const before = (await auditRows(t.prisma, tenant.tenantId)).length;
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        asSystem(() =>
          t.audit.recordOutcome({
            action: 'SECURITY.RATE_LIMITED',
            outcome: 'DENIED',
            meta: { i },
          }),
        ),
      ),
    );
    const rows = await auditRows(t.prisma, tenant.tenantId);
    expect(rows).toHaveLength(before + 12);
    rows.forEach((row, i) => {
      expect(row.seq).toBe(BigInt(i + 1));
      expect(row.prevHash).toBe(i === 0 ? null : rows[i - 1]?.hash);
    });
    // DB clock is read under the lock, so time never runs backwards along the chain.
    const times = rows.map((r) => r.at.getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  it('batches access records and chains them', async () => {
    const before = (await auditRows(t.prisma, tenant.tenantId)).length;
    RequestContext.run(createContextStore({ tenantId: tenant.tenantId, ip: '10.1.2.3' }), () => {
      t.audit.recordAccess({ action: 'DATA_ACCESS.AUDIT_TRAIL_VIEWED', entity: 'AuditLog' });
      t.audit.recordAccess({
        action: 'DATA_ACCESS.AUDIT_TRAIL_VIEWED',
        entity: 'AuditLog',
        meta: { token: 'secret-value' },
      });
    });
    await t.audit.flushAccess();
    const rows = await auditRows(t.prisma, tenant.tenantId);
    expect(rows).toHaveLength(before + 2);
    expect(rows.at(-1)).toMatchObject({
      action: 'DATA_ACCESS.AUDIT_TRAIL_VIEWED',
      ip: '10.1.2.3',
      actorType: 'PUBLIC',
    });
    // The redaction safety net masked the secret-looking meta key; the real access time is kept
    // in meta.accessedAt (review n4), since `at` is the (later) flush time.
    const meta = rows.at(-1)?.meta as { token: string; accessedAt: string };
    expect(meta).toEqual({ token: '[redacted]', accessedAt: expect.any(String) });
    expect(new Date(meta.accessedAt).toISOString()).toBe(meta.accessedAt);
    expect(new Date(meta.accessedAt).getTime()).toBeLessThanOrEqual(rows.at(-1)?.at.getTime() ?? 0);
  });

  // Review #7: a lone surrogate used to be stored as U+FFFD but hashed as itself (a false BROKEN
  // chain, permanently), and NUL made the jsonb insert fail.
  it('stores lone surrogates and NUL as U+FFFD and the chain still verifies', async () => {
    const f = await createTenantFixture(t.prisma);
    try {
      await RequestContext.run(
        createContextStore({
          tenantId: f.tenantId,
          userAgent: 'UA\u0000\ud800',
          deviceId: 'd\udc00',
        }),
        () =>
          t.audit.recordOutcome({
            action: 'SECURITY.RATE_LIMITED',
            outcome: 'DENIED',
            entityLabel: 'Label\ud83d',
            reason: 'why\u0000',
            meta: { q: 'x\ud800\u0000y', ['k\u0000']: ['\udfff'] },
          }),
      );
      const [row] = await auditRows(t.prisma, f.tenantId);
      expect(row).toMatchObject({
        userAgent: 'UA\uFFFD\uFFFD',
        deviceId: 'd\uFFFD',
        entityLabel: 'Label\uFFFD',
        reason: 'why\uFFFD',
        meta: { q: 'x\uFFFD\uFFFDy', 'k\uFFFD': ['\uFFFD'] },
      });
      const result = await asSystem(() => t.audit.verifyChain(f.tenantId), f.tenantId);
      expect(result).toMatchObject({ status: 'OK', uptoSeq: '1' });
    } finally {
      await retireFixtures(t.prisma, f);
    }
  });
});

describe('POST /audit/integrity/verify rate limit (review n3)', () => {
  it('allows 3 verifications per tenant per minute, then 429 RATE_LIMITED, audited once', async () => {
    const f = await createTenantFixture(t.prisma);
    try {
      const login = await request(t.http)
        .post('/api/v1/auth/login')
        .send({ email: f.admin.email, password: FIXTURE_PASSWORD })
        .expect(200);
      const token = (login.body as { accessToken: string }).accessToken;
      const verify = () =>
        request(t.http)
          .post('/api/v1/audit/integrity/verify')
          .set('Authorization', `Bearer ${token}`);
      for (let i = 0; i < 3; i++) await verify().expect(200);
      const refused = await verify();
      expect(refused.status).toBe(429);
      expect(refused.body.code).toBe('RATE_LIMITED');
      expect(refused.body.details.retryAfterSeconds).toBeGreaterThan(0);
      expect(refused.headers['retry-after']).toBe(String(refused.body.details.retryAfterSeconds));
      expect((await verify()).status).toBe(429);

      const rows = await auditRows(t.prisma, f.tenantId);
      expect(rows.filter((r) => r.action === 'SYSTEM.AUDIT_CHAIN_VERIFIED')).toHaveLength(3);
      const limited = rows.filter((r) => r.action === 'SECURITY.RATE_LIMITED');
      expect(limited).toHaveLength(1);
      expect(limited[0]).toMatchObject({ outcome: 'DENIED', actorUserId: f.admin.id });
      expect(limited[0]?.meta).toMatchObject({ handler: 'AuditController.verify', limit: 3 });

      // Another tenant has its own budget.
      const other = await request(t.http)
        .post('/api/v1/auth/login')
        .send({ email: tenant.admin.email, password: FIXTURE_PASSWORD })
        .expect(200);
      await request(t.http)
        .post('/api/v1/audit/integrity/verify')
        .set('Authorization', `Bearer ${(other.body as { accessToken: string }).accessToken}`)
        .expect(200);
    } finally {
      await retireFixtures(t.prisma, f);
    }
  });
});

describe('verifyChain', () => {
  it('writes an OK checkpoint for an intact chain and records SYSTEM.AUDIT_CHAIN_VERIFIED', async () => {
    const rows = await auditRows(t.prisma, tenant.tenantId);
    const result = await asSystem(() => t.audit.verifyChain(tenant.tenantId));
    expect(result).toMatchObject({
      status: 'OK',
      uptoSeq: String(rows.length),
      hash: rows.at(-1)?.hash,
      brokenAtSeq: null,
    });
    const checkpoint = await t.prisma.auditCheckpoint.findUniqueOrThrow({
      where: { id: result.id },
    });
    expect(checkpoint.status).toBe('OK');
    const last = (await auditRows(t.prisma, tenant.tenantId)).at(-1);
    expect(last).toMatchObject({
      action: 'SYSTEM.AUDIT_CHAIN_VERIFIED',
      entityId: result.id,
      outcome: 'SUCCESS',
    });
    // The verification row itself extends a valid chain.
    expect((await asSystem(() => t.audit.verifyChain(tenant.tenantId))).status).toBe('OK');
  });

  it('(a) detects a tampered copy of the stored rows in memory', async () => {
    const rows = await auditRows(t.prisma, tenant.tenantId);
    const verifier = new ChainVerifier();
    const tampered = rows.map((r) =>
      r.seq === 3n ? { ...r, outcome: 'SUCCESS', meta: { i: 999 } } : r,
    );
    for (const row of tampered) if (!verifier.push(row)) break;
    expect(verifier.result(BigInt(rows.length))).toMatchObject({
      status: 'BROKEN',
      brokenAtSeq: 3n,
    });
    // The untouched rows from the DB verify.
    const clean = new ChainVerifier();
    for (const row of rows) clean.push(row);
    expect(clean.result(BigInt(rows.length)).status).toBe('OK');
  });

  it('(b) detects a forged row inserted with a wrong hash, and writes a BROKEN checkpoint', async () => {
    const forgedTenant = await createTenantFixture(t.prisma);
    try {
      await asSystem(
        () => t.audit.recordOutcome({ action: 'SECURITY.RATE_LIMITED', outcome: 'DENIED' }),
        forgedTenant.tenantId,
      );
      const [first] = await auditRows(t.prisma, forgedTenant.tenantId);
      // Raw insert as entrygate_app, bypassing AuditService: plausible links, wrong hash.
      await t.prisma.$executeRaw`
        INSERT INTO audit_logs (tenant_id, seq, actor_type, category, action, outcome, prev_hash, hash)
        VALUES (${forgedTenant.tenantId}::uuid, 2, 'SYSTEM', 'SYSTEM', 'SYSTEM.APP_STARTED', 'SUCCESS',
                ${first?.hash ?? null}, ${'f'.repeat(64)})`;
      const result = await asSystem(
        () => t.audit.verifyChain(forgedTenant.tenantId),
        forgedTenant.tenantId,
      );
      expect(result).toMatchObject({
        status: 'BROKEN',
        brokenAtSeq: '2',
        uptoSeq: '1',
        hash: first?.hash,
      });
      const last = (await auditRows(t.prisma, forgedTenant.tenantId)).at(-1);
      expect(last).toMatchObject({ action: 'SYSTEM.AUDIT_CHAIN_VERIFIED', outcome: 'FAILED' });
    } finally {
      await retireFixtures(t.prisma, forgedTenant);
    }
  });
});

describe('append-only (DB level)', () => {
  it('refuses UPDATE and DELETE on audit_logs for the app role', async () => {
    await expect(
      t.prisma
        .$executeRaw`UPDATE audit_logs SET reason = 'x' WHERE tenant_id = ${tenant.tenantId}::uuid`,
    ).rejects.toThrow(/permission denied|append-only/i);
    await expect(
      t.prisma.$executeRaw`DELETE FROM audit_logs WHERE tenant_id = ${tenant.tenantId}::uuid`,
    ).rejects.toThrow(/permission denied|append-only/i);
  });
});
