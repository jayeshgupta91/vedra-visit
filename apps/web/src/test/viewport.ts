/**
 * @file test/viewport.ts
 * @module web/test
 *
 * Test helper: pretend the browser is a phone (or not). jsdom has no layout, so the global
 * `matchMedia` stub in setup.ts never matches; `setMobileViewport(true)` swaps it for one that
 * matches the phone / compact breakpoints of `lib/useMediaQuery.ts`, which makes `ResponsiveList`
 * render cards instead of a table. Call `setMobileViewport(false)` in `afterEach` to restore.
 */
import { vi } from 'vitest';
import { COMPACT_QUERY, MOBILE_QUERY } from '@/lib/useMediaQuery';

/** Makes `window.matchMedia` report a phone-sized viewport (or the default "desktop" again). */
export function setMobileViewport(mobile: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: mobile && (query === MOBILE_QUERY || query === COMPACT_QUERY),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
}
