/**
 * @file offline/checkoutQueue.spec.ts
 * @module web/offline
 *
 * The offline check-out queue (SYSTEM_DESIGN §9.2): items are kept without personal data, a
 * repeated scan does not duplicate, "already checked out" counts as success, a connection error
 * leaves the item queued and stops the run, a refusal becomes a visible failed item, other
 * users' items are deleted, and concurrent flushes share one run. Uses the in-memory store and a
 * fake sender: no browser database or network.
 */
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/api/client';
import { checkoutTimeNote, createCheckoutQueue, type QueuedCheckout } from './checkoutQueue';
import { createMemoryStore } from './recordStore';

const TOKEN_A = 'a'.repeat(32);
const TOKEN_B = 'b'.repeat(32);
const VISIT = '11111111-1111-4111-8111-111111111111';

/** A queue for user `u1` with a controllable clock, sequential ids and the given sender. */
async function setup(
  send: (item: QueuedCheckout) => Promise<unknown>,
  owner: string | null = 'u1',
) {
  const store = createMemoryStore<QueuedCheckout>();
  let n = 0;
  let clock = Date.parse('2026-12-18T10:00:00Z');
  const onSettled = vi.fn();
  const queue = createCheckoutQueue({
    store,
    send,
    onSettled,
    now: () => new Date((clock += 1000)),
    newId: () => `id${++n}`,
  });
  await queue.setOwner(owner);
  return { queue, store, onSettled };
}

const ok = () => Promise.resolve({});
const fail = (status: number, code: string) => () =>
  Promise.reject(new ApiRequestError(status, code, code));

describe('checkout queue', () => {
  it('keeps no personal data: only token or id, gate, badge, time and status', async () => {
    const { queue, store } = await setup(ok);
    await queue.enqueue({ body: { qrToken: TOKEN_A }, gateId: 'g1', badgeNo: '42' });
    const [saved] = await store.getAll();
    expect(Object.keys(saved ?? {}).sort()).toEqual(
      [
        'attempts',
        'badgeNo',
        'gateId',
        'id',
        'kind',
        'lastErrorCode',
        'ownerKey',
        'queuedAt',
        'ref',
        'status',
      ].sort(),
    );
  });

  it('does not queue the same badge twice', async () => {
    const { queue } = await setup(ok);
    const first = await queue.enqueue({ body: { qrToken: TOKEN_A }, gateId: null });
    const again = await queue.enqueue({ body: { qrToken: TOKEN_A }, gateId: null });
    expect(again.id).toBe(first.id);
    expect(queue.pendingCount()).toBe(1);
  });

  it('sends oldest first, removes sent items from memory and storage, and reports it', async () => {
    const sent: string[] = [];
    const { queue, store, onSettled } = await setup((item) => {
      sent.push(item.ref);
      return ok();
    });
    await queue.enqueue({ body: { qrToken: TOKEN_A }, gateId: null });
    await queue.enqueue({ body: { visitId: VISIT }, gateId: 'g1' });
    const summary = await queue.flush();
    expect(sent).toEqual([TOKEN_A, VISIT]);
    expect(summary).toEqual({ sent: 2, alreadyOut: 0, failed: 0, remaining: 0 });
    expect(queue.store.get().items).toHaveLength(0);
    expect(await store.getAll()).toHaveLength(0);
    expect(queue.store.get().lastResult?.sent).toBe(2);
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it('treats 409 INVALID_STATE (already checked out) as success with a note', async () => {
    const { queue } = await setup(fail(409, 'INVALID_STATE'));
    await queue.enqueue({ body: { qrToken: TOKEN_A }, gateId: null });
    const summary = await queue.flush();
    expect(summary).toMatchObject({ sent: 0, alreadyOut: 1, failed: 0, remaining: 0 });
    expect(queue.store.get().items).toHaveLength(0);
  });

  it('keeps the item queued on a network error and stops, so later items are not sent', async () => {
    const send = vi.fn(fail(0, 'NETWORK_ERROR'));
    const { queue, store } = await setup(send);
    await queue.enqueue({ body: { qrToken: TOKEN_A }, gateId: null });
    await queue.enqueue({ body: { qrToken: TOKEN_B }, gateId: null });
    const summary = await queue.flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(summary).toMatchObject({ sent: 0, failed: 0, remaining: 2 });
    const items = queue.store.get().items;
    expect(items.map((i) => i.status)).toEqual(['pending', 'pending']);
    expect(items[0]).toMatchObject({ attempts: 1, lastErrorCode: 'NETWORK_ERROR' });
    expect(await store.getAll()).toHaveLength(2);
  });

  it.each([
    [0, 'OFFLINE'],
    [0, 'TIMEOUT'],
    [401, 'UNAUTHENTICATED'],
    [429, 'RATE_LIMITED'],
    [503, 'SERVICE_UNAVAILABLE'],
  ])('treats %i %s as temporary (stays pending)', async (status, code) => {
    const { queue } = await setup(fail(status, code));
    await queue.enqueue({ body: { qrToken: TOKEN_A }, gateId: null });
    await queue.flush();
    expect(queue.store.get().items[0]?.status).toBe('pending');
  });

  it('turns a refusal (404) into a failed item the guard can see and dismiss, and carries on', async () => {
    const send = vi.fn((item: QueuedCheckout) =>
      item.ref === TOKEN_A ? fail(404, 'VISIT_NOT_FOUND')() : ok(),
    );
    const { queue, store } = await setup(send);
    await queue.enqueue({ body: { qrToken: TOKEN_A }, gateId: null });
    await queue.enqueue({ body: { qrToken: TOKEN_B }, gateId: null });
    const summary = await queue.flush();
    expect(summary).toMatchObject({ sent: 1, failed: 1, remaining: 0 });
    const [failed] = queue.store.get().items;
    expect(failed).toMatchObject({ status: 'failed', lastErrorCode: 'VISIT_NOT_FOUND' });
    // A failed item is not sent again by the next flush.
    await queue.flush();
    expect(send).toHaveBeenCalledTimes(2);
    await queue.dismiss(failed?.id ?? '');
    expect(queue.store.get().items).toHaveLength(0);
    expect(await store.getAll()).toHaveLength(0);
  });

  it('shares one run between concurrent flush calls', async () => {
    const send = vi.fn(ok);
    const { queue } = await setup(send);
    await queue.enqueue({ body: { qrToken: TOKEN_A }, gateId: null });
    const [a, b] = await Promise.all([queue.flush(), queue.flush()]);
    expect(a).toBe(b);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('loads its own items after a restart and deletes other users’ items', async () => {
    const store = createMemoryStore<QueuedCheckout>();
    const base = {
      kind: 'qr',
      gateId: null,
      badgeNo: null,
      queuedAt: '2026-12-18T09:00:00Z',
      status: 'pending',
      attempts: 0,
      lastErrorCode: null,
    } as const;
    await store.put({ ...base, id: 'mine', ownerKey: 'u1', ref: TOKEN_A });
    await store.put({ ...base, id: 'theirs', ownerKey: 'u2', ref: TOKEN_B });
    const queue = createCheckoutQueue({ store, send: ok });
    await queue.setOwner('u1');
    expect(queue.store.get().items.map((i) => i.id)).toEqual(['mine']);
    expect((await store.getAll()).map((i) => i.id)).toEqual(['mine']);
  });

  it('still queues in memory when storage fails', async () => {
    const store = createMemoryStore<QueuedCheckout>();
    store.put = () => Promise.reject(new Error('quota'));
    const queue = createCheckoutQueue({ store, send: ok });
    await queue.setOwner('u1');
    await queue.enqueue({ body: { qrToken: TOKEN_A }, gateId: null });
    expect(queue.pendingCount()).toBe(1);
  });

  it('reset empties memory and storage (logout)', async () => {
    const { queue, store } = await setup(ok);
    await queue.enqueue({ body: { qrToken: TOKEN_A }, gateId: null });
    await queue.reset();
    expect(queue.store.get().items).toHaveLength(0);
    expect(await store.getAll()).toHaveLength(0);
  });
});

describe('check-out time notes (ADR-036)', () => {
  it('judges whether the server kept the time the device claimed', () => {
    const claimed = '2026-12-18T10:00:00.000Z';
    const out = (checkOutAt: string, checkInAt = '2026-12-18T08:00:00.000Z') => ({
      checkInAt,
      checkOutAt,
    });
    // Kept as claimed.
    expect(checkoutTimeNote(claimed, out('2026-12-18T10:00:00.000Z'))).toBeNull();
    // A device clock a minute ahead is clamped to the server time: still "used".
    expect(
      checkoutTimeNote('2026-12-18T10:01:00.000Z', out('2026-12-18T10:00:00.000Z')),
    ).toBeNull();
    // Older than visit.offlineCheckoutMaxHours: the server recorded its own, later time.
    expect(checkoutTimeNote(claimed, out('2026-12-19T12:00:00.000Z'))).toBe('TOO_OLD');
    // Claimed before the visitor checked in.
    expect(checkoutTimeNote('2026-12-18T07:00:00.000Z', out('2026-12-18T10:30:00.000Z'))).toBe(
      'BEFORE_CHECK_IN',
    );
    // Claimed far ahead of the server.
    expect(checkoutTimeNote('2026-12-18T12:00:00.000Z', out('2026-12-18T10:00:00.000Z'))).toBe(
      'FUTURE',
    );
    // An answer without times says nothing.
    expect(checkoutTimeNote(claimed, {})).toBeNull();
    expect(checkoutTimeNote(claimed, null)).toBeNull();
  });

  it('counts sent items that got the send time, by reason, in the flush summary', async () => {
    const { queue } = await setup(() =>
      // The sender answers with a later time than the one claimed: "too old".
      Promise.resolve({
        checkInAt: '2026-12-17T00:00:00.000Z',
        checkOutAt: '2026-12-20T00:00:00.000Z',
      }),
    );
    await queue.enqueue({ body: { qrToken: TOKEN_A }, gateId: null });
    const summary = await queue.flush();
    expect(summary.sent).toBe(1);
    expect(summary.serverTime).toEqual({ tooOld: 1, beforeCheckIn: 0, future: 0 });
    expect(queue.store.get().lastResult?.serverTime?.tooOld).toBe(1);
  });
});
