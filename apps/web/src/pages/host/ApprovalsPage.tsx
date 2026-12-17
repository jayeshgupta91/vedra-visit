/**
 * @file pages/host/ApprovalsPage.tsx
 * @module web/pages/host
 *
 * Host: the visitors waiting for my decision (polled every 3 s by the ring component; this page
 * shares the same query). Each card has big Approve / Reject buttons; the full-screen ring opens
 * on top automatically when a new visitor arrives. Governing permission: approval.decide.
 */
import { Alert, Empty, Skeleton, Typography } from 'antd';
import { errorLabelKey } from '@/api/errors';
import { useApprovalsMine } from '@/api/visits';
import { PendingCard } from '@/features/ring/PendingCard';
import { useLabels } from '@/i18n/labels';

/** Approvals page. */
export default function ApprovalsPage() {
  const t = useLabels();
  const query = useApprovalsMine();
  return (
    <div>
      <Typography.Title level={3} style={{ marginTop: 0 }}>
        {t('host.approvals.title')}
      </Typography.Title>
      {query.isLoading && <Skeleton active paragraph={{ rows: 4 }} />}
      {query.isError && <Alert type="error" showIcon title={t(errorLabelKey(query.error))} />}
      {query.data?.length === 0 && <Empty description={t('host.approvals.empty')} />}
      {query.data?.map((v) => (
        <PendingCard key={v.id} visit={v} actions />
      ))}
    </div>
  );
}
