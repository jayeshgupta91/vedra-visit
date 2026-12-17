/**
 * @file pages/auditor/VisitTimelinePage.tsx
 * @module web/pages/auditor
 *
 * Auditor: visit timelines. Shows the audit records of the VISIT category; opening a row shows the
 * whole story of that visit (`GET /audit/entity/visit/:id`: check-in, approval, override,
 * check-out, who looked at the photo). The auditor role has no `visit.view`, so visits are found
 * through the audit log itself. Governing permission: audit.view (route).
 */
import { AuditLogView } from '@/features/audit/AuditLogView';
import { useLabel } from '@/i18n/labels';

/** Auditor visit-timeline page. */
export default function VisitTimelinePage() {
  return <AuditLogView fixedCategory="VISIT" title={useLabel('auditor.timeline.title')} />;
}
