/**
 * @file utils/clearLocalData.ts
 * @module web/utils
 *
 * Wipes everything this device kept for the logged-in user. Called on logout and when the session
 * is lost (CONVENTIONS §7: "Clear IndexedDB on logout"). What lives here: the offline check-out
 * queue and the offline "Inside now" copy (IndexedDB, see offline/offlineSync.ts), and the cached
 * config snapshot (localStorage; configuration, not personal data, but it belongs to the user's
 * site and role). Everything else the app keeps is in memory, or non-personal device settings
 * (language, theme, gate).
 */
import { clearSnapshot } from '@/config/snapshotStore';
import { clearOfflineData } from '@/offline/offlineSync';

/** Options of {@link clearLocalData}. */
export interface ClearLocalDataOptions {
  /**
   * Keep the check-out queue. Used when the session EXPIRED (the guard did not log out): those
   * check-outs were already done at the gate, so dropping them silently would leave visitors
   * "inside". The queue holds no names or photos, belongs to that user only, and is deleted if a
   * different user signs in or the guard logs out explicitly.
   */
  keepCheckoutQueue?: boolean;
}

/** Clears per-user local data. Safe to call at any time; never rejects. */
export async function clearLocalData(opts: ClearLocalDataOptions = {}): Promise<void> {
  clearSnapshot();
  try {
    await clearOfflineData({ keepQueue: opts.keepCheckoutQueue });
  } catch {
    // Storage errors must never block a logout.
  }
}
