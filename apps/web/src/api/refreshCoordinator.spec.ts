/**
 * @file api/refreshCoordinator.spec.ts
 * @module web/api
 *
 * Cross-tab refresh coordination (review finding #9, ADR-017). "Tabs" are several coordinators
 * that share one fake lock manager and one fake channel hub, like tabs of one browser.
 */
import type { AuthTokenResponse } from '@entrygate/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  createRefreshCoordinator,
  type ChannelLike,
  type LockManagerLike,
  type RefreshCoordinatorOptions,
} from './refreshCoordinator';

const user = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'T',
  role: { code: 'ADMIN', name: 'Admin' },
  permissions: [],
  tenant: { id: '00000000-0000-4000-8000-0000000000a1', name: 'D', slug: 'demo' },
  sites: [],
} as unknown as AuthTokenResponse['user'];

const session = (accessToken: string): AuthTokenResponse => ({ accessToken, expiresIn: 900, user });
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A lock manager with real mutual exclusion and abort-before-grant, like `navigator.locks`. */
function fakeLocks(): LockManagerLike & { held: boolean } {
  let tail: Promise<unknown> = Promise.resolve();
  const manager = {
    held: false,
    request<T>(_name: string, options: { signal?: AbortSignal }, callback: () => Promise<T>) {
      const result = new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(new DOMException('aborted', 'AbortError'));
        options.signal?.addEventListener('abort', onAbort);
        tail = tail.then(async () => {
          if (options.signal?.aborted) return;
          options.signal?.removeEventListener('abort', onAbort);
          manager.held = true;
          try {
            resolve(await callback());
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          } finally {
            manager.held = false;
          }
        });
      });
      return result;
    },
  };
  return manager;
}

/** A lock manager whose lock is held forever by somebody else. */
const stuckLocks = (): LockManagerLike => ({
  request: (_name, options) =>
    new Promise((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => reject(new DOMException('x', 'AbortError')));
    }),
});

/** A BroadcastChannel hub: a message reaches every OTHER channel, asynchronously. */
function fakeHub() {
  const channels = new Set<{ listeners: Array<(e: { data: unknown }) => void> }>();
  return (): ChannelLike => {
    const self = { listeners: [] as Array<(e: { data: unknown }) => void> };
    channels.add(self);
    return {
      postMessage(message) {
        for (const other of channels) {
          if (other !== self)
            setTimeout(() => other.listeners.forEach((l) => l({ data: message })), 0);
        }
      },
      addEventListener(_type, listener) {
        self.listeners.push(listener);
      },
      close() {
        channels.delete(self);
      },
    };
  };
}

const fast: RefreshCoordinatorOptions = { graceMs: 40, electionMs: 10, followerWaitMs: 300 };

describe('refreshCoordinator with Web Locks', () => {
  it('two tabs refresh once: the second reuses the first result instead of rotating again', async () => {
    const locks = fakeLocks();
    const createChannel = fakeHub();
    const a = createRefreshCoordinator({ ...fast, locks, createChannel, tabId: 'a' });
    const b = createRefreshCoordinator({ ...fast, locks, createChannel, tabId: 'b' });
    let inFlight = 0;
    let maxInFlight = 0;
    const run = vi.fn(async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await sleep(30);
      inFlight--;
      return session('t1');
    });

    const [ra, rb] = await Promise.all([a.refresh(run), b.refresh(run)]);

    expect(run).toHaveBeenCalledTimes(1);
    expect(maxInFlight).toBe(1);
    expect(ra.accessToken).toBe('t1');
    expect(rb.accessToken).toBe('t1');
  });

  it('never runs two refreshes at once even when the result is not shared (no channel)', async () => {
    const locks = fakeLocks();
    const a = createRefreshCoordinator({ ...fast, locks, createChannel: () => null });
    const b = createRefreshCoordinator({ ...fast, locks, createChannel: () => null });
    let inFlight = 0;
    let maxInFlight = 0;
    let n = 0;
    const run = async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await sleep(20);
      inFlight--;
      return session(`t${++n}`);
    };

    const results = await Promise.all([a.refresh(run), b.refresh(run)]);

    expect(maxInFlight).toBe(1); // sequential, so the second one sent the rotated cookie
    expect(results.map((r) => r.accessToken).sort()).toEqual(['t1', 't2']);
  });

  it('does not reuse a shared result that is the token the caller just saw rejected', async () => {
    const locks = fakeLocks();
    const createChannel = fakeHub();
    const a = createRefreshCoordinator({ ...fast, locks, createChannel });
    const b = createRefreshCoordinator({ ...fast, locks, createChannel });
    await a.refresh(() => Promise.resolve(session('t1')));
    await sleep(10); // let the broadcast reach b

    const run = vi.fn(() => Promise.resolve(session('t2')));
    const result = await b.refresh(run, { rejectedToken: 't1' });

    expect(run).toHaveBeenCalledTimes(1);
    expect(result.accessToken).toBe('t2');
  });

  it('reuses a recent shared result for a caller holding an older rejected token', async () => {
    const locks = fakeLocks();
    const createChannel = fakeHub();
    const a = createRefreshCoordinator({ ...fast, locks, createChannel });
    const b = createRefreshCoordinator({ ...fast, locks, createChannel });
    await a.refresh(() => Promise.resolve(session('t1')));
    await sleep(10);

    const run = vi.fn(() => Promise.resolve(session('t2')));
    const result = await b.refresh(run, { rejectedToken: 't0' });

    expect(run).not.toHaveBeenCalled();
    expect(result.accessToken).toBe('t1');
  });

  it('refreshes again once the shared result is older than freshMs', async () => {
    let clock = 1_000;
    const locks = fakeLocks();
    const createChannel = fakeHub();
    const opts = { ...fast, locks, createChannel, now: () => clock };
    const a = createRefreshCoordinator(opts);
    const b = createRefreshCoordinator(opts);
    await a.refresh(() => Promise.resolve(session('t1')));
    await sleep(10);
    clock += 60_000;

    const result = await b.refresh(() => Promise.resolve(session('t2')));

    expect(result.accessToken).toBe('t2');
  });

  it('invalidate() drops the shared result in this tab and in the others', async () => {
    const locks = fakeLocks();
    const createChannel = fakeHub();
    const a = createRefreshCoordinator({ ...fast, locks, createChannel });
    const b = createRefreshCoordinator({ ...fast, locks, createChannel });
    await a.refresh(() => Promise.resolve(session('t1')));
    await sleep(10); // b now holds t1
    a.invalidate();
    await sleep(10);

    const result = await b.refresh(() => Promise.resolve(session('t2')));

    expect(result.accessToken).toBe('t2');
  });

  it('a failed refresh is thrown to its caller and the waiting tab then tries itself', async () => {
    const locks = fakeLocks();
    const createChannel = fakeHub();
    const a = createRefreshCoordinator({ ...fast, locks, createChannel });
    const b = createRefreshCoordinator({ ...fast, locks, createChannel });
    const boom = new Error('network');
    const runA = async () => {
      await sleep(20);
      throw boom;
    };
    const runB = vi.fn(() => Promise.resolve(session('t2')));

    const [ra, rb] = await Promise.allSettled([a.refresh(runA), b.refresh(runB)]);

    expect(ra).toEqual({ status: 'rejected', reason: boom }); // the error is passed through untouched
    expect(rb).toMatchObject({ status: 'fulfilled', value: { accessToken: 't2' } });
    expect(runB).toHaveBeenCalledTimes(1);
  });

  it('proceeds without the lock when waiting for it times out (a hung holder)', async () => {
    const c = createRefreshCoordinator({
      ...fast,
      locks: stuckLocks(),
      createChannel: () => null,
      lockTimeoutMs: 30,
    });

    const result = await c.refresh(() => Promise.resolve(session('t1')));

    expect(result.accessToken).toBe('t1');
  });

  it('keeps the lock-wait timeout from aborting a refresh that already holds the lock', async () => {
    const locks = fakeLocks();
    const c = createRefreshCoordinator({
      ...fast,
      locks,
      createChannel: () => null,
      lockTimeoutMs: 20,
    });
    const run = vi.fn(async () => {
      await sleep(60); // longer than lockTimeoutMs, but the lock was acquired at once
      return session('t1');
    });

    const result = await c.refresh(run);

    expect(run).toHaveBeenCalledTimes(1);
    expect(result.accessToken).toBe('t1');
  });

  it('still works when the channel cannot be created or throws', async () => {
    const locks = fakeLocks();
    const c = createRefreshCoordinator({
      ...fast,
      locks,
      createChannel: () => {
        throw new Error('unsupported');
      },
    });

    const result = await c.refresh(() => Promise.resolve(session('t1')));

    expect(result.accessToken).toBe('t1');
  });
});

describe('refreshCoordinator fallback without Web Locks', () => {
  it('elects one tab to refresh; the other waits and reuses its result', async () => {
    const createChannel = fakeHub();
    const a = createRefreshCoordinator({ ...fast, locks: null, createChannel, tabId: 'a' });
    const b = createRefreshCoordinator({ ...fast, locks: null, createChannel, tabId: 'b' });
    const run = vi.fn(async () => {
      await sleep(30);
      return session('t1');
    });

    const [ra, rb] = await Promise.all([a.refresh(run), b.refresh(run)]);

    expect(run).toHaveBeenCalledTimes(1);
    expect(ra.accessToken).toBe('t1');
    expect(rb.accessToken).toBe('t1');
  });

  it('a follower refreshes itself when the leader never delivers (closed tab)', async () => {
    const createChannel = fakeHub();
    const dead = createChannel(); // announces, then never answers
    const b = createRefreshCoordinator({
      ...fast,
      locks: null,
      createChannel,
      tabId: 'b',
      followerWaitMs: 60,
    });
    dead.postMessage({ type: 'start', id: 'a', at: Date.now() });
    await sleep(25); // the announcement is clearly earlier than b's own
    const run = vi.fn(() => Promise.resolve(session('t2')));

    const result = await b.refresh(run);

    expect(result.accessToken).toBe('t2');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('a follower tries itself at once when the leader reports a failure', async () => {
    const createChannel = fakeHub();
    const a = createRefreshCoordinator({ ...fast, locks: null, createChannel, tabId: 'a' });
    const b = createRefreshCoordinator({
      ...fast,
      locks: null,
      createChannel,
      tabId: 'b',
      followerWaitMs: 5_000,
    });
    const started = Date.now();
    const runA = async () => {
      await sleep(30);
      throw new Error('network');
    };
    const runB = vi.fn(() => Promise.resolve(session('t2')));

    const [ra, rb] = await Promise.allSettled([a.refresh(runA), b.refresh(runB)]);

    expect(ra.status).toBe('rejected');
    expect(rb).toMatchObject({ status: 'fulfilled', value: { accessToken: 't2' } });
    expect(Date.now() - started).toBeLessThan(2_000); // did not sit out followerWaitMs
  });

  it('degrades to a plain refresh when there is no channel either', async () => {
    const c = createRefreshCoordinator({ ...fast, locks: null, createChannel: () => null });
    const run = vi.fn(() => Promise.resolve(session('t1')));

    const result = await c.refresh(run);

    expect(result.accessToken).toBe('t1');
    expect(run).toHaveBeenCalledTimes(1);
  });
});
