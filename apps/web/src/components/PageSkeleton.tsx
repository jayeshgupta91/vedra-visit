/**
 * @file components/PageSkeleton.tsx
 * @module web/components
 *
 * Loading placeholder for routes and sessions (SYSTEM_DESIGN §9.1 "skeleton loaders": no
 * spinner-only screens). Exposes `aria-busy` and a visually hidden label for screen readers.
 */
import { Skeleton } from 'antd';
import { useLabel } from '@/i18n/labels';

/**
 * A page-shaped skeleton. Shown while the session restores and while a lazy route chunk loads.
 */
export function PageSkeleton() {
  const loading = useLabel('common.loading');
  return (
    <div role="status" aria-busy="true" aria-label={loading} style={{ padding: 24, maxWidth: 720 }}>
      <Skeleton active title paragraph={{ rows: 4 }} />
    </div>
  );
}
