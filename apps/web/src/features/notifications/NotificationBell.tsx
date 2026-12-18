/**
 * @file features/notifications/NotificationBell.tsx
 * @module web/features/notifications
 *
 * The bell with the unread count in the guard, host, admin and auditor headers (every signed-in
 * user has an inbox, ADR-034). Tapping it opens the inbox drawer (`NotificationInbox`, a lazy
 * chunk). The count (`GET /notifications?limit=1`) refreshes on the live stream's
 * `notification.created`, on window focus and slowly otherwise.
 *
 * The browser-level hooks (app icon badge, service worker messages, inbox warm-up) live in the lazy
 * `BellEffects` chunk. This component is in the guard route's first download (CONVENTIONS §7
 * budget), so it is only the button, the count and the lazy loaders; the Drawer is not.
 * Governing permission: none (signed in).
 */
import { lazy, Suspense, useState } from 'react';
import { Button, theme } from 'antd';
import { useUnreadCount } from '@/api/notificationsUnread';
import { useAuth } from '@/auth/authContext';
import { useLabels } from '@/i18n/labels';

/**
 * A bell drawn inline (one path). The AntD icon chunk costs about 0.7 KB gzipped on the guard's
 * first download, which has no room to spare (250 KB budget, ADR-035); the shape is Material's.
 */
function BellIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="1.25em"
      height="1.25em"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 22c1.1 0 2-.9 2-2h-4c0 1.1.9 2 2 2zm6-6v-5c0-3.1-1.6-5.6-4.5-6.3V4a1.5 1.5 0 0 0-3 0v.7C7.6 5.4 6 7.9 6 11v5l-2 2v1h16v-1l-2-2z" />
    </svg>
  );
}

// The one lazy import of this file. BellEffects owns the browser hooks AND the lazy inbox: Vite lists
// every dependency of a dynamic import in the importing chunk (about 1 KB gzipped for the inbox's
// 47 chunks), which would land in the guard's first download if the inbox were imported here.
const BellEffects = lazy(() => import('./BellEffects'));

/** The bell button (and, once opened, the inbox through BellEffects). */
export function NotificationBell() {
  const t = useLabels();
  const { token } = theme.useToken();
  const { user } = useAuth();
  const unread = useUnreadCount(!!user);
  const [open, setOpen] = useState(false);
  // The inbox stays mounted after the first open, so closing it is instant and the list keeps its place.
  const [loaded, setLoaded] = useState(false);
  const count = unread.data ?? 0;

  const label = count > 0 ? t('notify.bell.unread', { count }) : t('notify.bell');
  return (
    <>
      <span style={{ position: 'relative', display: 'inline-flex' }}>
        <Button
          size="large"
          icon={<BellIcon />}
          aria-label={label}
          aria-haspopup="dialog"
          title={label}
          onClick={() => {
            setLoaded(true);
            setOpen(true);
          }}
        />
        {count > 0 && (
          <span
            aria-hidden="true"
            style={{
              position: 'absolute',
              top: -6,
              insetInlineEnd: -6,
              minWidth: 20,
              height: 20,
              padding: '0 5px',
              borderRadius: 10,
              background: token.colorError,
              color: '#fff',
              fontSize: 12,
              fontWeight: 700,
              lineHeight: '20px',
              textAlign: 'center',
              pointerEvents: 'none',
            }}
          >
            {count > 99 ? '99+' : count}
          </span>
        )}
      </span>
      {user && (
        <Suspense fallback={null}>
          <BellEffects
            unread={unread.data}
            showInbox={loaded}
            inboxOpen={open}
            onInboxClose={() => setOpen(false)}
          />
        </Suspense>
      )}
    </>
  );
}
