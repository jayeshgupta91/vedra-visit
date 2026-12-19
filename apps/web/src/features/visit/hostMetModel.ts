/**
 * @file features/visit/hostMetModel.ts
 * @module web/features/visit
 *
 * The rules of "Met host" on screen (ADR-050, config `visit.hostConfirmsMeeting`), kept apart from
 * the components (HostMet.tsx) so pages and tests can use them. The API sends `hostMetAt` (null or
 * a time) only where the setting is on at the visit's site; absent = the feature is off.
 */
import type { VisitSummary } from '@entrygate/shared';

/**
 * Is "Met host" switched on for this visit? The API sends `hostMetAt` (null or a time) only where
 * `visit.hostConfirmsMeeting` is on at the visit's site.
 *
 * @param visit - A visit summary or detail.
 * @returns True when the status/button may be shown.
 */
export function hostMetEnabled(visit: Pick<VisitSummary, 'hostMetAt'>): boolean {
  return visit.hostMetAt !== undefined;
}

/**
 * Should the guard be warned at check-out? Only when the feature is on and the host has not
 * confirmed. The warning never blocks the check-out.
 *
 * @param visit - The visit being (or just) checked out.
 * @returns True when "Host has not confirmed the meeting" should show.
 */
export function needsMetWarning(visit: Pick<VisitSummary, 'hostMetAt'>): boolean {
  return visit.hostMetAt === null;
}
