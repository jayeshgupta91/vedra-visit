/**
 * @file pages/admin/AuditPage.tsx
 * @module web/pages/admin
 *
 * Admin: the audit log with filters, the record drawer (changes + visit timeline) and the
 * integrity check. All of it is the shared `AuditLogView`. Governing permission: audit.view.
 */
import { AuditLogView } from '@/features/audit/AuditLogView';
import { useLabel } from '@/i18n/labels';

/** Admin audit page. */
export default function AuditPage() {
  return <AuditLogView title={useLabel('admin.audit.title')} />;
}
