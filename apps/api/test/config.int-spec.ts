/**
 * @file test/config.int-spec.ts
 * @module api/test
 *
 * Integration tests of Config Core (SYSTEM_DESIGN §5, ADR-032):
 *   - resolver inheritance: a SITE override beats the TENANT value, other sites inherit;
 *   - set/reset validation (unknown key, scope not allowed, bad value, unchanged, 403);
 *   - `GET /config/snapshot` ETag → 304, new ETag after a change;
 *   - history + rollback (ROLLED_BACK row with rollback_of_id, CONFIG.ROLLED_BACK audit);
 *   - sensitive keys: encrypted at rest, never returned, redacted in audit/history, not
 *     restorable by rollback, decryptable by the resolver;
 *   - the legacy `tenants.settings.visitorIdentifier` copy is served until saved, then removed;
 *   - auth keys: password min length and lockout attempts come from the registry; the session
 *     length `auth.sessionDays` can differ per ROLE (login and refresh rotation).
 */
import type {
  ConfigAdminItem,
  ConfigAdminList,
  ConfigHistoryPage,
  ConfigSnapshot,
} from '@entrygate/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConfigCache } from '../src/modules/config/config-cache.js';
import { ConfigService } from '../src/modules/config/config.service.js';
import {
  FIXTURE_PASSWORD,
  type TenantFixture,
  type TestApp,
  addRoleUser,
  auditRows,
  createTenantFixture,
  createTestApp,
  retireFixtures,
} from './helpers.js';

let t: TestApp;
let a: TenantFixture;
let admin: string;
let guard: string;

const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function login(email: string, password = FIXTURE_PASSWORD): Promise<string> {
  const res = await request(t.http).post(api('/auth/login')).send({ email, password });
  expect(res.status).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

function setKey(key: string, body: Record<string, unknown>, token = admin) {
  return request(t.http)
    .put(api(`/admin/config/${key}`))
    .set(bearer(token))
    .send(body);
}

function resetKey(key: string, body: Record<string, unknown>) {
  return request(t.http)
    .post(api(`/admin/config/${key}/reset`))
    .set(bearer(admin))
    .send(body);
}

function snapshot(token: string, gateId: string | null, etag?: string) {
  const req = request(t.http).get(api('/config/snapshot')).set(bearer(token));
  if (gateId) req.set('x-gate-id', gateId);
  if (etag) req.set('If-None-Match', etag);
  return req;
}

async function adminItem(key: string, query = ''): Promise<ConfigAdminItem> {
  const res = await request(t.http)
    .get(api(`/admin/config${query}`))
    .set(bearer(admin));
  expect(res.status).toBe(200);
  const item = (res.body as ConfigAdminList).items.find((i) => i.key === key);
  expect(item).toBeDefined();
  return item as ConfigAdminItem;
}

beforeAll(async () => {
  t = await createTestApp();
  a = await createTenantFixture(t.prisma);
  [admin, guard] = await Promise.all([login(a.admin.email), login(a.guard.email)]);
});

afterAll(async () => {
  await t.audit.flushAccess();
  await retireFixtures(t.prisma, a);
  await t.app.close();
});

describe('resolver and admin API', () => {
  it('lists every registry key with defaults', async () => {
    const item = await adminItem('approval.callHostAfterSeconds');
    expect(item).toMatchObject({ effective: { value: 60 }, source: 'DEFAULT', overrides: [] });
  });

  it('a SITE override beats the TENANT value; other sites inherit', async () => {
    expect(
      (await setKey('approval.callHostAfterSeconds', { scopeType: 'TENANT', value: 90 })).status,
    ).toBe(200);
    const site = await setKey('approval.callHostAfterSeconds', {
      scopeType: 'SITE',
      scopeId: a.siteId,
      value: 30,
      reason: 'Busy lobby',
    });
    expect(site.status).toBe(200);
    // The guard's device is at the fixture site.
    const snap = await snapshot(guard, a.gateId);
    expect((snap.body as ConfigSnapshot).values['approval.callHostAfterSeconds']).toBe(30);
    // The admin view for the site shows the SITE source; the tenant view shows 90.
    const forSite = await adminItem('approval.callHostAfterSeconds', `?siteId=${a.siteId}`);
    expect(forSite.effective).toEqual({ value: 30 });
    expect(forSite.source).toEqual({ scopeType: 'SITE', scopeId: a.siteId });
    expect((await adminItem('approval.callHostAfterSeconds')).effective).toEqual({ value: 90 });
    const svc = t.app.get(ConfigService);
    expect(await svc.resolve('approval.callHostAfterSeconds', { tenantId: a.tenantId })).toBe(90);
    // The other site of the fixture (the foreign gate's) inherits the tenant value.
    const foreign = await t.prisma.gate.findUniqueOrThrow({ where: { id: a.foreignGateId } });
    expect(
      await svc.resolve('approval.callHostAfterSeconds', {
        tenantId: a.tenantId,
        siteId: foreign.siteId,
      }),
    ).toBe(90);
    expect(
      await svc.resolve('approval.callHostAfterSeconds', {
        tenantId: a.tenantId,
        siteId: a.siteId,
        gateId: a.gateId,
      }),
    ).toBe(30);
  });

  it('validates writes', async () => {
    expect((await setKey('no.suchKey', { scopeType: 'TENANT', value: 1 })).body.code).toBe(
      'CONFIG_KEY_UNKNOWN',
    );
    const scope = await setKey('auth.sessionDays', {
      scopeType: 'SITE',
      scopeId: a.siteId,
      value: 3,
    });
    expect([scope.status, scope.body.code]).toEqual([400, 'CONFIG_SCOPE_NOT_ALLOWED']);
    const bad = await setKey('approval.callHostAfterSeconds', {
      scopeType: 'TENANT',
      value: 'soon',
    });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body.details)).toContain('"value');
    const missing = await setKey('approval.callHostAfterSeconds', {
      scopeType: 'SITE',
      scopeId: '00000000-0000-4000-8000-000000000000',
      value: 5,
    });
    expect([missing.status, missing.body.code]).toEqual([404, 'CONFIG_SCOPE_NOT_FOUND']);
    const same = await setKey('approval.callHostAfterSeconds', { scopeType: 'TENANT', value: 90 });
    expect([same.status, same.body.code]).toEqual([409, 'CONFIG_UNCHANGED']);
    expect(
      (await setKey('approval.callHostAfterSeconds', { scopeType: 'TENANT', value: 1 }, guard))
        .status,
    ).toBe(403);
    const badFormat = await setKey('badge.numberFormat', {
      scopeType: 'TENANT',
      value: '{SITE}-{SEQ:4}',
    });
    expect(badFormat.status).toBe(400);
  });

  it('audits and records history for set and reset', async () => {
    const reset = await resetKey('approval.callHostAfterSeconds', {
      scopeType: 'SITE',
      scopeId: a.siteId,
    });
    expect(reset.status).toBe(200);
    expect(
      (await adminItem('approval.callHostAfterSeconds', `?siteId=${a.siteId}`)).effective,
    ).toEqual({ value: 90 });
    const again = await resetKey('approval.callHostAfterSeconds', {
      scopeType: 'SITE',
      scopeId: a.siteId,
    });
    expect([again.status, again.body.code]).toEqual([404, 'CONFIG_OVERRIDE_NOT_FOUND']);
    const rows = await auditRows(t.prisma, a.tenantId);
    const changed = rows.filter((r) => r.action === 'CONFIG.SETTING_CHANGED');
    expect(changed.length).toBeGreaterThanOrEqual(2);
    expect(changed.find((r) => r.reason === 'Busy lobby')).toBeDefined();
    expect(rows.find((r) => r.action === 'CONFIG.SETTING_RESET')).toBeDefined();
    const history = await request(t.http)
      .get(api('/admin/config/history?key=approval.callHostAfterSeconds'))
      .set(bearer(admin));
    expect(history.status).toBe(200);
    const actions = (history.body as ConfigHistoryPage).items.map((i) => i.action);
    expect(actions).toEqual(['DELETED', 'CREATED', 'CREATED']);
  });
});

describe('snapshot', () => {
  it('answers 304 for the current ETag and a new ETag after a change', async () => {
    const first = await snapshot(guard, a.gateId);
    expect(first.status).toBe(200);
    const etag = first.headers.etag as string;
    expect(etag).toMatch(/^"cfg-/);
    expect((await snapshot(guard, a.gateId, etag)).status).toBe(304);
    expect(first.body).toMatchObject({ scope: { siteId: a.siteId, gateId: a.gateId } });
    expect((first.body as ConfigSnapshot).values['branding.appName']).toBe('Vedra Visit');
    expect(
      await setKey('live.pollSeconds', { scopeType: 'TENANT', value: 10 }).then((r) => r.status),
    ).toBe(200);
    const after = await snapshot(guard, a.gateId, etag);
    expect(after.status).toBe(200);
    expect(after.headers.etag).not.toBe(etag);
    expect((after.body as ConfigSnapshot).values['live.pollSeconds']).toBe(10);
  });
});

describe('rollback', () => {
  it('restores an earlier value as a new ROLLED_BACK change', async () => {
    expect(
      (await setKey('approval.callHostAfterSeconds', { scopeType: 'TENANT', value: 120 })).status,
    ).toBe(200);
    const page = await request(t.http)
      .get(api('/admin/config/history?key=approval.callHostAfterSeconds'))
      .set(bearer(admin));
    const items = (page.body as ConfigHistoryPage).items;
    // The TENANT row that set 90.
    const target = items.find(
      (i) => i.scopeType === 'TENANT' && (i.after as { value: number }).value === 90,
    );
    expect(target?.canRollback).toBe(true);
    const short = await request(t.http)
      .post(api('/admin/config/rollback'))
      .set(bearer(admin))
      .send({ historyId: target?.id, reason: 'no' });
    expect(short.status).toBe(400);
    const res = await request(t.http)
      .post(api('/admin/config/rollback'))
      .set(bearer(admin))
      .send({ historyId: target?.id, reason: 'Back to the agreed 90 s' });
    expect(res.status).toBe(200);
    expect(res.body.history).toMatchObject({ action: 'ROLLED_BACK', rollbackOfId: target?.id });
    expect((await adminItem('approval.callHostAfterSeconds')).effective).toEqual({ value: 90 });
    const audit = (await auditRows(t.prisma, a.tenantId)).find(
      (r) => r.action === 'CONFIG.ROLLED_BACK',
    );
    expect(audit?.reason).toBe('Back to the agreed 90 s');
    const missing = await request(t.http)
      .post(api('/admin/config/rollback'))
      .set(bearer(admin))
      .send({ historyId: '00000000-0000-4000-8000-000000000000', reason: 'Nothing here' });
    expect([missing.status, missing.body.code]).toEqual([404, 'CONFIG_HISTORY_NOT_FOUND']);
  });
});

describe('sensitive keys', () => {
  const SECRET = 'whsec-Very-Secret-0123456789';

  it('are encrypted at rest and never returned', async () => {
    const res = await setKey('integrations.webhookSigningSecret', {
      scopeType: 'TENANT',
      value: SECRET,
    });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
    expect(res.body).toMatchObject({ sensitive: true, effective: { isSet: true } });
    const row = await t.prisma.configEntry.findFirstOrThrow({
      where: { tenantId: a.tenantId, key: 'integrations.webhookSigningSecret' },
    });
    expect(row.isEncrypted).toBe(true);
    expect(row.value).toBeNull();
    expect(Buffer.from(row.valueEnc as Uint8Array).toString('utf8')).not.toContain('Very-Secret');
    // The resolver decrypts it for server-side use.
    const svc = t.app.get(ConfigService);
    expect(await svc.resolve('integrations.webhookSigningSecret', { tenantId: a.tenantId })).toBe(
      SECRET,
    );
    // Not in the snapshot, list, history or audit.
    const snap = await snapshot(admin, null);
    expect(Object.keys((snap.body as ConfigSnapshot).values)).not.toContain(
      'integrations.webhookSigningSecret',
    );
    const list = await request(t.http).get(api('/admin/config')).set(bearer(admin));
    expect(JSON.stringify(list.body)).not.toContain(SECRET);
    const history = await request(t.http)
      .get(api('/admin/config/history?key=integrations.webhookSigningSecret'))
      .set(bearer(admin));
    expect(JSON.stringify(history.body)).not.toContain(SECRET);
    const item = (history.body as ConfigHistoryPage).items[0];
    expect(item?.after).toEqual({ value: { encrypted: true } });
    expect(item?.canRollback).toBe(false);
    const audits = await auditRows(t.prisma, a.tenantId);
    // audit_logs.seq is a bigint: serialise it as text.
    expect(
      JSON.stringify(audits, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v)),
    ).not.toContain(SECRET);
    const changes = audits.find(
      (r) => r.action === 'CONFIG.SETTING_CHANGED' && JSON.stringify(r.changes).includes('webhook'),
    );
    expect(JSON.stringify(changes?.changes)).toContain('redacted');
    const rollback = await request(t.http)
      .post(api('/admin/config/rollback'))
      .set(bearer(admin))
      .send({ historyId: item?.id, reason: 'Try to restore a secret' });
    expect([rollback.status, rollback.body.code]).toEqual([400, 'CONFIG_SECRET_NOT_RESTORABLE']);
  });
});

describe('visitor identifier (legacy copy)', () => {
  it('serves tenants.settings until saved through Config Core, then removes it', async () => {
    const legacy = { type: 'CUSTOM', label: 'Staff code', uppercase: true, pattern: '^S\\d{3}$' };
    await t.prisma.tenant.update({
      where: { id: a.tenantId },
      data: { settings: { visitorIdentifier: legacy } },
    });
    t.app.get(ConfigCache).invalidate(a.tenantId);
    const read = await request(t.http).get(api('/settings/visitor-identifier')).set(bearer(guard));
    expect(read.body).toEqual(legacy);
    const same = await request(t.http)
      .put(api('/admin/settings/visitor-identifier'))
      .set(bearer(admin))
      .send(legacy);
    expect([same.status, same.body.code]).toEqual([409, 'SETTING_UNCHANGED']);
    const next = { type: 'MOBILE', label: 'Mobile number' };
    const saved = await request(t.http)
      .put(api('/admin/settings/visitor-identifier'))
      .set(bearer(admin))
      .send(next);
    expect(saved.status).toBe(200);
    const tenant = await t.prisma.tenant.findUniqueOrThrow({ where: { id: a.tenantId } });
    expect((tenant.settings as Record<string, unknown>).visitorIdentifier).toBeUndefined();
    expect(
      await t.prisma.configEntry.count({
        where: { tenantId: a.tenantId, key: 'visitor.identifier' },
      }),
    ).toBe(1);
    expect(
      (await auditRows(t.prisma, a.tenantId)).some(
        (r) => r.action === 'CONFIG.VISITOR_IDENTIFIER_CHANGED',
      ),
    ).toBe(true);
  });
});

describe('auth keys', () => {
  it('password min length comes from auth.password.minLength', async () => {
    expect(
      (await setKey('auth.password.minLength', { scopeType: 'TENANT', value: 14 })).status,
    ).toBe(200);
    const short = await request(t.http)
      .post(api(`/admin/users/${a.guard.id}/password`))
      .set(bearer(admin))
      .send({ password: 'abcdefgh1234' });
    expect(short.status).toBe(400);
    expect(JSON.stringify(short.body.details)).toContain('At least 14 characters');
  });

  it('the growing delay starts at auth.lockout.maxAttempts and is capped by maxDelayMinutes', async () => {
    const user = await addRoleUser(t.prisma, a, 'AUDITOR');
    expect(
      (await setKey('auth.lockout.maxAttempts', { scopeType: 'TENANT', value: 3 })).status,
    ).toBe(200);
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await request(t.http)
        .post(api('/auth/login'))
        .send({ email: user.email, password: 'wrong-pass-1' });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([401, 401, 429]);

    // Cap: 1 minute. A long attack (attempt 20 → 2^17 s uncapped) still waits at most 60 s.
    expect(
      (await setKey('auth.lockout.maxDelayMinutes', { scopeType: 'TENANT', value: 1 })).status,
    ).toBe(200);
    await t.prisma.user.update({
      where: { id: user.id },
      data: { failedLoginCount: 19, lockedUntil: null },
    });
    const capped = await request(t.http)
      .post(api('/auth/login'))
      .send({ email: user.email, password: 'wrong-pass-2' });
    expect(capped.status).toBe(429);
    expect(capped.body.details.retryAfterSeconds).toBe(60);
    // The old key is gone from the registry (renamed by the session_max_age migration).
    expect((await setKey('auth.lockout.minutes', { scopeType: 'TENANT', value: 5 })).status).toBe(
      404,
    );
    await resetKey('auth.lockout.maxDelayMinutes', { scopeType: 'TENANT' });
    await resetKey('auth.lockout.maxAttempts', { scopeType: 'TENANT' });
  });

  it('auth.sessionDays can differ per role (ROLE beats TENANT), at login and on rotation', async () => {
    const guardRow = await t.prisma.user.findUniqueOrThrow({ where: { id: a.guard.id } });
    expect((await setKey('auth.sessionDays', { scopeType: 'TENANT', value: 7 })).status).toBe(200);
    const role = await setKey('auth.sessionDays', {
      scopeType: 'ROLE',
      scopeId: guardRow.roleId,
      value: 30,
      reason: 'Shared gate devices',
    });
    expect(role.status).toBe(200);

    const days = (d: Date) => (d.getTime() - Date.now()) / 86_400_000;
    const newestToken = (userId: string) =>
      t.prisma.refreshToken.findFirstOrThrow({ where: { userId }, orderBy: { createdAt: 'desc' } });

    const guardLogin = await request(t.http)
      .post(api('/auth/login'))
      .send({ email: a.guard.email, password: FIXTURE_PASSWORD });
    expect(guardLogin.status).toBe(200);
    expect(days((await newestToken(a.guard.id)).expiresAt)).toBeCloseTo(30, 0);
    await login(a.admin.email);
    expect(days((await newestToken(a.admin.id)).expiresAt)).toBeCloseTo(7, 0);

    // The expiry slides on rotation, so the refresh resolves the role value again.
    const setCookie = ([] as string[]).concat(guardLogin.headers['set-cookie'] ?? []);
    const refreshCookie = setCookie.find((c) => c.startsWith('eg_refresh='))?.split(';')[0];
    expect(refreshCookie).toBeDefined();
    const rotated = await request(t.http)
      .post(api('/auth/refresh'))
      .set('Cookie', refreshCookie as string);
    expect(rotated.status).toBe(200);
    expect(days((await newestToken(a.guard.id)).expiresAt)).toBeCloseTo(30, 0);

    await resetKey('auth.sessionDays', { scopeType: 'ROLE', scopeId: guardRow.roleId });
  });
});
