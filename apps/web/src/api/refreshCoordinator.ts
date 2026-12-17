/**
 * @file api/refreshCoordinator.ts
 * @module web/api
 *
 * Makes the token refresh safe across browser TABS (review finding #9, ADR-017).
 *
 * The problem: the refresh token rotates and the server treats a reused one as theft. All tabs of
 * a browser share one cookie jar, so when two tabs reload at the same instant both POST
 * `/auth/refresh` with the SAME cookie, and the second request looks like a replay. `client.ts`
 * already single-flights the refresh inside one tab; this module extends that across tabs:
 *
 *   1. Mutual exclusion (Web Locks API, `navigator.locks`): only one tab at a time may have a
 *      refresh in flight. The cookie is updated before the response reaches the page, so the next
 *      tab to take the lock sends the NEW cookie, which is a normal, valid rotation. This alone
 *      removes the replay.
 *   2. Result sharing (BroadcastChannel `eg-auth`): the tab that refreshed publishes the result.
 *      A tab that waited for the lock reuses it instead of rotating the token a second time (one
 *      rotation per reload burst, not one per tab). The token is only in memory and the channel is
 *      same-origin and not persisted, so the "no token in web storage" rule still holds.
 *   3. Fallback without Web Locks (old Safari, or plain-http LAN testing where `navigator.locks`
 *      is undefined because it needs a secure context): a small election over the same channel,
 *      where the tab with the lower random id (or the earlier announcement) refreshes and the
 *      others wait for its result. Best effort only; the server-side grace window (ADR-017) is the
 *      safety net there. Without a BroadcastChannel either, it degrades to a plain refresh.
 *
 * Correctness never depends on a broadcast arriving: if the shared result is missed, the waiting
 * tab simply performs its own (valid, sequential) refresh.
 *
 * Governing permission/config: none (transport concern).
 */
import type { AuthTokenResponse } from '@entrygate/shared';

/** Name of the Web Lock shared by all tabs of the app. */
export const REFRESH_LOCK_NAME = 'eg-refresh';
/** Name of the BroadcastChannel that carries refresh results between tabs. */
export const REFRESH_CHANNEL_NAME = 'eg-auth';

/** The subset of `LockManager` this module needs (so tests can supply a fake). */
export interface LockManagerLike {
  request<T>(
    name: string,
    options: { signal?: AbortSignal },
    callback: () => Promise<T>,
  ): Promise<T>;
}

/** The subset of `BroadcastChannel` this module needs. */
export interface ChannelLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  close(): void;
}

/** Tunables and test seams of {@link createRefreshCoordinator}. All have production defaults. */
export interface RefreshCoordinatorOptions {
  /** Lock manager; default `navigator.locks` (undefined outside secure contexts). Pass null to force the fallback. */
  locks?: LockManagerLike | null;
  /** Creates the channel on first use; default `new BroadcastChannel(name)`, null when unsupported. */
  createChannel?: (name: string) => ChannelLike | null;
  /** Clock; default `Date.now`. */
  now?: () => number;
  /** Random id of this tab for the election; default a random string. */
  tabId?: string;
  /** A shared result newer than this is reused (also capped at half the token lifetime). Default 10 s. */
  freshMs?: number;
  /** After waiting for the lock, how long to wait for the winner's broadcast. Default 150 ms. */
  graceMs?: number;
  /** Waiting for the lock longer than this proceeds without it (a hung holder must not block everyone). Default 20 s. */
  lockTimeoutMs?: number;
  /** Fallback: how long start announcements are collected before deciding the leader. Default 30 ms. */
  electionMs?: number;
  /** Fallback: how long a follower waits for the leader's result before refreshing itself. Default 8 s. */
  followerWaitMs?: number;
}

/** Options of one {@link RefreshCoordinator.refresh} call. */
export interface RefreshCallOptions {
  /** The access token that was just rejected (401); a shared result carrying it is not reused. */
  rejectedToken?: string | null;
}

/** Coordinates refreshes across tabs. */
export interface RefreshCoordinator {
  /**
   * Refreshes at most once per burst across all tabs.
   *
   * @param run - Performs the real `POST /auth/refresh` (and rotates the cookie).
   * @param opts - See {@link RefreshCallOptions}.
   * @returns The new session, from `run` or from another tab's recent refresh.
   * @throws Whatever `run` throws (never an error caused by the coordination itself).
   */
  refresh(
    run: () => Promise<AuthTokenResponse>,
    opts?: RefreshCallOptions,
  ): Promise<AuthTokenResponse>;
  /** Forget shared results here and in other tabs; call on login and logout. */
  invalidate(): void;
  /** Closes the channel (tests). */
  close(): void;
}

type Message =
  | { type: 'session'; session: AuthTokenResponse }
  | { type: 'failed' }
  | { type: 'invalidate' }
  | { type: 'start'; id: string; at: number };

interface Shared {
  session: AuthTokenResponse;
  receivedAt: number;
}

function isMessage(data: unknown): data is Message {
  return (
    typeof data === 'object' &&
    data !== null &&
    typeof (data as { type?: unknown }).type === 'string'
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function browserLocks(): LockManagerLike | null {
  // `navigator.locks` is undefined outside secure contexts (plain-http LAN) and in old browsers.
  const locks: LockManagerLike | undefined = (globalThis.navigator as Navigator | undefined)?.locks;
  return locks ?? null;
}

function browserChannel(name: string): ChannelLike | null {
  return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(name);
}

/**
 * Creates a coordinator. The app uses one instance (see `client.ts`); tests create several to
 * simulate several tabs sharing one lock manager and one channel hub.
 *
 * @param options - Seams and timings, see {@link RefreshCoordinatorOptions}.
 */
export function createRefreshCoordinator(
  options: RefreshCoordinatorOptions = {},
): RefreshCoordinator {
  const now = options.now ?? Date.now;
  const tabId = options.tabId ?? Math.random().toString(36).slice(2);
  const freshMs = options.freshMs ?? 10_000;
  const graceMs = options.graceMs ?? 150;
  const lockTimeoutMs = options.lockTimeoutMs ?? 20_000;
  const electionMs = options.electionMs ?? 30;
  const followerWaitMs = options.followerWaitMs ?? 8_000;
  const createChannel = options.createChannel ?? browserChannel;

  let channel: ChannelLike | null | undefined; // undefined = not created yet
  let shared: Shared | null = null;
  const peers = new Map<string, number>(); // fallback election: tab id -> announcement time (sender's clock)
  const waiters = new Set<() => void>();

  const getLocks = (): LockManagerLike | null =>
    options.locks === undefined ? browserLocks() : options.locks;

  function onMessage(data: unknown): void {
    if (!isMessage(data)) return;
    if (data.type === 'session') {
      shared = { session: data.session, receivedAt: now() };
      peers.clear(); // that refresh is over
      waiters.forEach((wake) => wake());
    } else if (data.type === 'failed') {
      // The leading tab's refresh failed: stop waiting for it and try on our own.
      peers.clear();
      waiters.forEach((wake) => wake());
    } else if (data.type === 'invalidate') {
      shared = null;
      peers.clear();
    } else {
      // The sender's clock, not our receive time: delivery latency must not decide who leads.
      peers.set(data.id, data.at);
    }
  }

  function getChannel(): ChannelLike | null {
    if (channel === undefined) {
      try {
        channel = createChannel(REFRESH_CHANNEL_NAME);
      } catch {
        channel = null;
      }
      channel?.addEventListener('message', (event) => onMessage(event.data));
    }
    return channel;
  }

  function post(message: Message): void {
    try {
      getChannel()?.postMessage(message);
    } catch {
      // A failed broadcast only costs another tab one extra (valid) refresh.
    }
  }

  /** A recent result from another tab that is not the token the caller just saw rejected. */
  function fresh(rejectedToken?: string | null): AuthTokenResponse | null {
    if (!shared) return null;
    const age = now() - shared.receivedAt;
    const limit = Math.min(freshMs, (shared.session.expiresIn * 1000) / 2);
    if (age > limit || shared.session.accessToken === rejectedToken) return null;
    return shared.session;
  }

  /** Resolves when a session message arrives, or after `ms`. */
  function waitForShared(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      waiters.add(done);
    });
  }

  async function runAndPublish(run: () => Promise<AuthTokenResponse>): Promise<AuthTokenResponse> {
    try {
      const session = await run();
      post({ type: 'session', session });
      return session;
    } catch (error) {
      post({ type: 'failed' });
      throw error;
    }
  }

  /** Runs `task` while holding the lock; returns null when the lock wait timed out. */
  async function withLock<T>(locks: LockManagerLike, task: () => Promise<T>): Promise<T | null> {
    const abort = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, lockTimeoutMs);
    try {
      return await locks.request(REFRESH_LOCK_NAME, { signal: abort.signal }, async () => {
        clearTimeout(timer); // acquired: the timeout only guards the wait
        return task();
      });
    } catch (error) {
      if (timedOut) return null;
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async function refreshWithLocks(
    locks: LockManagerLike,
    run: () => Promise<AuthTokenResponse>,
    rejectedToken?: string | null,
  ): Promise<AuthTokenResponse> {
    const requestedAt = now();
    const result = await withLock(locks, async () => {
      // Waiting means another tab held the lock, so its result is probably on its way; give the
      // broadcast a moment to arrive (it travels on a different channel than the lock grant).
      if (now() - requestedAt > 5 && !fresh(rejectedToken)) await waitForShared(graceMs);
      return fresh(rejectedToken) ?? (await runAndPublish(run));
    });
    // Lock wait timed out (a hung holder): refresh without it; the server grace window covers a race.
    return result ?? (await runAndPublish(run));
  }

  async function refreshByElection(
    run: () => Promise<AuthTokenResponse>,
    rejectedToken?: string | null,
  ): Promise<AuthTokenResponse> {
    if (!getChannel()) return run(); // no way to coordinate: plain per-tab refresh
    const announcedAt = now();
    post({ type: 'start', id: tabId, at: announcedAt });
    await sleep(electionMs);

    const earlier = fresh(rejectedToken);
    if (earlier) return earlier;

    // A peer leads if it announced clearly before us, or within the same moment with a lower id.
    const peerLeads = [...peers].some(
      ([id, at]) =>
        id !== tabId &&
        announcedAt - at < followerWaitMs && // ignore announcements of tabs that died long ago
        (at + electionMs < announcedAt || (Math.abs(at - announcedAt) <= electionMs && id < tabId)),
    );
    if (peerLeads) {
      await waitForShared(followerWaitMs);
      const result = fresh(rejectedToken);
      if (result) return result;
      // The leader never delivered (closed tab, failed refresh): do it ourselves.
    }
    return runAndPublish(run);
  }

  // Open the channel NOW, not on first use: a tab must already be listening when another tab
  // publishes, otherwise a tab that is waiting for the lock would never hear the result.
  getChannel();

  return {
    async refresh(run, opts = {}) {
      const reusable = fresh(opts.rejectedToken);
      if (reusable) return reusable;
      const locks = getLocks();
      return locks
        ? refreshWithLocks(locks, run, opts.rejectedToken)
        : refreshByElection(run, opts.rejectedToken);
    },
    invalidate() {
      shared = null;
      peers.clear();
      post({ type: 'invalidate' });
    },
    close() {
      channel?.close();
      channel = null;
    },
  };
}
