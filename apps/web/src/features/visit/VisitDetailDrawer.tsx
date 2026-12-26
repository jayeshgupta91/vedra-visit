/**
 * @file features/visit/VisitDetailDrawer.tsx
 * @module web/features/visit
 *
 * Side drawer with one visit's details: photo, status, host, times, the answers rendered with
 * the form version they were captured with, approvals and override reason. Users with
 * `audit.view` get a second tab with the visit's audit timeline (DEMO_PLAN scene 9).
 * Props: `visitId` (null = closed), `onClose`. Governing permission: visit.view for the data,
 * audit.view for the timeline tab, visit.edit for the "Edit visit" button (shown only while the
 * visit is PENDING_APPROVAL or CHECKED_IN; opens EditVisitDrawer to correct it or extend the stay),
 * visit.checkout for "Undo check-out" (a CHECKED_OUT visit whose `checkoutUndoUntil` has not
 * passed; asks for a reason). The approval chain (who, due times, decisions) is shown while the
 * visit has approval steps. "Met host" (ADR-050): a status chip under the name and a "Met host"
 * row with the time the host confirmed (only where `visit.hostConfirmsMeeting` is on).
 */
import { useState } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Flex,
  Skeleton,
  Tabs,
  Typography,
  message,
} from 'antd';
import { EditOutlined } from '@ant-design/icons';
import type { FormDefinition } from '@entrygate/shared';
import { Can } from '@/auth/Can';
import { useCan } from '@/auth/authContext';
import { errorLabelKey } from '@/api/errors';
import { useVisit } from '@/api/visits';
import { AuditTimeline } from '@/features/audit/AuditViews';
import { EditVisitDrawer } from '@/features/security/EditVisitDrawer';
import { isVisitEditable } from '@/features/security/editVisitModel';
import { ApprovalChainView } from '@/features/approvals/ApprovalChainView';
import { HostMetTag } from '@/features/visit/HostMet';
import { hostMetEnabled } from '@/features/visit/hostMetModel';
import { UndoCheckoutButton } from '@/features/visit/UndoCheckout';
import { StatusTag, TypeTag } from '@/components/VisitTags';
import { VisitorAvatar } from '@/components/VisitorAvatar';
import { VisitorMobile } from '@/components/VisitorMobile';
import { useLabels } from '@/i18n/labels';
import { formatDateTime, formatElapsed } from '@/lib/format';

/** Props of {@link VisitDetailDrawer}. */
export interface VisitDetailDrawerProps {
  visitId: string | null;
  onClose: () => void;
}

function answerText(
  definition: FormDefinition,
  key: string,
  value: unknown,
  yes: string,
  no: string,
) {
  const field = definition.fields.find((f) => f.key === key);
  const text = typeof value === 'boolean' ? (value ? yes : no) : String(value);
  return { label: field?.label ?? key, text };
}

/** Visit detail drawer. */
export function VisitDetailDrawer({ visitId, onClose }: VisitDetailDrawerProps) {
  const t = useLabels();
  const canAudit = useCan('audit.view');
  const query = useVisit(visitId ?? undefined);
  const v = query.data;
  const [editing, setEditing] = useState(false);
  const [messageApi, holder] = message.useMessage();

  const details = !v ? null : (
    <Flex vertical gap={16}>
      <Flex gap={16} align="center">
        <VisitorAvatar
          fileId={v.visitor.photoFileId}
          name={v.visitor.fullName}
          size={96}
          zoomable
          shape="square"
        />
        <Flex vertical gap={4}>
          <Typography.Title level={4} style={{ margin: 0 }}>
            {v.visitor.fullName}
          </Typography.Title>
          <Flex gap={4} wrap>
            <TypeTag type={v.visitorType} />
            <StatusTag status={v.status} overstay={v.overstay} />
            <HostMetTag visit={v} />
          </Flex>
          <VisitorMobile visitor={v.visitor} />
        </Flex>
      </Flex>
      {v.status === 'CHECKED_OUT' && v.checkoutUndoUntil && (
        <Can permission="visit.checkout">
          <UndoCheckoutButton
            visitId={v.id}
            visitorName={v.visitor.fullName}
            until={v.checkoutUndoUntil}
            onUndone={() => void messageApi.success(t('undo.done', { name: v.visitor.fullName }))}
          />
        </Can>
      )}
      {isVisitEditable(v.status) && (
        <Can permission="visit.edit">
          <Button size="large" icon={<EditOutlined />} onClick={() => setEditing(true)}>
            {t('editVisit.open')}
          </Button>
        </Can>
      )}
      <Descriptions column={1} size="small" bordered>
        <Descriptions.Item label={t('detail.host')}>
          {v.host.name}
          {v.host.department ? ` · ${v.host.department}` : ''}
        </Descriptions.Item>
        <Descriptions.Item label={t('detail.purpose')}>{v.purpose}</Descriptions.Item>
        <Descriptions.Item label={t('detail.badge')}>{v.badgeNo ?? '—'}</Descriptions.Item>
        <Descriptions.Item label={t('detail.checkIn')}>
          {formatDateTime(v.checkInAt)} {v.gateIn ? `· ${v.gateIn.name}` : ''}
        </Descriptions.Item>
        <Descriptions.Item label={t('detail.expectedOut')}>
          {/* Admitted without an expected time = no maximum stay; before check-in it is just unknown. */}
          {v.checkInAt && !v.expectedOutAt ? t('badge.noLimit') : formatDateTime(v.expectedOutAt)}
        </Descriptions.Item>
        <Descriptions.Item label={t('detail.checkOut')}>
          {formatDateTime(v.checkOutAt)} {v.gateOut ? `· ${v.gateOut.name}` : ''}
        </Descriptions.Item>
        {hostMetEnabled(v) && (
          <Descriptions.Item label={t('met.label')}>
            {v.hostMetAt
              ? formatDateTime(v.hostMetAt)
              : v.status === 'CHECKED_IN'
                ? t('met.notYet')
                : '—'}
          </Descriptions.Item>
        )}
        <Descriptions.Item label={t('detail.duration')}>
          {formatElapsed(v.checkInAt, v.checkOutAt ? new Date(v.checkOutAt) : new Date())}
        </Descriptions.Item>
        {Object.entries(v.customData).map(([key, value]) => {
          const a = answerText(v.formDefinition, key, value, t('common.yes'), t('common.no'));
          return (
            <Descriptions.Item key={key} label={a.label}>
              {a.text}
            </Descriptions.Item>
          );
        })}
        {v.overrideReason && (
          <Descriptions.Item label={t('detail.override')}>{v.overrideReason}</Descriptions.Item>
        )}
      </Descriptions>
      {v.approvals.length > 0 && <ApprovalChainView visitId={v.id} />}
      {v.approvals.length > 0 && (
        <Descriptions column={1} size="small" bordered title={t('detail.approvals')}>
          {v.approvals.map((a, i) => (
            <Descriptions.Item key={i} label={a.approverName ?? t('detail.host')}>
              {t(`approval.${a.decision}` as 'approval.PENDING')}
              {a.decidedAt ? ` · ${formatDateTime(a.decidedAt)}` : ''}
              {a.remarks ? ` · “${a.remarks}”` : ''}
            </Descriptions.Item>
          ))}
        </Descriptions>
      )}
    </Flex>
  );

  const body = query.isLoading ? (
    <Skeleton active paragraph={{ rows: 8 }} />
  ) : query.isError && !query.data ? (
    <Alert type="error" showIcon title={t(errorLabelKey(query.error))} />
  ) : canAudit && visitId ? (
    <Tabs
      items={[
        { key: 'details', label: t('detail.tab.details'), children: details },
        {
          key: 'timeline',
          label: t('detail.tab.timeline'),
          children: <AuditTimeline entity="Visit" id={visitId} />,
        },
      ]}
    />
  ) : (
    details
  );

  return (
    <Drawer open={!!visitId} onClose={onClose} size={560} title={t('detail.title')} destroyOnHidden>
      {holder}
      {body}
      {v && isVisitEditable(v.status) && (
        <EditVisitDrawer
          visit={v}
          open={editing}
          onClose={() => setEditing(false)}
          onSaved={() => void messageApi.success(t('editVisit.saved'))}
        />
      )}
    </Drawer>
  );
}
