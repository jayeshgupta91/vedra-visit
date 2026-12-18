/**
 * @file offline/checkoutQueue.ts
 * @module web/offline
 *
 * The offline check-out queue (SYSTEM_DESIGN §9.2, ROADMAP step 4). When a guard checks a visitor
 * out and the connection fails, the request is kept here and sent later. This file is the pure
 * logic (no React, no network of its own): storage and the "send one request" function are
 * injected, so it is unit-tested with an in-memory store and a fake sender.
 *
 * What is stored per item: the QR token or visit id, the gate id (sent as `x-gate-id`), the time
 * it was queued, a status and an error code. NO names, photos or phone numbers (CONVENTIONS §7).
 * The QR token is only useful until that visit is checked out, and the queue is wiped on logout.
 *
 * Idempotency: a check-out that timed out may have reached the server. When it is sent again the
 * server answers `409 INVALID_STATE` ("already checked out"); that counts as SUCCESS with a note,
 * never as an error the guard must resolve. Other 4xx answers are definite refusals: the item
 * becomes `failed`, stays visible and the guard can dismiss it. Connection problems, 401, 429 and
 * 5xx are transient: the item stays `pending` and the flush stops (the rest would fail the same way).
 *
 * Check-out time (ADR-036): every queued item is sent with `clientCheckedOutAt` = the time the guard
 * did it. The server keeps that time only when it is plausible (not before check-in, at most 2
 * minutes ahead of the server, not older than `visit.offlineCheckoutMaxHours`); otherwise it
 * silently records its own receive time and still answers 200 (it never rejects an item for its
 * time). So after a successful send the response's `checkOutAt` is compared with the claimed time
 * ({@link checkoutTimeNote}) and the flush summary counts the items that got the send time instead,
 * by reason, so the drawer can say so in plain words.
 */
import { ApiRequestError } from '@/api/client';
import { createStore, type Store } from '@/pwa/store';
import type { RecordStore } from './recordStore';

/** One check-out waiting to be sent. */
export interface QueuedCheckout {
  /** Local id (also the storage key). */
  id: string;
  /** `tenantId:userId` of the guard who queued it; other users' items are never shown or sent. */
  ownerKey: string;
  /** `qr`: `ref` is the badge QR token. `visit`: `ref` is the visit id. */
  kind: 'qr' | 'visit';
  /** The QR token or visit id. */
  ref: string;
  /** Gate the guard was standing at (`x-gate-id`), or null. */
  gateId: string | null;
  /** Badge number for display only (non-personal), or null (QR scans do not know it). */
  badgeNo: string | null;
  /** When the guard did it (ISO). Sent as `clientCheckedOutAt`; the server decides whether to keep it. */
  queuedAt: string;
  /** `pending`: will be (re)sent. `failed`: the server refused it; the guard dismisses it. */
  status: 'pending' | 'failed';
  /** Send attempts that reached a transient failure. */
  attempts: number;
  /** Contract error code of the last failure (e.g. `VISIT_NOT_FOUND`, `NETWORK_ERROR`), or null. */
  lastErrorCode: string | null;
}

/** What the guard asked for; the same shape as the `Checkout` contract plus display data. */
export interface CheckoutRequestInput {
  body: { qrToken: string } | { visitId: string };
  gateId: string | null;
  badgeNo?: string | null;
}

/** Why the server recorded its own time instead of the one the guard's device claimed. */
export type CheckoutTimeNote = 'TOO_OLD' | 'BEFORE_CHECK_IN' | 'FUTURE';

/** How far ahead of the server a device clock may be before the server stops trusting it (ms). */
const CLOCK_SKEW_MS = 2 * 60_000;
/** Rounding slack between the claimed and the recorded time (ms). */
const SAME_TIME_SLACK_MS = 5_000;

/**
 * Tells whether the server used the time the device claimed for a queued check-out, and if not,
 * why. The server applies the same three rules (visit-state.ts `effectiveCheckoutTime`), so the
 * reason can be worked out from the response alone.
 *
 * @param claimedAt - The time sent as `clientCheckedOutAt` (ISO).
 * @param result - The check-out response (any extra fields are ignored); without a usable
 *   `checkOutAt` nothing is concluded.
 * @returns null when the claimed time was recorded (or cannot be judged), else the reason.
 */
export function checkoutTimeNote(claimedAt: string, result: unknown): CheckoutTimeNote | null {
  const r = (result ?? {}) as { checkInAt?: string | null; checkOutAt?: string | null };
  const claimed = Date.parse(claimedAt);
  const recorded = r.checkOutAt ? Date.parse(r.checkOutAt) : NaN;
  if (Number.isNaN(claimed) || Number.isNaN(recorded)) return null;
  // Recorded as claimed, or a slightly-ahead device clock clamped to the server time.
  if (Math.abs(recorded - claimed) <= SAME_TIME_SLACK_MS) return null;
  if (claimed > recorded && claimed - recorded <= CLOCK_SKEW_MS + SAME_TIME_SLACK_MS) return null;
  const checkIn = r.checkInAt ? Date.parse(r.checkInAt) : NaN;
  if (!Number.isNaN(checkIn) && claimed < checkIn) return 'BEFORE_CHECK_IN';
  return claimed > recorded ? 'FUTURE' : 'TOO_OLD';
}

/** Result of one flush run. */
export interface FlushSummary {
  /** Sent and accepted. */
  sent: number;
  /** Server said INVALID_STATE: the visitor was already out. Counted as done. */
  alreadyOut: number;
  /** Refused by the server (kept as `failed` for the guard to see). */
  failed: number;
  /** Still pending afterwards (a transient failure stopped the run, or items were added meanwhile). */
  remaining: number;
  /**
   * Sent items for which the server recorded its own time instead of the saved one, by reason.
   * Absent when every sent item kept its real time.
   */
  serverTime?: { tooOld: number; beforeCheckIn: number; future: number };
}

/** What the UI reads. A new object on every change (for `useSyncExternalStore`). */
export interface QueueSnapshot {
  /** The owner's items, oldest first. */
  items: readonly QueuedCheckout[];
  /** True while a flush is running. */
  syncing: boolean;
  /** The last flush that did something, or null. Cleared when the guard dismisses it. */
  lastResult: (FlushSummary & { at: string }) | null;
}

/** What the queue needs from the outside. */
export interface CheckoutQueueDeps {
  /** Persistent storage of items (IndexedDB in the app). */
  store: RecordStore<QueuedCheckout>;
  /** Sends ONE check-out (with its `clientCheckedOutAt`); resolves with the response; rejects with `ApiRequestError`. */
  send: (item: QueuedCheckout) => Promise<unknown>;
  /** Clock (tests). */
  now?: () => Date;
  /** Id generator (tests). */
  newId?: () => string;
  /** Called after a flush that sent or settled at least one item (the app refreshes visit lists). */
  onSettled?: (summary: FlushSummary) => void;
}

/** The queue. */
export interface CheckoutQueue {
  /** Observable state. */
  store: Store<QueueSnapshot>;
  /**
   * Sets the signed-in user: loads this user's items from storage and DELETES items left by other
   * users on this device (privacy). Pass null when nobody is signed in.
   */
  setOwner: (ownerKey: string | null) => Promise<void>;
  /** Adds a check-out (or returns the equal pending one). Never throws: storage errors keep it in memory. */
  enqueue: (input: CheckoutRequestInput) => Promise<QueuedCheckout>;
  /** Sends pending items now, one by one, oldest first. Concurrent calls share one run. */
  flush: () => Promise<FlushSummary>;
  /** Removes one item (the guard dismisses a failed one). */
  dismiss: (id: string) => Promise<void>;
  /** Hides the "last result" notice. */
  clearResult: () => void;
  /** Empties memory and storage (logout). */
  reset: () => Promise<void>;
  /** The pending items of the current owner (not the failed ones). */
  pendingCount: () => number;
}

/** Error codes that mean "try again later", not "this request is wrong". */
function isTransient(error: unknown): boolean {
  if (!(error instanceof ApiRequestError)) return true;
  return (
    error.status === 0 ||
    error.status === 401 ||
    error.status === 408 ||
    error.status === 429 ||
    error.status >= 500
  );
}

const EMPTY: QueueSnapshot = { items: [], syncing: false, lastResult: null };

/** Creates a queue around the given storage and sender. */
export function createCheckoutQueue(deps: CheckoutQueueDeps): CheckoutQueue {
  const now = deps.now ?? (() => new Date());
  const newId =
    deps.newId ?? (() => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`);
  const snapshot = createStore<QueueSnapshot>(EMPTY);
  let owner: string | null = null;
  let running: Promise<FlushSummary> | null = null;

  const publish = (patch: Partial<QueueSnapshot>): void =>
    snapshot.set({ ...snapshot.get(), ...patch });
  const sorted = (items: readonly QueuedCheckout[]): QueuedCheckout[] =>
    [...items].sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
  const replaceItem = (item: QueuedCheckout): void =>
    publish({ items: sorted([...snapshot.get().items.filter((i) => i.id !== item.id), item]) });
  const dropItem = (id: string): void =>
    publish({ items: snapshot.get().items.filter((i) => i.id !== id) });
  // Storage is best-effort: the in-memory list stays correct even if IndexedDB fails, the item is
  // just lost on a reload. A failed write must never stop a check-out being queued.
  const persist = (item: QueuedCheckout): Promise<void> =>
    deps.store.put(item).catch(() => undefined);
  const unpersist = (id: string): Promise<void> => deps.store.remove(id).catch(() => undefined);

  async function setOwner(next: string | null): Promise<void> {
    owner = next;
    if (next === null) {
      snapshot.set(EMPTY);
      return;
    }
    let all: QueuedCheckout[] = [];
    try {
      all = await deps.store.getAll();
    } catch {
      // Unreadable storage: start empty rather than blocking the guard.
    }
    // Another user's items are removed, not hidden: they belong to a previous session on this device.
    await Promise.all(all.filter((i) => i.ownerKey !== next).map((i) => unpersist(i.id)));
    // Keep items queued in memory while storage was loading (enqueue right after login).
    const loaded = all.filter((i) => i.ownerKey === next);
    const known = new Set(loaded.map((i) => i.id));
    // An item queued before the owner was known ('unknown') belongs to whoever is signing in now.
    const memoryOnly = snapshot
      .get()
      .items.filter((i) => (i.ownerKey === next || i.ownerKey === 'unknown') && !known.has(i.id))
      .map((i) => ({ ...i, ownerKey: next }));
    await Promise.all(memoryOnly.map(persist));
    snapshot.set({ ...snapshot.get(), items: sorted([...loaded, ...memoryOnly]) });
  }

  async function enqueue(input: CheckoutRequestInput): Promise<QueuedCheckout> {
    const kind = 'qrToken' in input.body ? 'qr' : 'visit';
    const ref = 'qrToken' in input.body ? input.body.qrToken : input.body.visitId;
    const existing = snapshot
      .get()
      .items.find((i) => i.kind === kind && i.ref === ref && i.status === 'pending');
    // The same badge scanned again while offline must not become two items.
    if (existing) return existing;
    // A refused earlier attempt for the same thing is replaced by this new one.
    for (const old of snapshot.get().items.filter((i) => i.kind === kind && i.ref === ref)) {
      dropItem(old.id);
      void unpersist(old.id);
    }
    const item: QueuedCheckout = {
      id: newId(),
      ownerKey: owner ?? 'unknown',
      kind,
      ref,
      gateId: input.gateId,
      badgeNo: input.badgeNo ?? null,
      queuedAt: now().toISOString(),
      status: 'pending',
      attempts: 0,
      lastErrorCode: null,
    };
    replaceItem(item);
    await persist(item);
    return item;
  }

  async function run(): Promise<FlushSummary> {
    const summary: FlushSummary = { sent: 0, alreadyOut: 0, failed: 0, remaining: 0 };
    publish({ syncing: true });
    try {
      const todo = snapshot.get().items.filter((i) => i.status === 'pending');
      for (const item of todo) {
        // Dismissed or reset while the run was in progress.
        if (!snapshot.get().items.some((i) => i.id === item.id)) continue;
        try {
          const response = await deps.send(item);
          summary.sent += 1;
          const note = checkoutTimeNote(item.queuedAt, response);
          if (note) {
            const counts = (summary.serverTime ??= { tooOld: 0, beforeCheckIn: 0, future: 0 });
            if (note === 'TOO_OLD') counts.tooOld += 1;
            else if (note === 'BEFORE_CHECK_IN') counts.beforeCheckIn += 1;
            else counts.future += 1;
          }
          dropItem(item.id);
          await unpersist(item.id);
        } catch (error) {
          if (error instanceof ApiRequestError && error.code === 'INVALID_STATE') {
            // Already checked out (an earlier attempt got through, or someone else did it): done.
            summary.alreadyOut += 1;
            dropItem(item.id);
            await unpersist(item.id);
          } else if (isTransient(error)) {
            const code = error instanceof ApiRequestError ? error.code : 'NETWORK_ERROR';
            const retry = { ...item, attempts: item.attempts + 1, lastErrorCode: code };
            replaceItem(retry);
            await persist(retry);
            // The connection is down for everything behind it too: stop and try again later.
            break;
          } else {
            summary.failed += 1;
            const refused: QueuedCheckout = {
              ...item,
              status: 'failed',
              lastErrorCode: error instanceof ApiRequestError ? error.code : 'UNKNOWN',
            };
            replaceItem(refused);
            await persist(refused);
          }
        }
      }
    } finally {
      summary.remaining = snapshot.get().items.filter((i) => i.status === 'pending').length;
      const did = summary.sent + summary.alreadyOut + summary.failed > 0;
      publish({
        syncing: false,
        lastResult: did ? { ...summary, at: now().toISOString() } : snapshot.get().lastResult,
      });
      if (summary.sent + summary.alreadyOut > 0) deps.onSettled?.(summary);
    }
    return summary;
  }

  return {
    store: snapshot,
    setOwner,
    enqueue,
    flush: () => {
      running ??= run().finally(() => {
        running = null;
      });
      return running;
    },
    dismiss: async (id) => {
      dropItem(id);
      await unpersist(id);
    },
    clearResult: () => publish({ lastResult: null }),
    reset: async () => {
      owner = null;
      snapshot.set(EMPTY);
      await deps.store.clear().catch(() => undefined);
    },
    pendingCount: () => snapshot.get().items.filter((i) => i.status === 'pending').length,
  };
}
