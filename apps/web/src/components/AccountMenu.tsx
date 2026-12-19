/**
 * @file components/AccountMenu.tsx
 * @module web/components
 *
 * The one account control of the admin and host headers: an avatar with the user's initials (plus
 * name and role on a wide screen) that opens a dropdown with
 *   - who is signed in (name and role),
 *   - "Switch screen" (Administration / Host / Gate ...), only when the user may open more than one
 *     area (`areasFor`), the current one ticked,
 *   - "Install app", while the app can be installed here (phones have no header button for it),
 *   - "Display and language" (theme + language, in a dialog; the same panel the gear used to open),
 *   - "Log out" (same offline-queue warning as the guard's button, `useSignOut`).
 * It replaces the separate gear, native select and Log out button. The guard and auditor headers
 * keep the lighter `AccountButton`, because antd's Dropdown / Avatar / Modal would not fit the
 * guard route's 250 KB first-download budget (CONVENTIONS §7); this file is only imported by the
 * admin and host layouts. Device preferences contain no personal data. No permission required.
 */
import { lazy, Suspense, useState } from 'react';
import { Avatar, Dropdown, Flex, Modal, Skeleton, Typography, theme } from 'antd';
import type { MenuProps } from 'antd';
import {
  CheckOutlined,
  DownloadOutlined,
  DownOutlined,
  LogoutOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { useLocation, useNavigate } from 'react-router';
import { useAuth } from '@/auth/authContext';
import { AREA_PATH, areasFor, type RoleArea } from '@/auth/roles';
import { useLabels } from '@/i18n/labels';
import { initialsOf } from '@/lib/initials';
import { useIsMobile } from '@/lib/useMediaQuery';
import { useSignOut } from './AccountButton';
import { useInstallAction } from './useInstallAction';

const LazyPreferences = lazy(() =>
  import('./PreferencesInline').then((m) => ({ default: m.PreferencesPanel })),
);

/** Re-exported for the existing import sites and tests; the function lives in lib/initials.ts. */
export { initialsOf };

/** Props of {@link AccountMenu}. */
export interface AccountMenuProps {
  /** Avatar only (phones); the name and role are still in the dropdown. */
  compact?: boolean;
}

/** Avatar + name + role button with the account dropdown (see file header). */
export function AccountMenu({ compact }: AccountMenuProps) {
  const t = useLabels();
  const { token } = theme.useToken();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const mobile = useIsMobile();
  const { signOut, busy } = useSignOut();
  const [prefsOpen, setPrefsOpen] = useState(false);
  const install = useInstallAction();
  if (!user) return null;

  const narrow = compact ?? mobile;
  const areas = areasFor(user);
  const current = (pathname.split('/')[1] ?? '') as RoleArea;
  const height = token.controlHeightLG;

  const items: MenuProps['items'] = [
    {
      key: 'who',
      // Informational only: disabled so it is not a target, with its colours set explicitly.
      disabled: true,
      style: { cursor: 'default', height: 'auto', padding: '8px 12px' },
      label: (
        <Flex vertical>
          <Typography.Text strong style={{ color: token.colorText }}>
            {user.name}
          </Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {user.role.name}
          </Typography.Text>
        </Flex>
      ),
    },
    { type: 'divider' },
    ...(areas.length > 1
      ? ([
          {
            type: 'group',
            key: 'areas',
            label: t('common.switchArea'),
            children: areas.map((a) => ({
              key: `area:${a}`,
              label: t(`role.${a}`),
              icon: a === current ? <CheckOutlined /> : <span style={{ width: 14 }} />,
            })),
          },
          { type: 'divider' },
        ] satisfies MenuProps['items'])
      : []),
    ...(install.available
      ? [{ key: 'install', icon: <DownloadOutlined />, label: t('pwa.install') }]
      : []),
    { key: 'prefs', icon: <SettingOutlined />, label: t('prefs.open') },
    { type: 'divider' },
    {
      key: 'logout',
      icon: <LogoutOutlined />,
      danger: true,
      label: t('common.logout'),
      disabled: busy,
    },
  ];

  const onClick: MenuProps['onClick'] = ({ key }) => {
    if (key === 'prefs') setPrefsOpen(true);
    else if (key === 'install') install.run();
    else if (key === 'logout') signOut();
    else if (key.startsWith('area:')) void navigate(AREA_PATH[key.slice(5) as RoleArea]);
  };

  return (
    <>
      <Dropdown
        trigger={['click']}
        placement="bottomRight"
        menu={{ items, onClick, style: { minWidth: 220 } }}
      >
        <button
          type="button"
          aria-label={`${t('account.menu')}: ${user.name}`}
          aria-haspopup="menu"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 10,
            height,
            minWidth: height,
            justifyContent: 'center',
            padding: narrow ? 4 : '0 10px 0 6px',
            border: `${token.lineWidth}px solid ${narrow ? 'transparent' : token.colorBorderSecondary}`,
            borderRadius: height,
            background: 'transparent',
            color: token.colorText,
            font: 'inherit',
            cursor: 'pointer',
            maxWidth: 260,
          }}
        >
          <Avatar
            size={height - 12}
            style={{
              background: token.colorPrimary,
              color: token.colorTextLightSolid,
              flex: 'none',
            }}
          >
            {initialsOf(user.name)}
          </Avatar>
          {!narrow && (
            <>
              <span
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  minWidth: 0,
                  textAlign: 'start',
                }}
              >
                <span
                  style={{
                    fontWeight: 600,
                    lineHeight: 1.2,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {user.name}
                </span>
                <span
                  style={{
                    fontSize: 12,
                    lineHeight: 1.2,
                    color: token.colorTextSecondary,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {user.role.name}
                </span>
              </span>
              <DownOutlined aria-hidden style={{ fontSize: 10, color: token.colorTextSecondary }} />
            </>
          )}
        </button>
      </Dropdown>
      {install.guide}
      <Modal
        open={prefsOpen}
        onCancel={() => setPrefsOpen(false)}
        footer={null}
        title={t('prefs.open')}
        destroyOnHidden
        width={360}
      >
        <Suspense fallback={<Skeleton active paragraph={{ rows: 3 }} />}>
          <LazyPreferences />
        </Suspense>
      </Modal>
    </>
  );
}
