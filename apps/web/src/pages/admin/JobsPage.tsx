/**
 * @file pages/admin/JobsPage.tsx
 * @module web/pages/admin
 *
 * Admin and auditor: the background jobs screen (`/admin/jobs` and `/auditor/jobs` render this same
 * page inside their own layouts). All of it is `JobsView`. Governing permission: config.manage or
 * audit.view.
 */
import { JobsView } from '@/features/admin7/JobsView';

/** Jobs page (scheduler state, "Run now", recent tasks). */
export default function JobsPage() {
  return <JobsView />;
}
