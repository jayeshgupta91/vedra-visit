/**
 * @file pages/host/ApprovalsPage.tsx
 * @module web/pages/host
 *
 * Host: the visitors waiting for my decision (`GET /approvals/mine`: every visit with an open step
 * I may decide). Kept current by the live stream (`approval.requested`, `approval.escalated`), else
 * polled; this page shares the query with the ring component. Each card has big Approve / Reject
 * buttons and a toggle that shows the approval chain (who is asked, due times). The full-screen ring
 * opens on top automatically when a new visitor arrives. In a sequential chain, approving answers
 * only my step: the card leaves the list and a notice says it went to the next approver.
 *
 * Deep link from a notification or push action: `?visit=<id>` highlights that card (and scrolls to
 * it); `&intent=reject` opens it on the reject form. Nothing is ever decided by the link itself.
 * When the linked visit is no longer waiting for me (someone else answered, it timed out) a notice
 * says so. Governing permission: approval.decide.
 */
import { Alert, Skeleton, Typography } from 'antd';
import { useSearchParams } from 'react-router';
import { useApprovalsMine } from '@/api/visits';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { PendingCard } from '@/features/ring/PendingCard';
import { useLabels } from '@/i18n/labels';

/** Approvals page. */
export default function ApprovalsPage() {
  const t = useLabels();
  const query = useApprovalsMine();
  const [params] = useSearchParams();
  const linked = params.get('visit');
  const intent = params.get('intent');
  const linkedGone = !!linked && !!query.data && !query.data.some((v) => v.id === linked);
  return (
    <div>
      <Typography.Title level={3} style={{ marginTop: 0 }}>
        {t('host.approvals.title')}
      </Typography.Title>
      {linkedGone && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          title={t('host.approvals.linkedGone')}
        />
      )}
      {query.isLoading && <Skeleton active paragraph={{ rows: 4 }} />}
      {query.isError && (
        <ErrorState
          error={query.error}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
      {query.data?.length === 0 && (
        <EmptyState
          title={t('host.approvals.empty')}
          description={t('host.approvals.empty.hint')}
        />
      )}
      {query.data?.map((v) => (
        <PendingCard
          key={v.id}
          visit={v}
          actions
          highlight={v.id === linked}
          startRejecting={v.id === linked && intent === 'reject'}
        />
      ))}
    </div>
  );
}
