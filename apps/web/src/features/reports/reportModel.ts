/**
 * @file features/reports/reportModel.ts
 * @module web/features/reports
 *
 * The Reports page's filters as data: the dates and filters live in the URL (so refresh, Back and
 * a shared link show the same list), and are turned into the query of the report endpoints
 * (contracts/visits.ts `ReportQuery`). The search text is deliberately NOT part of the URL or of
 * {@link ReportView}: it is usually a visitor's name or mobile (personal data), so it stays in the
 * page's memory only. No React, unit-tested directly.
 */
import { REPORT_PAGE_SIZE_MAX, REPORT_STATUSES, type ReportQuery } from '@entrygate/shared';
import { daysAgoIso, todayIso } from '@/lib/format';

/** Quick ranges of the Reports page: key -> days back from today (inclusive of today = N - 1). */
export const QUICK_RANGES = { '7': 6, '30': 29, '90': 89 } as const;

/** The range a page opens with. */
export const DEFAULT_RANGE = '30';

/** Longest period the report endpoints accept. */
export const MAX_RANGE_DAYS = 366;

/** Rows-per-page choices of the visitor list. */
export const PAGE_SIZES = [25, 50, REPORT_PAGE_SIZE_MAX] as const;

/** Most visits one Excel file holds (the API's `MAX_EXPORT_ROWS`; it keeps the oldest). */
export const MAX_EXPORT_ROWS = 50_000;

/** Longest search text the API accepts. */
export const SEARCH_MAX = 100;

/** A visit state a report can be filtered on. */
export type ReportStatus = (typeof REPORT_STATUSES)[number];

/** The filters next to the dates (never the search text). */
export interface ReportFilters {
  siteId?: string;
  visitorTypeCode?: string;
  hostEmployeeId?: string;
  department?: string;
  status?: ReportStatus;
}

/** The names of {@link ReportFilters}, in the order they are shown. */
export const FILTER_KEYS = [
  'siteId',
  'visitorTypeCode',
  'hostEmployeeId',
  'department',
  'status',
] as const satisfies ReadonlyArray<keyof ReportFilters>;

/** Dates and filters of the page. */
export interface ReportView extends ReportFilters {
  /** `'7' | '30' | '90' | 'custom'`. */
  range: string;
  from: string;
  to: string;
}

/** Everything the URL holds. */
export interface ReportUrlState {
  view: ReportView;
  page: number;
  pageSize: number;
}

/** URL parameter of each filter. */
const PARAMS: Record<keyof ReportFilters, string> = {
  siteId: 'site',
  visitorTypeCode: 'type',
  hostEmployeeId: 'host',
  department: 'dept',
  status: 'status',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Keeps only filter values the API will accept: a hand-edited or outdated link must not turn the
 * whole page into an error.
 *
 * @param raw - Filter values from a URL or a saved report.
 */
export function cleanFilters(raw: Partial<Record<keyof ReportFilters, unknown>>): ReportFilters {
  const text = (v: unknown, max: number) =>
    typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, max) : undefined;
  const id = (v: unknown) => (typeof v === 'string' && UUID.test(v) ? v : undefined);
  const all: ReportFilters = {
    siteId: id(raw.siteId),
    visitorTypeCode: text(raw.visitorTypeCode, 40),
    hostEmployeeId: id(raw.hostEmployeeId),
    department: text(raw.department, 100),
    status: REPORT_STATUSES.find((s) => s === raw.status),
  };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined));
}

/**
 * Reads the page state from the URL. A quick range is stored by name, so a bookmarked "last 7
 * days" stays current; hand-picked dates are stored as they are (even half typed).
 *
 * @param params - The URL's search parameters.
 */
export function readReportParams(params: URLSearchParams): ReportUrlState {
  const custom = params.has('from') || params.has('to');
  const asked = params.get('range') ?? '';
  const range = custom ? 'custom' : asked in QUICK_RANGES ? asked : DEFAULT_RANGE;
  const dates = custom
    ? { from: params.get('from') ?? '', to: params.get('to') ?? '' }
    : quickDates(range as keyof typeof QUICK_RANGES);
  const raw = Object.fromEntries(FILTER_KEYS.map((key) => [key, params.get(PARAMS[key])]));
  const page = Number(params.get('page') ?? 1);
  const size = Number(params.get('size'));
  return {
    view: { range, ...dates, ...cleanFilters(raw) },
    page: Number.isInteger(page) && page >= 1 && page <= 10_000 ? page : 1,
    pageSize: (PAGE_SIZES as readonly number[]).includes(size) ? size : PAGE_SIZES[0],
  };
}

/**
 * The URL of a page state; defaults are left out. The search text has no parameter on purpose.
 *
 * @param state - Dates, filters and paging.
 */
export function writeReportParams({ view, page, pageSize }: ReportUrlState): URLSearchParams {
  const params = new URLSearchParams();
  if (view.range === 'custom') {
    params.set('from', view.from);
    params.set('to', view.to);
  } else if (view.range !== DEFAULT_RANGE) {
    params.set('range', view.range);
  }
  for (const key of FILTER_KEYS) {
    const value = view[key];
    if (value) params.set(PARAMS[key], value);
  }
  if (page > 1) params.set('page', String(page));
  if (pageSize !== PAGE_SIZES[0]) params.set('size', String(pageSize));
  return params;
}

/**
 * The dates of a quick range, counted back from today.
 *
 * @param key - Quick range key.
 */
export function quickDates(key: keyof typeof QUICK_RANGES): { from: string; to: string } {
  return { from: daysAgoIso(QUICK_RANGES[key]), to: todayIso() };
}

/** The view without any of the filters (the dates stay). */
export function withoutFilters({ range, from, to }: ReportView): ReportView {
  return { range, from, to };
}

/** The query the summary, the list and the Excel export all send, so they show the same visits. */
export function toReportQuery(view: ReportView, search: string): ReportQuery {
  const q = search.trim().slice(0, SEARCH_MAX);
  return {
    from: view.from,
    to: view.to,
    ...(q ? { q } : {}),
    ...cleanFilters(view),
  };
}

/** Why the dates cannot be used, or null when they can. */
export function dateProblem({ from, to }: ReportView): 'invalid' | 'tooLong' | null {
  if (!DATE.test(from) || !DATE.test(to) || from > to) return 'invalid';
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
  if (Number.isNaN(days)) return 'invalid';
  return days > MAX_RANGE_DAYS ? 'tooLong' : null;
}
