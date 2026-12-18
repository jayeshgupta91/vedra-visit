/**
 * @file api/notifications.ts
 * @module web/api
 *
 * TanStack Query hooks of the in-app notification inbox (contract
 * packages/shared/src/contracts/notifications.ts, ADR-034): `GET /notifications` with a cursor and
 * the UI locale (the server renders the title and body from the tenant's templates; they never hold
 * personal data), `POST /notifications/:id/read` and `POST /notifications/read-all`. Available to
 * every signed-in user (own data only). The unread COUNT for the bell is in
 * `notificationsUnread.ts`, kept small for the guard route's size budget.
 */
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { NotificationPage } from '@entrygate/shared';
import { apiRequest } from './client';
import { qs } from './visits';
import { NOTIFICATIONS_KEY } from './notificationsUnread';

/** Items per inbox page. */
const PAGE_SIZE = 20;

/**
 * The inbox, newest first, with "Load more" paging.
 *
 * @param locale - UI language (`en` / `hi`): the server renders the text in it.
 * @param enabled - False while the inbox is closed (no request is made).
 */
export function useNotificationInbox(locale: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: [...NOTIFICATIONS_KEY, 'list', locale],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      apiRequest<NotificationPage>(
        `/notifications${qs({ locale, cursor: pageParam, limit: PAGE_SIZE })}`,
        { signal },
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
    staleTime: 0,
  });
}

/** Marks one notification read (204). Refreshes the list and the bell. */
export function useMarkNotificationRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest<void>(`/notifications/${id}/read`, { method: 'POST' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }),
  });
}

/** Marks every notification read (`{ count }`). Refreshes the list and the bell. */
export function useMarkAllNotificationsRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest<{ count: number }>('/notifications/read-all', { method: 'POST' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }),
  });
}
