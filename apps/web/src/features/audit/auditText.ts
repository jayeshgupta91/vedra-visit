/**
 * @file features/audit/auditText.ts
 * @module web/features/audit
 *
 * Text helpers for audit records (kept out of the component file for fast refresh).
 */
import type { AuditLogItem } from '@entrygate/shared';

/** Actions whose code does not read well as words. */
const ACTION_TEXT: Readonly<Record<string, string>> = {
  'VISIT.PENDING_EXPIRED': 'waiting visit expired',
};

/** Human-readable `CATEGORY.ACTION`. */
export function actionText(item: Pick<AuditLogItem, 'category' | 'action'>): string {
  const full = item.action.startsWith(`${item.category}.`)
    ? item.action
    : `${item.category}.${item.action}`;
  return ACTION_TEXT[full] ?? full.replace(/[._]/g, ' ').toLowerCase();
}
