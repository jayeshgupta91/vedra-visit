/**
 * @file pages/admin/IntegrityPage.tsx
 * @module web/pages/admin
 *
 * Admin and auditor: the Integrity screen (`/admin/integrity` and `/auditor/integrity` render this
 * same page inside their own layouts): `IntegrityView` (last audit chain verification + "Verify
 * now") followed by the signed audit archives (`AuditArchivesPanel`, ADR-037).
 * Governing permission: audit.view.
 */
import { AuditArchivesPanel } from '@/features/admin7/AuditArchivesPanel';
import { IntegrityView } from '@/features/audit/IntegrityView';

/** Integrity page (last audit chain verification + "Verify now" + audit archives). */
export default function IntegrityPage() {
  return (
    <>
      <IntegrityView />
      <AuditArchivesPanel />
    </>
  );
}
