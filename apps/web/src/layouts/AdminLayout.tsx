/**
 * @file layouts/AdminLayout.tsx
 * @module web/layouts
 *
 * Layout of the admin area: desktop sider menu (Dashboard, Config Studio, Users, Sites & Gates,
 * Watchlist, Reports, Audit and a "Gate" group that opens Inside now, Today's log and Check-in for
 * supervisors), a header with the Ctrl+K search field at the left and the notification bell and
 * the one account menu (`AccountMenu`: switch screen, display and language, log out) at the right.
 * The sider collapses on small tablets. On a phone (< 768 px) there is no sider: a compact header
 * (hamburger, brand, search, bell, avatar) opens the same menu in a left Drawer, which closes when
 * a page is chosen. Menu entries are hidden without their permission.
 * The admin area is a desktop-first work screen, so on a tablet or desktop it runs at standard
 * dashboard density (14 px text, 36 px controls) through a nested `ConfigProvider`; the rest of the
 * app keeps the big touch sizes of the global theme, and so does a phone. Page content is centred
 * in one 1440 px column so every admin page has the same width and padding.
 * Governing permission: any admin-area permission (route guard); entries individually gated.
 */
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Button, ConfigProvider, Drawer, Flex, Layout, Menu, theme } from 'antd';
import { MenuOutlined, SearchOutlined } from '@ant-design/icons';
import { Link, Outlet, useLocation } from 'react-router';
import { AccountMenu } from '@/components/AccountMenu';
import { InstallButton } from '@/components/InstallButton';
import { NotificationBell } from '@/features/notifications/NotificationBell';
import { hasPermission, useAuth } from '@/auth/authContext';
import { useLabel, useLabels } from '@/i18n/labels';
import { useIsMobile } from '@/lib/useMediaQuery';
import { BrandMark } from '@/components/BrandMark';
import { FirstRunTour } from '@/features/tour/FirstRunTour';
import { useIsCompact } from '@/lib/useMediaQuery';
import { ADMIN_NAV } from './navConfigAdmin';

/** The tour opens on any admin page the user can land on first (not the gate shortcuts). */
const ADMIN_HOME_PATHS = ADMIN_NAV.filter((item) => item.group !== 'gate').map((item) => item.path);

// The palette (and its visit / people search) is a lazy chunk, fetched on the first Ctrl+K or click.
const CommandPalette = lazy(() =>
  import('@/components/CommandPalette').then((m) => ({ default: m.CommandPalette })),
);

/**
 * Admin density: tokens merged over the global theme (the algorithm for dark / contrast is
 * inherited). Not applied on a phone, where fingers need the larger targets.
 */
const ADMIN_DENSITY = {
  token: { fontSize: 14, controlHeight: 36, controlHeightLG: 40, controlHeightSM: 28 },
  components: { Menu: { itemHeight: 42 }, Tabs: { horizontalItemPadding: '10px 4px' } },
};

/** Admin layout (route element of `/admin`). */
export default function AdminLayout() {
  const { token } = theme.useToken();
  const { user } = useAuth();
  // Below `lg` the side menu collapses to icons (72 px), so it shows the logo without the name.
  const compact = useIsCompact();
  const t = useLabels();
  const { pathname } = useLocation();
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Stays mounted after the first open so a chosen visit's drawer survives the palette closing.
  const [paletteLoaded, setPaletteLoaded] = useState(false);
  // The drawer is open for the path it was opened on, so choosing a page (new path) closes it
  // without an effect.
  const [navOpenFor, setNavOpenFor] = useState<string | null>(null);
  const navOpen = navOpenFor === pathname;
  const mobile = useIsMobile();
  const mainNavLabel = useLabel('nav.main');
  const openPalette = () => {
    setPaletteLoaded(true);
    setPaletteOpen(true);
  };

  // Ctrl+K / Cmd+K opens the palette from anywhere in the admin area.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteLoaded(true);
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
    <ConfigProvider theme={mobile ? undefined : ADMIN_DENSITY}>
      <Layout style={{ minHeight: '100dvh' }}>
        {!mobile && (
          <Layout.Sider
            breakpoint="lg"
            collapsedWidth={72}
            width={240}
            theme="light"
            aria-label={mainNavLabel}
            // Sticky with its own scroll: the menu stays in view while a long page scrolls,
            // and a long menu (many admin screens) scrolls by itself instead of with the page.
            style={{ position: 'sticky', top: 0, height: '100dvh', overflowY: 'auto' }}
          >
            <div style={{ padding: '20px 16px 12px' }}>
              <BrandMark size={18} logoOnly={compact} />
            </div>
            {menu}
          </Layout.Sider>
        )}
        <Layout>
          <Layout.Header
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              padding: mobile ? '0 8px' : '0 24px',
              // Keep the header (search, bell, account) in view while the page scrolls.
              position: 'sticky',
              top: 0,
              zIndex: 10,
              background: token.colorBgContainer,
              borderBottom: `${token.lineWidth}px solid ${token.colorBorderSecondary}`,
            }}
          >
            {mobile ? (
              <Flex align="center" gap={4} style={{ minWidth: 0 }}>
                <Button
                  type="text"
                  size="large"
                  icon={<MenuOutlined />}
                  aria-label={t('admin.nav.menu')}
                  onClick={() => setNavOpenFor(pathname)}
                />
                <BrandMark size={17} />
              </Flex>
            ) : (
              // A search-style field (it opens the Ctrl+K palette; a button, not an input, so
              // closing the palette does not hand focus back to a field that reopens it).
              <button
                type="button"
                aria-label={t('admin.palette.open')}
                onClick={openPalette}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  flex: '1 1 auto',
                  maxWidth: 440,
                  // Same 40 px as the bell and the account button (this component sits outside the density provider).
                  height: 40,
                  padding: '0 12px',
                  border: `${token.lineWidth}px solid ${token.colorBorder}`,
                  borderRadius: token.borderRadius,
                  background: token.colorBgContainer,
                  color: token.colorTextPlaceholder,
                  font: 'inherit',
                  textAlign: 'start',
                  cursor: 'text',
                }}
              >
                <SearchOutlined aria-hidden />
                <span
                  style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}
                >
                  {t('admin.search.placeholder')}
                </span>
                <kbd
                  style={{
                    padding: '0 6px',
                    fontSize: 12,
                    lineHeight: '20px',
                    borderRadius: token.borderRadiusSM,
                    border: `${token.lineWidth}px solid ${token.colorBorderSecondary}`,
                    background: token.colorFillQuaternary,
                    color: token.colorTextSecondary,
                    fontFamily: 'inherit',
                  }}
                >
                  Ctrl K
                </kbd>
              </button>
            )}
            <Flex align="center" gap={mobile ? 4 : 12}>
              {mobile && (
                <Button
                  size="large"
                  icon={<SearchOutlined />}
                  aria-label={t('admin.palette.open')}
                  onClick={openPalette}
                />
              )}
              <InstallButton variant="header" />
              <NotificationBell />
              <AccountMenu compact={mobile} />
            </Flex>
          </Layout.Header>
          <Layout.Content id="main" style={{ padding: mobile ? 12 : 24, minWidth: 0 }}>
            <div style={{ maxWidth: 1440, margin: '0 auto', width: '100%' }}>
              <Outlet />
            </div>
            <FirstRunTour area="admin" homePaths={ADMIN_HOME_PATHS} />
          </Layout.Content>
        </Layout>
        {mobile && (
          <Drawer
            open={navOpen}
            onClose={() => setNavOpenFor(null)}
            placement="left"
            rootClassName="eg-nav-drawer"
            size={300}
            title={<BrandMark size={17} />}
            aria-label={mainNavLabel}
            styles={{ body: { padding: 0 } }}
          >
            {menu}
          </Drawer>
        )}
        {paletteLoaded && (
          <Suspense fallback={null}>
            <CommandPalette
              open={paletteOpen}
              onClose={() => setPaletteOpen(false)}
              items={ADMIN_NAV}
            />
          </Suspense>
        )}
      </Layout>
    </ConfigProvider>
  );
}
