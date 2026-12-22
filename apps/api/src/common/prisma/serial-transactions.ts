/**
 * @file serial-transactions.ts
 * @module common/prisma
 *
 * Wraps the pg driver adapter so that the statements of one interactive transaction are sent to
 * PostgreSQL one at a time (ADR-060).
 *
 * Why: Prisma 7's query interpreter runs some parts of a single query in parallel (`join` nodes
 * that load several relations of a record, `concat`, `sum`). Outside a transaction each part
 * takes its own pool connection, which is fine. Inside a transaction they all share ONE pg
 * client, so pg receives `client.query()` while a query is still running. pg 8 queues it
 * internally and prints "Calling client.query() when the client is already executing a query is
 * deprecated and will be removed in pg@9.0" (seen in production on check-in). pg 9 will refuse
 * it. Queueing here does exactly what pg does today, one step earlier, so results and speed are
 * unchanged, and the code is ready for pg 9. `commit`/`rollback` join the queue, so they never
 * overtake a statement still waiting.
 *
 * Proxies keep every other property and method of the real objects (provider, adapterName,
 * options, dispose …), bound to the original, so the adapters' private fields keep working.
 */
import type { PrismaPg } from '@prisma/adapter-pg';

type Adapter = Awaited<ReturnType<PrismaPg['connect']>>;
type Transaction = Awaited<ReturnType<Adapter['startTransaction']>>;

/** Transaction methods that talk to the connection and must not overlap. */
const SERIAL_METHODS = new Set<PropertyKey>(['queryRaw', 'executeRaw', 'commit', 'rollback']);

/** Returns the property of `target`, with methods bound to it (private fields need the real `this`). */
function passThrough(target: object, prop: PropertyKey): unknown {
  const value: unknown = Reflect.get(target, prop, target);
  return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
}

/**
 * Wraps one transaction so its connection-bound calls run one after another, in call order.
 * A failing call does not block the queue: the next call still runs (and Prisma rolls back).
 *
 * @param tx - The adapter's transaction.
 * @returns The same transaction, serialised.
 */
export function serializeTransaction<T extends object>(tx: T): T {
  let tail: Promise<unknown> = Promise.resolve();
  const enqueue = <R>(call: () => Promise<R>): Promise<R> => {
    const result = tail.then(call, call);
    tail = result.catch(() => undefined);
    return result;
  };
  return new Proxy(tx, {
    get(target, prop) {
      if (!SERIAL_METHODS.has(prop)) return passThrough(target, prop);
      const method = Reflect.get(target, prop, target) as (...a: unknown[]) => Promise<unknown>;
      return (...args: unknown[]) => enqueue(() => method.apply(target, args));
    },
  });
}

/**
 * Wraps the pg adapter factory so that every transaction it starts is serialised
 * ({@link serializeTransaction}). Queries outside transactions are untouched (pool connections).
 *
 * @param factory - `new PrismaPg({...})`.
 * @returns A factory to pass to `new PrismaClient({ adapter })`.
 */
export function withSerialTransactions(factory: PrismaPg): PrismaPg {
  const wrapAdapter = (adapter: Adapter): Adapter =>
    new Proxy(adapter, {
      get(target, prop) {
        if (prop !== 'startTransaction') return passThrough(target, prop);
        return async (...args: Parameters<Adapter['startTransaction']>): Promise<Transaction> =>
          serializeTransaction(await target.startTransaction(...args));
      },
    });
  return new Proxy(factory, {
    get(target, prop) {
      if (prop !== 'connect') return passThrough(target, prop);
      return async (): Promise<Adapter> => wrapAdapter(await target.connect());
    },
  });
}
