/**
 * @file layouts/HostLayout.tsx
 * @module web/layouts
 *
 * Layout of the host area: mobile-first (360 px). A slim top bar, the page, and a fixed bottom
 * navigation with three large targets (My visitors, Approvals, Settings), the way a phone app
 * works (SYSTEM_DESIGN §9). Honours the iOS/Android safe-area insets in the installed PWA.
 * Governing permission: `approval.decide` (route guard). Nav entries gated per permission.
 */
import { Flex, theme, Typography } from 'antd';
import { NavLink, Outlet } from 'react-router';
import { useCan } from '@/auth/authContext';
import { useLabel, useLabels } from '@/i18n/labels';
import { ApprovalRinger } from '@/features/ring/ApprovalRinger';
import { useBranding } from '@/theme/branding';
import { HOST_NAV, type NavItem } from './navConfig';

function HostNavLink({ item }: { item: NavItem }) {
  const t = useLabels();
  const { token } = theme.useToken();
  const allowed = useCan(item.permission ?? []);
  if (!allowed) return null;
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
  const { appName } = useBranding();
  return (
    <div style={{ minHeight: '100dvh', display: 'flex', flexDirection: 'column' }}>
      <header
        style={{
          padding: '12px 16px',
          background: token.colorBgContainer,
          borderBottom: `${token.lineWidth}px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Typography.Text strong style={{ fontSize: 18 }}>
          {appName}
        </Typography.Text>
      </header>
      <main
        id="main"
        style={{ flex: 1, padding: 16, paddingBottom: 'calc(88px + env(safe-area-inset-bottom))' }}
      >
        <Outlet />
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
