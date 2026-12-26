/**
 * @file test/jobs.int-spec.ts
 * @module api/test
 *
 * Integration tests of the DB-backed scheduler and the maintenance jobs (ROADMAP Step 6,
 * ADR-034) plus the smaller Step 6/7 routes, against entrygate_test. Jobs are queued through
 * `POST /admin/jobs/:type/run` (audited SYSTEM.JOB_REQUESTED) and run with
 * `SchedulerService.tick({ asOf })`, the clock pushed forward to reach each retention period:
 *   - scheduler: claim is exactly-once (two ticks, one run), list, unknown type → 400;
 *   - OVERSTAY_SCAN flags once per visit and expected time;
 *   - AUDIT_VERIFY writes a checkpoint;
 *   - RETENTION_PURGE removes an old photo (row kept, purged_at set, bytes deleted);
 *   - VISIT_ANONYMISE wipes a finished visit's answers and the visitor's details (CHECKs hold);
 *   - AUDIT_ARCHIVE writes a signed, verified gzip file + manifest; the chain still verifies;
 *   - HOUSEKEEPING deletes finished tasks;
 *   - audit log `actorId` filter; saved reports CRUD; per-tenant PWA manifest (public).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import type {
  AuditArchiveItem,
  AuditLogPage,
  SavedReport,
  ScheduledTaskItem,
  ScheduledTaskPage,
  VisitSummary,
  VisitorType,
} from '@entrygate/shared';
import sharp from 'sharp';
import request from 'supertest';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadEnv } from '../src/common/config/env.js';
import { SchedulerService } from '../src/modules/scheduler/scheduler.service.js';
import {
  FIXTURE_PASSWORD,
  type TenantFixture,
  type TestApp,
  createTenantFixture,
  createTestApp,
  retireFixtures,
} from './helpers.js';

let t: TestApp;
let a: TenantFixture;
let admin: string;
let guard: string;
let guest: VisitorType;
let scheduler: SchedulerService;
const DAY = 86_400_000;

const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function login(email: string): Promise<string> {
  const res = await request(t.http)
    .post(api('/auth/login'))
    .send({ email, password: FIXTURE_PASSWORD });
  expect(res.status).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

let mobileSeq = 7100000000;
async function checkIn(extra: Record<string, unknown> = {}): Promise<VisitSummary> {
  mobileSeq += 1;
  const res = await request(t.http)
    .post(api('/visits'))
    .set(bearer(guard))
    .set('x-gate-id', a.gateId)
    .send({
      visitorTypeId: guest.id,
      mobile: String(mobileSeq),
      fullName: 'Kiran Rao',
      hostEmployeeId: a.host.employeeId,
      purpose: 'Meeting',
      customData: { company: 'Acme' },
      formVersionId: guest.form.versionId,
      consent: true,
      ...extra,
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as VisitSummary;
}

/** Queues a job through the API and runs due tasks at `now + days`. */
async function runJob(type: string, days = 0): Promise<ScheduledTaskItem> {
  const queued = await request(t.http)
    .post(api(`/admin/jobs/${type}/run`))
    .set(bearer(admin));
  expect(queued.status, JSON.stringify(queued.body)).toBe(202);
  const task = queued.body as ScheduledTaskItem;
  await scheduler.tick({
    asOf: new Date(Date.now() + days * DAY + 1000),
    skipPlan: true,
    tenantId: a.tenantId,
  });
  const row = await t.prisma.scheduledTask.findUniqueOrThrow({ where: { id: task.id } });
  expect(row.status, row.lastError ?? '').toBe('DONE');
  return {
    ...task,
    status: 'DONE',
    result: (row.payload as { result?: Record<string, unknown> }).result ?? null,
  };
}

beforeAll(async () => {
  t = await createTestApp();
  scheduler = t.app.get(SchedulerService);
  a = await createTenantFixture(t.prisma);
  [admin, guard] = await Promise.all([login(a.admin.email), login(a.guard.email)]);
  const res = await request(t.http)
    .post(api('/admin/visitor-types'))
    .set(bearer(admin))
    .send({
      code: 'GUEST',
      name: 'Guest',
      color: '#1677FF',
      requiresApproval: false,
      photoRequired: false,
      maxDurationMinutes: 60,
      isActive: true,
      sortOrder: 1,
    });
  const form = await request(t.http)
    .put(api(`/admin/visitor-types/${(res.body as VisitorType).id}/form`))
    .set(bearer(admin))
    .send({
      definition: {
        consentText: 'I consent.',
        fields: [{ key: 'company', label: 'Company', type: 'text', required: false }],
      },
    });
  guest = form.body as VisitorType;
});

afterAll(async () => {
  await t.audit.flushAccess();
  await retireFixtures(t.prisma, a);
  await t.app.close();
});

describe('scheduler', () => {
  it('runs a queued job once, lists it and audits the request', async () => {
    const queued = await request(t.http)
      .post(api('/admin/jobs/AUDIT_VERIFY/run'))
      .set(bearer(admin));
    expect(queued.status).toBe(202);
    const id = (queued.body as ScheduledTaskItem).id;
    // Two ticks: SKIP LOCKED claim + status change make the second find nothing.
    await Promise.all([
      scheduler.tick({ asOf: new Date(Date.now() + 1000), skipPlan: true, tenantId: a.tenantId }),
      scheduler.tick({ asOf: new Date(Date.now() + 1000), skipPlan: true, tenantId: a.tenantId }),
    ]);
    const row = await t.prisma.scheduledTask.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ status: 'DONE', attempts: 1 });
    expect(await t.prisma.auditCheckpoint.count({ where: { tenantId: a.tenantId } })).toBe(1);
    const list = await request(t.http).get(api('/admin/jobs?type=AUDIT_VERIFY')).set(bearer(admin));
    const page = list.body as ScheduledTaskPage;
    expect(page.items[0]).toMatchObject({ id, status: 'DONE' });
    expect(page.scheduler.running).toBe(false);
    const audit = await t.prisma.auditLog.findFirst({
      where: { tenantId: a.tenantId, action: 'SYSTEM.JOB_REQUESTED', entityId: id },
    });
    expect(audit?.actorUserId).toBe(a.admin.id);
  });

  it('refuses unknown job types and gate users', async () => {
    expect(
      (await request(t.http).post(api('/admin/jobs/NOPE/run')).set(bearer(admin))).status,
    ).toBe(400);
    expect(
      (await request(t.http).post(api('/admin/jobs/HOUSEKEEPING/run')).set(bearer(admin))).status,
    ).toBe(400);
    expect(
      (await request(t.http).post(api('/admin/jobs/AUDIT_VERIFY/run')).set(bearer(guard))).status,
    ).toBe(403);
  });

  it('an audit.view-only user may verify but not purge or anonymise', async () => {
    // A custom auditor role; the user reuses the admin's hash (same fixture password).
    const roleId = uuidv7();
    await t.prisma.role.create({
      data: { id: roleId, tenantId: a.tenantId, code: 'JOB_AUDITOR', name: 'Job auditor' },
    });
    await t.prisma.rolePermission.create({
      data: { tenantId: a.tenantId, roleId, permission: 'audit.view' },
    });
    const adminRow = await t.prisma.user.findUniqueOrThrow({ where: { id: a.admin.id } });
    const email = `job-auditor@${a.slug}.test`;
    await t.prisma.user.create({
      data: {
        id: uuidv7(),
        tenantId: a.tenantId,
        name: 'Job Auditor',
        email,
        passwordHash: adminRow.passwordHash,
        roleId,
        siteIds: [a.siteId],
      },
    });
    const auditor = await login(email);
    expect(
      (await request(t.http).post(api('/admin/jobs/AUDIT_VERIFY/run')).set(bearer(auditor))).status,
    ).toBe(202);
    for (const type of ['RETENTION_PURGE', 'VISIT_ANONYMISE']) {
      expect(
        (
          await request(t.http)
            .post(api(`/admin/jobs/${type}/run`))
            .set(bearer(auditor))
        ).status,
      ).toBe(403);
    }
  });
});

describe('overstay scan', () => {
  it('flags an overstaying visit once per expected time', async () => {
    const v = await checkIn();
    await t.prisma.visit.update({
      where: { id: v.id },
      data: { expectedOutAt: new Date(Date.now() - 30 * 60_000) },
    });
    const first = await runJob('OVERSTAY_SCAN');
    expect(first.result).toMatchObject({ flagged: 1 });
    const again = await runJob('OVERSTAY_SCAN');
    expect(again.result).toMatchObject({ flagged: 0 });
    const rows = await t.prisma.auditLog.findMany({
      where: { tenantId: a.tenantId, action: 'VISIT.OVERSTAY_FLAGGED', entityId: v.id },
    });
    expect(rows).toHaveLength(1);
    // Close it so the retention tests see only finished visits of this tenant.
    await request(t.http).post(api('/visits/checkout')).set(bearer(guard)).send({ visitId: v.id });
  });
});

describe('maximum stay switched off (ADR-065)', () => {
  /** Saves the GUEST type with the maximum stay on or off; the minutes stay as they were. */
  async function setMaxStay(maxStayEnabled: boolean): Promise<VisitorType> {
    const { code, name, color, requiresApproval, photoRequired, maxDurationMinutes } = guest;
    const res = await request(t.http)
      .put(api(`/admin/visitor-types/${guest.id}`))
      .set(bearer(admin))
      .send({
        ...{ code, name, color, requiresApproval, photoRequired, maxDurationMinutes },
        maxStayEnabled,
        isActive: true,
        sortOrder: 1,
      });
    expect(res.status).toBe(200);
    return res.body as VisitorType;
  }

  it('admits without an expected time, never flags it, and audits the switch', async () => {
    expect(await setMaxStay(false)).toMatchObject({ maxStayEnabled: false, maxDurationMinutes: 60 });
    const v = await checkIn();
    const row = await t.prisma.visit.findUniqueOrThrow({ where: { id: v.id } });
    expect(row).toMatchObject({ status: 'CHECKED_IN', expectedOutAt: null });
    // Long ago, so only the missing limit keeps the scan from flagging it.
    await t.prisma.visit.update({
      where: { id: v.id },
      data: { checkInAt: new Date(Date.now() - 48 * 3_600_000) },
    });
    expect((await runJob('OVERSTAY_SCAN')).result).toMatchObject({ flagged: 0 });
    const audit = await t.prisma.auditLog.findFirst({
      where: { tenantId: a.tenantId, action: 'CONFIG.VISITOR_TYPE_UPDATED', entityId: guest.id },
    });
    expect(audit?.changes).toEqual([{ field: 'maxStayEnabled', from: true, to: false }]);
    await request(t.http).post(api('/visits/checkout')).set(bearer(guard)).send({ visitId: v.id });

    // On again: the kept 60 minutes apply to the next visit.
    await setMaxStay(true);
    const next = await checkIn();
    const limited = await t.prisma.visit.findUniqueOrThrow({ where: { id: next.id } });
    expect(limited.expectedOutAt!.getTime() - limited.checkInAt!.getTime()).toBe(60 * 60_000);
    await request(t.http)
      .post(api('/visits/checkout'))
      .set(bearer(guard))
      .send({ visitId: next.id });
  });
});

describe('retention and anonymisation', () => {
  let photoVisit: VisitSummary;
  let filePath: string;

  it('purges a photo past retention.imageDays', async () => {
    const png = await sharp({
      create: { width: 200, height: 200, channels: 3, background: { r: 1, g: 2, b: 3 } },
    })
      .png()
      .toBuffer();
    const up = await request(t.http)
      .post(api('/files?kind=VISITOR_PHOTO'))
      .set(bearer(guard))
      .attach('file', png, { filename: 'p.png', contentType: 'image/png' });
    expect(up.status).toBe(201);
    const fileId = (up.body as { id: string }).id;
    photoVisit = await checkIn({ photoFileId: fileId });
    const file = await t.prisma.storedFile.findUniqueOrThrow({ where: { id: fileId } });
    filePath = path.resolve(loadEnv().UPLOAD_DIR, file.path);
    expect(existsSync(filePath)).toBe(true);

    const early = await runJob('RETENTION_PURGE', 10);
    expect(early.result).toMatchObject({ purged: 0 });
    const late = await runJob('RETENTION_PURGE', 100);
    expect(late.result).toMatchObject({ purged: 1 });
    const after = await t.prisma.storedFile.findUniqueOrThrow({ where: { id: fileId } });
    expect(after.purgedAt).not.toBeNull();
    expect(existsSync(filePath)).toBe(false);
    const visit = await t.prisma.visit.findUniqueOrThrow({ where: { id: photoVisit.id } });
    expect(visit.photoFileId).toBeNull();
    const audit = await t.prisma.auditLog.findFirst({
      where: { tenantId: a.tenantId, action: 'SYSTEM.RETENTION_PURGED' },
    });
    expect(audit?.meta).toMatchObject({ files: 1 });
  });

  it('anonymises finished visits and their visitors past retention.visitAnonymiseDays', async () => {
    await request(t.http)
      .post(api('/visits/checkout'))
      .set(bearer(guard))
      .send({ visitId: photoVisit.id });
    const open = await checkIn();
    const res = await runJob('VISIT_ANONYMISE', 400);
    expect((res.result as { visits: number }).visits).toBeGreaterThanOrEqual(2);
    const v = await t.prisma.visit.findUniqueOrThrow({
      where: { id: photoVisit.id },
      include: { visitor: true },
    });
    expect(v.anonymisedAt).not.toBeNull();
    expect(v.customData).toEqual({});
    expect(v.visitor).toMatchObject({
      fullName: '',
      mobile: '',
      identifierValue: `ANON:${v.visitorId}`,
    });
    // A visit still inside is never anonymised, whatever its age.
    const still = await t.prisma.visit.findUniqueOrThrow({
      where: { id: open.id },
      include: { visitor: true },
    });
    expect(still.anonymisedAt).toBeNull();
    expect(still.visitor.fullName).toBe('Kiran Rao');
    const audit = await t.prisma.auditLog.findMany({
      where: { tenantId: a.tenantId, action: 'SYSTEM.VISITS_ANONYMISED' },
    });
    expect(audit.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(audit.map((r) => [r.changes, r.meta, r.entityLabel]))).not.toContain(
      'Kiran',
    );
  });
});

describe('audit archive', () => {
  it('exports the old range to a signed file without breaking verification', async () => {
    const res = await runJob('AUDIT_ARCHIVE', 4 * 366);
    const result = res.result as { archived: number; toSeq: string };
    expect(result.archived).toBeGreaterThan(10);
    const list = await request(t.http).get(api('/admin/audit-archives')).set(bearer(admin));
    const archive = (list.body as { items: AuditArchiveItem[] }).items[0];
    expect(archive).toMatchObject({ fromSeq: '1', toSeq: result.toSeq, rowCount: result.archived });
    const file = path.resolve(loadEnv().AUDIT_ARCHIVE_DIR, archive?.filePath ?? 'missing');
    const bytes = readFileSync(file);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(archive?.fileSha256);
    const lines = gunzipSync(bytes).toString('utf8').trim().split('\n');
    expect(lines).toHaveLength(result.archived);
    expect((JSON.parse(lines.at(-1) ?? '{}') as { hash: string }).hash).toBe(archive?.lastHash);
    // Audit rows are never deleted: the full chain still verifies from seq 1.
    const check = await t.audit.verifyChain(a.tenantId);
    expect(check.status).toBe('OK');
    // Nothing new is old enough yet: the next run archives nothing.
    const next = await runJob('AUDIT_ARCHIVE', 0);
    expect(next.result).toMatchObject({ archived: 0 });
    expect(
      (await request(t.http).get(api('/admin/audit-archives')).set(bearer(guard))).status,
    ).toBe(403);
  });
});

describe('housekeeping', () => {
  it('deletes finished tasks after a week', async () => {
    const before = await t.prisma.scheduledTask.count({
      where: { tenantId: a.tenantId, status: 'DONE' },
    });
    expect(before).toBeGreaterThan(3);
    // HOUSEKEEPING is planned nightly (not a manual job); run its handler through a task.
    await t.prisma.scheduledTask.create({
      data: {
        id: uuidv7(),
        tenantId: a.tenantId,
        type: 'HOUSEKEEPING',
        runAt: new Date(),
        maxAttempts: 1,
      },
    });
    await scheduler.tick({
      asOf: new Date(Date.now() + 8 * DAY),
      skipPlan: true,
      tenantId: a.tenantId,
    });
    const left = await t.prisma.scheduledTask.findMany({ where: { tenantId: a.tenantId } });
    // Only the housekeeping task itself (finished just now) is left.
    expect(left.map((x) => x.type)).toEqual(['HOUSEKEEPING']);
  });
});

describe('audit log actor filter', () => {
  it('returns only the chosen user’s records', async () => {
    const res = await request(t.http)
      .get(api(`/audit/logs?actorId=${a.guard.id}&limit=100`))
      .set(bearer(admin));
    expect(res.status).toBe(200);
    const items = (res.body as AuditLogPage).items;
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i.actorName === 'Test Guard')).toBe(true);
    expect(
      (await request(t.http).get(api('/audit/logs?actorId=not-a-uuid')).set(bearer(admin))).status,
    ).toBe(400);
  });
});

describe('saved reports', () => {
  let report: SavedReport;
  const body = {
    name: 'Weekly vendors',
    definition: { report: 'VISITS', range: { lastDays: 7 }, filters: { status: 'CHECKED_OUT' } },
  };

  it('creates, lists, updates and deletes, audited', async () => {
    const created = await request(t.http).post(api('/reports/saved')).set(bearer(admin)).send(body);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    report = created.body as SavedReport;
    expect(report).toMatchObject({ canEdit: true, tenantWide: false, ownerName: 'Test Admin' });
    expect(
      (await request(t.http).post(api('/reports/saved')).set(bearer(admin)).send(body)).status,
    ).toBe(409);
    const updated = await request(t.http)
      .put(api(`/reports/saved/${report.id}`))
      .set(bearer(admin))
      .send({ ...body, name: 'Weekly vendors (all)', tenantWide: true });
    expect(updated.status).toBe(200);
    expect((updated.body as SavedReport).tenantWide).toBe(true);
    const list = await request(t.http).get(api('/reports/saved')).set(bearer(admin));
    expect((list.body as { items: SavedReport[] }).items.map((r) => r.name)).toEqual([
      'Weekly vendors (all)',
    ]);
    const del = await request(t.http)
      .delete(api(`/reports/saved/${report.id}`))
      .set(bearer(admin));
    expect(del.status).toBe(204);
    const actions = (
      await t.prisma.auditLog.findMany({ where: { tenantId: a.tenantId, entityId: report.id } })
    ).map((r) => r.action);
    expect(actions).toEqual([
      'ADMIN.SAVED_REPORT_CREATED',
      'ADMIN.SAVED_REPORT_UPDATED',
      'ADMIN.SAVED_REPORT_DELETED',
    ]);
  });

  it('needs report.view', async () => {
    expect((await request(t.http).get(api('/reports/saved')).set(bearer(guard))).status).toBe(403);
  });
});

describe('PWA manifest', () => {
  it('serves the tenant branding without sign-in', async () => {
    await request(t.http)
      .put(api('/admin/config/branding.appName'))
      .set(bearer(admin))
      .send({ scopeType: 'TENANT', value: 'Acme Visitors' });
    const res = await request(t.http).get(api(`/pwa/manifest.webmanifest?tenant=${a.slug}`));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/manifest+json');
    expect(res.body).toMatchObject({ name: 'Acme Visitors', start_url: `/?tenant=${a.slug}` });
  });

  it('answers unknown tenants with the product default (no tenant probing)', async () => {
    const res = await request(t.http).get(api('/pwa/manifest.webmanifest?tenant=no-such-tenant'));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Vedra Visit', start_url: '/' });
  });
});
