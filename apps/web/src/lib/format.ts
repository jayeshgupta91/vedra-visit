/**
 * @file lib/format.ts
 * @module web/lib
 *
 * Indian-style date, time and duration formatting for the visitor screens (DEMO_PLAN §4:
 * "Indian date format"): 17 Dec 2026, 02:35 pm, in the site's time zone (Asia/Kolkata until the
 * per-site time zone setting exists, TODO(step-2)).
 */
const TZ = 'Asia/Kolkata';

const dateFmt = new Intl.DateTimeFormat('en-IN', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  timeZone: TZ,
});
const weekdayFmt = new Intl.DateTimeFormat('en-IN', { weekday: 'short', timeZone: TZ });
const timeFmt = new Intl.DateTimeFormat('en-IN', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
  timeZone: TZ,
});

/** `17 Dec 2026`, or an em dash for null. */
export function formatDate(iso: string | null | undefined): string {
  return iso ? dateFmt.format(new Date(iso)) : '—';
}

/** `02:35 pm`, or an em dash for null. */
export function formatTime(iso: string | null | undefined): string {
  return iso ? timeFmt.format(new Date(iso)).toLowerCase() : '—';
}

/** `17 Dec 2026, 02:35 pm`. */
export function formatDateTime(iso: string | null | undefined): string {
  return iso ? `${formatDate(iso)}, ${formatTime(iso)}` : '—';
}

/** `Thu, 17 Dec 2026, 02:35 pm`: with the day name, for lists that span many days. */
export function formatDayDateTime(iso: string | null | undefined): string {
  return iso ? `${weekdayFmt.format(new Date(iso))}, ${formatDateTime(iso)}` : '—';
}

/**
 * Minutes between two instants as `1 h 05 min` / `12 min`.
 *
 * @param fromIso - Start.
 * @param to - End (default now).
 */
export function formatElapsed(fromIso: string | null | undefined, to: Date = new Date()): string {
  if (!fromIso) return '—';
  const minutes = Math.max(0, Math.floor((to.getTime() - new Date(fromIso).getTime()) / 60000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`;
}

/** `mm:ss` for a countdown/stopwatch in whole seconds. */
export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** Today's date as `YYYY-MM-DD` in the site's time zone (for `from`/`to` query values). */
export function todayIso(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
}

/** `YYYY-MM-DD` of today minus `days`. */
export function daysAgoIso(days: number): string {
  const d = new Date(`${todayIso()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/** Initials of a name, at most two letters. */
export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');
}
