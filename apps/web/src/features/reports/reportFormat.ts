/**
 * @file features/reports/reportFormat.ts
 * @module web/features/reports
 *
 * Dates and times of the visitor list in the time zone the report was built in (the API returns it
 * with each page), so a row shows the same day as the chart and the Excel file. The rest of the
 * app formats in the site's zone through `lib/format.ts`.
 */
import { formatClockTime, type TimeFormat } from '@entrygate/shared';

/** The calendar day of an instant in a zone, e.g. `17 Dec 2026`. */
export function reportDate(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone,
  }).format(new Date(iso));
}

/** The clock time of an instant in a zone, in the tenant's 12 or 24 hour format. */
export function reportTime(iso: string, timeZone: string, format: TimeFormat): string {
  return formatClockTime(iso, format, timeZone);
}

/**
 * The "Out" text of a visit: the time, with the day too when the visitor left on a later day than
 * the one they came.
 */
export function reportOut(
  checkInAt: string,
  checkOutAt: string,
  timeZone: string,
  format: TimeFormat,
): string {
  const time = reportTime(checkOutAt, timeZone, format);
  const day = reportDate(checkOutAt, timeZone);
  return day === reportDate(checkInAt, timeZone) ? time : `${day}, ${time}`;
}
