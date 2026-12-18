/**
 * @file scheduler-timing.ts
 * @module scheduler
 *
 * Pure timing rules of the job runner (ADR-034), kept free of Nest and Prisma so they are unit
 * tested directly: when the nightly jobs of a tenant run, which 5-minute slot an overstay scan
 * belongs to, how long a failed task waits before its next attempt, and the local-time facts
 * (hour, weekday) the approval rules and quiet hours use.
 */
import { addDays, localDate, startOfLocalDay, zoneOffsetMs } from '../../common/time/zoned.js';

/** Overstay scans run once per slot of this length (the planner dedupes on the slot start). */
export const OVERSTAY_SLOT_MS = 5 * 60_000;
/** A RUNNING task whose lock is older than this is treated as crashed and reclaimed. */
export const STALE_LOCK_MS = 10 * 60_000;
/** First retry delay; doubles per attempt up to {@link MAX_RETRY_DELAY_MS}. */
export const BASE_RETRY_DELAY_MS = 30_000;
/** Longest wait between two attempts of a failing task. */
export const MAX_RETRY_DELAY_MS = 60 * 60_000;

/**
 * The next nightly run of a tenant: today's `hour:00` in the tenant's zone if that is still
 * ahead, else tomorrow's. Never "now": a freshly started server does not run the nightly jobs
 * immediately (an admin can start them by hand, `POST /admin/jobs/:type/run`).
 *
 * @param now  - Current instant.
 * @param tz   - IANA zone of the tenant (its first site).
 * @param hour - `maintenance.nightlyHour` (0–23).
 * @returns The instant and the local date it belongs to (the dedupe key part).
 */
export function nextNightlyRun(now: Date, tz: string, hour: number): { runAt: Date; date: string } {
  const today = localDate(now, tz);
  for (const date of [today, addDays(today, 1)]) {
    const midnight = startOfLocalDay(date, tz);
    // Re-apply the offset at the target hour: right across a DST change it differs from midnight's.
    const guess = new Date(midnight.getTime() + hour * 3_600_000);
    const runAt = new Date(guess.getTime() - (zoneOffsetMs(tz, guess) - zoneOffsetMs(tz, midnight)));
    if (runAt.getTime() > now.getTime()) return { runAt, date };
  }
  // Unreachable: tomorrow's hour is always after now. Kept for the type checker.
  return { runAt: new Date(now.getTime() + 86_400_000), date: addDays(today, 1) };
}

/**
 * The overstay-scan slot an instant falls in.
 *
 * @param now - Instant.
 * @returns Slot start (also the task's run time) and its dedupe key.
 */
export function overstaySlot(now: Date): { runAt: Date; dedupeKey: string } {
  const start = Math.floor(now.getTime() / OVERSTAY_SLOT_MS) * OVERSTAY_SLOT_MS;
  return { runAt: new Date(start), dedupeKey: `OVERSTAY_SCAN:${new Date(start).toISOString()}` };
}

/**
 * Wait before the next attempt of a failed task: 30 s, 1 min, 2 min … capped at 1 h.
 *
 * @param attempts - Attempts made so far (≥ 1).
 * @returns Delay in milliseconds.
 */
export function retryDelayMs(attempts: number): number {
  const exp = Math.max(0, Math.min(attempts - 1, 20));
  return Math.min(BASE_RETRY_DELAY_MS * 2 ** exp, MAX_RETRY_DELAY_MS);
}

/**
 * What happens to a task that failed.
 *
 * @param attempts    - Attempts made, including this one.
 * @param maxAttempts - Limit of the task.
 * @param now         - Failure time.
 * @returns RETRY at a later time, or FAILED for good.
 */
export function afterFailure(
  attempts: number,
  maxAttempts: number,
  now: Date,
): { status: 'PENDING'; runAt: Date } | { status: 'FAILED' } {
  if (attempts >= maxAttempts) return { status: 'FAILED' };
  return { status: 'PENDING', runAt: new Date(now.getTime() + retryDelayMs(attempts)) };
}

/**
 * Local clock facts of an instant in a zone.
 *
 * @param at - Instant.
 * @param tz - IANA zone.
 * @returns Hour 0–23, minute, ISO weekday 1 (Mon) – 7 (Sun).
 */
export function localClock(at: Date, tz: string): { hour: number; minute: number; dayOfWeek: number } {
  const local = new Date(at.getTime() + zoneOffsetMs(tz, at));
  const day = local.getUTCDay();
  return { hour: local.getUTCHours(), minute: local.getUTCMinutes(), dayOfWeek: day === 0 ? 7 : day };
}

/**
 * Whether a local time lies inside a `from`–`to` window (`HH:mm`; `from` > `to` spans midnight;
 * `from` = `to` means an empty window).
 *
 * @param hhmm - Local time as `{ hour, minute }`.
 * @param from - Window start, inclusive.
 * @param to   - Window end, exclusive.
 * @returns true inside the window.
 */
export function inWindow(hhmm: { hour: number; minute: number }, from: string, to: string): boolean {
  const mins = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const t = hhmm.hour * 60 + hhmm.minute;
  const a = mins(from);
  const b = mins(to);
  if (a === b) return false;
  return a < b ? t >= a && t < b : t >= a || t < b;
}
