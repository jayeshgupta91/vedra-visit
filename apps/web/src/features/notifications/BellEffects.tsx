/**
 * @file features/notifications/BellEffects.tsx
 * @module web/features/notifications
 *
 * The browser-level half of the notification bell, split out as a lazy chunk so the
 * guard route's first download only carries the button itself (CONVENTIONS §7 budget, ADR-036):
 *   - the app icon badge follows the unread count (`navigator.setAppBadge`), so the number is right
 *     even when no push arrived;
 *   - messages from the service worker: a notification click asks the open page to go to a route
 *     (`NAVIGATE`), and a push that arrived asks it to refetch (`PUSH_RECEIVED`);
 *   - the inbox drawer's code is fetched shortly after start-up while the connection is good (it is
 *     needed exactly when the connection may not be; a failed lazy import would show the error page).
 * Renders the inbox drawer once the bell was tapped (nothing before). Mounted by `NotificationBell`. Governing permission: none (signed in).
 */
import { lazy, Suspense, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { badgeNumber, safeAppPath } from './notificationModel';

const loadInbox = () => import('./NotificationInbox');
const NotificationInbox = lazy(loadInbox);

/** Sets or clears the app icon badge, ignoring browsers without the Badging API. */
function applyBadge(count: number): void {
  const nav = navigator as Navigator & {
    setAppBadge?: (n?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  if (count > 0) void nav.setAppBadge?.(count).catch(() => undefined);
  else void nav.clearAppBadge?.().catch(() => undefined);
}

/**
 * Props of {@link BellEffects}.
 */
export interface BellEffectsProps {
  /** The unread count from the bell's query (undefined until loaded). */
  unread: number | undefined;
  /** True once the bell was tapped: the inbox is mounted and stays mounted. */
  showInbox: boolean;
  /** Whether the inbox drawer is open. */
  inboxOpen: boolean;
  /** Called when the inbox asks to close. */
  onInboxClose: () => void;
}

/**
 * Applies the app badge, listens to the service worker and warms the inbox chunk.
 *
 * @param props - See {@link BellEffectsProps}.
 */
export default function BellEffects({
  unread,
  showInbox,
  inboxOpen,
  onInboxClose,
}: BellEffectsProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  useEffect(() => {
    const id = window.setTimeout(() => void loadInbox().catch(() => undefined), 4000);
    return () => window.clearTimeout(id);
  }, []);

  const badge = badgeNumber(unread);
  useEffect(() => {
    if (badge !== null) applyBadge(badge);
  }, [badge]);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return undefined;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string } | null;
      if (data?.type === 'NAVIGATE') void navigate(safeAppPath(data.url));
      else if (data?.type === 'PUSH_RECEIVED')
        void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [navigate, queryClient]);

  if (!showInbox) return null;
  return (
    <Suspense fallback={null}>
      <NotificationInbox open={inboxOpen} onClose={onInboxClose} />
    </Suspense>
  );
}
