/**
 * @file app/RootLayout.tsx
 * @module web/app
 *
 * The outermost route element: things every screen needs regardless of role: the skip-to-content
 * link (keyboard users), the offline banner and the "update available" bar, then the routed page.
 */
import { Outlet } from 'react-router';
import { OfflineBanner } from '@/components/OfflineBanner';
import { UpdatePrompt } from '@/components/UpdatePrompt';
import { useLabel } from '@/i18n/labels';

/** Root layout (route element of `/`). */
export function RootLayout() {
  return (
    <>
      <a className="eg-skip-link" href="#main">
        {useLabel('common.skipToContent')}
      </a>
      <OfflineBanner />
      <UpdatePrompt />
      <Outlet />
    </>
  );
}
