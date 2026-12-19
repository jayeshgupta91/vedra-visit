/**
 * @file offline/insideCopy.ts
 * @module web/offline
 *
 * The offline copy of the "Inside now" list (SYSTEM_DESIGN §9.2 "Emergency list offline"). Every
 * successful load of the list is saved in memory and in IndexedDB so that, if the server cannot
 * be reached during an evacuation, the guard can still open and print who is inside, clearly
 * labelled "Offline copy from <time>".
 *
 * Privacy: only what the paper list needs is kept: name, visitor type, host name, badge number
 * and check-in time. No photos, no phone numbers, no ID details. The copy belongs to the signed-in
 * user and is deleted on logout (`clearLocalData`).
 */
import type { VisitSummary } from '@entrygate/shared';
import { createStore, type Store } from '@/pwa/store';
import type { RecordStore } from './recordStore';

/** One person on the offline list. */
export interface InsideRow {
  id: string;
  fullName: string;
  typeName: string;
  typeColor: string;
  hostName: string;
  badgeNo: string | null;
  /** ISO time of check-in. */
  checkInAt: string;
  overstay: boolean;
  /** Masked mobile number: only on the LIVE list, never saved (see {@link toInsideRows}). */
  mobileMasked?: string;
}

/** A saved list. */
export interface InsideCopy {
  /** `tenantId:userId` of the guard it belongs to. */
  ownerKey: string;
  /** When the list was last loaded from the server (ISO). */
  savedAt: string;
  rows: InsideRow[];
}

/** The stored record: one per device (key `inside`). */
export interface InsideCopyRecord extends InsideCopy {
  id: 'inside';
}

/**
 * Keeps only the fields the evacuation list needs (drops photo ids and QR tokens).
 *
 * @param items - The visits from `GET /visits/inside`.
 * @param withMobile - Add the masked mobile number (the live printout shows it). Rows that are
 *   saved to the device are built WITHOUT it: the offline copy needs no phone numbers.
 */
export function toInsideRows(items: readonly VisitSummary[], withMobile = false): InsideRow[] {
  return items.map((v) => ({
    id: v.id,
    fullName: v.visitor.fullName,
    typeName: v.visitorType.name,
    typeColor: v.visitorType.color,
    hostName: v.host.name,
    badgeNo: v.badgeNo,
    checkInAt: v.checkInAt ?? v.createdAt,
    overstay: v.overstay,
    // Only ever the masked number: `visitor.mobile` (full, ADR-049) is never copied, so neither
    // the printout nor the device keeps a full number.
    ...(withMobile ? { mobileMasked: v.visitor.mobileMasked } : {}),
  }));
}

/** Saves at most this often when the list did not change (ms). */
export const COPY_REFRESH_MS = 30_000;

/** The signature of a list: who is inside, so a change is saved at once. */
function signature(rows: readonly InsideRow[]): string {
  return rows
    .map((r) => r.id)
    .sort()
    .join(',');
}

/** The offline copy keeper. */
export interface InsideCopyKeeper {
  /** Observable current copy (null = none). */
  store: Store<InsideCopy | null>;
  /**
   * Loads the saved copy of this user from storage into memory (after login or a reload).
   * A copy that belongs to someone else is deleted.
   */
  load: (ownerKey: string) => Promise<InsideCopy | null>;
  /** Reads the saved copy whoever it belongs to (the pre-login "cannot connect" screen). */
  loadAny: () => Promise<InsideCopy | null>;
  /**
   * Saves a freshly loaded list. Skipped when the list is the same people as the last save and
   * the last save was less than {@link COPY_REFRESH_MS} ago, so a 5 s poll does not write every time.
   */
  save: (ownerKey: string, rows: InsideRow[]) => Promise<void>;
  /** Deletes the copy (logout). */
  clear: () => Promise<void>;
}

/** Creates the keeper around a storage and a clock. */
export function createInsideCopy(deps: {
  store: RecordStore<InsideCopyRecord>;
  now?: () => Date;
}): InsideCopyKeeper {
  const now = deps.now ?? (() => new Date());
  const state = createStore<InsideCopy | null>(null);
  const readStored = async (): Promise<InsideCopy | null> => {
    try {
      const record = (await deps.store.getAll()).find((r) => r.id === 'inside');
      return record
        ? { ownerKey: record.ownerKey, savedAt: record.savedAt, rows: record.rows }
        : null;
    } catch {
      return null;
    }
  };
  return {
    store: state,
    load: async (ownerKey) => {
      const stored = await readStored();
      if (stored && stored.ownerKey !== ownerKey) {
        await deps.store.clear().catch(() => undefined);
        return state.get()?.ownerKey === ownerKey ? state.get() : null;
      }
      // The in-memory copy may be newer than the stored one (saved while this load was running).
      const current = state.get();
      const best =
        current && current.ownerKey === ownerKey && (!stored || current.savedAt >= stored.savedAt)
          ? current
          : stored;
      state.set(best);
      return best;
    },
    loadAny: async () => state.get() ?? (await readStored()),
    save: async (ownerKey, rows) => {
      const previous = state.get();
      const at = now();
      if (
        previous &&
        previous.ownerKey === ownerKey &&
        signature(previous.rows) === signature(rows) &&
        at.getTime() - new Date(previous.savedAt).getTime() < COPY_REFRESH_MS
      ) {
        return;
      }
      const copy: InsideCopy = { ownerKey, savedAt: at.toISOString(), rows };
      state.set(copy);
      await deps.store.put({ id: 'inside', ...copy }).catch(() => undefined);
    },
    clear: async () => {
      state.set(null);
      await deps.store.clear().catch(() => undefined);
    },
  };
}
