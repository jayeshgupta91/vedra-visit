/**
 * @file features/visit/HostMet.tsx
 * @module web/features/visit
 *
 * "Met host" (ADR-050, config `visit.hostConfirmsMeeting`): the host confirms in one tap that the
 * visitor has met them, and the gate sees it.
 *   - {@link HostMetTag}: "Met host · 11:42" (green) or "Not met yet" (orange) for the guard's
 *     Inside now rows, check-out search and visit details.
 *   - {@link MarkMetButton}: the host's one-tap "Mark as met" button on their own visitor's card in
 *     My visitors; afterwards "Met at 11:42".
 * The rules (is it on, should check-out warn) are in hostMetModel.ts.
 * The feature is off for a visit when the API leaves `hostMetAt` out (setting off at the visit's
 * site), so every piece here renders nothing then. Who may press the button is enforced by the
 * API (only the visit's own host, 403 NOT_YOUR_VISIT otherwise); the button is only placed on
 * the host's own list. Governing permission: approval.decide (button), visit.view (status).
 */
import { useState } from 'react';
import { Alert, Button, Tag, Typography, theme } from 'antd';
import { CheckCircleFilled, CheckOutlined, ClockCircleOutlined } from '@ant-design/icons';
import type { VisitSummary } from '@entrygate/shared';
import { errorLabelKey } from '@/api/errors';
import { useMarkHostMet } from '@/api/hostMet';
import { useLabels } from '@/i18n/labels';
import { formatTime } from '@/lib/format';
import { hostMetEnabled } from './hostMetModel';

/** The visit fields the "Met host" pieces read. */
type MetVisit = Pick<VisitSummary, 'id' | 'status' | 'hostMetAt'>;

/**
 * The gate's status chip: "Met host · 11:42" or, while the visitor is inside and not confirmed,
 * "Not met yet". Nothing when the feature is off, or for a closed visit that was never confirmed.
 */
export function HostMetTag({ visit }: { visit: MetVisit }) {
  const t = useLabels();
  if (!hostMetEnabled(visit)) return null;
  if (visit.hostMetAt) {
    return (
      <Tag color="success" icon={<CheckCircleFilled />} style={{ fontSize: 14 }}>
        {t('met.tag', { time: formatTime(visit.hostMetAt) })}
      </Tag>
    );
  }
  if (visit.status !== 'CHECKED_IN') return null;
  return (
    <Tag color="warning" icon={<ClockCircleOutlined />} style={{ fontSize: 14 }}>
      {t('met.notYet')}
    </Tag>
  );
}

/**
 * The host's one-tap "Mark as met" (no note, no confirm: it is harmless and the API makes a
 * repeat a no-op). Shown while the visitor is inside and not yet confirmed; afterwards the
 * confirmed time. Nothing when the feature is off or the visitor never got in.
 * Sits at the end of the card's last row, so it lays itself out as a flex item.
 */
export function MarkMetButton({ visit }: { visit: MetVisit }) {
  const t = useLabels();
  const { token } = theme.useToken();
  const mark = useMarkHostMet();
  // The answer arrives before the list refetches: show the time at once.
  const [metAt, setMetAt] = useState<string | null>(null);
  if (!hostMetEnabled(visit)) return null;
  const at = visit.hostMetAt ?? metAt;
  if (at) {
    return (
      <Typography.Text strong style={{ color: token.colorSuccess, marginInlineStart: 'auto' }}>
        <CheckCircleFilled /> {t('met.markedAt', { time: formatTime(at) })}
      </Typography.Text>
    );
  }
  if (visit.status !== 'CHECKED_IN') return null;
  return (
    <>
      <Button
        type="primary"
        icon={<CheckOutlined />}
        loading={mark.isPending}
        style={{ minHeight: 44, marginInlineStart: 'auto' }}
        onClick={() => mark.mutate(visit.id, { onSuccess: (v) => setMetAt(v.hostMetAt ?? null) })}
      >
        {t('met.mark')}
      </Button>
      {mark.isError && (
        <Alert
          type="error"
          showIcon
          role="alert"
          style={{ width: '100%' }}
          title={t(errorLabelKey(mark.error))}
        />
      )}
    </>
  );
}
