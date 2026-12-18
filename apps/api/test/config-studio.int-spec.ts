/**
 * @file test/config-studio.int-spec.ts
 * @module api/test
 *
 * Integration tests of Config Studio (ROADMAP Step 3, ADR-032):
 *   - rule tester: whitelist refuses unknown operators/variables, valid rules evaluate;
 *   - forms Draft → Publish (immutable versions, 409 without draft) and `showIf` parity at
 *     `POST /visits` (hidden required field ignored and dropped, shown one required);
 *   - check-in flows: default fallback, most-specific resolution, scope conflict, guardrails,
 *     draft → publish, rollback, and the visit records the flow id + version;
 *   - badge templates (default handling, print lookup), lookups (PURPOSE item on a visit),
 *     label overrides in the snapshot; every write audited and in config_history;
 *   - badge numbers follow `badge.numberFormat`.
 */
import type {
  CheckinFlow,
  ConfigHistoryPage,
  ConfigSnapshot,
  FormAdmin,
  FormDefinition,
  LookupList,
  VisitSummary,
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
let admin: string;
let guard: string;
let vendor: VisitorType;
let mobileSeq = 200;

const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const STEPS = ['MOBILE', 'TYPE', 'FORM', 'HOST', 'REVIEW'].map((id) => ({ id, required: true }));

async function login(email: string): Promise<string> {
  const res = await request(t.http)
    .post(api('/auth/login'))
    .send({ email, password: FIXTURE_PASSWORD });
  expect(res.status).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

const adminReq = {
  get: (path: string) => request(t.http).get(api(path)).set(bearer(admin)),
  post: (path: string, body: object = {}) =>
    request(t.http).post(api(path)).set(bearer(admin)).send(body),
  put: (path: string, body: object) => request(t.http).put(api(path)).set(bearer(admin)).send(body),
  del: (path: string) => request(t.http).delete(api(path)).set(bearer(admin)),
};

async function currentType(): Promise<VisitorType> {
  const list = await request(t.http).get(api('/visitor-types')).set(bearer(guard));
  const items = (
    Array.isArray(list.body) ? list.body : (list.body as { items: VisitorType[] }).items
  ) as VisitorType[];
  return items.find((v) => v.id === vendor.id) as VisitorType;
}

async function checkIn(customData: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const type = await currentType();
  mobileSeq += 1;
  return request(t.http)
    .post(api('/visits'))
    .set(bearer(guard))
    .set('x-gate-id', a.gateId)
    .send({
      visitorTypeId: type.id,
      fullName: 'Tanvi Bhosale',
      mobile: `9000000${String(mobileSeq).padStart(3, '0')}`,
      hostEmployeeId: a.host.employeeId,
      purpose: 'Delivery',
      customData,
      formVersionId: type.form.versionId,
      consent: true,
      ...extra,
    });
}

beforeAll(async () => {
  t = await createTestApp();
  a = await createTenantFixture(t.prisma);
  [admin, guard] = await Promise.all([login(a.admin.email), login(a.guard.email)]);
  const created = await adminReq.post('/admin/visitor-types', {
    code: 'VENDOR',
    name: 'Vendor',
    color: '#16a34a',
    requiresApproval: false,
    photoRequired: false,
    maxDurationMinutes: 120,
    isActive: true,
    sortOrder: 1,
  });
  expect(created.status).toBe(201);
  vendor = created.body as VisitorType;
});

afterAll(async () => {
  await t.audit.flushAccess();
  await retireFixtures(t.prisma, a);
  await t.app.close();
});

describe('rule tester', () => {
  it('refuses unknown operators and variables, evaluates valid rules', async () => {
    const bad = await adminReq.post('/admin/rules/test', { rule: { eval: ['1'] } });
    expect(bad.status).toBe(200);
    expect(bad.body).toMatchObject({ valid: false, result: null });
    expect(bad.body.issues[0].code).toBe('RULE_UNKNOWN_OPERATOR');
    const unknownVar = await adminReq.post('/admin/rules/test', { rule: { var: 'process.env' } });
    expect(unknownVar.body.issues[0].code).toBe('RULE_UNKNOWN_VARIABLE');
    const ok = await adminReq.post('/admin/rules/test', {
      rule: { '==': [{ var: 'visit.typeCode' }, 'VENDOR'] },
      data: { visit: { typeCode: 'VENDOR' } },
    });
    expect(ok.body).toEqual({ valid: true, issues: [], result: true, matches: true });
    const guardTry = await request(t.http)
      .post(api('/admin/rules/test'))
      .set(bearer(guard))
      .send({ rule: true });
    expect(guardTry.status).toBe(403);
  });
});

describe('forms draft → publish and showIf parity', () => {
  const definition: FormDefinition = {
    fields: [
      { key: 'carriesLaptop', label: 'Carries a laptop', type: 'boolean', required: false },
      {
        key: 'laptopSerial',
        label: 'Laptop serial',
        type: 'text',
        required: true,
        showIf: { '==': [{ var: 'form.carriesLaptop' }, true] },
      },
    ],
    consentText: 'I agree to the site rules and the recording of my visit details.',
  };

  it('saves, publishes and lists versions', async () => {
    const before = await adminReq.get(`/admin/forms/${vendor.id}`);
    expect(before.status).toBe(200);
    expect(before.body as FormAdmin).toMatchObject({ draft: null, published: { version: 1 } });
    expect((await adminReq.post(`/admin/forms/${vendor.id}/publish`)).body.code).toBe(
      'FORM_NO_DRAFT',
    );
    const unknownOp = await adminReq.put(`/admin/forms/${vendor.id}/draft`, {
      definition: { ...definition, fields: [{ ...definition.fields[1], showIf: { eval: [] } }] },
    });
    expect(unknownOp.status).toBe(400);
    const draft = await adminReq.put(`/admin/forms/${vendor.id}/draft`, { definition });
    expect(draft.status).toBe(200);
    expect((draft.body as FormAdmin).draft?.definition.fields).toHaveLength(2);
    // The gate still runs v1 until publish.
    expect((await currentType()).form.version).toBe(1);
    const published = await adminReq.post(`/admin/forms/${vendor.id}/publish`);
    expect(published.status).toBe(200);
    expect(published.body).toMatchObject({ draft: null, published: { version: 2 } });
    const versions = await adminReq.get(`/admin/forms/${vendor.id}/versions`);
    expect(
      (versions.body as { items: Array<{ version: number }> }).items.map((v) => v.version),
    ).toEqual([2, 1]);
    // Discard: save another draft, then drop it.
    expect(
      (
        await adminReq.put(`/admin/forms/${vendor.id}/draft`, {
          definition: { ...definition, fields: [] },
        })
      ).status,
    ).toBe(200);
    expect((await adminReq.del(`/admin/forms/${vendor.id}/draft`)).body.draft).toBeNull();
    expect((await adminReq.del(`/admin/forms/${vendor.id}/draft`)).body.code).toBe('FORM_NO_DRAFT');
    const actions = (await auditRows(t.prisma, a.tenantId)).map((r) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'CONFIG.FORM_DRAFT_SAVED',
        'CONFIG.FORM_PUBLISHED',
        'CONFIG.FORM_DRAFT_DISCARDED',
      ]),
    );
  });

  it('POST /visits ignores hidden fields and requires shown ones', async () => {
    const hidden = await checkIn({ carriesLaptop: false, laptopSerial: 'SHOULD-BE-DROPPED' });
    expect(hidden.status).toBe(201);
    const row = await t.prisma.visit.findUniqueOrThrow({
      where: { id: (hidden.body as VisitSummary).id },
    });
    expect(row.customData).toEqual({ carriesLaptop: false });
    const missing = await checkIn({ carriesLaptop: true });
    expect(missing.status).toBe(400);
    expect(JSON.stringify(missing.body.details)).toContain('customData.laptopSerial');
    expect((await checkIn({ carriesLaptop: true, laptopSerial: 'LT-42' })).status).toBe(201);
  });
});

describe('check-in flows', () => {
  let tenantFlow: CheckinFlow;
  let typeFlow: CheckinFlow;

  it('falls back to the built-in flow, then resolves the most specific one', async () => {
    const none = await request(t.http)
      .get(api('/checkin-flow'))
      .set(bearer(guard))
      .set('x-gate-id', a.gateId);
    expect(none.body).toMatchObject({ flowId: null, version: null });
    const created = await adminReq.post('/admin/checkin-flows', {
      name: 'Default',
      definition: { steps: STEPS },
    });
    expect(created.status).toBe(201);
    tenantFlow = created.body as CheckinFlow;
    const dup = await adminReq.post('/admin/checkin-flows', {
      name: 'Dup',
      definition: { steps: STEPS },
    });
    expect([dup.status, dup.body.code]).toEqual([409, 'FLOW_SCOPE_TAKEN']);
    const invalid = await adminReq.post('/admin/checkin-flows', {
      name: 'Bad',
      visitorTypeId: vendor.id,
      definition: { steps: [{ id: 'REVIEW' }, { id: 'MOBILE' }] },
    });
    expect(invalid.status).toBe(400);
    const typed = await adminReq.post('/admin/checkin-flows', {
      name: 'Vendor at HQ',
      visitorTypeId: vendor.id,
      siteId: a.siteId,
      definition: {
        steps: [...STEPS.slice(0, 2), { id: 'ID_PROOF', required: true }, ...STEPS.slice(2)],
      },
    });
    expect(typed.status).toBe(201);
    typeFlow = typed.body as CheckinFlow;
    const forType = await request(t.http)
      .get(api(`/checkin-flow?visitorTypeId=${vendor.id}`))
      .set(bearer(guard))
      .set('x-gate-id', a.gateId);
    expect(forType.body).toMatchObject({ flowId: typeFlow.id, version: 1 });
    const generic = await request(t.http)
      .get(api('/checkin-flow'))
      .set(bearer(guard))
      .set('x-gate-id', a.gateId);
    expect(generic.body).toMatchObject({ flowId: tenantFlow.id });
  });

  it('records the flow on the visit; publish and rollback bump the version', async () => {
    const visit = await checkIn({ carriesLaptop: false });
    expect(visit.status).toBe(201);
    const row = await t.prisma.visit.findUniqueOrThrow({
      where: { id: (visit.body as VisitSummary).id },
    });
    expect([row.checkinFlowId, row.flowVersion]).toEqual([typeFlow.id, 1]);

    const newDef = {
      steps: [...STEPS.slice(0, 2), { id: 'PHOTO', required: false }, ...STEPS.slice(2)],
    };
    expect(
      (await adminReq.put(`/admin/checkin-flows/${typeFlow.id}/draft`, { definition: newDef }))
        .status,
    ).toBe(200);
    const pub = await adminReq.post(`/admin/checkin-flows/${typeFlow.id}/publish`);
    expect(pub.body).toMatchObject({ version: 2, draftDefinition: null });
    expect((await adminReq.post(`/admin/checkin-flows/${typeFlow.id}/publish`)).body.code).toBe(
      'FLOW_NO_DRAFT',
    );
    const versions = await adminReq.get(`/admin/checkin-flows/${typeFlow.id}/versions`);
    expect(
      (versions.body as { items: Array<{ version: number }> }).items.map((v) => v.version),
    ).toEqual([2, 1]);

    const history = await adminReq.get(
      `/admin/config/history?entity=CheckinFlow&entityId=${typeFlow.id}`,
    );
    const createdRow = (history.body as ConfigHistoryPage).items.find(
      (i) => i.action === 'CREATED',
    );
    expect(createdRow?.canRollback).toBe(true);
    const rb = await adminReq.post('/admin/config/rollback', {
      historyId: createdRow?.id,
      reason: 'ID proof only again',
    });
    expect(rb.status).toBe(200);
    const flows = await adminReq.get('/admin/checkin-flows');
    const after = (flows.body.items as CheckinFlow[]).find((f) => f.id === typeFlow.id);
    expect(after?.version).toBe(3);
    expect(after?.definition.steps.map((s) => s.id)).toContain('ID_PROOF');

    expect(
      (await adminReq.post(`/admin/checkin-flows/${typeFlow.id}/status`, { isActive: false }))
        .status,
    ).toBe(200);
    const fallback = await request(t.http)
      .get(api(`/checkin-flow?visitorTypeId=${vendor.id}`))
      .set(bearer(guard))
      .set('x-gate-id', a.gateId);
    expect(fallback.body.flowId).toBe(tenantFlow.id);
  });
});

describe('badge templates', () => {
  const body = {
    name: 'Compact',
    paper: 'THERMAL_80',
    copies: 1,
    definition: { blocks: [{ type: 'NAME' }, { type: 'BADGE_NO' }, { type: 'QR' }] },
  };

  it('manages the default and serves the print template', async () => {
    const builtIn = await request(t.http).get(api('/badge-template')).set(bearer(guard));
    expect(builtIn.body).toMatchObject({ id: null, version: null });
    const first = await adminReq.post('/admin/badge-templates', body);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ isDefault: true, version: 1 });
    expect((await adminReq.post('/admin/badge-templates', body)).body.code).toBe(
      'BADGE_TEMPLATE_NAME_TAKEN',
    );
    const second = await adminReq.post('/admin/badge-templates', {
      ...body,
      name: 'Large',
      paper: 'A6',
    });
    expect(second.body.isDefault).toBe(false);
    const off = await adminReq.post(`/admin/badge-templates/${first.body.id}/status`, {
      isActive: false,
    });
    expect(off.body.code).toBe('BADGE_TEMPLATE_IS_DEFAULT');
    expect(
      (await adminReq.post(`/admin/badge-templates/${second.body.id}/default`)).body.isDefault,
    ).toBe(true);
    const print = await request(t.http)
      .get(api(`/badge-template?visitorTypeId=${vendor.id}`))
      .set(bearer(guard));
    expect(print.body).toMatchObject({ id: second.body.id, paper: 'A6' });
    const upd = await adminReq.put(`/admin/badge-templates/${second.body.id}`, {
      ...body,
      name: 'Large',
      copies: 2,
    });
    expect(upd.body).toMatchObject({ version: 2, copies: 2 });
    expect(
      (
        await adminReq.put(`/admin/badge-templates/${second.body.id}`, {
          ...body,
          name: 'Large',
          copies: 2,
        })
      ).body.code,
    ).toBe('BADGE_TEMPLATE_UNCHANGED');
  });
});

describe('lookups, labels and badge number format', () => {
  it('a PURPOSE item can be picked at check-in', async () => {
    const list = await adminReq.post('/admin/lookups', { code: 'purpose', name: 'Purpose' });
    expect(list.status).toBe(201);
    expect((list.body as LookupList).code).toBe('PURPOSE');
    const withItem = await adminReq.post(`/admin/lookups/${list.body.id}/items`, {
      code: 'DELIVERY',
      label: 'Delivery',
    });
    expect(withItem.status).toBe(201);
    const item = (withItem.body as LookupList).items?.[0];
    const dupItem = await adminReq.post(`/admin/lookups/${list.body.id}/items`, {
      code: 'DELIVERY',
      label: 'Again',
    });
    expect(dupItem.body.code).toBe('LOOKUP_ITEM_CODE_TAKEN');
    const visit = await checkIn({ carriesLaptop: false }, { purposeItemId: item?.id });
    expect(visit.status).toBe(201);
    const row = await t.prisma.visit.findUniqueOrThrow({
      where: { id: (visit.body as VisitSummary).id },
    });
    expect(row.purposeItemId).toBe(item?.id);
    const bad = await checkIn(
      { carriesLaptop: false },
      { purposeItemId: '00000000-0000-4000-8000-000000000000' },
    );
    expect([bad.status, bad.body.code]).toEqual([400, 'PURPOSE_NOT_FOUND']);
    const snap = await request(t.http).get(api('/config/snapshot')).set(bearer(guard));
    const purpose = (snap.body as ConfigSnapshot).lookups.find((l) => l.code === 'PURPOSE');
    expect(purpose?.items.map((i) => i.code)).toEqual(['DELIVERY']);
  });

  it('label overrides reach the snapshot', async () => {
    const set = await adminReq.put('/admin/labels', {
      locale: 'en',
      key: 'visitor.singular',
      text: 'Guest',
    });
    expect(set.status).toBe(200);
    expect(
      (
        await adminReq.put('/admin/labels', {
          locale: 'en',
          key: 'visitor.singular',
          text: 'Guest',
        })
      ).body.code,
    ).toBe('LABEL_UNCHANGED');
    const snap = await request(t.http).get(api('/config/snapshot')).set(bearer(guard));
    expect((snap.body as ConfigSnapshot).labels.en?.['visitor.singular']).toBe('Guest');
    expect((await adminReq.del('/admin/labels/en/visitor.singular')).status).toBe(204);
    expect((await adminReq.del('/admin/labels/en/visitor.singular')).status).toBe(404);
  });

  it('badge numbers follow badge.numberFormat', async () => {
    const set = await adminReq.put('/admin/config/badge.numberFormat', {
      scopeType: 'SITE',
      scopeId: a.siteId,
      value: 'V/{SITE}/{YYYY}{MM}{DD}/{SEQ:5}',
    });
    expect(set.status).toBe(200);
    const visit = await checkIn({ carriesLaptop: false });
    expect((visit.body as VisitSummary).badgeNo).toMatch(/^V\/[A-Z0-9_-]+\/\d{8}\/\d{5}$/);
  });

  it('audits every studio write and writes config history', async () => {
    const actions = new Set((await auditRows(t.prisma, a.tenantId)).map((r) => r.action));
    for (const action of [
      'CONFIG.FLOW_CREATED',
      'CONFIG.FLOW_DRAFT_SAVED',
      'CONFIG.FLOW_PUBLISHED',
      'CONFIG.FLOW_DEACTIVATED',
      'CONFIG.ROLLED_BACK',
      'CONFIG.BADGE_TEMPLATE_CREATED',
      'CONFIG.BADGE_TEMPLATE_UPDATED',
      'CONFIG.BADGE_TEMPLATE_DEFAULT_CHANGED',
      'CONFIG.LOOKUP_LIST_CREATED',
      'CONFIG.LOOKUP_ITEM_CREATED',
      'CONFIG.LABEL_SET',
      'CONFIG.LABEL_RESET',
    ]) {
      expect(actions.has(action), action).toBe(true);
    }
    const entities = await t.prisma.configHistory.findMany({
      where: { tenantId: a.tenantId },
      select: { entity: true },
      distinct: ['entity'],
    });
    expect(entities.map((e) => e.entity).sort()).toEqual(
      [
        'BadgeTemplate',
        'CheckinFlow',
        'ConfigEntry',
        'Form',
        'LabelOverride',
        'LookupItem',
        'LookupList',
        'VisitorType',
      ].sort(),
    );
  });
});
