/**
 * @file features/invites/inviteFormat.ts
 * @module web/features/invites
 *
 * Small pure helpers shared by the host, admin and guard invite screens: local dates and times,
 * the window text ("18 Dec, 10:00 am to 12:00 pm"), and the tag colour / label key of an arrival
 * state, a person's state and an invite status, and the people-count line ("2 people · 1 arrived").
 * No React, so they are unit tested directly.
 *
 * Why local dates: the invite window is typed as a date plus times on the user's own device; the
 * server stores instants and answers "today" in the site's time zone. Devices at a site run in the
 * site's zone, so the two agree (ADR-039 notes the limit for a user travelling across zones).
 */
import {
  type ArrivalWindowState,
  type Invite,
  type InviteStatus,
  type InviteVisitorState,
  isAllDayWindow,
} from '@entrygate/shared';
import type { LabelKey } from '@/i18n/en';
import type { LabelVars } from '@/i18n/labels';

const two = (n: number): string => String(n).padStart(2, '0');

/** `YYYY-MM-DD` of a Date in the device's time zone (not UTC). */
export function localDate(d: Date = new Date()): string {
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** `HH:mm` of a Date in the device's time zone. */
export function localTime(d: Date): string {
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Moves a `YYYY-MM-DD` date by whole days (calendar days, safe across daylight-saving changes). */
export function addDays(date: string, days: number): string {
  const [y = 1970, m = 1, d = 1] = date.split('-').map(Number);
  return localDate(new Date(y, m - 1, d + days));
}

/**
 * Builds the ISO instant of a local date + time.
 *
 * @param date - `YYYY-MM-DD`.
 * @param time - `HH:mm`.
 * @returns ISO string (UTC `Z`), accepted by the contract's `IsoDateTime`.
 */
export function toIso(date: string, time: string): string {
  return new Date(`${date}T${time}:00`).toISOString();
}

const TIME_FORMAT = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' });
const DAY_FORMAT = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: '2-digit',
  month: 'short',
});

/** "10:30 am" in the device's time zone. */
export function fmtTime(iso: string): string {
  return TIME_FORMAT.format(new Date(iso));
}

/** "Fri, 18 Dec" in the device's time zone. */
export function fmtDay(iso: string): string {
  return DAY_FORMAT.format(new Date(iso));
}

/**
 * The expected window as one line: "Fri, 18 Dec · 10:00 am to 12:00 pm", both days when the
 * window crosses midnight, or "Fri, 18 Dec · Any time" for a window without a fixed time (ADR-057).
 *
 * @param anyTime - The translated "Any time" text (`inv.anyTime`).
 */
export function fmtWindow(fromIso: string, toIso_: string, anyTime = 'Any time'): string {
  if (isAllDayWindow(fromIso, toIso_)) return `${fmtDay(fromIso)} · ${anyTime}`;
  const from = new Date(fromIso);
  const to = new Date(toIso_);
  if (localDate(from) === localDate(to)) {
    return `${fmtDay(fromIso)} · ${fmtTime(fromIso)} – ${fmtTime(toIso_)}`;
  }
  return `${fmtDay(fromIso)} ${fmtTime(fromIso)} – ${fmtDay(toIso_)} ${fmtTime(toIso_)}`;
}

/** Tag presentation: an antd colour name and the label key. */
interface TagStyle {
  color: string;
  key: LabelKey;
}

/** Arrival-window tags on the guard list (colour + text, never colour alone). */
export const ARRIVAL_TAG: Record<ArrivalWindowState, TagStyle> = {
  TOO_EARLY: { color: 'default', key: 'inv.arrival.TOO_EARLY' },
  EARLY: { color: 'blue', key: 'inv.arrival.EARLY' },
  ON_TIME: { color: 'green', key: 'inv.arrival.ON_TIME' },
  LATE: { color: 'orange', key: 'inv.arrival.LATE' },
  MISSED: { color: 'red', key: 'inv.arrival.MISSED' },
};

/** Per-person state tags. */
export const VISITOR_STATE_TAG: Record<InviteVisitorState, TagStyle> = {
  INVITED: { color: 'blue', key: 'inv.state.INVITED' },
  ARRIVED: { color: 'green', key: 'inv.state.ARRIVED' },
  CANCELLED: { color: 'default', key: 'inv.state.CANCELLED' },
  NO_SHOW: { color: 'red', key: 'inv.state.NO_SHOW' },
};

/** Invite status tags. */
export const INVITE_STATUS_TAG: Record<InviteStatus, TagStyle> = {
  ACTIVE: { color: 'blue', key: 'inv.status.ACTIVE' },
  COMPLETED: { color: 'green', key: 'inv.status.COMPLETED' },
  EXPIRED: { color: 'default', key: 'inv.status.EXPIRED' },
  CANCELLED: { color: 'default', key: 'inv.status.CANCELLED' },
};

/**
 * The people-count line of an invite: "1 person" / "3 people", then only the parts that are not
 * zero (arrived, waiting, did not come, removed), so an expired invite reads "2 people · 2 did
 * not come" instead of "0 arrived · 0 waiting".
 *
 * @param t      - Label function (`useLabels()`).
 * @param counts - `invite.counts`.
 * @returns The text, parts joined by " · ".
 */
export function inviteCountsText(
  t: (key: LabelKey, vars?: LabelVars) => string,
  counts: Invite['counts'],
): string {
  const parts = [
    counts.total === 1 ? t('inv.count.person') : t('inv.count.people', { n: counts.total }),
  ];
  if (counts.arrived > 0) parts.push(t('inv.count.arrived', { n: counts.arrived }));
  if (counts.invited > 0) parts.push(t('inv.count.waiting', { n: counts.invited }));
  if (counts.noShow > 0) parts.push(t('inv.count.noShow', { n: counts.noShow }));
  if (counts.cancelled > 0) parts.push(t('inv.count.removed', { n: counts.cancelled }));
  return parts.join(' · ');
}
