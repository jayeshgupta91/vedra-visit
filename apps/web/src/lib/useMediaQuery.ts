/**
 * @file lib/useMediaQuery.ts
 * @module web/lib
 *
 * Responsive helpers built on `window.matchMedia`: `useMediaQuery(query)` and the two named
 * breakpoints every screen uses, `useIsMobile()` (phone, < 768 px = below Ant Design `md`) and
 * `useIsCompact()` (< 992 px, below `lg`). Plain matchMedia instead of antd `Grid.useBreakpoint`
 * on purpose: it works in the guard layout without pulling the antd Grid code into the guard
 * route (budget 250 KB gz, CONVENTIONS §7) and returns the right value on the first render, so
 * there is no desktop-to-phone flash. In jsdom (no matchMedia) it reports "not mobile".
 */
import { useSyncExternalStore } from 'react';

/** Phone: below Ant Design's `md` breakpoint (768 px). */
export const MOBILE_QUERY = '(max-width: 767.98px)';
/** Phone or small tablet portrait: below `lg` (992 px). */
export const COMPACT_QUERY = '(max-width: 991.98px)';

/**
 * Subscribes to a CSS media query.
 *
 * @param query - A media query string, e.g. `(max-width: 767.98px)`.
 * @returns Whether the query currently matches (false when matchMedia does not exist).
 */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (notify) => {
      if (typeof window === 'undefined' || !window.matchMedia) return () => undefined;
      const mql = window.matchMedia(query);
      mql.addEventListener('change', notify);
      return () => mql.removeEventListener('change', notify);
    },
    () =>
      typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query).matches : false,
    () => false,
  );
}

/** True on a phone (< 768 px wide): tables become cards, drawers go full width. */
export function useIsMobile(): boolean {
  return useMediaQuery(MOBILE_QUERY);
}

/** True below 992 px (phone and small tablet portrait). */
export function useIsCompact(): boolean {
  return useMediaQuery(COMPACT_QUERY);
}

/** Drawer width: full width on a phone, `desktop` px otherwise. */
export function useDrawerWidth(desktop: number): number | string {
  return useIsMobile() ? '100%' : desktop;
}
