/**
 * @file pwa/online.ts
 * @module web/pwa
 *
 * `useOnlineStatus()`: true while the browser believes it has a network connection. Drives the
 * offline banner (SYSTEM_DESIGN §9.2 "Offline shell"). `navigator.onLine` can be optimistic
 * (connected to Wi-Fi without internet), which is why API errors are also shown plainly.
 */
import { useSyncExternalStore } from 'react';

function subscribe(listener: () => void): () => void {
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
}

/** True when online. */
export function useOnlineStatus(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => navigator.onLine,
    () => true,
  );
}
