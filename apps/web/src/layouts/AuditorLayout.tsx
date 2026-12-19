/**
 * @file layouts/AuditorLayout.tsx
 * @module web/layouts
 *
 * Layout of the auditor area: a read-only audit workspace with a top menu (Audit log, Visit
 * timeline), preferences and the account button. Desktop-first, usable on a tablet; on a phone the header wraps (brand + actions on row 1, the menu on row 2).
 * Governing permission: `audit.view` (route guard).
 */
import { useMemo } from 'react';
import { Flex, Layout, Menu, theme } from 'antd';
import { Link, Outlet, useLocation } from 'react-router';
import { AccountButton } from '@/components/AccountButton';
import { InstallButton } from '@/components/InstallButton';
import { PreferencesButton } from '@/components/PreferencesPanel';
import { NotificationBell } from '@/features/notifications/NotificationBell';
import { hasPermission, useAuth } from '@/auth/authContext';
import { useLabels } from '@/i18n/labels';
import { useIsMobile } from '@/lib/useMediaQuery';
import { BrandMark } from '@/components/BrandMark';
import { AUDITOR_NAV } from './navConfigAdmin';

/** Auditor layout (route element of `/auditor`). */
export default function AuditorLayout() {
  const { token } = theme.useToken();
  const { user } = useAuth();
  const t = useLabels();
  const { pathname } = useLocation();
  const mobile = useIsMobile();

  const visible = useMemo(
    () => AUDITOR_NAV.filter((item) => hasPermission(user, item.permission ?? [])),
    [user],
  );
  const selected = [...visible]
    .sort((a, b) => b.path.length - a.path.length)
    .find((item) => pathname === item.path || pathname.startsWith(`${item.path}/`));

  return (
    <Layout style={{ minHeight: '100dvh' }}>
      <Layout.Header
        style={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: mobile ? 4 : 24,
          padding: mobile ? '4px 8px' : '0 24px',
          ...(mobile ? { height: 'auto', lineHeight: 'normal' } : {}),
          background: token.colorBgContainer,
          borderBottom: `${token.lineWidth}px solid ${token.colorBorderSecondary}`,
        }}
      >
        <BrandMark size={18} />
        <Menu
          mode="horizontal"
          style={{
            flex: mobile ? '1 0 100%' : 1,
            minWidth: 0,
            borderBottom: 0,
            order: mobile ? 3 : 0,
          }}
          selectedKeys={selected ? [selected.key] : []}
          items={visible.map((item) => ({
            key: item.key,
            icon: item.icon,
            label: <Link to={item.path}>{t(item.labelKey)}</Link>,
          }))}
        />
        <Flex align="center" gap={8} style={{ marginInlineStart: mobile ? 'auto' : 0 }}>
          <InstallButton variant="header" />
          <NotificationBell />
          <PreferencesButton />
          <AccountButton compact={mobile} />
        </Flex>
      </Layout.Header>
      <Layout.Content id="main" style={{ padding: mobile ? 12 : 24, minWidth: 0 }}>
        <Outlet />
      </Layout.Content>
    </Layout>
  );
}
