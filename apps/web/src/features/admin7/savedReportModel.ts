/**
 * @file features/admin7/savedReportModel.ts
 * @module web/features/admin7
 *
 * Pure conversion between the Reports page's filters (a quick range key plus two dates) and the
 * stored saved-report definition (contracts/jobs.ts `SavedReportDefinition`): a quick range is
 * saved as "last N days" so it stays current tomorrow; a hand-picked range is saved as two dates.
 * No React, unit-tested directly.
 */
import type { SavedReportDefinition } from '@entrygate/shared';
import { daysAgoIso, todayIso } from '@/lib/format';

/** Quick ranges of the Reports page: key -> days back from today (inclusive of today = N - 1). */
export const QUICK_RANGES = { '7': 6, '30': 29, '90': 89 } as const;

/** The Reports page's date filter state. */
export interface ReportView {
  /** `'7' | '30' | '90' | 'custom'`. */
  range: string;
  from: string;
  to: string;
}

/**
 * Builds the definition to store for the current filters.
 *
 * @param view - Range key and dates of the page.
 */
export function definitionFromView(view: ReportView): SavedReportDefinition {
  const quick = (QUICK_RANGES as Record<string, number>)[view.range];
  return {
    report: 'SUMMARY',
    range: quick !== undefined ? { lastDays: quick + 1 } : { from: view.from, to: view.to },
    filters: {},
    columns: [],
    groupBy: null,
  };
}

/**
 * Turns a stored definition back into page state.
 *
 * @param definition - The saved definition.
 * @param today - Today as `YYYY-MM-DD` (a parameter so tests are stable).
 */
export function viewFromDefinition(
  definition: SavedReportDefinition,
  today: string = todayIso(),
): ReportView {
  const r = definition.range;
  if ('lastDays' in r) {
    const quickKey = String(r.lastDays);
    const isQuick = quickKey in QUICK_RANGES;
    return {
      range: isQuick ? quickKey : 'custom',
      from: daysAgoIso(r.lastDays - 1),
      to: today,
    };
  }
  return { range: 'custom', from: r.from, to: r.to };
}
