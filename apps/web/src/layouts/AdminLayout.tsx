/**
 * @file layouts/AdminLayout.tsx
 * @module web/layouts
 *
 * Layout of the admin area: desktop sider menu (Dashboard, Config Studio, Users, Sites & Gates,
 * Watchlist, Reports, Audit and a "Gate" group that opens Inside now, Today's log and Check-in for
 * supervisors), a header with the Ctrl+K quick search, preferences and the account button.
 * The sider collapses on small tablets. On a phone (< 768 px) there is no sider: a compact header
 * (hamburger, brand, search, preferences, log out) opens the same menu in a left Drawer, which
 * also carries the signed-in name and a Log out button and closes when a page is chosen. Menu
 * entries are hidden without their permission.
 * Governing permission: any admin-area permission (route guard); entries individually gated.
 */
import { useEffect, useMemo, useState } from 'react';
import { Button, Drawer, Flex, Layout, Menu, theme, Typography } from 'antd';
import { MenuOutlined, SearchOutlined } from '@ant-design/icons';
import { Link, Outlet, useLocation } from 'react-router';
import { AccountButton } from '@/components/AccountButton';
import { CommandPalette } from '@/components/CommandPalette';
import { PreferencesButton } from '@/components/PreferencesPanel';
import { hasPermission, useAuth } from '@/auth/authContext';
import { useLabel, useLabels } from '@/i18n/labels';
import { useIsMobile } from '@/lib/useMediaQuery';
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
  // The drawer is open for the path it was opened on, so choosing a page (new path) closes it
  // without an effect.
  const [navOpenFor, setNavOpenFor] = useState<string | null>(null);
  const navOpen = navOpenFor === pathname;
  const mobile = useIsMobile();
  const mainNavLabel = useLabel('nav.main');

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

  const menu = (
    <Menu
      mode="inline"
      style={{ borderInlineEnd: 0 }}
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
  );

  return (
    <Layout style={{ minHeight: '100dvh' }}>
      {!mobile && (
        <Layout.Sider
          breakpoint="lg"
          collapsedWidth={72}
          width={240}
          theme="light"
          aria-label={mainNavLabel}
        >
          <div style={{ padding: '20px 16px 12px' }}>
            <Typography.Text strong style={{ fontSize: 18 }}>
              {appName}
            </Typography.Text>
          </div>
          {menu}
        </Layout.Sider>
      )}
      <Layout>
        <Layout.Header
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: mobile ? 'space-between' : 'flex-end',
            gap: 8,
            padding: mobile ? '0 8px' : '0 24px',
            background: token.colorBgContainer,
            borderBottom: `${token.lineWidth}px solid ${token.colorBorderSecondary}`,
          }}
        >
          {mobile && (
            <Flex align="center" gap={4} style={{ minWidth: 0 }}>
              <Button
                type="text"
                size="large"
                icon={<MenuOutlined />}
                aria-label={t('admin.nav.menu')}
                onClick={() => setNavOpenFor(pathname)}
              />
              <Typography.Text strong ellipsis style={{ fontSize: 17 }}>
                {appName}
              </Typography.Text>
            </Flex>
          )}
          <Flex align="center" gap={mobile ? 4 : 8}>
            <Button
              icon={<SearchOutlined />}
              size="large"
              aria-label={t('admin.palette.open')}
              onClick={() => setPaletteOpen(true)}
            >
              {mobile ? null : t('admin.palette.open')}
            </Button>
            <PreferencesButton />
            {/* On a phone the name and Log out button live in the menu drawer; here an icon only. */}
            <AccountButton compact={mobile} />
          </Flex>
        </Layout.Header>
        <Layout.Content id="main" style={{ padding: mobile ? 12 : 24, minWidth: 0 }}>
          <Outlet />
        </Layout.Content>
      </Layout>
      {mobile && (
        <Drawer
          open={navOpen}
          onClose={() => setNavOpenFor(null)}
          placement="left"
          rootClassName="eg-nav-drawer"
          size={300}
          title={appName}
          aria-label={mainNavLabel}
          styles={{ body: { padding: 0 } }}
          footer={
            <Flex vertical gap={8}>
              {user && <strong>{user.name}</strong>}
              <AccountButton hideName />
            </Flex>
          }
        >
          {menu}
        </Drawer>
      )}
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} items={ADMIN_NAV} />
    </Layout>
  );
}
