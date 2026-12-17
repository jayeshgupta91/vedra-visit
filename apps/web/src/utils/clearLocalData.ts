/**
 * @file utils/clearLocalData.ts
 * @module web/utils
 *
 * Wipes everything this device kept for the logged-in user. Called on logout and when the session
 * is lost (CONVENTIONS §7: "Clear IndexedDB on logout"). Today only the in-memory state exists;
 * the offline check-out queue and the emergency "Inside now" list (step 4) register their
 * IndexedDB databases here.
 * TODO(step-4): delete the offline queue + inside-now IndexedDB stores.
 */

/** Clears per-user local data. Safe to call at any time. */
export function clearLocalData(): Promise<void> {
  return Promise.resolve();
}
