/**
 * @file features/ring/alertsStore.ts
 * @module web/features/ring
 *
 * Remembers on this device that the host tapped "Enable alerts" (a boolean flag only, not
 * personal data). The browser's autoplay policy still needs a tap after every page load before
 * sound may play; `ApprovalRinger` re-unlocks the audio on the first tap when the flag is set.
 */
import { useSyncExternalStore } from 'react';

const KEY = 'eg.alerts';
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** Stores the choice and notifies subscribers. */
export function setAlertsEnabled(enabled: boolean): void {
  try {
    if (enabled) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    // Storage blocked: alerts then need enabling again after a reload.
  }
  listeners.forEach((l) => l());
}

/** Are alerts enabled on this device? */
export function useAlertsEnabled(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    read,
    () => false,
  );
}
