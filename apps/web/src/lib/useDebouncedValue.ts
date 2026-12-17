/**
 * @file lib/useDebouncedValue.ts
 * @module web/lib
 *
 * `useDebouncedValue`: returns `value` after it has stopped changing for `delayMs`, so a search
 * box does not fire one request per keystroke.
 */
import { useEffect, useState } from 'react';

/**
 * Debounces a value.
 *
 * @param value - The fast-changing value (e.g. the text in a search box).
 * @param delayMs - Quiet time before the new value is returned (default 300).
 */
export function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}
