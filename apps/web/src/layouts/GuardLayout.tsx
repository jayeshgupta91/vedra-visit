/**
 * @file layouts/GuardLayout.tsx
 * @module web/layouts
 *
 * Layout of the guard area: a 10" tablet in portrait or landscape (SYSTEM_DESIGN §9). A slim
 * header (brand + site, a big "Gate home" link on inner pages, preferences, log out) above a
 * full-width content area. Keeps the screen awake (Wake Lock) for as long as it is open.
 * Supervisors and admins (anyone who can open the admin area) also get an "Admin area" button, so
 * the gate screens opened from the admin console are never a dead end.
 * On a phone (< 768 px) the header is compact: Home and Admin area become icon buttons, the
 * account button is icon-only and the header wraps instead of overflowing; the page padding
 * shrinks and the bottom safe-area inset is honoured.
 * Also hosts the offline check-out queue: it sends saved check-outs when the connection returns
 * and shows the "N pending sync" chip (offline/offlineSync.ts, SYSTEM_DESIGN §9.2).
 * The header carries the notification bell (ADR-036). When the server raises `approval.callHost`
 * (the host did not answer) a "Call the host" banner shows above the page (lazy, live/gatePrompts.ts).
 * Governing permission: any of visit.checkin / visit.checkout / visit.view (route guard).
 */
import { lazy, Suspense } from 'react';
import { Button, Flex, theme } from 'antd';
import { DashboardOutlined, HomeOutlined } from '@ant-design/icons';
import { Link, Outlet, useLocation } from 'react-router';
import { AccountButton } from '@/components/AccountButton';
import { GateSelector } from '@/components/GateSelector';
import { PendingSyncChip } from '@/components/PendingSyncChip';
import { NotificationBell } from '@/features/notifications/NotificationBell';
import { PreferencesButton } from '@/components/PreferencesPanel';
import { useAuth, useCan } from '@/auth/authContext';
import { ADMIN_AREA_PERMISSIONS } from '@/auth/roles';
import { useLabel } from '@/i18n/labels';
import { useIsMobile, useMediaQuery } from '@/lib/useMediaQuery';
import { CHECKIN_MAX_WIDTH } from '@/pages/guard/checkin/useCheckinLayout';
import { useCallHostRequests } from '@/live/gatePrompts';
import { useOfflineSync } from '@/offline/offlineSync';
import { useWakeLock } from '@/pwa/useWakeLock';
import { BrandMark } from '@/components/BrandMark';
import { FirstRunTour } from '@/features/tour/FirstRunTour';

// The "call the host" banner is a lazy chunk, fetched only when the server raises `approval.callHost`.
const CallHostPrompt = lazy(() => import('@/features/gate/CallHostPrompt'));

/** Guard layout (route element of `/guard`). */
export default function GuardLayout() {
  useWakeLock();
  useOfflineSync();
  const { token } = theme.useToken();
  const { user } = useAuth();
  const { pathname } = useLocation();
  const mobile = useIsMobile();
  // 768-900 px (tablet portrait): the brand keeps its width and drops the site line instead of being squeezed.
  const narrow = useMediaQuery('(max-width: 900px)');
  const homeLabel = useLabel('nav.guard.home');
  const adminLabel = useLabel('nav.guard.admin');
  const canAdmin = useCan(ADMIN_AREA_PERMISSIONS);
  const onHome = pathname === '/guard' || pathname === '/guard/';
  const canCheckIn = useCan('visit.checkin');
  const callRequests = useCallHostRequests();
  const site = user?.sites[0]?.name;

  return (
    <div style={{ minHeight: '100dvh', background: token.colorBgLayout }}>
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: mobile ? 8 : 12,
          // Safety net on a phone: a 5th control wraps to a second row instead of overflowing.
          flexWrap: mobile ? 'wrap' : 'nowrap',
          minHeight: mobile ? 64 : 72,
          padding: mobile ? '8px 12px' : '0 20px',
          background: token.colorBgContainer,
          borderBottom: `${token.lineWidth}px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Flex align="center" gap={mobile ? 8 : 16} style={{ minWidth: 0 }}>
          {!onHome && (
            <Link to="/guard">
              <Button
                type="primary"
                size="large"
                icon={<HomeOutlined />}
                aria-label={mobile ? homeLabel : undefined}
              >
                {mobile ? null : homeLabel}
              </Button>
            </Link>
          )}
          {/* On a phone the brand only shows on the home screen; on inner pages the Home button
              and the gate picker need the width. */}
          {(!mobile || onHome) && (
            <Flex vertical style={{ lineHeight: 1.2, minWidth: mobile ? 0 : 140, flexShrink: 0 }}>
              {/* BrandMark is plain elements (not antd Typography): keeps the guard's first load small. */}
              <BrandMark size={mobile ? 17 : 20} />
              {site && !mobile && !narrow && (
                <span
                  style={{
                    opacity: 0.65,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {site}
                </span>
              )}
            </Flex>
          )}
        </Flex>
        <Flex align="center" gap={mobile ? 4 : 8}>
          {canAdmin && (
            <Link to="/admin">
              <Button
                size="large"
                icon={<DashboardOutlined />}
                aria-label={mobile ? adminLabel : undefined}
                title={adminLabel}
              >
                {mobile ? null : adminLabel}
              </Button>
            </Link>
          )}
          <PendingSyncChip />
          <GateSelector />
          <NotificationBell />
          <PreferencesButton />
          <AccountButton compact={mobile} />
        </Flex>
      </header>
      {canCheckIn && callRequests.some((r) => !r.dismissed) && (
        <Suspense fallback={null}>
          <CallHostPrompt />
        </Suspense>
      )}
      <main
        id="main"
        style={{
          padding: mobile ? 12 : 24,
          paddingBottom: `calc(${mobile ? 12 : 24}px + env(safe-area-inset-bottom))`,
        }}
      >
        {/* Every guard screen is capped and centred like check-in, so check-out, inside now, the log and
            the visit status do not stretch across a wide monitor. */}
        <div style={{ maxWidth: CHECKIN_MAX_WIDTH, margin: '0 auto' }}>
          <Outlet />
        </div>
        <FirstRunTour area="guard" homePaths={['/guard']} />
      </main>
    </div>
  );
}
