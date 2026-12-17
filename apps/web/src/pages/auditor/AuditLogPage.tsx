/**
 * @file pages/auditor/AuditLogPage.tsx
 * @module web/pages/auditor
 *
 * Auditor home: the audit log with filters, the record drawer and the integrity check
 * (shared `AuditLogView`). Governing permission: audit.view (route).
 */
import { AuditLogView } from '@/features/audit/AuditLogView';
import { useLabel } from '@/i18n/labels';

/** Auditor audit-log page. */
export default function AuditLogPage() {
  return <AuditLogView title={useLabel('auditor.log.title')} />;
}
