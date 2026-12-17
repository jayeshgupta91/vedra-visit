/**
 * @file features/admin/users/listParts.tsx
 * @module web/features/admin/users
 *
 * Presentation pieces shared by the staff and employee lists:
 *   - `ResponsiveList`: re-exported from components/ResponsiveList (table on wide screens, one card
 *     per row on a phone, with skeleton / empty / error states);
 *   - `StaffStatusTag` and `ActiveTag`: status chips with an icon AND a word (never colour only);
 *   - `ToggleActiveButton`: Deactivate / Reactivate behind a Popconfirm, optionally disabled with
 *     an explanatory tooltip (your own row);
 *   - `ActionButton`: a small button that can carry a tooltip even when disabled.
 */
import type { ReactNode } from 'react';
import { Button, Popconfirm, Tag, Tooltip } from 'antd';
import { CheckCircleOutlined, LockOutlined, PauseCircleOutlined } from '@ant-design/icons';
import { useLabels } from '@/i18n/labels';
import { useIsMobile } from '@/lib/useMediaQuery';
import type { LabelKey } from '@/i18n/en';
import type { StaffStatus } from './usersModel';

export { ResponsiveList } from '@/components/ResponsiveList';

/** Chip of a staff login: Active, Inactive or Locked. */
export function StaffStatusTag({ status }: { status: StaffStatus }) {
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
    default:
      return <Tag icon={<PauseCircleOutlined />}>{t('users.status.inactive')}</Tag>;
  }
}

/** Chip of an employee: Active or Inactive. */
export function ActiveTag({ active }: { active: boolean }) {
  return <StaffStatusTag status={active ? 'active' : 'inactive'} />;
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
}

/** A small row action. A disabled one shows `disabledReason` as a tooltip. */
export function ActionButton({
  label,
  onClick,
  disabledReason,
  danger,
  loading,
  icon,
}: ActionButtonProps) {
  const mobile = useIsMobile();
  const button = (
    <Button
      size={mobile ? 'middle' : 'small'}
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
  /** Label key of the confirmation text for deactivating (differs for staff and employees). */
  deactivateText: LabelKey;
  /** Why the action is not allowed (own row); the button is then disabled with this tooltip. */
  disabledReason?: string;
  loading?: boolean;
}

/** Deactivate (confirm first) or Reactivate (confirm, lighter wording) a person. */
export function ToggleActiveButton({
  isActive,
  onConfirm,
  deactivateText,
  disabledReason,
  loading,
}: ToggleActiveButtonProps) {
  const t = useLabels();
  const mobile = useIsMobile();
  const label = t(isActive ? 'users.deactivate' : 'users.reactivate');
  if (disabledReason !== undefined) {
    return <ActionButton label={label} danger disabledReason={disabledReason} />;
  }
  return (
    <Popconfirm
      title={t(isActive ? 'users.deactivate.title' : 'users.reactivate.title')}
      description={t(isActive ? deactivateText : 'users.reactivate.text')}
      okText={label}
      okButtonProps={{ danger: isActive }}
      cancelText={t('common.cancel')}
      onConfirm={onConfirm}
    >
      <Button size={mobile ? 'middle' : 'small'} danger={isActive} loading={loading}>
        {label}
      </Button>
    </Popconfirm>
  );
}
