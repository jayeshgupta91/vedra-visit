/**
 * @file features/tour/FirstRunTour.tsx
 * @module web/features/tour
 *
 * Gate of the light "Getting started" tour (SYSTEM_DESIGN §9.1: a new user should not need a
 * manual). Placed in the guard, host and admin layouts. It renders nothing unless the user has
 * not yet finished or dismissed the tour of their area AND is on the area's home page; only then
 * does it download the tour itself (`TourBody`, a lazy chunk with Ant Design's `Tour`), so the
 * guard bundle pays for a few lines only. Dismissal is stored per user and area (tourStore.ts).
 * Governing permission: none; steps whose screen the user may not open are left out.
 */
import { lazy, Suspense } from 'react';
import { useLocation } from 'react-router';
import { useAuth } from '@/auth/authContext';
import { isTourDone, type TourArea } from './tourStore';

const TourBody = lazy(() => import('./TourBody'));

/** Props of {@link FirstRunTour}. */
export interface FirstRunTourProps {
  /** Which role area's tour to offer. */
  area: TourArea;
  /** The tour only opens on these exact paths (the area's home), never mid-task on other pages. */
  homePaths: readonly string[];
}

/**
 * Offers the first-run tour once per user and area.
 *
 * @param props - See {@link FirstRunTourProps}.
 */
export function FirstRunTour({ area, homePaths }: FirstRunTourProps) {
  const { user } = useAuth();
  const { pathname } = useLocation();
  if (!user || !homePaths.includes(pathname) || isTourDone(user.id, area)) return null;
  return (
    <Suspense fallback={null}>
      <TourBody area={area} userId={user.id} />
    </Suspense>
  );
}
