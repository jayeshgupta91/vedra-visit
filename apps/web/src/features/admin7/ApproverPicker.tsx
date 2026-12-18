/**
 * @file features/admin7/ApproverPicker.tsx
 * @module web/features/admin7
 *
 * The approver controls of the approval policy editor. {@link ApproverRefField} edits ONE
 * reference: a kind (the host, the host's manager, everyone with a role, one specific user) and,
 * for role and user, the choice. {@link ApproverList} is the any-of list of a step (one decides:
 * "the host OR reception") with add / remove, at most five. Roles and users come from the caller
 * (`user.manage` can read them); without that permission the admin types the role code or user id,
 * so the editor still works for a config-only admin. Governing permission: config.manage (the
 * editor that hosts it).
 */
import { Button, Flex, Input, Select } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import type { ApproverChoices } from './approverText';
import {
  APPROVER_KINDS,
  MAX_APPROVERS,
  formatApprover,
  parseApprover,
  type ApproverKind,
} from './policyModel';

/** Props of {@link ApproverRefField}. */
export interface ApproverRefFieldProps extends ApproverChoices {
  /** The reference, e.g. `HOST` or `ROLE:SECURITY_ADMIN`. */
  value: string;
  onChange: (ref: string) => void;
  /** Accessible name prefix, e.g. "Approver 1". */
  ariaLabel: string;
}

/** One approver reference: kind select plus a role / user choice where needed. */
export function ApproverRefField({
  value,
  onChange,
  ariaLabel,
  roles,
  users,
}: ApproverRefFieldProps) {
  const t = useLabels();
  const { kind, value: detail } = parseApprover(value);

  return (
    <Flex gap={8} wrap style={{ flex: '1 1 260px' }}>
      <Select<ApproverKind>
        size="large"
        style={{ flex: '1 1 150px', minWidth: 150 }}
        aria-label={`${ariaLabel}: ${t('a7.approver.kind')}`}
        value={kind}
        onChange={(k) => onChange(formatApprover(k, ''))}
        options={APPROVER_KINDS.map((k) => ({
          value: k,
          label: t(`a7.approver.${k}` as LabelKey),
        }))}
      />
      {kind === 'ROLE' &&
        (roles ? (
          <Select
            size="large"
            style={{ flex: '1 1 170px', minWidth: 170 }}
            showSearch={{ optionFilterProp: 'label' }}
            aria-label={`${ariaLabel}: ${t('a7.approver.ROLE')}`}
            placeholder={t('a7.approver.pickRole')}
            value={detail || undefined}
            onChange={(code) => onChange(formatApprover('ROLE', code))}
            options={roles.map((r) => ({ value: r.code, label: r.name }))}
          />
        ) : (
          <Input
            size="large"
            style={{ flex: '1 1 170px', minWidth: 170 }}
            aria-label={`${ariaLabel}: ${t('a7.approver.ROLE')}`}
            placeholder={t('a7.approver.typeRole')}
            value={detail}
            onChange={(e) =>
              onChange(
                formatApprover('ROLE', e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '')),
              )
            }
          />
        ))}
      {kind === 'USER' &&
        (users ? (
          <Select
            size="large"
            style={{ flex: '1 1 170px', minWidth: 170 }}
            showSearch={{ optionFilterProp: 'label' }}
            aria-label={`${ariaLabel}: ${t('a7.approver.USER')}`}
            placeholder={t('a7.approver.pickUser')}
            value={detail || undefined}
            onChange={(id) => onChange(formatApprover('USER', id))}
            options={users.map((u) => ({ value: u.id, label: `${u.name} (${u.role.name})` }))}
          />
        ) : (
          <Input
            size="large"
            style={{ flex: '1 1 170px', minWidth: 170 }}
            aria-label={`${ariaLabel}: ${t('a7.approver.USER')}`}
            placeholder={t('a7.approver.typeUser')}
            value={detail}
            onChange={(e) => onChange(formatApprover('USER', e.target.value.trim()))}
          />
        ))}
    </Flex>
  );
}

/** Props of {@link ApproverList}. */
export interface ApproverListProps extends ApproverChoices {
  value: readonly string[];
  onChange: (refs: string[]) => void;
  /** Accessible name prefix, e.g. "Step 1". */
  ariaLabel: string;
}

/** The any-of approver list of one step. */
export function ApproverList({ value, onChange, ariaLabel, roles, users }: ApproverListProps) {
  const t = useLabels();
  return (
    <Flex vertical gap={8}>
      {value.map((ref, i) => (
        // Approvers are positional and may repeat while the admin is still choosing, so the index
        // is the only stable identity here.
        <Flex key={i} gap={8} align="center">
          <ApproverRefField
            value={ref}
            ariaLabel={`${ariaLabel} ${i + 1}`}
            roles={roles}
            users={users}
            onChange={(next) => onChange(value.map((r, j) => (j === i ? next : r)))}
          />
          {value.length > 1 && (
            <Button
              size="large"
              icon={<DeleteOutlined />}
              aria-label={t('a7.approver.remove')}
              onClick={() => onChange(value.filter((_, j) => j !== i))}
            />
          )}
        </Flex>
      ))}
      {value.length < MAX_APPROVERS && (
        <Button
          icon={<PlusOutlined />}
          style={{ alignSelf: 'flex-start' }}
          onClick={() => onChange([...value, 'HOST_MANAGER'])}
        >
          {t('a7.approver.addOr')}
        </Button>
      )}
    </Flex>
  );
}
