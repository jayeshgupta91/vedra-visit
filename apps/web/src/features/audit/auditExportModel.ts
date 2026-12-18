/**
 * @file features/audit/auditExportModel.ts
 * @module web/features/audit
 *
 * Pure logic behind the audit export dialog (ADR-026, `GET /audit/export`): the default date range
 * (the viewer's current range, else the last 30 days), validation of the range the way the server
 * does it (from <= to, at most 366 days) and building the request from the dialog state and the
 * viewer's current filters. Kept out of the component so it is unit tested without a DOM.
 */
import { AuditExportQuerySchema } from '@entrygate/shared';
import type { AuditExportRequest } from '@/api/security';
import type { LabelKey } from '@/i18n/en';
import { daysAgoIso, todayIso } from '@/lib/format';

/** The longest range the server exports (contract: 400 INVALID_RANGE beyond it). */
export const MAX_EXPORT_DAYS = 366;

/** Filters of the audit viewer that the export repeats. */
export interface ExportFilters {
  from?: string;
  to?: string;
  category?: string;
  action?: string;
  q?: string;
  /** Only records made by this user (user activity view, ADR-037). */
  actorId?: string;
}

/** State of the dialog. */
export interface ExportFormValues {
  from: string;
  to: string;
  format: 'csv' | 'xlsx';
}

/**
 * The dialog's starting values.
 *
 * @param filters - The viewer's current filters; their dates become the default range.
 * @param today - `YYYY-MM-DD` of today (injectable for tests).
 * @param monthAgo - `YYYY-MM-DD` 30 days ago (injectable for tests).
 */
export function defaultExportValues(
  filters: ExportFilters,
  today: string = todayIso(),
  monthAgo: string = daysAgoIso(30),
): ExportFormValues {
  return { from: filters.from || monthAgo, to: filters.to || today, format: 'xlsx' };
}

/**
 * Number of days in an inclusive `YYYY-MM-DD` range (0 when a date is not valid).
 */
export function rangeDays(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86_400_000) + 1;
}

/**
 * Checks the range the way the server does.
 *
 * @returns `null` when valid, otherwise the label key of the message to show.
 */
export function validateExportRange(from: string, to: string): LabelKey | null {
  const days = rangeDays(from, to);
  if (days < 1) return 'auditExport.err.range';
  if (days > MAX_EXPORT_DAYS) return 'error.INVALID_RANGE';
  return null;
}

/**
 * Builds the export request from the dialog and the viewer's filters (blank filters are left out).
 *
 * @returns The request, or the label key of the first problem.
 */
export function buildExportRequest(
  values: ExportFormValues,
  filters: ExportFilters,
): { ok: true; data: AuditExportRequest } | { ok: false; error: LabelKey } {
  const problem = validateExportRange(values.from, values.to);
  if (problem) return { ok: false, error: problem };
  const parsed = AuditExportQuerySchema.safeParse({
    from: values.from,
    to: values.to,
    format: values.format,
    category: filters.category || undefined,
    action: filters.action || undefined,
    q: filters.q || undefined,
    actorId: filters.actorId || undefined,
  });
  if (!parsed.success) return { ok: false, error: 'auditExport.err.range' };
  const { from, to, format, category, action, q, actorId } = parsed.data;
  return {
    ok: true,
    data: {
      from,
      to,
      format,
      ...(category ? { category } : {}),
      ...(action ? { action } : {}),
      ...(q ? { q } : {}),
      ...(actorId ? { actorId } : {}),
    },
  };
}
