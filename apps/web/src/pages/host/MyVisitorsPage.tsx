/**
 * @file pages/host/MyVisitorsPage.tsx
 * @module web/pages/host
 *
 * Host home: the one-time "Enable alerts" tap (browser autoplay policy: sound only plays after a
 * user gesture; the choice is remembered), the visitors waiting for me, and all my
 * visitors, newest first, with older ones loading as I scroll (`GET /visits/mine`, ADR-062). When the API does not have that endpoint
 * yet (404) only this session's decisions show. A visitor who is inside gets the one-tap
 * "Mark as met" button on their card ("Met host", ADR-050, see PendingCard / HostMet).
 * Governing permission: none beyond the host area; deciding needs approval.decide.
 */
import { Button, Card, Flex, Typography, theme } from 'antd';
import { BellFilled, BellOutlined } from '@ant-design/icons';
import { useApprovalsMine, useDecidedVisits, useMyVisits } from '@/api/visits';
import { EmptyState } from '@/components/EmptyState';
import { LoadMoreOnScroll } from '@/components/LoadMoreOnScroll';
import { ErrorState } from '@/components/ErrorState';
import { PageHeader, SectionTitle } from '@/components/PageHeader';
import { PendingCard } from '@/features/ring/PendingCard';
import { setAlertsEnabled, useAlertsEnabled } from '@/features/ring/alertsStore';
import { useLabels } from '@/i18n/labels';
import { playTone, unlockAudio } from '@/lib/sound';

/** Host home page. */
export default function MyVisitorsPage() {
  const t = useLabels();
  const { token } = theme.useToken();
  const alerts = useAlertsEnabled();
  const pending = useApprovalsMine();
  const decided = useDecidedVisits();
  // `GET /visits/mine`: null while the API does not have it (older server), then only this
  // session's decisions are shown.
  const mine = useMyVisits();
  const missing = mine.data?.pages[0] === null;
  const earlier = (mine.data?.pages ?? [])
    .flatMap((page) => page?.items ?? [])
    .filter((v) => v.status !== 'PENDING_APPROVAL');

  const enable = async () => {
    // The tap itself is the user gesture that unlocks sound; play a short test beep as feedback.
    const ok = await unlockAudio();
    setAlertsEnabled(true);
    if (ok) playTone('success');
  };

  return (
    <Flex vertical gap={16}>
      <PageHeader title={t('host.visitors.title')} marginBottom={4} />
      <Card
        styles={{ body: { padding: 16 } }}
        style={
          alerts
            ? { background: token.colorSuccessBg, borderColor: token.colorSuccessBorder }
            : undefined
        }
      >
        {alerts ? (
          <Flex align="center" justify="space-between" gap={12} wrap>
            <Typography.Text strong style={{ fontSize: 16 }}>
              <BellFilled style={{ color: token.colorSuccess }} /> {t('host.alerts.on')}
            </Typography.Text>
            <Button onClick={() => setAlertsEnabled(false)}>{t('host.alerts.off')}</Button>
          </Flex>
        ) : (
          <Flex vertical gap={10}>
            <Typography.Text>{t('host.alerts.help')}</Typography.Text>
            <Button
              type="primary"
              size="large"
              icon={<BellOutlined />}
              style={{ minHeight: 64, fontSize: 20 }}
              onClick={() => void enable()}
            >
              {t('host.alerts.enable')}
            </Button>
          </Flex>
        )}
      </Card>

      <SectionTitle count={pending.data?.length}>{t('host.waiting')}</SectionTitle>
      {pending.isError && (
        <ErrorState
          error={pending.error}
          retrying={pending.isFetching}
          onRetry={() => void pending.refetch()}
        />
      )}
      {pending.data?.length === 0 && (
        <EmptyState
          title={t('host.approvals.empty')}
          description={t('host.approvals.empty.hint')}
        />
      )}
      {pending.data?.map((v) => (
        <PendingCard key={v.id} visit={v} actions />
      ))}

      {mine.isError && !mine.data && (
        <ErrorState
          error={mine.error}
          retrying={mine.isFetching}
          onRetry={() => void mine.refetch()}
        />
      )}
      {(earlier.length > 0 || mine.hasNextPage) && (
        <>
          <SectionTitle>{t('host.mine')}</SectionTitle>
          {earlier.map((v) => (
            <PendingCard key={v.id} visit={v} />
          ))}
          {mine.hasNextPage && (
            <LoadMoreOnScroll
              label={t('host.mine.loadMore')}
              loading={mine.isFetchingNextPage}
              // After a failed page wait for a tap, or a lost connection would retry in a loop.
              paused={mine.isFetching || mine.isFetchNextPageError}
              onLoadMore={() => void mine.fetchNextPage()}
            />
          )}
        </>
      )}
      {missing && decided.length > 0 && (
        <>
          <SectionTitle>{t('host.decided')}</SectionTitle>
          {decided.map((v) => (
            <PendingCard key={v.id} visit={v} />
          ))}
        </>
      )}
    </Flex>
  );
}
