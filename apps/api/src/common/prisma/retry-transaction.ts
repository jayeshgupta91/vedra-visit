/**
 * @file retry-transaction.ts
 * @module common/prisma
 *
 * Re-runs a short write transaction that PostgreSQL ended because of a deadlock (40P01) or a
 * serialization failure (40001). Every audited write takes the tenant's audit lock until it
 * commits, so two busy gates can take the same row locks in a different order; PostgreSQL then
 * cancels one of them and expects the client to try again. Without this the guard saw a 500.
 *
 * Only for transactions that are safe to run twice: the failed attempt is rolled back completely,
 * so the callback may touch nothing but the database, and every value it sets for the code after
 * the commit (SSE targets, final status) must be reset at the start of each attempt. SSE, push and
 * file work stay after the commit. Used through `TenantPrismaService.write()`.
 */
import { setTimeout as sleep } from 'node:timers/promises';

/** Attempts in total (the first one included). */
export const TX_MAX_ATTEMPTS = 3;
/** Longest pause before the second attempt (doubled for the third). */
const TX_RETRY_BASE_MS = 25;

/** PostgreSQL codes that mean "nothing is wrong with the request, run it again". */
const RETRYABLE_SQLSTATES = new Set(['40P01', '40001']);

/**
 * @param err - What the transaction threw.
 * @returns true for a deadlock or serialization failure: Prisma's P2034, or a raw query's P2010
 *          (or driver error) that carries SQLSTATE 40P01 / 40001.
 */
export function isTransactionConflict(err: unknown): boolean {
  // The SQLSTATE sits at a different depth for model queries, raw queries and driver errors.
  let current: unknown = err;
  for (let depth = 0; depth < 6 && typeof current === 'object' && current !== null; depth += 1) {
    const e = current as Record<string, unknown>;
    if (e.code === 'P2034' || e.kind === 'TransactionWriteConflict') return true;
    for (const code of [e.code, e.originalCode]) {
      if (typeof code === 'string' && RETRYABLE_SQLSTATES.has(code)) return true;
    }
    const meta = e.meta as Record<string, unknown> | undefined;
    if (typeof meta?.code === 'string' && RETRYABLE_SQLSTATES.has(meta.code)) return true;
    current = meta?.driverAdapterError ?? e.cause;
  }
  return false;
}

/**
 * Runs `attempt` and repeats it on a transaction conflict, at most {@link TX_MAX_ATTEMPTS} times.
 *
 * @param attempt - Starts one complete transaction.
 * @param pause   - Waits between attempts (replaced in tests).
 * @returns The first successful result.
 * @throws The last error when every attempt conflicted; any other error at once.
 */
export async function retryOnConflict<T>(
  attempt: () => Promise<T>,
  pause: (ms: number) => Promise<unknown> = (ms) => sleep(ms),
): Promise<T> {
  for (let n = 1; ; n += 1) {
    try {
      return await attempt();
    } catch (err) {
      if (n >= TX_MAX_ATTEMPTS || !isTransactionConflict(err)) throw err;
      // A random pause: two transactions that collided must not start again in step.
      await pause(Math.random() * TX_RETRY_BASE_MS * 2 ** (n - 1));
    }
  }
}
