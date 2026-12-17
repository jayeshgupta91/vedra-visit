/**
 * @file pwa/useWakeLock.ts
 * @module web/pwa
 *
 * Keeps the screen on while a guard screen is open (SYSTEM_DESIGN §9.1 "Works at the gate").
 * The browser releases the lock whenever the tab is hidden, so it is requested again when the
 * tab becomes visible. Silently does nothing where the Wake Lock API is missing.
 */
import { useEffect } from 'react';

/** Holds a screen wake lock while the calling component is mounted. */
export function useWakeLock(): void {
  useEffect(() => {
    if (!('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let disposed = false;

    const acquire = async () => {
      try {
        const next = await navigator.wakeLock.request('screen');
        if (disposed) await next.release();
        else lock = next;
      } catch {
        // Denied (battery saver, not visible): the screen may sleep; nothing else to do.
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void acquire();
    };

    void acquire();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisible);
      void lock?.release();
    };
  }, []);
}
