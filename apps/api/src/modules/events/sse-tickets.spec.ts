/**
 * @file sse-tickets.spec.ts
 * @module events
 *
 * Unit tests of the one-time SSE ticket store: single use, expiry, per-user cap, URL-safe shape.
 */
import { describe, expect, it } from 'vitest';
import { MAX_TICKETS_PER_USER, SseTicketStore, TICKET_TTL_MS } from './sse-tickets.js';

const grant = {
  tenantId: 't',
  userId: 'u',
  sessionId: 's',
  gateId: null,
  siteId: null,
};

describe('SseTicketStore', () => {
  it('issues URL-safe tickets that work exactly once', () => {
    const store = new SseTicketStore();
    const ticket = store.issue(grant, 1000);
    expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(store.consume(ticket as string, 1001)).toMatchObject({ userId: 'u', tenantId: 't' });
    expect(store.consume(ticket as string, 1002)).toBeNull();
  });

  it('expires tickets after the TTL', () => {
    const store = new SseTicketStore();
    const ticket = store.issue(grant, 0) as string;
    expect(store.consume(ticket, TICKET_TTL_MS + 1)).toBeNull();
  });

  it('caps open tickets per user', () => {
    const store = new SseTicketStore();
    for (let i = 0; i < MAX_TICKETS_PER_USER; i++) expect(store.issue(grant, 0)).not.toBeNull();
    expect(store.issue(grant, 0)).toBeNull();
    // Another user is not affected.
    expect(store.issue({ ...grant, userId: 'u2' }, 0)).not.toBeNull();
  });

  it('ignores unknown tickets', () => {
    expect(new SseTicketStore().consume('x'.repeat(43))).toBeNull();
  });
});
