/**
 * @file api/notificationsUnread.ts
 * @module web/api
 *
 * The unread-count query of the notification bell (`GET /notifications?limit=1` →
 * `unreadCount`). Kept in its own tiny module because the bell sits in the guard header, which is
 * part of the guard route's size budget; the inbox list, mark-read and push hooks live in
 * `api/notifications.ts` and `api/push.ts` (lazy chunks). Available to every signed-in user.
 */
import { useQuery } from '@tanstack/react-query';
import type { NotificationPage } from '@entrygate/shared';
import { useLivePollMs } from '@/live/liveStatus';
import { apiRequest } from './client';

/** Query key prefix shared by the bell, the inbox and the live stream's invalidation. */
export const NOTIFICATIONS_KEY = ['notifications'] as const;

/**
 * Number of unread in-app notifications of the signed-in user.
 *
 * @param enabled - False while nobody is signed in.
 * @returns The query; `data` is the count. Refreshes on `notification.created` (live stream), on
 *   window focus and otherwise slowly (the stream is the normal trigger; this is the safety net).
 */
export function useUnreadCount(enabled = true) {
  const pollMs = useLivePollMs();
  return useQuery({
    queryKey: [...NOTIFICATIONS_KEY, 'unread'],
    queryFn: async ({ signal }) =>
      (await apiRequest<NotificationPage>('/notifications?limit=1', { signal })).unreadCount,
    enabled,
    refetchInterval: Math.max(pollMs, 30_000),
    staleTime: 10_000,
  });
}
