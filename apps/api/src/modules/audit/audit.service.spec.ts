/**
 * @file audit.service.spec.ts
 * @module audit
 *
 * Unit tests of the AuditService access queue with a fake Prisma client (no database):
 *   - review #6: shutdown keeps flushing until the queue is empty (a flush already running, a
 *     failed batch that is re-queued), and gives up within its bound with the lost count logged;
 *   - review n4: batched DATA_ACCESS records carry the real access time in `meta.accessedAt`;
 *   - review #7: text fields are normalised to what Postgres stores.
 * The real chain writes are covered by test/audit.int-spec.ts.
 */
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../common/prisma/prisma.service.js';
import { RequestContext, createContextStore } from '../../common/context/request-context.js';
import { AuditService } from './audit.service.js';

const TENANT = '0193f5d2-7c1a-7b3e-9f00-000000000001';

/** The fake database: what was written, and switches to make transactions fail. */
interface FakeDb {
  prisma: PrismaService;
  /** Draft batches written, one entry per successful tenant transaction. */
  written: unknown[][];
  /** Make the next N transactions fail. */
  failNext(n: number): void;
  /** Make every transaction fail from now on. */
  failAlways(): void;
}

/** The private chain writer, replaced on the instance so no SQL is attempted. */
interface AppendHook {
  append: (tx: unknown, tenantId: string, drafts: unknown[]) => Promise<bigint[]>;
}

/** Builds a service over a fake PrismaService whose transactions capture the drafts. */
function setup(): { audit: AuditService; db: FakeDb } {
  const written: unknown[][] = [];
  let failures = 0;
  let always = false;
  const prisma = {
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      if (always || failures > 0) {
        failures = Math.max(0, failures - 1);
        throw new Error('database unavailable');
      }
      return fn({});
    }),
  } as unknown as PrismaService;
  const audit = new AuditService(prisma);
  (audit as unknown as AppendHook).append = (_tx, _tenantId, drafts) => {
    written.push(drafts);
    return Promise.resolve(drafts.map((_, i) => BigInt(i + 1)));
  };
  const db: FakeDb = {
    prisma,
    written,
    failNext: (n) => {
      failures = n;
    },
    failAlways: () => {
      always = true;
    },
  };
  return { audit, db };
}

/** Queues `n` access records for the test tenant. */
function queue(audit: AuditService, n: number, meta?: Record<string, unknown>): void {
  for (let i = 0; i < n; i++) {
    audit.recordAccess({
      tenantId: TENANT,
      action: 'DATA_ACCESS.VISIT_VIEWED',
      entity: 'Visit',
      entityId: `v-${i}`,
      ...(meta ? { meta } : {}),
    });
  }
}

/** Total records written over all batches. */
function count(db: FakeDb): number {
  return db.written.reduce((sum, batch) => sum + batch.length, 0);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('AuditService.onModuleDestroy (review #6)', () => {
  it('writes everything queued, including records queued while a flush was running', async () => {
    const { audit, db } = setup();
    queue(audit, 3);
    const running = audit.flushAccess(); // a flush is in flight when shutdown starts…
    queue(audit, 2); // …and more records arrive meanwhile
    await audit.onModuleDestroy();
    await running;
    expect(count(db)).toBe(5);
  });

  it('retries a batch that failed and was re-queued', async () => {
    const { audit, db } = setup();
    queue(audit, 4);
    db.failNext(2);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await audit.onModuleDestroy();
    expect(count(db)).toBe(4);
    // The two failed rounds were logged, but nothing was reported as lost.
    expect(error.mock.calls.some(([m]) => String(m).includes('could not be written'))).toBe(false);
  });

  it('stops after a few rounds without progress and logs how many records were lost', async () => {
    const { audit, db } = setup();
    queue(audit, 7);
    db.failAlways();
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await audit.onModuleDestroy();
    expect(count(db)).toBe(0);
    expect(db.prisma.$transaction).toHaveBeenCalledTimes(3);
    const lost = error.mock.calls.map(([m]) => String(m)).find((m) => m.startsWith('Shutdown'));
    expect(lost).toBe('Shutdown: 7 access audit record(s) could not be written');
  });

  it('does not wait past its time bound for a hanging database', async () => {
    const { audit } = setup();
    queue(audit, 1);
    const hang = new Promise<never>(() => undefined);
    (audit as unknown as { prisma: { $transaction: () => Promise<never> } }).prisma.$transaction =
      () => hang;
    vi.useFakeTimers();
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const done = audit.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(5_000);
    await done;
    expect(error).toHaveBeenCalledWith('Shutdown: 1 access audit record(s) could not be written');
  });

  it('returns at once when nothing is queued', async () => {
    const { audit, db } = setup();
    await audit.onModuleDestroy();
    expect(db.prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('AuditService.recordAccess', () => {
  it('stores the real access time in meta.accessedAt (review n4)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-18T09:15:30.123Z'));
    const { audit, db } = setup();
    queue(audit, 1, { page: 1 });
    vi.setSystemTime(new Date('2026-12-18T09:15:33.000Z')); // the flush happens later
    await audit.flushAccess();
    const [draft] = db.written[0] ?? [];
    expect((draft as { meta: unknown }).meta).toEqual({
      page: 1,
      accessedAt: '2026-12-18T09:15:30.123Z',
    });
  });

  it('normalises text fields to what Postgres stores (review #7)', async () => {
    const { audit, db } = setup();
    RequestContext.run(
      createContextStore({ tenantId: TENANT, userAgent: 'UA\u0000x\ud800' }),
      () => {
        audit.recordAccess({
          action: 'DATA_ACCESS.VISIT_VIEWED',
          entityLabel: 'Visit\udc00 1',
          meta: { q: 'a\u0000' },
        });
      },
    );
    await audit.flushAccess();
    const [draft] = (db.written[0] ?? []) as Array<{
      userAgent: string;
      entityLabel: string;
      meta: { q: string };
    }>;
    expect(draft?.userAgent).toBe('UA\uFFFDx\uFFFD');
    expect(draft?.entityLabel).toBe('Visit\uFFFD 1');
    // meta passes the same normalisation (redactSecrets rebuilds it as JSON).
    expect(draft?.meta.q).toBe('a\uFFFD');
  });

  it('dedupeMs: repeat views of the same entity within the window are recorded once', async () => {
    const { audit, db } = setup();
    const view = (entityId: string) =>
      RequestContext.run(createContextStore({ tenantId: TENANT }), () =>
        audit.recordAccess(
          { action: 'DATA_ACCESS.VISIT_VIEWED', entity: 'Visit', entityId },
          { dedupeMs: 60_000 },
        ),
      );
    const visitA = '00000000-0000-4000-8000-00000000000a';
    const visitB = '00000000-0000-4000-8000-00000000000b';
    view(visitA);
    view(visitA); // a poll a moment later: skipped
    view(visitB); // another visit: recorded
    vi.setSystemTime(Date.now() + 61_000);
    view(visitA); // after the window: recorded again
    await audit.flushAccess();
    expect(db.written.flat()).toHaveLength(3);
  });
});
