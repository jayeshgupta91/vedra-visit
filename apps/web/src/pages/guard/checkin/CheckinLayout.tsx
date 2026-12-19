/**
 * @file pages/guard/checkin/CheckinLayout.tsx
 * @module web/pages/guard/checkin
 *
 * The live `VisitorSummary` card of the guard check-in for wide screens (tablet landscape, desktop) that fills in as the guard
 * moves through the steps. Purely presentational; no check-in rule lives here.
 *
 * Breakpoints live in `useCheckinLayout.ts` (reusing `lib/useMediaQuery`, no new system):
 *   - phone (< 768 px): one column, exactly the original layout;
 *   - tablet (768-991 px): wider single column, two-column forms, the summary as a slim strip (also up to 1199 px);
 *   - desktop (>= 1200 px): step content on the left, summary card on the right.
 * Governing permission: visit.checkin (route). No config of its own.
 */
import { Card, Descriptions, Flex, Typography } from 'antd';
import { VisitorAvatar } from '@/components/VisitorAvatar';
import { TypeTag } from '@/components/VisitTags';
import { useLabels } from '@/i18n/labels';
import type { VisitorType } from '@entrygate/shared';
import { contactMobileText, type CheckInState } from './checkinFlow';

/** Props of {@link VisitorSummary}. */
export interface VisitorSummaryProps {
  /** The check-in so far. */
  state: CheckInState;
  /** The chosen visitor type, once known. */
  type: VisitorType | undefined;
  /** `strip`: one slim row above the step (tablet portrait); `card`: the side-pane card. */
  variant: 'card' | 'strip';
}

/**
 * Live summary of the visitor being checked in: photo, name, mobile (the typed number, or the
 * server's masked copy, ADR-053), type, host and purpose.
 * Empty values show a dash, so the guard sees the card fill in step by step. Shown by the
 * `FlowRunner` on wide screens only; governed by visit.checkin like the rest of the check-in.
 */
export function VisitorSummary({ state, type, variant }: VisitorSummaryProps) {
  const t = useLabels();
  const dash = <Typography.Text type="secondary">—</Typography.Text>;
  if (variant === 'strip') {
    return (
      <Card styles={{ body: { padding: 12 } }} style={{ marginBottom: 16 }}>
        <Flex align="center" gap={16} wrap>
          <VisitorAvatar
            fileId={state.photoFileId}
            name={state.fullName || '?'}
            size={56}
            shape="square"
          />
          <Typography.Text strong style={{ fontSize: 18 }}>
            {state.fullName || dash}
          </Typography.Text>
          <Typography.Text>{contactMobileText(state) || dash}</Typography.Text>
          {type && <TypeTag type={type} />}
          {state.host && <Typography.Text>{state.host.name}</Typography.Text>}
        </Flex>
      </Card>
    );
  }
  return (
    <Card styles={{ body: { padding: 16 } }} aria-label={t('checkin.review.title')}>
      <Flex vertical align="center" gap={12}>
        <VisitorAvatar
          fileId={state.photoFileId}
          name={state.fullName || '?'}
          size={160}
          shape="square"
        />
        <Typography.Text strong style={{ fontSize: 22, textAlign: 'center' }}>
          {state.fullName || dash}
        </Typography.Text>
      </Flex>
      <Descriptions
        column={1}
        size="small"
        style={{ marginTop: 12 }}
        styles={{ label: { width: 96 } }}
      >
        <Descriptions.Item label={t('checkin.mobile')}>
          {contactMobileText(state) || dash}
        </Descriptions.Item>
        <Descriptions.Item label={t('checkin.type')}>
          {type ? <TypeTag type={type} /> : dash}
        </Descriptions.Item>
        <Descriptions.Item label={t('checkin.host')}>{state.host?.name ?? dash}</Descriptions.Item>
        <Descriptions.Item label={t('checkin.purpose')}>{state.purpose || dash}</Descriptions.Item>
      </Descriptions>
    </Card>
  );
}
