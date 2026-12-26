/**
 * @file components/StatusPages.tsx
 * @module web/components
 *
 * Shared full-page states: no access (403), not found (404) and a generic error with retry.
 * Plain language, one clear action (SYSTEM_DESIGN §9.1). The connection page also offers the
 * saved evacuation list (SYSTEM_DESIGN §9.2 "Emergency list offline") when this device has one.
 */
import { lazy, Suspense, useEffect, useState } from 'react';
import { Button, Result } from 'antd';
import { Link } from 'react-router';
import { useLabel, useLabels } from '@/i18n/labels';
import { formatTime } from '@/lib/format';
import type { InsideCopy } from '@/offline/insideCopy';
import { insideCopy } from '@/offline/offlineSync';
import { useOnlineStatus } from '@/pwa/online';
import { PageSkeleton } from './PageSkeleton';

// Only needed in an emergency with no connection: not part of this chunk's weight.
const OfflineEvacuation = lazy(() => import('@/features/OfflineEvacuation'));

/** How often the connection page tries the server again by itself. */
const AUTO_RETRY_MS = 15_000;

/** "You do not have access": shown by `<RequirePermission>` when a permission is missing. */
export function ForbiddenPage() {
  return (
    <Result
      status="403"
      title={useLabel('common.forbidden.title')}
      subTitle={useLabel('common.forbidden.text')}
      extra={
        <Link to="/">
          <Button type="primary" size="large">
            {useLabel('common.goHome')}
          </Button>
        </Link>
      }
    />
  );
}

/** "Page not found": the catch-all route. */
export function NotFoundPage() {
  return (
    <Result
      status="404"
      title={useLabel('common.notFound.title')}
      subTitle={useLabel('common.notFound.text')}
      extra={
        <Link to="/">
          <Button type="primary" size="large">
            {useLabel('common.goHome')}
          </Button>
        </Link>
      }
    />
  );
}

/**
 * "Cannot connect": shown at startup when the session cannot be restored because the device is
 * offline or the server cannot be reached. The title follows the live online state. The page
 * retries by itself when the browser reports the connection is back, and every few seconds (a
 * restarting server raises no `online` event, so nobody should have to tap "Try again").
 *
 * @param props.onRetry - Called by the "Try again" button.
 */
export function ConnectionProblemPage({ onRetry }: { onRetry: () => void }) {
  const online = useOnlineStatus();
  const t = useLabels();
  const title = useLabel(online ? 'connection.title.server' : 'connection.title.offline');
  const text = useLabel('connection.text');
  const retry = useLabel('common.retry');
  const [copy, setCopy] = useState<InsideCopy | null>(null);
  const [showList, setShowList] = useState(false);
  useEffect(() => {
    window.addEventListener('online', onRetry);
    const timer = window.setInterval(onRetry, AUTO_RETRY_MS);
    return () => {
      window.removeEventListener('online', onRetry);
      window.clearInterval(timer);
    };
  }, [onRetry]);
  // A saved evacuation list stays reachable even though nobody can sign in right now: in an
  // emergency the guard must not be locked out of "who is inside" by a network fault. The list
  // is the guard's own saved copy, removed at logout (ADR-031).
  useEffect(() => {
    void insideCopy.loadAny().then(setCopy);
  }, []);

  if (showList && copy) {
    return (
      <Suspense fallback={<PageSkeleton />}>
        <OfflineEvacuation copy={copy} onBack={() => setShowList(false)} />
      </Suspense>
    );
  }
  return (
    <Result
      status="warning"
      title={title}
      subTitle={text}
      extra={
        <>
          <Button type="primary" size="large" onClick={onRetry}>
            {retry}
          </Button>
          {copy && (
            <Button size="large" style={{ marginLeft: 12 }} onClick={() => setShowList(true)}>
              {t('connection.openEvacuation', { time: formatTime(copy.savedAt) })}
            </Button>
          )}
        </>
      }
    />
  );
}

/**
 * Generic error state for route errors and failed loads.
 *
 * @param props.onRetry - Called by the "Try again" button; defaults to a page reload.
 */
export function ErrorPage({ onRetry }: { onRetry?: () => void }) {
  return (
    <Result
      status="error"
      title={useLabel('common.error.title')}
      subTitle={useLabel('common.error.text')}
      extra={
        <Button type="primary" size="large" onClick={onRetry ?? (() => window.location.reload())}>
          {useLabel('common.retry')}
        </Button>
      }
    />
  );
}
