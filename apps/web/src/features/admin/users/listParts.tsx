/**
 * @file features/admin/users/listParts.tsx
 * @module web/features/admin/users
 *
 * Presentation pieces of the users list:
 *   - `ResponsiveList`: re-exported from components/ResponsiveList (table on wide screens, one card
 *     per row on a phone, with skeleton / empty / error states);
 *   - `ActiveTag`: the Active / Inactive pair of the other admin lists (sites, watchlist);
 *   - `UserStatusTag`: status chip (Active, Inactive, Locked, No password, Cannot sign in) with an icon AND a word
 *     (never colour only);
 *   - `ToggleActiveButton`: Deactivate / Reactivate behind a Popconfirm, optionally disabled with
 *     an explanatory tooltip (your own row);
 *   - `ActionButton`: a small button that can carry a tooltip even when disabled. Both buttons
 *     take `link` to render as quiet text links (table rows) instead of outlined buttons (cards).
 */
import type { ReactNode } from 'react';
import { Button, Popconfirm, Tag, Tooltip } from 'antd';
import {
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  LockOutlined,
  PauseCircleOutlined,
  StopOutlined,
} from '@ant-design/icons';
import { useLabels } from '@/i18n/labels';
import { useIsMobile } from '@/lib/useMediaQuery';
import type { UserStatus } from './usersModel';

export { ResponsiveList } from '@/components/ResponsiveList';

/** Chip of a user: Active, Inactive, Locked, No password or Cannot sign in (no email or mobile). */
export function UserStatusTag({ status }: { status: UserStatus }) {
  const t = useLabels();
  switch (status) {
    case 'active':
      return (
        <Tag color="green" icon={<CheckCircleOutlined />}>
          {t('users.status.active')}
        </Tag>
      );
    case 'locked':
      return (
        <Tag color="orange" icon={<LockOutlined />}>
          {t('users.status.locked')}
        </Tag>
      );
    case 'cannotSignIn':
      return (
        <Tag color="red" icon={<StopOutlined />}>
          {t('users.status.cannotSignIn')}
        </Tag>
      );
    case 'noPassword':
      return (
        <Tag color="gold" icon={<ExclamationCircleOutlined />}>
          {t('users.status.noPassword')}
        </Tag>
      );
    default:
      return <Tag icon={<PauseCircleOutlined />}>{t('users.status.inactive')}</Tag>;
  }
}

/** Chip of a record that is only active or inactive (sites, gates, watchlist entries). */
export function ActiveTag({ active }: { active: boolean }) {
  return <UserStatusTag status={active ? 'active' : 'inactive'} />;
}

/** Props of {@link ActionButton}. */
export interface ActionButtonProps {
  label: string;
  onClick?: () => void;
  /** When set the button is disabled and this explains why. */
  disabledReason?: string;
  danger?: boolean;
  loading?: boolean;
  icon?: ReactNode;
  /** Text-link look for table rows (cards keep outlined buttons, easier to tap). */
  link?: boolean;
}

/** A small row action. A disabled one shows `disabledReason` as a tooltip. */
export function ActionButton({
  label,
  onClick,
  disabledReason,
  danger,
  loading,
  icon,
  link,
}: ActionButtonProps) {
  const mobile = useIsMobile();
  const button = (
    <Button
      size={mobile ? 'middle' : 'small'}
      type={link ? 'link' : 'default'}
      danger={danger}
      loading={loading}
      icon={icon}
      disabled={disabledReason !== undefined}
      aria-label={disabledReason !== undefined ? `${label}: ${disabledReason}` : undefined}
      onClick={onClick}
    >
      {label}
    </Button>
  );
  // A disabled button swallows pointer events; the wrapping span keeps the tooltip working.
  return disabledReason !== undefined ? (
    <Tooltip title={disabledReason}>
      <span tabIndex={0}>{button}</span>
    </Tooltip>
  ) : (
    button
  );
}

/** Props of {@link ToggleActiveButton}. */
export interface ToggleActiveButtonProps {
  isActive: boolean;
  /** Called after the admin confirms. */
  onConfirm: () => void;
  /** Why the action is not allowed (own row); the button is then disabled with this tooltip. */
  disabledReason?: string;
  loading?: boolean;
  /** Text-link look for table rows. */
  link?: boolean;
}

/** Deactivate (confirm first) or Reactivate (confirm, lighter wording) a person. */
export function ToggleActiveButton({
  isActive,
  onConfirm,
  disabledReason,
  loading,
  link,
}: ToggleActiveButtonProps) {
  const t = useLabels();
  const mobile = useIsMobile();
  const label = t(isActive ? 'users.deactivate' : 'users.reactivate');
  if (disabledReason !== undefined) {
    return <ActionButton label={label} danger link={link} disabledReason={disabledReason} />;
  }
  return (
    <Popconfirm
      title={t(isActive ? 'users.deactivate.title' : 'users.reactivate.title')}
      description={t(isActive ? 'users.deactivate.text' : 'users.reactivate.text')}
      okText={label}
      okButtonProps={{ danger: isActive }}
      cancelText={t('common.cancel')}
      onConfirm={onConfirm}
    >
      <Button
        size={mobile ? 'middle' : 'small'}
        type={link ? 'link' : 'default'}
        danger={isActive}
        loading={loading}
      >
        {label}
      </Button>
    </Popconfirm>
  );
}
