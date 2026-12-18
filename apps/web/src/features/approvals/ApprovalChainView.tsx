/**
 * @file features/approvals/ApprovalChainView.tsx
 * @module web/features/approvals
 *
 * Shows who has to approve a visit and where it stands: one row per step (an any-of step lists its
 * approvers together), the step's outcome as colour + icon + text, a live "answer due in mm:ss"
 * while a step is open and who decided when it is done. Data: `GET /approvals/visit/:visitId`
 * (ApprovalChain, ADR-034). Used on the guard's waiting screen and on the host's approval cards.
 *
 * Props: `visitId`; `compact` hides the heading and the policy line. Governing permission:
 * `approval.decide` or `visit.view` (server-enforced). The view is supplementary: while it loads it
 * shows a skeleton line and if the chain cannot be read (older server, no permission, offline) it
 * renders nothing, so the main screen never breaks because of it.
 */
import { Flex, Skeleton, Tag, Typography } from 'antd';
import {
  CheckCircleFilled,
  ClockCircleOutlined,
  CloseCircleFilled,
  ForwardOutlined,
  MinusCircleOutlined,
  StopOutlined,
} from '@ant-design/icons';
import type { ReactNode } from 'react';
import { useApprovalChain } from '@/api/approvals';
import { useLabels } from '@/i18n/labels';
import { formatClock, formatTime } from '@/lib/format';
import { useNow } from '@/lib/useNow';
import {
  groupChainSteps,
  secondsUntil,
  type ChainStepGroup,
  type StepOutcome,
} from './approvalChainModel';

/** Props of {@link ApprovalChainView}. */
export interface ApprovalChainViewProps {
  /** The visit whose chain to show. */
  visitId: string;
  /** Hide the heading and the policy name (embedded in a card that already says it). */
  compact?: boolean;
}

/** Colour, icon and Ant tag colour per outcome (never colour alone: the text is always shown). */
const OUTCOME_STYLE: Record<StepOutcome, { color: string; icon: ReactNode }> = {
  PENDING: { color: 'processing', icon: <ClockCircleOutlined /> },
  APPROVED: { color: 'success', icon: <CheckCircleFilled /> },
  REJECTED: { color: 'error', icon: <CloseCircleFilled /> },
  TIMED_OUT: { color: 'warning', icon: <ForwardOutlined /> },
  SKIPPED: { color: 'default', icon: <MinusCircleOutlined /> },
  CANCELLED: { color: 'default', icon: <StopOutlined /> },
};

/** The "who" text of a step: every approver of the step, joined with "or". */
function StepWho({ group }: { group: ChainStepGroup }) {
  const t = useLabels();
  const names = group.rows.map((r) =>
    r.approverType === 'HOST' || r.approverType === 'HOST_MANAGER'
      ? t(`chain.type.${r.approverType}`, { name: r.approverLabel })
      : r.approverLabel,
  );
  return <strong>{names.join(t('chain.or'))}</strong>;
}

/** The time line of a step: countdown while open, the decision time when done. */
function StepWhen({ group }: { group: ChainStepGroup }) {
  const t = useLabels();
  const open = group.outcome === 'PENDING';
  // Only an open step with a timer needs a ticking clock.
  const now = useNow(open && group.dueAt ? 1000 : null);
  if (open) {
    const left = secondsUntil(group.dueAt, now);
    if (left === null)
      return <Typography.Text type="secondary">{t('chain.noTimer')}</Typography.Text>;
    return (
      <Typography.Text type={left > 0 ? 'secondary' : 'warning'}>
        {left > 0
          ? t('chain.due.in', { time: formatClock(left) })
          : t('chain.due.passed', { time: formatTime(group.dueAt) })}
      </Typography.Text>
    );
  }
  if (group.decidedRow?.decidedAt) {
    const who = group.decidedRow.approverLabel;
    return (
      <Typography.Text type="secondary">
        {t('chain.decidedBy', { name: who, time: formatTime(group.decidedRow.decidedAt) })}
      </Typography.Text>
    );
  }
  if (group.outcome === 'TIMED_OUT') {
    return <Typography.Text type="secondary">{t('chain.timedOut.hint')}</Typography.Text>;
  }
  return null;
}

/** The approval chain of one visit. */
export function ApprovalChainView({ visitId, compact = false }: ApprovalChainViewProps) {
  const t = useLabels();
  const query = useApprovalChain(visitId);
  if (query.isLoading) return <Skeleton active title={false} paragraph={{ rows: 2 }} />;
  if (query.isError || !query.data) return null;
  const chain = query.data;
  const steps = groupChainSteps(chain);
  if (steps.length === 0) {
    return compact ? null : <Typography.Text type="secondary">{t('chain.empty')}</Typography.Text>;
  }
  return (
    <Flex vertical gap={8} role="group" aria-label={t('chain.title')}>
      {!compact && (
        <Flex vertical gap={0}>
          <Typography.Text strong>{t('chain.title')}</Typography.Text>
          {chain.policy && (
            <Typography.Text type="secondary">
              {t('chain.policy', { name: chain.policy.name })}
            </Typography.Text>
          )}
        </Flex>
      )}
      <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
        {steps.map((group) => {
          const style = OUTCOME_STYLE[group.outcome];
          const mine = group.rows.some((r) => r.status === 'PENDING' && r.canDecide);
          return (
            <li
              key={group.stepIndex}
              style={{
                border: '1px solid rgba(128,128,128,0.35)',
                borderRadius: 10,
                padding: '8px 12px',
              }}
            >
              <Flex justify="space-between" align="center" gap={8} wrap>
                <Typography.Text type="secondary">
                  {t('chain.step', { n: group.stepIndex + 1 })}
                </Typography.Text>
                <Flex gap={4} wrap>
                  {mine && <Tag color="blue">{t('chain.mine')}</Tag>}
                  <Tag color={style.color} icon={style.icon} style={{ marginInlineEnd: 0 }}>
                    {t(`chain.outcome.${group.outcome}`)}
                  </Tag>
                </Flex>
              </Flex>
              <div style={{ overflowWrap: 'anywhere' }}>
                <StepWho group={group} />
              </div>
              <StepWhen group={group} />
            </li>
          );
        })}
      </ol>
    </Flex>
  );
}
