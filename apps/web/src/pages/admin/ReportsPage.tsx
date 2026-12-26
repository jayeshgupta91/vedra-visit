/**
 * @file pages/admin/ReportsPage.tsx
 * @module web/pages/admin
 *
 * The route of the Reports screen (`features/reports/ReportsScreen.tsx`). The screen is loaded from
 * here, not imported: a route module's imports are listed in the app's first download, so a large
 * screen behind a thin route keeps that list (and the guard tablet's bundle, CONVENTIONS §7) small.
 * Governing permission: report.view (route).
 */
import { lazy, Suspense } from 'react';
import { PageSkeleton } from '@/components/PageSkeleton';

const ReportsScreen = lazy(() => import('@/features/reports/ReportsScreen'));

/** Reports page. */
export default function ReportsPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ReportsScreen />
    </Suspense>
  );
}
