/**
 * @file app/LiveMount.tsx
 * @module web/app
 *
 * Mounts, once a user is signed in, the config sync (`config/ConfigSync.tsx`) and the live-update
 * stream (`live/LiveSync.tsx`). Both are one lazy chunk fetched after sign-in, so a guard tablet
 * shows its first screen without downloading them (guard route budget, CONVENTIONS §7). The
 * snapshot STORE (`config/snapshotStore.ts`) stays in the first download: labels, theme and
 * timings read it, and it holds the last snapshot from localStorage for an offline start.
 * Also points the manifest link at the signed-in tenant's manifest (pwa/tenantManifest.ts).
 */
import { lazy, Suspense } from 'react';
import { useAuth } from '@/auth/authContext';
import { useTenantManifest } from '@/pwa/tenantManifest';

const LiveSync = lazy(() => import('@/live/LiveSync'));

/** Config snapshot loader + live stream (lazy), for the signed-in user. Renders nothing. */
export function LiveMount(): React.ReactNode {
  const { user } = useAuth();
  useTenantManifest(user?.tenant.slug);
  return (
    <>
      {user && (
        <Suspense fallback={null}>
          <LiveSync />
        </Suspense>
      )}
    </>
  );
}
