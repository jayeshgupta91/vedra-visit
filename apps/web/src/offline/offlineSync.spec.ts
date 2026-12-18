/**
 * @file offline/offlineSync.spec.ts
 * @module web/offline
 *
 * The wiring around the queue (SYSTEM_DESIGN §9.2): a check-out queued while the device is
 * offline is NOT sent until the connection is back, is then POSTed to `/visits/checkout` with the
 * gate header and the original body, and the queue ends up empty; "already checked out" from the
 * server counts as done. Uses a fake `fetch` through the client's pluggable transport.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setFetchImplementation } from '@/api/client';
import { setSelectedGateId } from '@/api/gate';
import { checkoutQueue, flushCheckoutQueue, queueCheckout } from './offlineSync';

const TOKEN = 'c'.repeat(32);

function setOnline(value: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => value });
}

const json = (status: number, body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
  );

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  setOnline(true);
  await checkoutQueue.reset();
  await checkoutQueue.setOwner('t1:u1');
  setSelectedGateId('gate-1');
});

afterEach(async () => {
  vi.useRealTimers();
  setOnline(true);
  setFetchImplementation(null);
  setSelectedGateId(null);
  await checkoutQueue.reset();
});

describe('offline check-out sync', () => {
  it('holds a check-out while offline and sends it with the gate header once online', async () => {
    const fetchMock = vi.fn((_input: string, _init?: RequestInit) => json(200, { id: 'v1' }));
    setFetchImplementation(fetchMock);

    setOnline(false);
    const { pending } = await queueCheckout({ body: { qrToken: TOKEN }, badgeNo: '12' });
    expect(pending).toBe(1);
    await flushCheckoutQueue();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(checkoutQueue.pendingCount()).toBe(1);

    setOnline(true);
    await flushCheckoutQueue();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/v1/visits/checkout');
    expect(init?.method).toBe('POST');
    // The time the guard did it travels with the request (ADR-036).
    expect(JSON.parse(init?.body as string)).toEqual({
      qrToken: TOKEN,
      clientCheckedOutAt: expect.any(String),
    });
    expect((init?.headers as Record<string, string>)['x-gate-id']).toBe('gate-1');
    expect(checkoutQueue.store.get().items).toHaveLength(0);
  });

  it('keeps the item when the server cannot be reached, and sends it on the next try', async () => {
    let up = false;
    setFetchImplementation(() =>
      up ? json(200, {}) : Promise.reject(new TypeError('fetch failed')),
    );
    await queueCheckout({ body: { visitId: '11111111-1111-4111-8111-111111111111' } });
    await flushCheckoutQueue();
    expect(checkoutQueue.store.get().items[0]).toMatchObject({
      status: 'pending',
      lastErrorCode: 'NETWORK_ERROR',
    });
    up = true;
    await flushCheckoutQueue();
    expect(checkoutQueue.store.get().items).toHaveLength(0);
  });

  it('counts "already checked out" as done', async () => {
    setFetchImplementation(() => json(409, { code: 'INVALID_STATE', message: 'Not checked in' }));
    await queueCheckout({ body: { qrToken: TOKEN } });
    await flushCheckoutQueue();
    expect(checkoutQueue.store.get().items).toHaveLength(0);
    expect(checkoutQueue.store.get().lastResult).toMatchObject({ alreadyOut: 1, failed: 0 });
  });
});
