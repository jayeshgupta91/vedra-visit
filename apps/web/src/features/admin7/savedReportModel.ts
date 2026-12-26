/**
 * @file features/admin7/savedReportModel.ts
 * @module web/features/admin7
 *
 * Pure conversion between the Reports page's dates and filters and the stored saved-report
 * definition (contracts/jobs.ts `SavedReportDefinition`): a quick range is saved as "last N days"
 * so it stays current tomorrow; a hand-picked range is saved as two dates. Site and visitor type
 * are single choices on screen and one-element lists in the definition. The search text is never
 * stored. No React, unit-tested directly.
 */
import type { SavedReportDefinition } from '@entrygate/shared';
import {
  cleanFilters,
  QUICK_RANGES,
  type ReportFilters,
  type ReportView,
} from '@/features/reports/reportModel';
import { daysAgoIso, todayIso } from '@/lib/format';

export { QUICK_RANGES, type ReportView };

/**
 * The filters in the stored shape. The search text is never part of it: it is usually a
 * visitor's name or mobile (personal data) and saved reports can be shared.
 */
function storedFilters(view: ReportView): SavedReportDefinition['filters'] {
  const f = cleanFilters(view);
  return {
    ...(f.siteId ? { siteIds: [f.siteId] } : {}),
    ...(f.visitorTypeCode ? { visitorTypeCodes: [f.visitorTypeCode] } : {}),
    ...(f.hostEmployeeId ? { hostEmployeeId: f.hostEmployeeId } : {}),
    ...(f.department ? { department: f.department } : {}),
    ...(f.status ? { status: f.status } : {}),
  };
}

/** The page's filters from the stored shape (reports saved before filters existed have none). */
function pageFilters(filters: SavedReportDefinition['filters']): ReportFilters {
  return cleanFilters({
    siteId: filters.siteIds?.[0],
    visitorTypeCode: filters.visitorTypeCodes?.[0],
    hostEmployeeId: filters.hostEmployeeId,
    department: filters.department,
    status: filters.status,
  });
}

/**
 * Builds the definition to store for the current dates and filters.
 *
 * @param view - Range key, dates and filters of the page.
 */
export function definitionFromView(view: ReportView): SavedReportDefinition {
  const quick = (QUICK_RANGES as Record<string, number>)[view.range];
  return {
    report: 'SUMMARY',
    range: quick !== undefined ? { lastDays: quick + 1 } : { from: view.from, to: view.to },
    filters: storedFilters(view),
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
  const filters = pageFilters(definition.filters);
  if ('lastDays' in r) {
    const quickKey = String(r.lastDays);
    const isQuick = quickKey in QUICK_RANGES;
    return {
      range: isQuick ? quickKey : 'custom',
      from: daysAgoIso(r.lastDays - 1),
      to: today,
      ...filters,
    };
  }
  return { range: 'custom', from: r.from, to: r.to, ...filters };
}
