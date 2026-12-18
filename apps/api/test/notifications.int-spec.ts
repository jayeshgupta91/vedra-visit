/**
 * @file test/notifications.int-spec.ts
 * @module api/test
 *
 * Integration tests of the notification router, ladder, outbox sender, inbox and Web Push
 * device registry (ROADMAP Step 5, ADR-034) against entrygate_test:
 *   - admin rule APPROVAL_REQUESTED → HOST: IN_APP + PUSH at once, IN_APP again after 2 min,
 *     stopWhen APPROVAL_DECIDED; rows hold ids/codes only (no personal data);
 *   - the sender delivers IN_APP, skips PUSH without VAPID keys, sends PUSH through a fake
 *     transport when enabled, and forgets a device the push service reports gone (audited);
 *   - the ladder's later rung is cancelled when the host decides;
 *   - rows orphaned in SENDING are released (retry, or FAILED + audit when out of attempts);
 *   - inbox list / mark read / read all (audited NOTIFY.MARKED_READ);
 *   - push subscribe (allow-list) / list / unsubscribe, audited NOTIFY.DEVICE_*;
 *   - templates and channels admin (audited CONFIG.*).
 */
import { randomUUID } from 'node:crypto';
import type {
  NotificationPage,
  NotificationRule,
  PushDevice,
  VisitSummary,
  VisitorType,
} from '@entrygate/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NotificationSender } from '../src/modules/notifications/notification-sender.service.js';
import {
  type PushOutcome,
  PushService,
  type PushTarget,
} from '../src/modules/notifications/push.service.js';
import { SchedulerService } from '../src/modules/scheduler/scheduler.service.js';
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
let host: string;
let vendor: VisitorType;
let sender: NotificationSender;
let push: PushService;
let scheduler: SchedulerService;
const sent: Array<{ target: PushTarget; payload: Record<string, unknown> }> = [];
let nextOutcome: PushOutcome = { ok: true };

const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/test-device-1';
const KEYS = { p256dh: `B${'A'.repeat(86)}`, auth: 'abcdefghijklmnopqrstuv' };

async function login(email: string): Promise<string> {
  const res = await request(t.http)
    .post(api('/auth/login'))
    .send({ email, password: FIXTURE_PASSWORD });
  expect(res.status).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

let mobileSeq = 8100000000;
async function checkIn(): Promise<VisitSummary> {
  mobileSeq += 1;
  const res = await request(t.http)
    .post(api('/visits'))
    .set(bearer(guard))
    .set('x-gate-id', a.gateId)
    .send({
      visitorTypeId: vendor.id,
      mobile: String(mobileSeq),
      fullName: 'Meera Pillai',
      hostEmployeeId: a.host.employeeId,
      purpose: 'Meeting',
      customData: {},
      formVersionId: vendor.form.versionId,
      consent: true,
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as VisitSummary;
}

beforeAll(async () => {
  t = await createTestApp();
  sender = t.app.get(NotificationSender);
  push = t.app.get(PushService);
  scheduler = t.app.get(SchedulerService);
  push.setTransport({
    send: (target, payload) => {
      sent.push({ target, payload: JSON.parse(payload) as Record<string, unknown> });
      return Promise.resolve(nextOutcome);
    },
  });
  a = await createTenantFixture(t.prisma);
  [admin, guard] = await Promise.all([login(a.admin.email), login(a.guard.email)]);
  const hostLogin = await request(t.http)
    .post(api('/auth/login'))
    .send({ login: a.host.email, password: FIXTURE_PASSWORD });
  host = (hostLogin.body as { accessToken: string }).accessToken;
  const res = await request(t.http)
    .post(api('/admin/visitor-types'))
    .set(bearer(admin))
    .send({
      code: 'VENDOR',
      name: 'Vendor',
      color: '#FA8C16',
      requiresApproval: true,
      photoRequired: false,
      maxDurationMinutes: 60,
      isActive: true,
      sortOrder: 1,
    });
  vendor = res.body as VisitorType;
});

afterAll(async () => {
  await t.audit.flushAccess();
  await retireFixtures(t.prisma, a);
  await t.app.close();
});

describe('rules, templates and channels admin', () => {
  it('creates a ladder rule, audited', async () => {
    const res = await request(t.http)
      .post(api('/admin/notification-rules'))
      .set(bearer(admin))
      .send({
        name: 'Ask the host',
        event: 'APPROVAL_REQUESTED',
        recipient: 'HOST',
        definition: {
          ladder: [
            { afterMinutes: 0, channels: ['IN_APP', 'PUSH'] },
            { afterMinutes: 2, channels: ['IN_APP'] },
          ],
          stopWhen: 'APPROVAL_DECIDED',
        },
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((res.body as NotificationRule).isActive).toBe(true);
    const bad = await request(t.http)
      .post(api('/admin/notification-rules'))
      .set(bearer(admin))
      .send({
        name: 'Bad',
        event: 'OVERSTAY',
        recipient: 'HOST',
        definition: { ladder: [{ afterMinutes: 0 }] },
      });
    expect(bad.status).toBe(400);
  });

  it('sets a template (unknown placeholders refused) and updates a channel', async () => {
    const bad = await request(t.http)
      .put(api('/admin/notification-templates'))
      .set(bearer(admin))
      .send({
        event: 'APPROVAL_REQUESTED',
        channel: 'IN_APP',
        locale: 'en',
        title: 'Hi {{visitorName}}',
        body: 'x',
      });
    expect(bad.status).toBe(400);
    const ok = await request(t.http)
      .put(api('/admin/notification-templates'))
      .set(bearer(admin))
      .send({
        event: 'APPROVAL_REQUESTED',
        channel: 'IN_APP',
        locale: 'en',
        title: '{{visitorType}} waiting',
        body: 'At {{gate}}',
      });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const ch = await request(t.http)
      .put(api('/admin/channels/CONSOLE'))
      .set(bearer(admin))
      .send({ isEnabled: false });
    expect(ch.status, JSON.stringify(ch.body)).toBe(200);
    const actions = (await auditRows(t.prisma, a.tenantId)).map((r) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'CONFIG.NOTIFICATION_RULE_CREATED',
        'CONFIG.NOTIFICATION_TEMPLATE_SET',
        'CONFIG.CHANNEL_UPDATED',
      ]),
    );
  });
});

describe('push devices', () => {
  it('refuses endpoints outside the push services', async () => {
    const res = await request(t.http)
      .post(api('/push/subscriptions'))
      .set(bearer(host))
      .send({ endpoint: 'https://attacker.example.com/collect', keys: KEYS });
    expect(res.status).toBe(400);
  });

  it('registers, lists and audits a device (endpoint never returned)', async () => {
    const res = await request(t.http)
      .post(api('/push/subscriptions'))
      .set(bearer(host))
      .set('user-agent', 'TestBrowser/1.0')
      .send({ endpoint: ENDPOINT, keys: KEYS, deviceId: 'phone-1' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const list = await request(t.http).get(api('/push/subscriptions')).set(bearer(host));
    const items = (list.body as { items: PushDevice[] }).items;
    expect(items).toHaveLength(1);
    expect(JSON.stringify(items)).not.toContain('fcm.googleapis.com/fcm/send');
    const row = await t.prisma.auditLog.findFirst({
      where: { tenantId: a.tenantId, action: 'NOTIFY.DEVICE_SUBSCRIBED' },
    });
    expect(JSON.stringify(row?.meta)).not.toContain('test-device-1');
  });

  it('reports push as off without VAPID keys', async () => {
    const res = await request(t.http).get(api('/push/public-key')).set(bearer(host));
    expect(res.body).toEqual({ enabled: false, publicKey: null });
    const test = await request(t.http).post(api('/push/test')).set(bearer(host));
    expect(test.status).toBe(409);
  });
});

describe('router, ladder and sender', () => {
  let visit: VisitSummary;

  it('writes IN_APP + PUSH rows at once and schedules the next rung', async () => {
    visit = await checkIn();
    expect(visit.status).toBe('PENDING_APPROVAL');
    const rows = await t.prisma.notification.findMany({
      where: { tenantId: a.tenantId, visitId: visit.id },
    });
    expect(rows.map((r) => r.channel).sort()).toEqual(['IN_APP', 'PUSH']);
    expect(rows.every((r) => r.recipientUserId === a.host.id && r.status === 'PENDING')).toBe(true);
    // Ids and codes only: no visitor name or mobile in the outbox.
    expect(JSON.stringify(rows.map((r) => r.payload))).not.toMatch(/Meera|8100/);
    const ladder = await t.prisma.scheduledTask.findMany({
      where: {
        tenantId: a.tenantId,
        type: 'NOTIFY_LADDER_STEP',
        dedupeKey: { startsWith: `LADDER:${visit.id}:` },
      },
    });
    expect(ladder).toHaveLength(1);
  });

  it('delivers IN_APP and skips PUSH while push is not configured', async () => {
    await sender.deliverDue(a.tenantId);
    const rows = await t.prisma.notification.findMany({
      where: { tenantId: a.tenantId, visitId: visit.id },
    });
    const byChannel = Object.fromEntries(rows.map((r) => [r.channel, r]));
    expect(byChannel.IN_APP?.status).toBe('SENT');
    expect(byChannel.PUSH?.status).toBe('SKIPPED');
    expect(byChannel.PUSH?.lastError).toBe('PUSH_NOT_CONFIGURED');
    const sentAudit = await t.prisma.auditLog.findFirst({
      where: { tenantId: a.tenantId, action: 'NOTIFY.SENT', entityId: visit.id },
    });
    expect(sentAudit).not.toBeNull();
  });

  it('sends PUSH with an ids-only payload when push is configured', async () => {
    Object.defineProperty(push, 'enabled', { get: () => true, configurable: true });
    try {
      const v = await checkIn();
      await sender.deliverDue(a.tenantId);
      const last = sent.at(-1);
      expect(last?.target.endpoint).toBe(ENDPOINT);
      expect(last?.payload).toMatchObject({
        v: 1,
        event: 'APPROVAL_REQUESTED',
        visitId: v.id,
        actions: ['APPROVE', 'REJECT'],
      });
      expect(JSON.stringify(last?.payload)).not.toMatch(/Meera|8100/);

      // The push service says the device is gone: it is removed and that is audited.
      nextOutcome = { ok: false, gone: true, error: 'PUSH_HTTP_410' };
      await checkIn();
      await sender.deliverDue(a.tenantId);
      expect(await t.prisma.pushSubscription.count({ where: { tenantId: a.tenantId } })).toBe(0);
      const gone = await t.prisma.auditLog.findFirst({
        where: { tenantId: a.tenantId, action: 'NOTIFY.DEVICE_UNSUBSCRIBED' },
      });
      expect(gone?.meta).toMatchObject({ by: 'PUSH_SERVICE' });
    } finally {
      nextOutcome = { ok: true };
      Reflect.deleteProperty(push, 'enabled');
    }
  });

  it('the second rung fires after 2 minutes while the visit waits', async () => {
    await scheduler.tick({
      asOf: new Date(Date.now() + 3 * 60_000),
      skipPlan: true,
      tenantId: a.tenantId,
    });
    const inApp = await t.prisma.notification.findMany({
      where: { tenantId: a.tenantId, visitId: visit.id, channel: 'IN_APP' },
    });
    expect(inApp).toHaveLength(2);
  });

  it('a decision cancels the remaining rungs', async () => {
    const v = await checkIn();
    const res = await request(t.http)
      .post(api(`/approvals/${v.id}/decision`))
      .set(bearer(host))
      .send({ decision: 'APPROVE' });
    expect(res.status).toBe(200);
    const tasks = await t.prisma.scheduledTask.findMany({
      where: {
        tenantId: a.tenantId,
        type: 'NOTIFY_LADDER_STEP',
        dedupeKey: { startsWith: `LADDER:${v.id}:` },
      },
    });
    expect(tasks.every((x) => x.status === 'CANCELLED')).toBe(true);
  });

  it('releases rows stuck in SENDING: retry when attempts remain, FAILED (audited) when not', async () => {
    const [retry, giveUp] = [randomUUID(), randomUUID()];
    await t.prisma.notification.createMany({
      data: [
        {
          id: retry,
          tenantId: a.tenantId,
          event: 'TEST',
          channel: 'CONSOLE',
          recipientUserId: a.guard.id,
          status: 'SENDING',
          attempts: 1,
          maxAttempts: 5,
        },
        {
          id: giveUp,
          tenantId: a.tenantId,
          event: 'TEST',
          channel: 'CONSOLE',
          recipientUserId: a.guard.id,
          status: 'SENDING',
          attempts: 5,
          maxAttempts: 5,
        },
      ],
    });
    // A fresh SENDING row belongs to a live delivery and must be left alone.
    await sender.deliverDue(a.tenantId);
    expect((await t.prisma.notification.findUniqueOrThrow({ where: { id: retry } })).status).toBe(
      'SENDING',
    );
    // Simulate a process that died 10 minutes ago.
    await t.prisma
      .$executeRaw`UPDATE notifications SET updated_at = now() - interval '10 minutes' WHERE id IN (${retry}::uuid, ${giveUp}::uuid)`;
    await sender.deliverDue(a.tenantId);
    await sender.deliverDue(a.tenantId); // idempotent: nothing changes twice
    const rows = await t.prisma.notification.findMany({ where: { id: { in: [retry, giveUp] } } });
    expect(rows.find((r) => r.id === retry)?.status).toBe('SENT');
    expect(rows.find((r) => r.id === giveUp)).toMatchObject({
      status: 'FAILED',
      lastError: 'STUCK_SENDING',
    });
    const failed = (await auditRows(t.prisma, a.tenantId)).filter(
      (r) =>
        r.action === 'NOTIFY.FAILED' &&
        (r.meta as { notificationId?: string } | null)?.notificationId === giveUp,
    );
    expect(failed).toHaveLength(1);
  });
});

describe('inbox', () => {
  it('lists the host inbox with rendered template text and the unread count', async () => {
    const res = await request(t.http).get(api('/notifications')).set(bearer(host));
    expect(res.status).toBe(200);
    const page = res.body as NotificationPage;
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items[0]?.title).toBe('Vendor waiting');
    expect(page.unreadCount).toBeGreaterThan(0);
  });

  it('marks one and then all read, audited', async () => {
    const page = (await request(t.http).get(api('/notifications')).set(bearer(host)))
      .body as NotificationPage;
    const first = page.items[0];
    if (!first) throw new Error('no item');
    const one = await request(t.http)
      .post(api(`/notifications/${first.id}/read`))
      .set(bearer(host));
    expect(one.status).toBe(204);
    const all = await request(t.http).post(api('/notifications/read-all')).set(bearer(host));
    expect(all.status).toBe(200);
    const after = (await request(t.http).get(api('/notifications?unread=true')).set(bearer(host)))
      .body as NotificationPage;
    expect(after.unreadCount).toBe(0);
    const actions = (await auditRows(t.prisma, a.tenantId)).filter(
      (r) => r.action === 'NOTIFY.MARKED_READ',
    );
    expect(actions.length).toBeGreaterThanOrEqual(2);
    // Someone else's notification is not found.
    const other = await request(t.http)
      .post(api(`/notifications/${first.id}/read`))
      .set(bearer(guard));
    expect(other.status).toBe(404);
  });

  it('unsubscribes a device (404 when unknown)', async () => {
    const res = await request(t.http)
      .delete(api('/push/subscriptions'))
      .set(bearer(host))
      .send({ endpoint: ENDPOINT });
    expect(res.status).toBe(404);
  });
});
