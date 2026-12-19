/**
 * @file layouts/GuardLayout.tsx
 * @module web/layouts
 *
 * Layout of the guard area: a 10" tablet in portrait or landscape (SYSTEM_DESIGN §9). A sticky
 * 64 px header in the same style as the admin one (brand + site, a big "Gate home" button on inner
 * pages; on the right the sync chip, gate picker, notification bell and one account menu) above a
 * capped, centred content area. Every header control is 44 px high. Keeps the screen awake (Wake
 * Lock) for as long as it is open.
 * The account menu (`LightAccountMenu`: avatar, Switch screen, Display and language, Log out)
 * replaces the separate gear, "Switch screen" select, name and Log out button. It is built from
 * native elements because antd's Dropdown/Avatar/Modal do not fit the guard route's 250 KB first
 * download (CONVENTIONS §7). Supervisors and admins reach the admin area through its "Switch screen".
 * A "gate closed" message shows as a full-width bar under the header (GateClosedNotice).
 * On a phone (< 768 px) the header is compact: Home becomes an icon button, the
 * account menu is avatar-only and the header wraps instead of overflowing; the page padding
 * shrinks and the bottom safe-area inset is honoured.
 * Also hosts the offline check-out queue: it sends saved check-outs when the connection returns
 * and shows the "N pending sync" chip (offline/offlineSync.ts, SYSTEM_DESIGN §9.2).
 * The header carries the notification bell (ADR-036). When the server raises `approval.callHost`
 * (the host did not answer) a "Call the host" banner shows above the page (lazy, live/gatePrompts.ts).
 * Governing permission: any of visit.checkin / visit.checkout / visit.view (route guard).
 */
import { lazy, Suspense } from 'react';
import { Button, Flex, theme } from 'antd';
import { HomeOutlined } from '@ant-design/icons';
import { Link, Outlet, useLocation } from 'react-router';
import { LightAccountMenu } from '@/components/LightAccountMenu';
import { InstallButton } from '@/components/InstallButton';
import { GateClosedNotice, GateSelector } from '@/components/GateSelector';
import { PendingSyncChip } from '@/components/PendingSyncChip';
import { NotificationBell } from '@/features/notifications/NotificationBell';
import { useAuth, useCan } from '@/auth/authContext';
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
  const onHome = pathname === '/guard' || pathname === '/guard/';
  const canCheckIn = useCan('visit.checkin');
  const callRequests = useCallHostRequests();
  const site = user?.sites[0]?.name;

  return (
    <div style={{ minHeight: '100dvh', background: token.colorBgLayout }}>
      <header
        className="eg-app-header"
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 20,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: mobile ? 8 : 12,
          // Safety net on a phone: a 5th control wraps to a second row instead of overflowing.
          flexWrap: mobile ? 'wrap' : 'nowrap',
          minHeight: 64,
          padding: mobile ? '8px 12px' : '0 24px',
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
                    fontSize: 13,
                    color: token.colorTextSecondary,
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
        <Flex align="center" gap={mobile ? 4 : 12}>
          <PendingSyncChip />
          <GateSelector />
          <InstallButton variant="header" />
          <NotificationBell />
          <LightAccountMenu compact={mobile || narrow} />
        </Flex>
      </header>
      <GateClosedNotice />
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
