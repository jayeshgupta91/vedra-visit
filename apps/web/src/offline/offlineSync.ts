/**
 * @file offline/offlineSync.ts
 * @module web/offline
 *
 * Wires the offline check-out queue and the offline "Inside now" copy into the running app: the
 * singletons backed by IndexedDB, the React hooks that read them, `queueCheckout()` for the
 * check-out screen and `useOfflineSync()` (mounted once in the guard layout) which decides WHEN
 * the queue is sent: at app start, when the browser reports it is online again, when the tab
 * becomes visible, every 30 s while something is pending, and when the service worker's
 * Background Sync event wakes the page.
 *
 * Why the page sends and not the service worker: the access token lives in page memory only
 * (api/client.ts, SYSTEM_DESIGN §10). The worker cannot authenticate, so on a `sync` event it just
 * tells the open pages to flush (see sw.ts), and the page does the real work.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { apiRequest } from '@/api/client';
import { getSelectedGateId } from '@/api/gate';
import { useAuth } from '@/auth/authContext';
import { useStore } from '@/pwa/store';
import {
  createCheckoutQueue,
  type CheckoutRequestInput,
  type QueueSnapshot,
  type QueuedCheckout,
} from './checkoutQueue';
import { createInsideCopy, type InsideCopy, type InsideCopyRecord } from './insideCopy';
import { createIdbStore, deleteOfflineDb } from './recordStore';

/** Background Sync tag registered with the service worker. Must match sw.ts. */
export const CHECKOUT_SYNC_TAG = 'eg-checkout-flush';

/** Message the service worker posts to the pages on a Background Sync event. Must match sw.ts. */
export const FLUSH_MESSAGE = 'FLUSH_CHECKOUT_QUEUE';

/** While something is pending and the browser says it is online, try again this often (ms). */
export const FLUSH_INTERVAL_MS = 30_000;

/** Pause before sending right after a check-out was queued by a timeout/transport error (ms). */
const QUICK_RETRY_MS = 4000;

let queryClient: QueryClient | null = null;

/**
 * Sends one queued check-out through the normal API client (so token refresh etc. apply), with the
 * time the guard really did it (`clientCheckedOutAt`, ADR-036): the server keeps it when it is
 * plausible, else records its own time (the queue notices, see checkoutTimeNote).
 */
function sendQueued(item: QueuedCheckout): Promise<unknown> {
  const when = { clientCheckedOutAt: item.queuedAt };
  return apiRequest('/visits/checkout', {
    method: 'POST',
    body: item.kind === 'qr' ? { qrToken: item.ref, ...when } : { visitId: item.ref, ...when },
    headers: item.gateId ? { 'x-gate-id': item.gateId } : {},
  });
}

/** The check-out queue of this device. */
export const checkoutQueue = createCheckoutQueue({
  store: createIdbStore<QueuedCheckout>('checkout-queue'),
  send: sendQueued,
  // Refresh "Inside now", the log and the check-out search so the guard sees the result.
  onSettled: () => {
    void queryClient?.invalidateQueries({ queryKey: ['visits'] });
    void queryClient?.invalidateQueries({ queryKey: ['dashboard'] });
  },
});

/** The offline copy of "Inside now" on this device. */
export const insideCopy = createInsideCopy({
  store: createIdbStore<InsideCopyRecord>('inside-copy'),
});

/**
 * Sends the queue now, unless this tab is offline or another tab is already sending
 * (Web Locks, where available: two tabs sending the same item would only produce a harmless
 * "already checked out" answer, but there is no reason to try).
 */
export async function flushCheckoutQueue(): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (checkoutQueue.pendingCount() === 0) return;
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks) {
    await checkoutQueue.flush();
    return;
  }
  await locks.request('eg-checkout-flush', { ifAvailable: true }, async (lock) => {
    if (lock) await checkoutQueue.flush();
  });
}

/** Asks the browser to wake the service worker for a Background Sync once the network is back. */
async function registerBackgroundSync(): Promise<void> {
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    const sync = (
      registration as unknown as { sync?: { register: (tag: string) => Promise<void> } } | undefined
    )?.sync;
    await sync?.register(CHECKOUT_SYNC_TAG);
  } catch {
    // Not supported (Safari, Firefox) or no service worker (dev): the online/interval triggers cover it.
  }
}

/**
 * Keeps a check-out that could not be sent. Called by `useCheckout` (api/visits.ts) when the API call
 * failed with a connection error (OFFLINE, TIMEOUT or NETWORK_ERROR).
 *
 * @param input - The request body and the badge number (display only).
 * @returns The queued item and how many check-outs are now waiting.
 * @sideeffect Writes IndexedDB, registers Background Sync, schedules a quick retry.
 */
export async function queueCheckout(
  input: Omit<CheckoutRequestInput, 'gateId'>,
): Promise<{ item: QueuedCheckout; pending: number }> {
  const item = await checkoutQueue.enqueue({ ...input, gateId: getSelectedGateId() });
  void registerBackgroundSync();
  // A timeout or dropped connection often recovers within seconds; an OFFLINE device simply skips.
  if (typeof window !== 'undefined')
    window.setTimeout(() => void flushCheckoutQueue(), QUICK_RETRY_MS);
  return { item, pending: checkoutQueue.pendingCount() };
}

/** The signed-in user's key for per-user local data: `tenantId:userId`, or null when signed out. */
export function useOwnerKey(): string | null {
  const { user } = useAuth();
  return user ? `${user.tenant.id}:${user.id}` : null;
}

/** The queue state: items, derived counts, whether a flush is running and the last result. */
export function useCheckoutQueue(): QueueSnapshot & {
  pending: readonly QueuedCheckout[];
  failed: readonly QueuedCheckout[];
} {
  const snapshot = useStore(checkoutQueue.store);
  return {
    ...snapshot,
    pending: snapshot.items.filter((i) => i.status === 'pending'),
    failed: snapshot.items.filter((i) => i.status === 'failed'),
  };
}

/** Number of queued items (pending and refused): what a logout would throw away. */
export function useQueuedCount(): number {
  return useSyncExternalStore(
    checkoutQueue.store.subscribe,
    () => checkoutQueue.store.get().items.length,
    () => 0,
  );
}

/** The offline copy of "Inside now" for this user, or null. Loads it from IndexedDB once. */
export function useInsideCopy(): InsideCopy | null {
  const ownerKey = useOwnerKey();
  const copy = useStore(insideCopy.store);
  useEffect(() => {
    if (ownerKey) void insideCopy.load(ownerKey);
  }, [ownerKey]);
  return copy && ownerKey && copy.ownerKey === ownerKey ? copy : null;
}

/**
 * Mount once in the guard layout. Loads the user's queue, then sends it when it is time (see the
 * file header). Renders nothing.
 */
export function useOfflineSync(): void {
  const ownerKey = useOwnerKey();
  const client = useQueryClient();

  useEffect(() => {
    queryClient = client;
  }, [client]);

  // App start / login: load this user's items (and delete other users' items), then try once.
  useEffect(() => {
    if (!ownerKey) return;
    let cancelled = false;
    void checkoutQueue.setOwner(ownerKey).then(() => {
      if (!cancelled) void flushCheckoutQueue();
    });
    return () => {
      cancelled = true;
    };
  }, [ownerKey]);

  useEffect(() => {
    if (!ownerKey) return;
    const flush = () => void flushCheckoutQueue();
    const onVisible = () => document.visibilityState === 'visible' && flush();
    const onMessage = (event: MessageEvent) => {
      if ((event.data as { type?: string } | null)?.type === FLUSH_MESSAGE) flush();
    };
    window.addEventListener('online', flush);
    document.addEventListener('visibilitychange', onVisible);
    navigator.serviceWorker?.addEventListener('message', onMessage);
    // Periodic retry: also covers "Wi-Fi without internet", where no `online` event ever fires.
    const timer = window.setInterval(flush, FLUSH_INTERVAL_MS);
    return () => {
      window.removeEventListener('online', flush);
      document.removeEventListener('visibilitychange', onVisible);
      navigator.serviceWorker?.removeEventListener('message', onMessage);
      window.clearInterval(timer);
    };
  }, [ownerKey]);
}

/**
 * Deletes everything the offline features keep on this device: the queue, the "Inside now" copy
 * and the IndexedDB database itself. Called from `clearLocalData`.
 *
 * @param opts.keepQueue - Keep the check-out queue (session expired, not a logout: the same user
 *   signs in again and the queue then continues; other users' items are deleted at their login).
 */
export async function clearOfflineData(opts: { keepQueue?: boolean } = {}): Promise<void> {
  await insideCopy.clear();
  if (opts.keepQueue) return;
  await checkoutQueue.reset();
  await deleteOfflineDb();
}
