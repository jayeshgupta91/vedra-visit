/**
 * @file pages/host/MyInvitesPage.tsx
 * @module web/pages/host
 *
 * Host: "My invites" (ADR-038, ADR-039). A big "Invite visitors" button, then the upcoming invites
 * (today onwards) as cards with every person's state, counts, and edit / cancel while ACTIVE; the
 * earlier invites of the last 30 days load only when the host opens "Earlier". Refreshed by the
 * live stream (`invite.updated`) and by polling. Phone first, centred at a readable width on a
 * desktop. Config: `invite.enabled` (the page says so when invites are off).
 * Governing permission: invite.create or invite.manage (route).
 */
import { useState } from 'react';
import { Alert, Button, Flex, Skeleton, Typography } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { Link } from 'react-router';
import { useMyInvites } from '@/api/invites';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { useConfig } from '@/config/appConfig';
import { InviteCard } from '@/features/invites/InviteCard';
import { addDays, localDate } from '@/features/invites/inviteFormat';
import { useLabels } from '@/i18n/labels';

/** The host's invites page. */
export default function MyInvitesPage() {
  const t = useLabels();
  const { inviteEnabled } = useConfig();
  const [showPast, setShowPast] = useState(false);
  const today = localDate();
  const upcoming = useMyInvites({ from: today });
  const past = useMyInvites({ from: addDays(today, -30), to: addDays(today, -1) }, showPast);

  return (
    <Flex vertical gap={16} style={{ maxWidth: 720, margin: '0 auto', width: '100%' }}>
      <Typography.Title level={3} style={{ margin: 0 }}>
        {t('inv.mine.title')}
      </Typography.Title>
      {inviteEnabled ? (
        <Link to="/host/invites/new">
          <Button
            type="primary"
            size="large"
            block
            icon={<PlusOutlined />}
            style={{ minHeight: 64, fontSize: 20 }}
          >
            {t('inv.mine.new')}
          </Button>
        </Link>
      ) : (
        <Alert type="info" showIcon title={t('inv.form.disabled')} />
      )}

      <Typography.Title level={4} style={{ margin: 0 }}>
        {t('inv.mine.upcoming')}
      </Typography.Title>
      {upcoming.isLoading && <Skeleton active paragraph={{ rows: 4 }} />}
      {upcoming.isError && (
        <ErrorState
          error={upcoming.error}
          retrying={upcoming.isFetching}
          onRetry={() => void upcoming.refetch()}
        />
      )}
      {upcoming.data?.length === 0 && (
        <EmptyState title={t('inv.mine.empty')} description={t('inv.mine.empty.hint')} />
      )}
      {upcoming.data?.map((invite) => (
        <InviteCard key={invite.id} invite={invite} />
      ))}

      {!showPast ? (
        <Button size="large" style={{ minHeight: 48 }} onClick={() => setShowPast(true)}>
          {t('inv.mine.past')}
        </Button>
      ) : (
        <>
          <Typography.Title level={4} style={{ margin: 0 }}>
            {t('inv.mine.past')}
          </Typography.Title>
          {past.isLoading && <Skeleton active paragraph={{ rows: 3 }} />}
          {past.isError && (
            <ErrorState
              error={past.error}
              retrying={past.isFetching}
              onRetry={() => void past.refetch()}
            />
          )}
          {past.data?.length === 0 && (
            <Typography.Text type="secondary">{t('inv.mine.emptyPast')}</Typography.Text>
          )}
          {past.data
            ?.slice()
            .reverse()
            .map((invite) => (
              <InviteCard key={invite.id} invite={invite} />
            ))}
        </>
      )}
    </Flex>
  );
}
