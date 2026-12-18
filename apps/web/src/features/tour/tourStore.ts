/**
 * @file features/tour/tourStore.ts
 * @module web/features/tour
 *
 * Remembers which first-run tours a user has finished or dismissed, in `localStorage`. The key is
 * `eg.tour.v1.<userId>.<area>` and the value `1`: a user id is an opaque UUID and nothing else is
 * stored, so no personal data is kept (CONVENTIONS §7). Keyed per user so two people sharing a
 * tablet each get their own tour once. Tiny on purpose: the guard layout imports this file, so it
 * must not drag the tour UI (a lazy chunk) into the guard bundle.
 */

/** The role areas that have a tour. */
export type TourArea = 'guard' | 'admin' | 'host';

/** Bump the version in the key to show an improved tour to everyone again. */
const keyOf = (userId: string, area: TourArea) => `eg.tour.v1.${userId}.${area}`;

/**
 * Has this user already seen (finished or dismissed) the tour of an area?
 * Storage errors (private mode) count as "seen" so a broken browser never nags.
 *
 * @param userId - Id of the logged-in user.
 * @param area - Role area of the tour.
 */
export function isTourDone(userId: string, area: TourArea): boolean {
  try {
    return localStorage.getItem(keyOf(userId, area)) === '1';
  } catch {
    return true;
  }
}

/**
 * Records that the user finished or dismissed the tour (never shown again for that user and area).
 *
 * @param userId - Id of the logged-in user.
 * @param area - Role area of the tour.
 */
export function markTourDone(userId: string, area: TourArea): void {
  try {
    localStorage.setItem(keyOf(userId, area), '1');
  } catch {
    // Storage unavailable: the tour may show again next time; nothing else to do.
  }
}
