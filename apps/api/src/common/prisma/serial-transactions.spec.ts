/**
 * @file serial-transactions.spec.ts
 * @module common/prisma
 *
 * The statements of one transaction never overlap on its connection (ADR-060): pg 8 warns and
 * pg 9 will refuse a `client.query()` while another is running, and Prisma's query interpreter
 * starts several in parallel for one query (production 2026-12-22, check-in).
 */
import { describe, expect, it } from 'vitest';
import { serializeTransaction } from './serial-transactions.js';

/** A fake transaction that records overlap the way pg's client would notice it. */
function fakeTx() {
  let running = 0;
  let maxRunning = 0;
  const order: string[] = [];
  const call = (name: string, ms: number, fail = false) => {
    running++;
    maxRunning = Math.max(maxRunning, running);
    order.push(`start ${name}`);
    return new Promise((resolve, reject) =>
      setTimeout(() => {
        running--;
        order.push(`end ${name}`);
        if (fail) reject(new Error(name));
        else resolve(name);
      }, ms),
    );
  };
  const tx = {
    options: { usePhantomQuery: false },
    queryRaw: (q: { sql: string; ms: number; fail?: boolean }) => call(q.sql, q.ms, q.fail),
    executeRaw: (q: { sql: string; ms: number }) => call(q.sql, q.ms),
    commit: () => call('commit', 1),
    rollback: () => call('rollback', 1),
  };
  return { tx, order, maxRunning: () => maxRunning };
}

describe('serializeTransaction', () => {
  it('runs parallel statements of one transaction one at a time, in call order', async () => {
    const f = fakeTx();
    const tx = serializeTransaction(f.tx);
    const results = await Promise.all([
      tx.queryRaw({ sql: 'a', ms: 15 }),
      tx.queryRaw({ sql: 'b', ms: 1 }),
      tx.executeRaw({ sql: 'c', ms: 5 }),
    ]);
    await tx.commit();
    expect(results).toEqual(['a', 'b', 'c']);
    expect(f.maxRunning()).toBe(1);
    expect(f.order).toEqual([
      'start a',
      'end a',
      'start b',
      'end b',
      'start c',
      'end c',
      'start commit',
      'end commit',
    ]);
  });

  it('keeps going after a failed statement, so the rollback still runs', async () => {
    const f = fakeTx();
    const tx = serializeTransaction(f.tx);
    const failed = tx.queryRaw({ sql: 'bad', ms: 2, fail: true });
    const rollback = tx.rollback();
    await expect(failed).rejects.toThrow('bad');
    await rollback;
    expect(f.order).toEqual(['start bad', 'end bad', 'start rollback', 'end rollback']);
  });

  it('passes every other property through unchanged', () => {
    const f = fakeTx();
    expect(serializeTransaction(f.tx).options).toEqual({ usePhantomQuery: false });
  });
});
