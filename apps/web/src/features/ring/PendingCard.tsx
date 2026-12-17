/**
 * @file features/ring/PendingCard.tsx
 * @module web/features/ring
 *
 * A row card for one visit in the host's lists: photo, name, type chip, purpose and time. With
 * `actions` it also shows Approve / Reject buttons (the approvals list); without, a status chip
 * (the decided list). Governing permission: approval.decide (host area).
 */
import { useState } from 'react';
import { Button, Card, Flex, Input, Typography } from 'antd';
import { CheckOutlined, CloseOutlined } from '@ant-design/icons';
import type { VisitSummary } from '@entrygate/shared';
import { useDecide } from '@/api/visits';
import { StatusTag, TypeTag } from '@/components/VisitTags';
import { VisitorAvatar } from '@/components/VisitorAvatar';
import { useLabels } from '@/i18n/labels';
import { formatTime } from '@/lib/format';

/** Props of {@link PendingCard}. */
export interface PendingCardProps {
  visit: VisitSummary;
  /** Show Approve / Reject buttons. */
  actions?: boolean;
}

/** One visit card for the host. */
export function PendingCard({ visit, actions }: PendingCardProps) {
  const t = useLabels();
  const decide = useDecide();
  const [rejecting, setRejecting] = useState(false);
  const [remarks, setRemarks] = useState('');
  return (
    <Card styles={{ body: { padding: 14 } }} style={{ marginBottom: 12 }}>
      <Flex gap={14} align="center">
        <VisitorAvatar fileId={visit.visitor.photoFileId} name={visit.visitor.fullName} size={64} />
        <Flex vertical flex={1} gap={2}>
          <Typography.Text strong style={{ fontSize: 18 }}>
            {visit.visitor.fullName}
          </Typography.Text>
          <Flex gap={6} wrap align="center">
            <TypeTag type={visit.visitorType} />
            {!actions && <StatusTag status={visit.status} />}
          </Flex>
          <Typography.Text type="secondary">
            {visit.purpose} · {formatTime(visit.createdAt)}
          </Typography.Text>
        </Flex>
      </Flex>
      {actions &&
        (rejecting ? (
          <Flex vertical gap={8} style={{ marginTop: 12 }}>
            <Input.TextArea
              rows={2}
              maxLength={300}
              value={remarks}
              placeholder={t('ring.reject.remarks')}
              aria-label={t('ring.reject.remarks')}
              onChange={(e) => setRemarks(e.target.value)}
            />
            <Flex gap={8}>
              <Button size="large" style={{ minHeight: 56 }} onClick={() => setRejecting(false)}>
                {t('common.back')}
              </Button>
              <Button
                danger
                type="primary"
                size="large"
                style={{ minHeight: 56, flex: 1 }}
                loading={decide.isPending}
                onClick={() =>
                  decide.mutate({
                    visitId: visit.id,
                    decision: 'REJECT',
                    remarks: remarks.trim() || undefined,
                  })
                }
              >
                {t('ring.reject.confirm')}
              </Button>
            </Flex>
          </Flex>
        ) : (
          <Flex gap={8} style={{ marginTop: 12 }}>
            <Button
              danger
              size="large"
              icon={<CloseOutlined />}
              style={{ minHeight: 56, flex: 1 }}
              disabled={decide.isPending}
              onClick={() => setRejecting(true)}
            >
              {t('ring.reject')}
            </Button>
            <Button
              type="primary"
              size="large"
              icon={<CheckOutlined />}
              style={{ minHeight: 56, flex: 2, background: '#389e0d', borderColor: '#389e0d' }}
              loading={decide.isPending}
              onClick={() => decide.mutate({ visitId: visit.id, decision: 'APPROVE' })}
            >
              {t('ring.approve')}
            </Button>
          </Flex>
        ))}
    </Card>
  );
}
