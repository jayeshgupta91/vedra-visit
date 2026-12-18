/**
 * @file config/snapshotStore.ts
 * @module web/config
 *
 * The in-memory home of the config snapshot (`GET /config/snapshot`, SYSTEM_DESIGN §5.9): the
 * resolved, non-sensitive configuration, label overrides and lookup lists for the signed-in user's
 * site, gate and role. It is a tiny external store (not React context) because the readers sit
 * ABOVE the query client in the provider tree: the label provider (overrides) and the theme
 * provider (branding) must see it, while only `ConfigSync` (inside auth) can fetch it.
 *
 * Offline start: the last snapshot is mirrored to localStorage (`eg.config.snapshot.v1`) so a
 * reload with no network still has the tenant's labels, branding, lookups and timings (SYSTEM_DESIGN
 * §9.2 "Runtime caching"). It holds configuration only, never personal data (CONVENTIONS §7), and
 * is wiped on logout together with the other per-user data (utils/clearLocalData.ts). The stored
 * copy remembers the user and gate it was built for: a different user or gate must not reuse its
 * ETag (the snapshot depends on both).
 *
 * Kept free of Zod and of the registry on purpose: this module is in the guard route's first
 * download (250 KB budget, CONVENTIONS §7).
 */
import { useSyncExternalStore } from 'react';
import type { ConfigSnapshot } from '@entrygate/shared';

const STORAGE_KEY = 'eg.config.snapshot.v1';

/** What the store holds. */
export interface SnapshotState {
  /** The snapshot, or null before the first successful load (and after logout). */
  snapshot: ConfigSnapshot | null;
  /** Strong ETag of that snapshot, sent back as `If-None-Match`. */
  etag: string | null;
  /** The user the snapshot was loaded for. */
  userId: string | null;
  /** The gate (`x-gate-id`) it was loaded for; part of the scope. */
  gateId: string | null;
}

const EMPTY: SnapshotState = { snapshot: null, etag: null, userId: null, gateId: null };

/** Reads the mirrored copy; a corrupt or foreign value counts as "none". */
function hydrate(): SnapshotState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return EMPTY;
    const parsed = JSON.parse(raw) as SnapshotState;
    return typeof parsed.snapshot?.version === 'number' ? { ...EMPTY, ...parsed } : EMPTY;
  } catch {
    return EMPTY;
  }
}

let state: SnapshotState = hydrate();
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

/** The current state, for non-React callers (the conditional fetch). */
export function getSnapshotState(): SnapshotState {
  return state;
}

/**
 * Stores a freshly loaded snapshot and mirrors it to localStorage.
 *
 * @param next - Snapshot, its ETag and the user/gate it belongs to.
 */
export function setSnapshotState(next: SnapshotState): void {
  state = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage full or blocked: the snapshot just will not survive an offline reload.
  }
  emit();
}

/** Forgets the snapshot (logout, lost session). Screens fall back to the built-in defaults. */
export function clearSnapshot(): void {
  state = EMPTY;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to remove.
  }
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The current config snapshot, or null while none has loaded. Re-renders on every change. */
export function useSnapshot(): ConfigSnapshot | null {
  return useSyncExternalStore(
    subscribe,
    () => state.snapshot,
    () => null,
  );
}
