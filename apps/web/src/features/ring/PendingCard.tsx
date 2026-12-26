/**
 * @file features/ring/PendingCard.tsx
 * @module web/features/ring
 *
 * A row card for one visit in the host's lists, in two sizes:
 *   - with `actions` (approvals): large photo, name, type chip, purpose, day, date and time, the
 *     Approve / Reject buttons and a "Who has to approve" toggle that opens the approval chain
 *     (steps, due times, decisions);
 *   - without (My visitors history): a compact card, so more visitors fit on a phone. Name with
 *     status chip, type chip with purpose, then day, date, check-in and check-out time.
 * The visitor's full mobile (tap to call) shows when the API sent it (`visitor.mobile_view`,
 * ADR-049). In the compact card, a visitor who is inside also gets the one-tap "Mark as met"
 * button, then "Met at 11:42" ("Met host", ADR-050; nothing when the setting is off).
 * `highlight` marks the card a notification pointed at (`?visit=<id>`) and `startRejecting` opens
 * it on the reject form (a notification's Reject action).
 * Governing permission: approval.decide (host area).
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Flex, Input, Tag, Typography, theme } from 'antd';
import { CheckOutlined, CloseOutlined } from '@ant-design/icons';
import type { VisitSummary } from '@entrygate/shared';
import { errorLabelKey } from '@/api/errors';
import { useDecide } from '@/api/visits';
import { ApprovalChainView } from '@/features/approvals/ApprovalChainView';
import { StatusTag, TypeTag } from '@/components/VisitTags';
import { VisitorAvatar } from '@/components/VisitorAvatar';
import { VisitorMobile } from '@/components/VisitorMobile';
import { MarkMetButton } from '@/features/visit/HostMet';
import { hostMetEnabled } from '@/features/visit/hostMetModel';
import { useLabels } from '@/i18n/labels';
import { formatDate, formatDayDate, formatDayDateTime, formatTime } from '@/lib/format';
import { useFormInProgress } from '@/pwa/busy';

/**
 * When the visitor came and left. The day and date show once for a same-day visit and for each
 * end of an overnight one. A visitor still inside has a labelled check-in time only; one never
 * let in (rejected) has just the arrival time.
 */
function VisitTimes({ visit }: { visit: VisitSummary }) {
  const t = useLabels();
  const { token } = theme.useToken();
  const { checkInAt, checkOutAt } = visit;
  const start = checkInAt ?? visit.createdAt;
  const overnight = !!checkOutAt && formatDate(checkOutAt) !== formatDate(start);
  // Screen readers hear which time is which; on screen the order of a range says it.
  const spoken = (key: 'log.col.in' | 'log.col.out') => (
    <span className="eg-sr-only">{`${t(key)}: `}</span>
  );
  // Each part is unbreakable: a narrow screen wraps between date and times, never inside a time.
  const part = { whiteSpace: 'nowrap' } as const;
  return (
    <div
      data-testid="visit-when"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        columnGap: 10,
        fontSize: token.fontSizeSM,
        color: token.colorTextSecondary,
      }}
    >
      {overnight ? (
        <>
          <span style={part}>
            {formatDayDate(start)} {spoken('log.col.in')}
            {formatTime(start)} –
          </span>{' '}
          <span style={part}>
            {formatDayDate(checkOutAt)} {spoken('log.col.out')}
            {formatTime(checkOutAt)}
          </span>
        </>
      ) : (
        <>
          <span style={part}>{formatDayDate(start)}</span>{' '}
          <span style={part}>
            {checkOutAt ? (
              <>
                {spoken('log.col.in')}
                {formatTime(start)} – {spoken('log.col.out')}
                {formatTime(checkOutAt)}
              </>
            ) : (
              // No range here, so "In:" is written out: without it this reads like a rejection.
              `${checkInAt ? `${t('log.col.in')}: ` : ''}${formatTime(start)}`
            )}
          </span>
        </>
      )}
    </div>
  );
}

/** The compact body of a history card (no approval actions). */
function HistoryBody({ visit }: { visit: VisitSummary }) {
  const t = useLabels();
  const { token } = theme.useToken();
  const met = hostMetEnabled(visit) && (visit.status === 'CHECKED_IN' || !!visit.hostMetAt);
  const metButton = met && !visit.hostMetAt;
  const { mobile } = visit.visitor;
  return (
    <>
      <Flex gap={10} align="flex-start">
        <div style={{ flex: 'none' }}>
          <VisitorAvatar
            fileId={visit.visitor.photoFileId}
            name={visit.visitor.fullName}
            size={44}
            zoomable
          />
        </div>
        <Flex vertical flex={1} gap={2} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          {/* A long status chip drops below the name instead of squeezing it. */}
          <Flex wrap justify="space-between" align="center" gap={6}>
            <Typography.Text strong style={{ flex: '1 1 120px', minWidth: 0 }}>
              {visit.visitor.fullName}
            </Typography.Text>
            {visit.status === 'PENDING_APPROVAL' ? (
              <Tag color="processing">{t('approval.sentToNext.short')}</Tag>
            ) : (
              <StatusTag status={visit.status} />
            )}
          </Flex>
          <div
            title={visit.purpose}
            style={{
              display: '-webkit-box',
              WebkitBoxOrient: 'vertical',
              WebkitLineClamp: 2,
              overflow: 'hidden',
              fontSize: token.fontSizeSM,
              color: token.colorTextSecondary,
            }}
          >
            <TypeTag type={visit.visitorType} /> {visit.purpose}
          </div>
          <VisitTimes visit={visit} />
        </Flex>
      </Flex>
      {(mobile || met) && (
        <Flex
          wrap
          align="center"
          justify="space-between"
          gap={8}
          // The 44 px call target has its own white space: take it back from the card padding.
          style={{ marginBottom: metButton ? 0 : -8 }}
        >
          {/* ADR-049: hosts see the full number (tap to call); nothing when only masked. */}
          {mobile && (
            <VisitorMobile
              visitor={visit.visitor}
              style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}
            />
          )}
          {met && <MarkMetButton visit={visit} />}
        </Flex>
      )}
    </>
  );
}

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
  useFormInProgress(rejecting && remarks !== '');
  const [showSteps, setShowSteps] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (highlight) ref.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [highlight]);
  return (
    <Card
      ref={ref}
      styles={{ body: { padding: actions ? 16 : 12 } }}
      style={{
        ...(highlight
          ? {
              border: `${token.lineWidth * 2}px solid ${token.colorPrimary}`,
              boxShadow: `0 0 0 4px ${token.colorPrimaryBg}`,
            }
          : {}),
      }}
    >
      {!actions ? (
        <HistoryBody visit={visit} />
      ) : (
        <>
          <Flex gap={14} align="center">
            <VisitorAvatar
              fileId={visit.visitor.photoFileId}
              name={visit.visitor.fullName}
              size={64}
              zoomable
            />
            <Flex vertical flex={1} gap={2}>
              <Typography.Text strong style={{ fontSize: 18 }}>
                {visit.visitor.fullName}
              </Typography.Text>
              <Flex gap={6} wrap align="center">
                <TypeTag type={visit.visitorType} />
              </Flex>
              <Typography.Text type="secondary">{visit.purpose}</Typography.Text>
              <Typography.Text type="secondary">
                {formatDayDateTime(visit.createdAt)}
              </Typography.Text>
              {/* ADR-049: hosts see the full number (tap to call); nothing when only masked. */}
              {visit.visitor.mobile && <VisitorMobile visitor={visit.visitor} />}
            </Flex>
          </Flex>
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
          {decide.isError && (
            <Alert
              type="error"
              showIcon
              role="alert"
              title={t(errorLabelKey(decide.error))}
              style={{ marginTop: 12 }}
            />
          )}
          {rejecting ? (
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
          )}
        </>
      )}
    </Card>
  );
}
