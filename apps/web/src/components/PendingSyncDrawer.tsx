/**
 * @file components/PendingSyncDrawer.tsx
 * @module web/components
 *
 * The drawer behind the "N pending sync" chip: every check-out saved on this device, with the time
 * it was saved and its state (waiting for the connection, or refused by the server with a plain
 * reason), a "Send now" button and a "Dismiss" button on refused items. Each check-out is sent with
 * the time the guard did it; the drawer explains that the server keeps that time when it is
 * within `visit.offlineCheckoutMaxHours` and not before check-in or in the future, and after a
 * send it lists how many were recorded with the send time instead, and why (ADR-036).
 * Lazy chunk: loaded by PendingSyncChip when opened. Props: `open`, `onClose`.
 * Governing permission: the guard area.
 */
import { Alert, Button, Drawer, Empty, Flex, Typography } from 'antd';
import { ApiRequestError } from '@/api/client';
import { errorLabelKey } from '@/api/errors';
import { useConfig } from '@/config/appConfig';
import { useLabels } from '@/i18n/labels';
// The guard layout does not load the lazy screen labels; this drawer uses some of them.
import '@/i18n/screens';
import { formatTime } from '@/lib/format';
import { checkoutQueue, flushCheckoutQueue, useCheckoutQueue } from '@/offline/offlineSync';
import type { QueuedCheckout } from '@/offline/checkoutQueue';

/** Props of {@link PendingSyncDrawer}. */
export interface PendingSyncDrawerProps {
  open: boolean;
  onClose: () => void;
}

/** One line describing what the item is, without any personal data. */
function itemTitle(item: QueuedCheckout, t: ReturnType<typeof useLabels>): string {
  if (item.badgeNo) return t('offline.item.badge', { badge: item.badgeNo });
  return t(item.kind === 'qr' ? 'offline.item.qr' : 'offline.item.visit');
}

/** The list of queued check-outs. */
export default function PendingSyncDrawer({ open, onClose }: PendingSyncDrawerProps) {
  const t = useLabels();
  const { items, syncing, pending, lastResult } = useCheckoutQueue();
  const { offlineCheckoutMaxHours } = useConfig();
  const serverTime = lastResult?.serverTime;
  return (
    <Drawer
      open={open}
      onClose={onClose}
      size="min(480px, 100vw)"
      title={t('offline.drawer.title')}
      destroyOnHidden
    >
      <Flex vertical gap={12}>
        <Typography.Paragraph style={{ marginBottom: 0 }}>
          {t('offline.drawer.intro')}{' '}
          {t('offline.drawer.timeNote', { hours: offlineCheckoutMaxHours })}
        </Typography.Paragraph>
        {serverTime && (
          <Alert
            type="warning"
            showIcon
            closable={{ onClose: () => checkoutQueue.clearResult() }}
            title={t('offline.result.serverTime.title')}
            description={
              <ul style={{ margin: 0, paddingInlineStart: 18 }}>
                {serverTime.tooOld > 0 && (
                  <li>
                    {t('offline.result.serverTime.tooOld', {
                      count: serverTime.tooOld,
                      hours: offlineCheckoutMaxHours,
                    })}
                  </li>
                )}
                {serverTime.beforeCheckIn > 0 && (
                  <li>
                    {t('offline.result.serverTime.beforeCheckIn', {
                      count: serverTime.beforeCheckIn,
                    })}
                  </li>
                )}
                {serverTime.future > 0 && (
                  <li>{t('offline.result.serverTime.future', { count: serverTime.future })}</li>
                )}
              </ul>
            }
          />
        )}
        {lastResult && lastResult.failed > 0 && (
          <Alert
            type="error"
            showIcon
            title={t('offline.result.failed', { count: lastResult.failed })}
          />
        )}
        {pending.length > 0 && (
          <Button
            type="primary"
            size="large"
            loading={syncing}
            style={{ minHeight: 56 }}
            onClick={() => void flushCheckoutQueue()}
          >
            {t('offline.drawer.syncNow')}
          </Button>
        )}
        {items.length === 0 && <Empty description={t('offline.drawer.empty')} />}
        {items.map((item) => (
          <Flex
            key={item.id}
            vertical
            gap={4}
            style={{
              padding: 12,
              borderRadius: 12,
              border: `2px solid ${item.status === 'failed' ? '#cf1322' : 'rgba(128,128,128,0.4)'}`,
            }}
          >
            <Typography.Text strong style={{ fontSize: 18 }}>
              {itemTitle(item, t)}
            </Typography.Text>
            <Typography.Text type="secondary">
              {t('offline.item.queuedAt', { time: formatTime(item.queuedAt) })}
            </Typography.Text>
            {item.status === 'pending' ? (
              <Typography.Text>{t('offline.item.waiting')}</Typography.Text>
            ) : (
              <>
                <Typography.Text type="danger" strong>
                  {t('offline.item.failed')}:{' '}
                  {t(errorLabelKey(new ApiRequestError(400, item.lastErrorCode ?? 'UNKNOWN', '')))}
                </Typography.Text>
                <Button
                  size="large"
                  style={{ minHeight: 48, alignSelf: 'flex-start' }}
                  onClick={() => void checkoutQueue.dismiss(item.id)}
                >
                  {t('offline.item.dismiss')}
                </Button>
              </>
            )}
          </Flex>
        ))}
      </Flex>
    </Drawer>
  );
}
