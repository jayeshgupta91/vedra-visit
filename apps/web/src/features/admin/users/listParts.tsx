/**
 * @file features/admin/users/listParts.tsx
 * @module web/features/admin/users
 *
 * Presentation pieces shared by the staff and employee lists:
 *   - `ResponsiveList`: an Ant Design table on wide screens that collapses to one card per row on
 *     small screens (the admin may be on a phone), with skeleton / empty / error states;
 *   - `StaffStatusTag` and `ActiveTag`: status chips with an icon AND a word (never colour only);
 *   - `ToggleActiveButton`: Deactivate / Reactivate behind a Popconfirm, optionally disabled with
 *     an explanatory tooltip (your own row);
 *   - `ActionButton`: a small button that can carry a tooltip even when disabled.
 */
import type { ReactNode } from 'react';
import {
  Alert,
  Button,
  Card,
  Empty,
  Flex,
  Grid,
  Popconfirm,
  Skeleton,
  Table,
  Tag,
  Tooltip,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { CheckCircleOutlined, LockOutlined, PauseCircleOutlined } from '@ant-design/icons';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import type { StaffStatus } from './usersModel';

/** Props of {@link ResponsiveList}. */
export interface ResponsiveListProps<T extends { id: string }> {
  rows: readonly T[] | undefined;
  /** Table columns (wide screens). */
  columns: ColumnsType<T>;
  /** Card body (narrow screens). */
  renderCard: (row: T) => ReactNode;
  loading: boolean;
  /** Plain-language message when the request failed. */
  errorText?: string;
  onRetry?: () => void;
  emptyText: string;
}

/** Table on wide screens, cards on narrow ones; one place for loading, error and empty states. */
export function ResponsiveList<T extends { id: string }>({
  rows,
  columns,
  renderCard,
  loading,
  errorText,
  onRetry,
  emptyText,
}: ResponsiveListProps<T>) {
  const t = useLabels();
  const screens = Grid.useBreakpoint();
  const narrow = !screens.md;

  if (errorText && !rows) {
    return (
      <Alert
        type="error"
        showIcon
        title={errorText}
        action={onRetry && <Button onClick={onRetry}>{t('common.retry')}</Button>}
      />
    );
  }
  if (loading && !rows) return <Skeleton active paragraph={{ rows: 6 }} />;
  if (!narrow) {
    return (
      <Table<T>
        rowKey="id"
        size="middle"
        loading={loading}
        dataSource={rows ? [...rows] : []}
        columns={columns}
        pagination={false}
        scroll={{ x: 960 }}
        locale={{ emptyText }}
      />
    );
  }
  if (!rows || rows.length === 0) return <Empty description={emptyText} />;
  return (
    <Flex vertical gap={12}>
      {rows.map((row) => (
        <Card key={row.id} size="small">
          {renderCard(row)}
        </Card>
      ))}
    </Flex>
  );
}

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
  const button = (
    <Button
      size="small"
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
      <Button size="small" danger={isActive} loading={loading}>
        {label}
      </Button>
    </Popconfirm>
  );
}
