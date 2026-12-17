/**
 * @file components/AccountButton.tsx
 * @module web/components
 *
 * Shows who is logged in and a Log out button. Used in every role header. Logging out also
 * clears all cached data on this device (AuthProvider.logout). No permission required.
 */
import { useState } from 'react';
import { Button, Flex } from 'antd';
import { LogoutOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router';
import { useAuth } from '@/auth/authContext';
import { useLabel } from '@/i18n/labels';

/** Props of {@link AccountButton}. */
export interface AccountButtonProps {
  /** Icon-only button without the name (narrow headers). */
  compact?: boolean;
  /** Hide the name but keep the text button (when the name is shown elsewhere). */
  hideName?: boolean;
}

/** The signed-in user's name and the Log out button. */
export function AccountButton({ compact = false, hideName = false }: AccountButtonProps) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const label = useLabel('common.logout');

  return (
    <Flex align="center" gap={8}>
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
        onClick={() => {
          setBusy(true);
          void logout().finally(() => void navigate('/login', { replace: true }));
        }}
      >
        {compact ? null : label}
      </Button>
    </Flex>
  );
}
