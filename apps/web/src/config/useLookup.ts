/**
 * @file config/useLookup.ts
 * @module web/config
 *
 * Reads a lookup list (visit purposes, departments, ID types) from the config snapshot. Kept apart
 * from `snapshotStore.ts` because only the check-in screens (a lazy chunk) need it, so the guard
 * route's first download does not carry it.
 */
import type { ConfigSnapshot } from '@entrygate/shared';
import { useSnapshot } from './snapshotStore';

/** One active lookup item as served in the snapshot. */
export type SnapshotLookupItem = ConfigSnapshot['lookups'][number]['items'][number];

/**
 * The active items of a lookup list (e.g. `PURPOSE`), in display order.
 *
 * @param code - List code, upper case.
 * @returns The items, or `undefined` when the snapshot has no such list (not loaded, or the list
 *   is switched off): callers then use their built-in fallback.
 */
export function useLookup(code: string): readonly SnapshotLookupItem[] | undefined {
  const snapshot = useSnapshot();
  return snapshot?.lookups.find((list) => list.code === code)?.items;
}
