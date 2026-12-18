/**
 * @file components/AccountButton.tsx
 * @module web/components
 *
 * Shows who is logged in and a Log out button. Used in the guard and auditor headers (admin and
 * host use the richer `AccountMenu`, which is not part of the guard's first download). Logging out also
 * clears all cached data on this device (AuthProvider.logout). No permission required.
 * If check-outs are saved on this device but not sent yet (offline queue), logging out first asks
 * for confirmation, because it deletes them. This uses the browser's own confirm box on purpose:
 * Ant Design's Popconfirm would add about 10 KB gz to the guard's first download.
 * When the user may open more than one area (e.g. a director who is admin and also a host),
 * a "Switch screen" select is shown before the name. It is a native <select> for the same
 * bundle-size reason, and it only appears for users who have something to switch to.
 */
import { useState } from 'react';
import { Button, Flex } from 'antd';
import { LogoutOutlined } from '@ant-design/icons';
import { useLocation, useNavigate } from 'react-router';
import { useAuth } from '@/auth/authContext';
import { AREA_PATH, areasFor, type RoleArea } from '@/auth/roles';
import { useLabel, useLabels } from '@/i18n/labels';
import { useQueuedCount } from '@/offline/offlineSync';

/**
 * Sign-out with the offline-queue warning, shared by the Log out button and the account menu.
 *
 * @returns `signOut` (asks first when check-outs are unsent) and `busy` while it runs.
 */
export function useSignOut() {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const t = useLabels();
  const queued = useQueuedCount();
  const [busy, setBusy] = useState(false);
  const signOut = () => {
    // Unsent check-outs would be deleted by the logout: make sure the guard knows.
    if (queued > 0 && !window.confirm(t('offline.logout.warn', { count: queued }))) return;
    setBusy(true);
    void logout().finally(() => void navigate('/login', { replace: true }));
  };
  return { signOut, busy };
}

/** Props of {@link AccountButton}. */
export interface AccountButtonProps {
  /** Icon-only button without the name (narrow headers). */
  compact?: boolean;
  /** Hide the name but keep the text button (when the name is shown elsewhere). */
  hideName?: boolean;
}

/** The signed-in user's name and the Log out button. */
export function AccountButton({ compact = false, hideName = false }: AccountButtonProps) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { signOut: doLogout, busy } = useSignOut();
  const label = useLabel('common.logout');
  const t = useLabels();
  const { pathname } = useLocation();
  const areas = user ? areasFor(user) : [];
  const current = (pathname.split('/')[1] ?? '') as RoleArea;

  return (
    <Flex align="center" gap={8}>
      {areas.length > 1 && (
        <select
          aria-label={t('common.switchArea')}
          title={t('common.switchArea')}
          value={areas.includes(current) ? current : ''}
          onChange={(e) => void navigate(AREA_PATH[e.target.value as RoleArea])}
          style={{
            height: 40,
            padding: '0 8px',
            borderRadius: 8,
            border: '1px solid currentColor',
            background: 'transparent',
            color: 'inherit',
            font: 'inherit',
            maxWidth: compact ? 110 : 170,
          }}
        >
          {!areas.includes(current) && <option value="">{t('common.switchArea')}</option>}
          {areas.map((a) => (
            <option key={a} value={a}>
              {t(`role.${a}`)}
            </option>
          ))}
        </select>
      )}
      {!compact && !hideName && user && (
        <strong
          style={{
            maxWidth: 180,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {user.name}
        </strong>
      )}
      <Button
        size="large"
        icon={<LogoutOutlined />}
        loading={busy}
        aria-label={compact ? label : undefined}
        title={label}
        onClick={doLogout}
      >
        {compact ? null : label}
      </Button>
    </Flex>
  );
}
