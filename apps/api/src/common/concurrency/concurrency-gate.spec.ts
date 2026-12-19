/**
 * @file concurrency-gate.spec.ts
 * @module common/concurrency
 *
 * Unit tests of the in-process job limits (SECURITY_PLAN A2 photo jobs, A4 heavy jobs): the
 * active count never exceeds the cap, waiters run in order, a full queue or a timed-out wait is
 * refused, and a slot is released when the job fails.
 */
import { describe, expect, it } from 'vitest';
import { ConcurrencyGate, GateBusyError, KeyedJobGate } from './concurrency-gate.js';

/** A job that finishes when `finish()` is called. */
function deferred(): { promise: Promise<void>; finish: () => void } {
  let finish: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { promise, finish };
}

describe('ConcurrencyGate', () => {
  it('runs at most maxActive jobs, queues the next ones and refuses beyond the queue', async () => {
    const gate = new ConcurrencyGate(2, 2, 10_000);
    let running = 0;
    let peak = 0;
    const jobs = Array.from({ length: 4 }, () => deferred());
    const runs = jobs.map((job) =>
      gate.run(async () => {
        running++;
        peak = Math.max(peak, running);
        await job.promise;
        running--;
      }),
    );
    // A 5th caller finds 2 running and 2 queued: refused at once.
    await expect(gate.run(() => Promise.resolve(undefined))).rejects.toBeInstanceOf(GateBusyError);
    expect(gate.activeCount).toBe(2);
    expect(gate.queuedCount).toBe(2);
    for (const job of jobs) job.finish();
    await Promise.all(runs);
    expect(peak).toBe(2);
    expect(gate.activeCount).toBe(0);
    expect(gate.queuedCount).toBe(0);
  });

  it('releases the slot when the job throws', async () => {
    const gate = new ConcurrencyGate(1, 0, 1_000);
    await expect(gate.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(gate.activeCount).toBe(0);
    await expect(gate.run(() => Promise.resolve('ok'))).resolves.toBe('ok');
  });

  it('refuses a waiter whose wait times out', async () => {
    const gate = new ConcurrencyGate(1, 1, 20);
    const job = deferred();
    const first = gate.run(() => job.promise);
    await expect(gate.run(() => Promise.resolve(undefined))).rejects.toBeInstanceOf(GateBusyError);
    expect(gate.queuedCount).toBe(0);
    job.finish();
    await first;
    expect(gate.activeCount).toBe(0);
  });
});

describe('KeyedJobGate', () => {
  it('refuses the same key while it runs and caps the total', async () => {
    const gate = new KeyedJobGate(2, 10);
    const a = deferred();
    const b = deferred();
    const runA = gate.run('t1:EXPORT', () => a.promise);
    await expect(gate.run('t1:EXPORT', () => Promise.resolve(undefined))).rejects.toMatchObject({
      retryAfterSeconds: 10,
    });
    const runB = gate.run('t2:EXPORT', () => b.promise);
    // Two heavy jobs run: a third (other key) is refused too.
    await expect(gate.run('t3:EXPORT', () => Promise.resolve(undefined))).rejects.toBeInstanceOf(
      GateBusyError,
    );
    a.finish();
    b.finish();
    await Promise.all([runA, runB]);
    expect(gate.activeCount).toBe(0);
    await expect(gate.run('t1:EXPORT', () => Promise.resolve(1))).resolves.toBe(1);
  });

  it('releases the key when the job fails', async () => {
    const gate = new KeyedJobGate(1, 10);
    await expect(gate.run('k', () => Promise.reject(new Error('fail')))).rejects.toThrow('fail');
    await expect(gate.run('k', () => Promise.resolve('again'))).resolves.toBe('again');
  });
});
