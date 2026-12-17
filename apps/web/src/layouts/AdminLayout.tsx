/**
 * @file layouts/AdminLayout.tsx
 * @module web/layouts
 *
 * Layout of the admin area: desktop sider menu (Dashboard, Config Studio, Users, Sites & Gates,
 * Watchlist, Reports, Audit and a "Gate" group that opens Inside now, Today's log and Check-in for
 * supervisors), a header with the Ctrl+K quick search, preferences and the account button.
 * The sider collapses on narrow screens. Menu entries are hidden without their permission.
 * Governing permission: any admin-area permission (route guard); entries individually gated.
 */
import { useEffect, useMemo, useState } from 'react';
import { Button, Layout, Menu, theme, Typography } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import { Link, Outlet, useLocation } from 'react-router';
import { AccountButton } from '@/components/AccountButton';
import { CommandPalette } from '@/components/CommandPalette';
import { PreferencesButton } from '@/components/PreferencesPanel';
import { hasPermission, useAuth } from '@/auth/authContext';
import { useLabel, useLabels } from '@/i18n/labels';
import { useBranding } from '@/theme/branding';
import { ADMIN_NAV } from './navConfig';

/** Admin layout (route element of `/admin`). */
export default function AdminLayout() {
  const { token } = theme.useToken();
  const { user } = useAuth();
  const { appName } = useBranding();
  const t = useLabels();
  const { pathname } = useLocation();
  const [paletteOpen, setPaletteOpen] = useState(false);

  // Ctrl+K / Cmd+K opens the palette from anywhere in the admin area.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const visible = useMemo(
    () => ADMIN_NAV.filter((item) => hasPermission(user, item.permission ?? [])),
    [user],
  );
  // The longest matching path wins, so /admin only highlights Dashboard on the dashboard itself.
  const menuItem = (item: (typeof visible)[number]) => ({
    key: item.key,
    icon: item.icon,
    label: <Link to={item.path}>{t(item.labelKey)}</Link>,
  });
  const mainItems = visible.filter((item) => item.group !== 'gate').map(menuItem);
  const gateItems = visible.filter((item) => item.group === 'gate').map(menuItem);
  const selected = [...visible]
    .sort((a, b) => b.path.length - a.path.length)
    .find((item) => pathname === item.path || pathname.startsWith(`${item.path}/`));

  return (
    <Layout style={{ minHeight: '100dvh' }}>
      <Layout.Sider
        breakpoint="lg"
        collapsedWidth={72}
        width={240}
        theme="light"
        aria-label={useLabel('nav.main')}
      >
        <div style={{ padding: '20px 16px 12px' }}>
          <Typography.Text strong style={{ fontSize: 18 }}>
            {appName}
          </Typography.Text>
        </div>
        <Menu
          mode="inline"
          selectedKeys={selected ? [selected.key] : []}
          items={[
            ...mainItems,
            ...(gateItems.length > 0
              ? [
                  {
                    type: 'group' as const,
                    key: 'gate-group',
                    label: t('nav.admin.group.gate'),
                    children: gateItems,
                  },
                ]
              : []),
          ]}
        />
      </Layout.Sider>
      <Layout>
        <Layout.Header
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: 8,
            padding: '0 24px',
            background: token.colorBgContainer,
            borderBottom: `${token.lineWidth}px solid ${token.colorBorderSecondary}`,
          }}
        >
          <Button icon={<SearchOutlined />} size="large" onClick={() => setPaletteOpen(true)}>
            {t('admin.palette.open')}
          </Button>
          <PreferencesButton />
          <AccountButton />
        </Layout.Header>
        <Layout.Content id="main" style={{ padding: 24 }}>
          <Outlet />
        </Layout.Content>
      </Layout>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} items={ADMIN_NAV} />
    </Layout>
  );
}
