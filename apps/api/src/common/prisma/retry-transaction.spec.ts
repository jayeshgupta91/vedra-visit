/**
 * @file retry-transaction.spec.ts
 * @module common/prisma
 *
 * Unit tests of the bounded transaction retry: which errors are repeated, how often, and that any
 * other error is passed on at once. The real deadlock is in test/tx-retry.int-spec.ts.
 */
import { describe, expect, it, vi } from 'vitest';
import { TX_MAX_ATTEMPTS, isTransactionConflict, retryOnConflict } from './retry-transaction.js';

const noPause = () => Promise.resolve();
const conflict = () => Object.assign(new Error('write conflict'), { code: 'P2034' });

describe('isTransactionConflict', () => {
  it('recognises deadlocks and serialization failures in every wrapping', () => {
    expect(isTransactionConflict(conflict())).toBe(true);
    expect(isTransactionConflict({ code: 'P2010', meta: { code: '40P01' } })).toBe(true);
    expect(
      isTransactionConflict({
        code: 'P2010',
        meta: { driverAdapterError: { cause: { kind: 'TransactionWriteConflict' } } },
      }),
    ).toBe(true);
    expect(isTransactionConflict({ cause: { originalCode: '40001' } })).toBe(true);
  });

  it('ignores everything else', () => {
    for (const err of [null, 'P2034', new Error('x'), { code: 'P2002' }, { code: 'P2010', meta: { code: '23505' } }]) {
      expect(isTransactionConflict(err)).toBe(false);
    }
  });
});

describe('retryOnConflict', () => {
  it('repeats until an attempt succeeds', async () => {
    const run = vi.fn<() => Promise<string>>();
    run.mockRejectedValueOnce(conflict()).mockResolvedValueOnce('done');
    await expect(retryOnConflict(run, noPause)).resolves.toBe('done');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('gives up after the last attempt with the original error', async () => {
    const err = conflict();
    const run = vi.fn(() => Promise.reject(err));
    await expect(retryOnConflict(run, noPause)).rejects.toBe(err);
    expect(run).toHaveBeenCalledTimes(TX_MAX_ATTEMPTS);
  });

  it('never repeats another error', async () => {
    const run = vi.fn(() => Promise.reject(new Error('INVALID_STATE')));
    await expect(retryOnConflict(run, noPause)).rejects.toThrow('INVALID_STATE');
    expect(run).toHaveBeenCalledTimes(1);
  });
});
