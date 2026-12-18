/**
 * @file test/events.int-spec.ts
 * @module api/test
 *
 * Integration tests of the SSE hub (ADR-032) over a real listening HTTP server:
 *   - `POST /events/ticket` needs a token; the ticket opens `GET /events` exactly once;
 *   - a bad or reused ticket is refused (401 SSE_TICKET_INVALID);
 *   - the stream starts with `ready`, then delivers `config.changed` after a config write and
 *     `visit.updated` after a check-in at the guard's site, with ids and status only.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { VisitSummary, VisitorType } from '@entrygate/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
let port: number;

const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function login(email: string): Promise<string> {
  const res = await request(t.http)
    .post(api('/auth/login'))
    .send({ email, password: FIXTURE_PASSWORD });
  expect(res.status).toBe(200);
  return (res.body as { accessToken: string }).accessToken;
}

async function ticket(token: string, gateId?: string): Promise<string> {
  const req = request(t.http).post(api('/events/ticket')).set(bearer(token));
  if (gateId) req.set('x-gate-id', gateId);
  const res = await req;
  expect(res.status).toBe(200);
  return (res.body as { ticket: string }).ticket;
}

/** One parsed SSE event. */
interface SseEvent {
  event: string;
  data: Record<string, unknown>;
}

/** An open stream that collects events. */
interface Stream {
  status: number;
  events: SseEvent[];
  waitFor(name: string, timeoutMs?: number): Promise<SseEvent>;
  close(): void;
}

function openStream(ticketValue: string): Promise<Stream> {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: api(`/events?ticket=${ticketValue}`) },
      (res) => {
        const events: SseEvent[] = [];
        const waiters: Array<{ name: string; done: (e: SseEvent) => void }> = [];
        let buffer = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buffer += chunk;
          let idx: number;
          while ((idx = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const name = /^event: (.+)$/m.exec(block)?.[1];
            const data = /^data: (.+)$/m.exec(block)?.[1];
            if (!name || !data) continue;
            const e = { event: name, data: JSON.parse(data) as Record<string, unknown> };
            events.push(e);
            for (const w of waiters.filter((x) => x.name === name)) w.done(e);
          }
        });
        resolve({
          status: res.statusCode ?? 0,
          events,
          waitFor(name, timeoutMs = 5000) {
            const found = events.find((e) => e.event === name);
            if (found) return Promise.resolve(found);
            return new Promise((ok, fail) => {
              const timer = setTimeout(() => fail(new Error(`no ${name} event`)), timeoutMs);
              waiters.push({ name, done: (e) => (clearTimeout(timer), ok(e)) });
            });
          },
          close: () => req.destroy(),
        });
      },
    );
    req.on('error', reject);
  });
}

beforeAll(async () => {
  t = await createTestApp();
  await new Promise<void>((ok) => t.http.listen(0, '127.0.0.1', ok));
  port = (t.http.address() as AddressInfo).port;
  a = await createTenantFixture(t.prisma);
  [admin, guard] = await Promise.all([login(a.admin.email), login(a.guard.email)]);
});

afterAll(async () => {
  await t.audit.flushAccess();
  await retireFixtures(t.prisma, a);
  await t.app.close();
});

describe('SSE', () => {
  it('needs a token for a ticket and a valid ticket for the stream', async () => {
    expect((await request(t.http).post(api('/events/ticket'))).status).toBe(401);
    const bad = await request(t.http).get(api(`/events?ticket=${'x'.repeat(43)}`));
    expect([bad.status, bad.body.code]).toEqual([401, 'SSE_TICKET_INVALID']);
  });

  it('delivers config.changed and visit.updated; a ticket works once', async () => {
    const value = await ticket(guard, a.gateId);
    const stream = await openStream(value);
    try {
      expect(stream.status).toBe(200);
      const ready = await stream.waitFor('ready');
      expect(ready.data.heartbeatSeconds).toBeGreaterThan(0);

      const reused = await request(t.http).get(api(`/events?ticket=${value}`));
      expect(reused.status).toBe(401);

      const set = await request(t.http)
        .put(api('/admin/config/live.pollSeconds'))
        .set(bearer(admin))
        .send({ scopeType: 'TENANT', value: 7 });
      expect(set.status).toBe(200);
      const changed = await stream.waitFor('config.changed');
      expect(changed.data).toMatchObject({ siteId: null });
      expect(typeof changed.data.version).toBe('number');

      const created = await request(t.http)
        .post(api('/admin/visitor-types'))
        .set(bearer(admin))
        .send({
          code: 'GUEST',
          name: 'Guest',
          color: '#2563eb',
          requiresApproval: false,
          photoRequired: false,
          maxDurationMinutes: 120,
          isActive: true,
          sortOrder: 1,
        });
      expect(created.status).toBe(201);
      const type = created.body as VisitorType;
      const visit = await request(t.http)
        .post(api('/visits'))
        .set(bearer(guard))
        .set('x-gate-id', a.gateId)
        .send({
          visitorTypeId: type.id,
          fullName: 'Arun Nair',
          mobile: '9000000101',
          hostEmployeeId: a.host.employeeId,
          purpose: 'Meeting',
          customData: {},
          formVersionId: type.form.versionId,
          consent: true,
        });
      expect(visit.status).toBe(201);
      const updated = await stream.waitFor('visit.updated');
      expect(updated.data).toEqual({
        visitId: (visit.body as VisitSummary).id,
        siteId: a.siteId,
        status: 'CHECKED_IN',
      });
      // ids and status only: no visitor name or mobile in the stream.
      expect(JSON.stringify(stream.events)).not.toContain('Arun');
      expect(JSON.stringify(stream.events)).not.toContain('9000000101');
    } finally {
      stream.close();
    }
  });
});
