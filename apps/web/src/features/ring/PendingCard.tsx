/**
 * @file features/ring/PendingCard.tsx
 * @module web/features/ring
 *
 * A row card for one visit in the host's lists: photo, name, type chip, purpose, day, date and time. With
 * `actions` it also shows Approve / Reject buttons (the approvals list) and a "Who has to approve"
 * toggle that opens the approval chain (steps, due times, decisions); without, a status chip
 * (the decided list). `highlight` marks the card a notification pointed at (`?visit=<id>`) and
 * `startRejecting` opens it on the reject form (a notification's Reject action). The visitor's
 * full mobile (tap to call) shows when the API sent it (`visitor.mobile_view`, ADR-049).
 * Without `actions` (My visitors), a visitor who is inside gets the big one-tap "Mark as met"
 * button, then "Met at 11:42" ("Met host", ADR-050; nothing when the setting is off).
 * Governing permission: approval.decide (host area).
 */
import { useEffect, useRef, useState } from 'react';
import { Button, Card, Flex, Input, Tag, Typography, theme } from 'antd';
import { CheckOutlined, CloseOutlined } from '@ant-design/icons';
import type { VisitSummary } from '@entrygate/shared';
import { useDecide } from '@/api/visits';
import { ApprovalChainView } from '@/features/approvals/ApprovalChainView';
import { StatusTag, TypeTag } from '@/components/VisitTags';
import { VisitorAvatar } from '@/components/VisitorAvatar';
import { VisitorMobile } from '@/components/VisitorMobile';
import { MarkMetButton } from '@/features/visit/HostMet';
import { hostMetEnabled } from '@/features/visit/hostMetModel';
import { useLabels } from '@/i18n/labels';
import { formatDayDateTime } from '@/lib/format';

/** Props of {@link PendingCard}. */
export interface PendingCardProps {
  visit: VisitSummary;
  /** Show Approve / Reject buttons. */
  actions?: boolean;
  /** Draw attention to this card and scroll it into view (opened from a notification). */
  highlight?: boolean;
  /** Open on the reject form (the notification's Reject action asked for it). */
  startRejecting?: boolean;
}

/** One visit card for the host. */
export function PendingCard({ visit, actions, highlight, startRejecting }: PendingCardProps) {
  const t = useLabels();
  const { token } = theme.useToken();
  const decide = useDecide();
  const [rejecting, setRejecting] = useState(startRejecting === true);
  const [remarks, setRemarks] = useState('');
  const [showSteps, setShowSteps] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (highlight) ref.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [highlight]);
  return (
    <Card
      ref={ref}
      styles={{ body: { padding: 16 } }}
      style={{
        ...(highlight
          ? {
              border: `${token.lineWidth * 2}px solid ${token.colorPrimary}`,
              boxShadow: `0 0 0 4px ${token.colorPrimaryBg}`,
            }
          : {}),
      }}
    >
      <Flex gap={14} align="center">
        <VisitorAvatar fileId={visit.visitor.photoFileId} name={visit.visitor.fullName} size={64} />
        <Flex vertical flex={1} gap={2}>
          <Typography.Text strong style={{ fontSize: 18 }}>
            {visit.visitor.fullName}
          </Typography.Text>
          <Flex gap={6} wrap align="center">
            <TypeTag type={visit.visitorType} />
            {!actions &&
              (visit.status === 'PENDING_APPROVAL' ? (
                <Tag color="processing">{t('approval.sentToNext.short')}</Tag>
              ) : (
                <StatusTag status={visit.status} />
              ))}
          </Flex>
          <Typography.Text type="secondary">{visit.purpose}</Typography.Text>
          <Typography.Text type="secondary">{formatDayDateTime(visit.createdAt)}</Typography.Text>
          {/* ADR-049: hosts see the full number (tap to call); nothing when only masked. */}
          {visit.visitor.mobile && <VisitorMobile visitor={visit.visitor} />}
        </Flex>
      </Flex>
      {!actions && hostMetEnabled(visit) && (visit.status === 'CHECKED_IN' || visit.hostMetAt) && (
        <div style={{ marginTop: 12 }}>
          <MarkMetButton visit={visit} />
        </div>
      )}
      {actions && (
        <div style={{ marginTop: 10 }}>
          <Button
            type="link"
            size="small"
            style={{ paddingInline: 0, minHeight: 44 }}
            aria-expanded={showSteps}
            onClick={() => setShowSteps((v) => !v)}
          >
            {showSteps ? t('chain.hide') : t('chain.show')}
          </Button>
          {showSteps && <ApprovalChainView visitId={visit.id} compact />}
        </div>
      )}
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
              style={{
                minHeight: 56,
                flex: 2,
                background: token.colorSuccessActive,
                borderColor: token.colorSuccessActive,
              }}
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
