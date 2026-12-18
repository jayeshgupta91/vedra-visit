/**
 * @file layouts/HostLayout.tsx
 * @module web/layouts
 *
 * Layout of the host area: mobile-first (360 px). A slim top bar, the page, and a fixed bottom
 * navigation with up to four large targets (My visitors, Approvals, Invites, Settings), the way a phone app
 * works (SYSTEM_DESIGN §9). Honours the iOS/Android safe-area insets in the installed PWA.
 * The header carries the notification bell (inbox with unread count, ADR-036) and the account
 * menu (switch screen, display and language, log out).
 * Governing permission: `approval.decide` or `invite.create` (route guard). Nav entries gated per permission
 * and, for Invites, by `invite.enabled`.
 */
import { ConfigProvider, Flex, theme } from 'antd';
import { NavLink, Outlet } from 'react-router';
import { useCan } from '@/auth/authContext';
import { useConfig } from '@/config/appConfig';
import { useLabel, useLabels } from '@/i18n/labels';
import { ApprovalRinger } from '@/features/ring/ApprovalRinger';
import { BrandMark } from '@/components/BrandMark';
import { FirstRunTour } from '@/features/tour/FirstRunTour';
import { AccountMenu } from '@/components/AccountMenu';
import { NotificationBell } from '@/features/notifications/NotificationBell';
import { HOST_NAV, type NavItem } from './navConfig';

function HostNavLink({ item }: { item: NavItem }) {
  const t = useLabels();
  const { token } = theme.useToken();
  const allowed = useCan(item.permission ?? []);
  const config = useConfig();
  if (!allowed || (item.requiresConfig && !config[item.requiresConfig])) return null;
  return (
    <NavLink
      to={item.path}
      end
      style={({ isActive }) => ({
        flex: 1,
        minHeight: 64,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 2,
        textDecoration: 'none',
        fontWeight: isActive ? 700 : 500,
        color: isActive ? token.colorPrimary : token.colorTextSecondary,
        borderTop: `${token.lineWidth * 3}px solid ${isActive ? token.colorPrimary : 'transparent'}`,
      })}
    >
      <span style={{ fontSize: 24, lineHeight: 1 }} aria-hidden="true">
        {item.icon}
      </span>
      <span>{t(item.labelKey)}</span>
    </NavLink>
  );
}

/** Host layout (route element of `/host`). */
export default function HostLayout() {
  const { token } = theme.useToken();
  return (
    <div style={{ minHeight: '100dvh', display: 'flex', flexDirection: 'column' }}>
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '8px 16px',
          background: token.colorBgContainer,
          borderBottom: `${token.lineWidth}px solid ${token.colorBorderSecondary}`,
        }}
      >
        <BrandMark size={18} />
        {/* Bell and account menu at the 44 px touch size of the host screens. */}
        <ConfigProvider theme={{ token: { controlHeightLG: 44 } }}>
          <Flex align="center" gap={8}>
            <NotificationBell />
            <AccountMenu compact />
          </Flex>
        </ConfigProvider>
      </header>
      <main
        id="main"
        style={{ flex: 1, padding: 16, paddingBottom: 'calc(88px + env(safe-area-inset-bottom))' }}
      >
        <Outlet />
        <FirstRunTour area="host" homePaths={['/host']} />
      </main>
      <ApprovalRinger />
      <nav
        aria-label={useLabel('nav.main')}
        style={{
          position: 'fixed',
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: 100,
          background: token.colorBgContainer,
          borderTop: `${token.lineWidth}px solid ${token.colorBorderSecondary}`,
          paddingBottom: 'env(safe-area-inset-bottom)',
        }}
      >
        <Flex>
          {HOST_NAV.map((item) => (
            <HostNavLink key={item.key} item={item} />
          ))}
        </Flex>
      </nav>
    </div>
  );
}
