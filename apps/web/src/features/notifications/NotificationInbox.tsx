/**
 * @file features/notifications/NotificationInbox.tsx
 * @module web/features/notifications
 *
 * The notification inbox drawer behind the bell (ADR-036): the signed-in user's in-app
 * notifications, newest first, with "Load more", "Mark all read" and a tap on an item to mark it
 * read and open the screen it is about (`NotificationItem.url`, checked by `safeAppPath`). The text
 * is rendered by the server in the UI language from the tenant's templates and holds no personal
 * data (names appear on the screen the item opens, never in the inbox or in a push). When the
 * server sent no text the event's generic label is used. A collapsible "Notifications on this
 * device" section hosts the push setup card, so every role (guard, admin, auditor too) can turn
 * alerts on. Refreshes by itself on the live stream's `notification.created`.
 * Props: `open`, `onClose`. Lazy chunk (Ant Design Drawer). Governing permission: none (signed in).
 */
import { Badge, Button, Collapse, Drawer, Flex, Skeleton, Typography } from 'antd';
import { CheckOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router';
import type { NotificationItem } from '@entrygate/shared';
import {
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotificationInbox,
} from '@/api/notifications';
import { useUnreadCount } from '@/api/notificationsUnread';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { PushSetupCard } from '@/features/push/PushSetupCard';
import { useLabels, useLanguage } from '@/i18n/labels';
// The guard layout does not load the lazy screen labels; the inbox uses them.
import '@/i18n/screens';
import { formatDateTime } from '@/lib/format';
import { eventTitleKey, safeAppPath } from './notificationModel';

/** Props of {@link NotificationInbox}. */
export interface NotificationInboxProps {
  open: boolean;
  onClose: () => void;
}

/** The drawer. */
export default function NotificationInbox({ open, onClose }: NotificationInboxProps) {
  const t = useLabels();
  const { language } = useLanguage();
  const navigate = useNavigate();
  const inbox = useNotificationInbox(language, open);
  const unread = useUnreadCount();
  const markRead = useMarkNotificationRead();
  const markAll = useMarkAllNotificationsRead();
  const items: NotificationItem[] = inbox.data?.pages.flatMap((page) => page.items) ?? [];

  const openItem = (item: NotificationItem) => {
    if (!item.readAt) markRead.mutate(item.id);
    const path = safeAppPath(item.url, '');
    onClose();
    // Without a usable link (or an unsafe one) the item is only marked read.
    if (path) void navigate(path);
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size="min(480px, 100vw)"
      title={t('notify.title')}
      extra={
        <Button
          icon={<CheckOutlined />}
          size="large"
          disabled={(unread.data ?? 0) === 0}
          loading={markAll.isPending}
          onClick={() => markAll.mutate()}
        >
          {t('notify.markAll')}
        </Button>
      }
    >
      <Flex vertical gap={16}>
        {inbox.isLoading && <Skeleton active paragraph={{ rows: 5 }} />}
        {inbox.isError && (
          <ErrorState
            error={inbox.error}
            retrying={inbox.isFetching}
            onRetry={() => void inbox.refetch()}
          />
        )}
        {!inbox.isLoading && !inbox.isError && items.length === 0 && (
          <EmptyState title={t('notify.empty')} description={t('notify.empty.hint')} />
        )}
        {items.length > 0 && (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
            {items.map((item) => {
              const isUnread = !item.readAt;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => openItem(item)}
                    aria-label={`${isUnread ? `${t('notify.unread')}: ` : ''}${item.title || t(eventTitleKey(item.event))}`}
                    style={{
                      width: '100%',
                      minHeight: 64,
                      textAlign: 'start',
                      cursor: 'pointer',
                      color: 'inherit',
                      font: 'inherit',
                      padding: '10px 12px',
                      borderRadius: 12,
                      border: `2px solid ${isUnread ? '#1677ff' : 'rgba(128,128,128,0.35)'}`,
                      background: isUnread ? 'rgba(22,119,255,0.08)' : 'transparent',
                    }}
                  >
                    <Flex gap={10} align="flex-start">
                      <span style={{ paddingTop: 6 }}>
                        {isUnread ? <Badge status="processing" /> : <Badge status="default" />}
                      </span>
                      <Flex vertical flex={1} style={{ minWidth: 0 }}>
                        <Typography.Text strong={isUnread} style={{ overflowWrap: 'anywhere' }}>
                          {item.title || t(eventTitleKey(item.event))}
                        </Typography.Text>
                        {item.body && (
                          <Typography.Text type="secondary" style={{ overflowWrap: 'anywhere' }}>
                            {item.body}
                          </Typography.Text>
                        )}
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          {formatDateTime(item.createdAt)}
                        </Typography.Text>
                      </Flex>
                    </Flex>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {inbox.hasNextPage && (
          <Button
            size="large"
            style={{ minHeight: 56 }}
            loading={inbox.isFetchingNextPage}
            onClick={() => void inbox.fetchNextPage()}
          >
            {t('notify.loadMore')}
          </Button>
        )}
        <Collapse
          ghost
          items={[{ key: 'push', label: t('push.title'), children: <PushSetupCard /> }]}
        />
      </Flex>
    </Drawer>
  );
}
