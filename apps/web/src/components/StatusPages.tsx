/**
 * @file components/StatusPages.tsx
 * @module web/components
 *
 * Shared full-page states: no access (403), not found (404) and a generic error with retry.
 * Plain language, one clear action (SYSTEM_DESIGN §9.1).
 */
import { Button, Result } from 'antd';
import { Link } from 'react-router';
import { useLabel } from '@/i18n/labels';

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
