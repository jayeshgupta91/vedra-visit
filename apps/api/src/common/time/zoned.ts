/**
 * @file zoned.ts
 * @module common/time
 *
 * Site-timezone date helpers (CONVENTIONS §2: store UTC, use the site zone for "today", badge
 * dates and report day buckets). Uses Intl only, so any IANA zone works (Asia/Kolkata in the
 * demo); no date library is needed.
 */

/** Default zone when the user has no site (should not happen for gate users). */
export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

/**
 * The local calendar date of an instant in a zone.
 *
 * @param at - Instant.
 * @param tz - IANA zone.
 * @returns `YYYY-MM-DD`.
 */
export function localDate(at: Date, tz: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

/**
 * Offset of a zone from UTC at an instant, in milliseconds (positive east of UTC).
 *
 * @param tz - IANA zone.
 * @param at - Instant.
 * @returns e.g. 19 800 000 for Asia/Kolkata.
 */
export function zoneOffsetMs(tz: string, at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/**
 * The UTC instant of local midnight starting a calendar date in a zone.
 *
 * @param ymd - `YYYY-MM-DD`.
 * @param tz  - IANA zone.
 * @returns The instant.
 */
export function startOfLocalDay(ymd: string, tz: string): Date {
  const utcMidnight = Date.parse(`${ymd}T00:00:00Z`);
  return new Date(utcMidnight - zoneOffsetMs(tz, new Date(utcMidnight)));
}

/**
 * Adds days to a calendar date.
 *
 * @param ymd  - `YYYY-MM-DD`.
 * @param days - May be negative.
 * @returns `YYYY-MM-DD`.
 */
export function addDays(ymd: string, days: number): string {
  const d = new Date(Date.parse(`${ymd}T00:00:00Z`) + days * 86_400_000);
  return d.toISOString().slice(0, 10);
}
