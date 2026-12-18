/**
 * @file components/LazyStatusPages.tsx
 * @module web/components
 *
 * Lazy-loaded wrappers around the rarely needed status pages (no access, not found, error). They
 * pull in Ant Design's `Result`, which almost no session needs, so they stay out of the first
 * download (CONVENTIONS §7 performance budget). While loading they show the page skeleton.
 */
import { lazy, Suspense } from 'react';
import { PageSkeleton } from './PageSkeleton';

const Forbidden = lazy(() => import('./StatusPages').then((m) => ({ default: m.ForbiddenPage })));
const NotFound = lazy(() => import('./StatusPages').then((m) => ({ default: m.NotFoundPage })));
const ErrorView = lazy(() => import('./StatusPages').then((m) => ({ default: m.ErrorPage })));
const ConnectionView = lazy(() =>
  import('./StatusPages').then((m) => ({ default: m.ConnectionProblemPage })),
);

/** "No access" page, loaded on demand. */
export function LazyForbiddenPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Forbidden />
    </Suspense>
  );
}

/** "Page not found" page, loaded on demand. */
export function LazyNotFoundPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <NotFound />
    </Suspense>
  );
}

/** Generic error page, loaded on demand. */
export function LazyErrorPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ErrorView />
    </Suspense>
  );
}

/**
 * "Cannot connect" page, loaded on demand.
 *
 * @param props.onRetry - Called by the "Try again" button.
 */
export function LazyConnectionProblemPage({ onRetry }: { onRetry: () => void }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ConnectionView onRetry={onRetry} />
    </Suspense>
  );
}
