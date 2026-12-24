/**
 * @file config/time-format.ts
 * @module shared/config
 *
 * The one way a time of day is written for people (config key `i18n.timeFormat`, ADR-063):
 * `02:35 pm` or `14:35`. The API (Excel register, invite PDF) and the web app (screens, badge)
 * both use it, so a time looks the same everywhere. No Zod here: it is in the guard route's first
 * download.
 */

/** Values of `i18n.timeFormat`. */
export const TIME_FORMATS = ['12h', '24h'] as const;
/** 12-hour (`02:35 pm`) or 24-hour (`14:35`) times. */
export type TimeFormat = (typeof TIME_FORMATS)[number];

/** Formatters by format and zone: creating one is slow, and an export formats thousands of times. */
const cache = new Map<string, Intl.DateTimeFormat>();

/**
 * Writes the time of day of an instant.
 *
 * @param at       - ISO string or Date.
 * @param format   - `12h` or `24h`.
 * @param timeZone - IANA zone; omitted = the runtime's own zone (a device at the site).
 * @returns `02:35 pm` or `14:35` (midnight is `12:00 am` / `00:00`).
 */
export function formatClockTime(at: string | Date, format: TimeFormat, timeZone?: string): string {
  const key = `${format}|${timeZone ?? ''}`;
  let fmt = cache.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-IN', {
      ...(timeZone ? { timeZone } : {}),
      hour: '2-digit',
      minute: '2-digit',
      // Not `hour12`: with false some runtimes write midnight as 24:00.
      hourCycle: format === '24h' ? 'h23' : 'h12',
    });
    cache.set(key, fmt);
  }
  // Some ICU versions put a narrow no-break space before am/pm, which the PDF font can't draw.
  return fmt.format(new Date(at)).replace(/\s/g, ' ').toLowerCase();
}

/**
 * Writes a full hour for a chart axis.
 *
 * @param hour   - 0 to 23.
 * @param format - `12h` or `24h`.
 * @returns `2 pm` or `14`.
 */
export function formatHour(hour: number, format: TimeFormat): string {
  if (format === '24h') return String(hour);
  return `${hour % 12 || 12} ${hour < 12 ? 'am' : 'pm'}`;
}
