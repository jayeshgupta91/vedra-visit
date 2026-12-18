/**
 * @file lib/useNow.ts
 * @module web/lib
 *
 * `useNow(intervalMs)`: the current time in ms, re-rendering on an interval. Used by countdowns
 * (approval due times, the check-out undo window) so each component does not own its own timer
 * logic. Pass `null` to stop ticking (nothing to count down).
 */
import { useEffect, useState } from 'react';

/**
 * @param intervalMs - Tick length in ms, or null to pause.
 * @returns `Date.now()` as of the last tick.
 */
export function useNow(intervalMs: number | null = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (intervalMs === null) return undefined;
    // One immediate refresh (in a callback, not in the effect body) so a countdown that starts
    // late does not show a stale value for a whole interval.
    const first = setTimeout(() => setNow(Date.now()), 0);
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [intervalMs]);
  return now;
}
