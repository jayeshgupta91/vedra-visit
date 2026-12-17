/**
 * @file features/ring/useElapsed.ts
 * @module web/features/ring
 *
 * `useElapsedSince(iso)`: whole seconds since an instant, re-rendering every second (the "waiting
 * 00:42" clock on the ring overlay).
 */
import { useEffect, useState } from 'react';

/** Seconds elapsed since `sinceIso`, ticking every second. */
export function useElapsedSince(sinceIso: string): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return Math.max(0, Math.floor((now - new Date(sinceIso).getTime()) / 1000));
}
