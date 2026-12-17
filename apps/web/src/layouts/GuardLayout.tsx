/**
 * @file layouts/GuardLayout.tsx
 * @module web/layouts
 *
 * Layout of the guard area: a 10" tablet in portrait or landscape (SYSTEM_DESIGN §9). A slim
 * header (brand + site, a big "Gate home" link on inner pages, preferences, log out) above a
 * full-width content area. Keeps the screen awake (Wake Lock) for as long as it is open.
 * Supervisors and admins (anyone who can open the admin area) also get an "Admin area" button, so
 * the gate screens opened from the admin console are never a dead end.
 * Governing permission: any of visit.checkin / visit.checkout / visit.view (route guard).
 */
import { Button, Flex, theme } from 'antd';
import { DashboardOutlined, HomeOutlined } from '@ant-design/icons';
import { Link, Outlet, useLocation } from 'react-router';
import { AccountButton } from '@/components/AccountButton';
import { GateSelector } from '@/components/GateSelector';
import { PreferencesButton } from '@/components/PreferencesPanel';
import { useAuth, useCan } from '@/auth/authContext';
import { ADMIN_AREA_PERMISSIONS } from '@/auth/roles';
import { useLabel } from '@/i18n/labels';
import { useWakeLock } from '@/pwa/useWakeLock';
import { useBranding } from '@/theme/branding';

/** Guard layout (route element of `/guard`). */
export default function GuardLayout() {
  useWakeLock();
  const { token } = theme.useToken();
  const { user } = useAuth();
  const { appName } = useBranding();
  const { pathname } = useLocation();
  const homeLabel = useLabel('nav.guard.home');
  const adminLabel = useLabel('nav.guard.admin');
  const canAdmin = useCan(ADMIN_AREA_PERMISSIONS);
  const onHome = pathname === '/guard' || pathname === '/guard/';
  const site = user?.sites[0]?.name;

  return (
    <div style={{ minHeight: '100dvh', background: token.colorBgLayout }}>
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          height: 72,
          padding: '0 20px',
          background: token.colorBgContainer,
          borderBottom: `${token.lineWidth}px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Flex align="center" gap={16}>
          {!onHome && (
            <Link to="/guard">
              <Button type="primary" size="large" icon={<HomeOutlined />}>
                {homeLabel}
              </Button>
            </Link>
          )}
          <Flex vertical style={{ lineHeight: 1.2 }}>
            {/* Plain elements (not antd Typography) keep the guard's first-load bundle small. */}
            <strong style={{ fontSize: 20 }}>{appName}</strong>
            {site && <span style={{ opacity: 0.65 }}>{site}</span>}
          </Flex>
        </Flex>
        <Flex align="center" gap={8}>
          {canAdmin && (
            <Link to="/admin">
              <Button size="large" icon={<DashboardOutlined />}>
                {adminLabel}
              </Button>
            </Link>
          )}
          <GateSelector />
          <PreferencesButton />
          <AccountButton />
        </Flex>
      </header>
      <main id="main" style={{ padding: 24 }}>
        <Outlet />
      </main>
    </div>
  );
}
