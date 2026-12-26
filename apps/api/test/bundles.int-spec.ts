/**
 * @file test/bundles.int-spec.ts
 * @module api/test
 *
 * Integration tests of config export / import and industry presets (ROADMAP Step 7, ADR-034)
 * against entrygate_test:
 *   - presets list; dry run plans CREATE items and writes nothing (no audit, no rows);
 *   - applying a preset creates types (with published forms), policies (linked by name),
 *     lookups and settings in one transaction with CONFIG.PRESET_APPLIED + config_history;
 *   - re-applying is all UNCHANGED and records nothing;
 *   - export from tenant A → import into tenant B (dry run, then apply) reproduces the config;
 *   - invalid bundles → 400 BUNDLE_INVALID; a missing reference → 400 BUNDLE_REFERENCE_MISSING;
 *   - config.manage only.
 */
import type {
  BundleImportResult,
  ConfigBundle,
  PresetSummary,
  VisitorType,
} from '@entrygate/shared';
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
let a: TenantFixture;
let b: TenantFixture;
let adminA: string;
let adminB: string;
let guardA: string;

const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function login(email: string): Promise<string> {
  const res = await request(t.http)
    .post(api('/auth/login'))
    .send({ email, password: FIXTURE_PASSWORD });
  expect(res.status).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

beforeAll(async () => {
  t = await createTestApp();
  a = await createTenantFixture(t.prisma);
  b = await createTenantFixture(t.prisma);
  [adminA, adminB, guardA] = await Promise.all([
    login(a.admin.email),
    login(b.admin.email),
    login(a.guard.email),
  ]);
});

afterAll(async () => {
  await t.audit.flushAccess();
  await retireFixtures(t.prisma, a, b);
  await t.app.close();
});

describe('presets', () => {
  it('lists the built-in presets', async () => {
    const res = await request(t.http).get(api('/admin/presets')).set(bearer(adminA));
    expect(res.status).toBe(200);
    const items = (res.body as { items: PresetSummary[] }).items;
    expect(items.map((p) => p.code)).toEqual(['office', 'factory', 'hospital']);
    expect(items[0]?.visitorTypes).toContain('GUEST');
    expect((await request(t.http).get(api('/admin/presets')).set(bearer(guardA))).status).toBe(403);
  });

  it('dry run plans without writing', async () => {
    const before = (await auditRows(t.prisma, a.tenantId)).length;
    const res = await request(t.http)
      .post(api('/admin/presets/office/apply'))
      .set(bearer(adminA))
      .send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const plan = res.body as BundleImportResult;
    expect(plan.dryRun).toBe(true);
    expect(plan.counts.create).toBeGreaterThan(5);
    expect(plan.items.find((i) => i.section === 'visitorTypes' && i.key === 'GUEST')?.action).toBe(
      'CREATE',
    );
    expect(await t.prisma.visitorType.count({ where: { tenantId: a.tenantId } })).toBe(0);
    expect((await auditRows(t.prisma, a.tenantId)).length).toBe(before);
  });

  it('applies in one transaction, audited once, and links policies by name', async () => {
    const res = await request(t.http)
      .post(api('/admin/presets/office/apply'))
      .set(bearer(adminA))
      .send({ dryRun: false });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const result = res.body as BundleImportResult;
    expect(result.dryRun).toBe(false);
    const types = await request(t.http).get(api('/admin/visitor-types')).set(bearer(adminA));
    const guest = (types.body as VisitorType[]).find((x) => x.code === 'GUEST');
    expect(guest?.form.definition.fields.map((f) => f.key)).toEqual(['company']);
    const row = await t.prisma.visitorType.findFirst({
      where: { tenantId: a.tenantId, code: 'GUEST' },
      include: { approvalPolicy: true },
    });
    expect(row?.approvalPolicy?.name).toBe('Host approval');
    const applied = (await auditRows(t.prisma, a.tenantId)).filter(
      (r) => r.action === 'CONFIG.PRESET_APPLIED',
    );
    expect(applied).toHaveLength(1);
    expect(applied[0]?.meta).toMatchObject({ create: result.counts.create });
    const history = await t.prisma.configHistory.findFirst({
      where: { tenantId: a.tenantId, entity: 'Bundle' },
    });
    expect(history?.entityId).toBe('preset:office');
    const grace = await t.prisma.configEntry.findFirst({
      where: { tenantId: a.tenantId, key: 'visit.overstayGraceMinutes' },
    });
    expect(grace?.value).toBe(15);
  });

  it('re-applying changes nothing and records nothing', async () => {
    const before = (await auditRows(t.prisma, a.tenantId)).length;
    const res = await request(t.http)
      .post(api('/admin/presets/office/apply'))
      .set(bearer(adminA))
      .send({ dryRun: false });
    const result = res.body as BundleImportResult;
    expect(result.counts).toMatchObject({ create: 0, update: 0 });
    expect((await auditRows(t.prisma, a.tenantId)).length).toBe(before);
  });

  it('unknown preset → 404', async () => {
    const res = await request(t.http)
      .post(api('/admin/presets/space-station/apply'))
      .set(bearer(adminA))
      .send({});
    expect(res.status).toBe(404);
  });
});

describe('export and import', () => {
  let bundle: ConfigBundle;

  it('exports the portable configuration, audited', async () => {
    await request(t.http)
      .put(api('/admin/labels'))
      .set(bearer(adminA))
      .send({ locale: 'en', key: 'visitor.singular', text: 'Guest' });
    const res = await request(t.http).get(api('/admin/config/export')).set(bearer(adminA));
    expect(res.status).toBe(200);
    bundle = res.body as ConfigBundle;
    expect(bundle.format).toBe('entrygate.config-bundle');
    expect(bundle.visitorTypes.map((x) => x.code).sort()).toEqual([
      'DELIVERY',
      'GUEST',
      'INTERVIEW',
      'VENDOR',
    ]);
    expect(bundle.labels).toEqual([{ locale: 'en', key: 'visitor.singular', text: 'Guest' }]);
    // No row ids of tenant A travel in the bundle.
    expect(JSON.stringify(bundle)).not.toContain(a.tenantId);
    const audit = (await auditRows(t.prisma, a.tenantId)).filter(
      (r) => r.action === 'CONFIG.BUNDLE_EXPORTED',
    );
    expect(audit).toHaveLength(1);
  });

  it('imports into another tenant: dry run, then apply', async () => {
    const dry = await request(t.http)
      .post(api('/admin/config/import'))
      .set(bearer(adminB))
      .send({ bundle });
    expect(dry.status, JSON.stringify(dry.body)).toBe(200);
    expect((dry.body as BundleImportResult).dryRun).toBe(true);
    expect(await t.prisma.visitorType.count({ where: { tenantId: b.tenantId } })).toBe(0);

    const applied = await request(t.http)
      .post(api('/admin/config/import'))
      .set(bearer(adminB))
      .send({ bundle, dryRun: false });
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect(await t.prisma.visitorType.count({ where: { tenantId: b.tenantId } })).toBe(4);
    const label = await t.prisma.labelOverride.findFirst({
      where: { tenantId: b.tenantId, key: 'visitor.singular' },
    });
    expect(label?.text).toBe('Guest');
    const actions = (await auditRows(t.prisma, b.tenantId)).map((r) => r.action);
    expect(actions.filter((x) => x === 'CONFIG.BUNDLE_IMPORTED')).toHaveLength(1);

    // Round trip: tenant B's export now plans as all-unchanged in tenant A.
    const exportB = (await request(t.http).get(api('/admin/config/export')).set(bearer(adminB)))
      .body as ConfigBundle;
    const back = await request(t.http)
      .post(api('/admin/config/import'))
      .set(bearer(adminA))
      .send({ bundle: exportB });
    const plan = back.body as BundleImportResult;
    expect(
      plan.counts.create + plan.counts.update,
      JSON.stringify(plan.items.filter((i) => i.action !== 'UNCHANGED')),
    ).toBe(0);
  });

  it('plans an UPDATE with the changed field names', async () => {
    const changed = {
      ...bundle,
      visitorTypes: bundle.visitorTypes.map((x) =>
        x.code === 'VENDOR' ? { ...x, maxDurationMinutes: 120 } : x,
      ),
    };
    const res = await request(t.http)
      .post(api('/admin/config/import'))
      .set(bearer(adminB))
      .send({ bundle: changed });
    const item = (res.body as BundleImportResult).items.find(
      (i) => i.section === 'visitorTypes' && i.key === 'VENDOR',
    );
    expect(item).toEqual({
      section: 'visitorTypes',
      key: 'VENDOR',
      action: 'UPDATE',
      fields: ['maxDurationMinutes'],
    });
  });

  it('refuses invalid bundles and missing references', async () => {
    const bad = await request(t.http)
      .post(api('/admin/config/import'))
      .set(bearer(adminB))
      .send({ bundle: { format: 'x' } });
    expect(bad.status).toBe(400);
    expect((bad.body as { code: string }).code).toBe('BUNDLE_INVALID');
    const badValue = await request(t.http)
      .post(api('/admin/config/import'))
      .set(bearer(adminB))
      .send({
        bundle: { ...bundle, settings: [{ key: 'visit.overstayGraceMinutes', value: 9999 }] },
      });
    expect((badValue.body as { code: string }).code).toBe('BUNDLE_INVALID');
    const missing = await request(t.http)
      .post(api('/admin/config/import'))
      .set(bearer(adminB))
      .send({
        bundle: {
          format: 'entrygate.config-bundle',
          version: 1,
          visitorTypes: [
            { code: 'NEWTYPE', name: 'New', color: '#123456', approvalPolicy: 'No such policy' },
          ],
        },
      });
    expect(missing.status).toBe(400);
    expect((missing.body as { code: string }).code).toBe('BUNDLE_REFERENCE_MISSING');
  });

  it(
    'imports a very large bundle (longer than the default 5 s transaction)',
    { timeout: 240_000 },
    async () => {
      const labels = Array.from({ length: 5000 }, (_, i) => ({
        locale: 'en',
        key: `bulk.item${i}`,
        text: `Text ${i}`,
      }));
      const large = { format: 'entrygate.config-bundle', version: 1, labels };
      const run = async (dryRun: boolean) => {
        const res = await request(t.http)
          .post(api('/admin/config/import'))
          .set(bearer(adminB))
          .send({ bundle: large, dryRun });
        expect(res.status, JSON.stringify(res.body).slice(0, 500)).toBe(200);
        return (res.body as BundleImportResult).counts;
      };
      expect(await run(true)).toMatchObject({ create: 5000 });
      expect(await run(false)).toMatchObject({ create: 5000 });
      expect(await run(true)).toMatchObject({ create: 0, update: 0 });
    },
  );
});
