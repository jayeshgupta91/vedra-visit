/**
 * @file layouts/AuditorLayout.tsx
 * @module web/layouts
 *
 * Layout of the auditor area: a read-only audit workspace with a top menu (Audit log, Visit
 * timeline), preferences and the account button. Desktop-first, usable on a tablet.
 * Governing permission: `audit.view` (route guard).
 */
import { useMemo } from 'react';
import { Flex, Layout, Menu, theme, Typography } from 'antd';
import { Link, Outlet, useLocation } from 'react-router';
import { AccountButton } from '@/components/AccountButton';
import { PreferencesButton } from '@/components/PreferencesPanel';
import { hasPermission, useAuth } from '@/auth/authContext';
import { useLabels } from '@/i18n/labels';
import { useBranding } from '@/theme/branding';
import { AUDITOR_NAV } from './navConfig';

/** Auditor layout (route element of `/auditor`). */
export default function AuditorLayout() {
  const { token } = theme.useToken();
  const { user } = useAuth();
  const { appName } = useBranding();
  const t = useLabels();
  const { pathname } = useLocation();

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
          gap: 24,
          padding: '0 24px',
          background: token.colorBgContainer,
          borderBottom: `${token.lineWidth}px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Typography.Text strong style={{ fontSize: 18 }}>
          {appName}
        </Typography.Text>
        <Menu
          mode="horizontal"
          style={{ flex: 1, minWidth: 0, borderBottom: 0 }}
          selectedKeys={selected ? [selected.key] : []}
          items={visible.map((item) => ({
            key: item.key,
            icon: item.icon,
            label: <Link to={item.path}>{t(item.labelKey)}</Link>,
          }))}
        />
        <Flex align="center" gap={8}>
          <PreferencesButton />
          <AccountButton />
        </Flex>
      </Layout.Header>
      <Layout.Content id="main" style={{ padding: 24 }}>
        <Outlet />
      </Layout.Content>
    </Layout>
  );
}
