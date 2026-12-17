/**
 * @file components/OfflineBanner.tsx
 * @module web/components
 *
 * Sticky banner shown while the browser is offline (SYSTEM_DESIGN §9.2 "Offline shell").
 * Status is communicated by icon + text, not colour alone. Announced politely to screen readers.
 */
import { Alert } from 'antd';
import { useLabel } from '@/i18n/labels';
import { useOnlineStatus } from '@/pwa/online';

/** The offline banner, or nothing when online. */
export function OfflineBanner() {
  const online = useOnlineStatus();
  const text = useLabel('pwa.offline');
  if (online) return null;
  return (
    <Alert
      banner
      showIcon
      type="warning"
      title={text}
      role="status"
      style={{ position: 'sticky', top: 0, zIndex: 1000 }}
    />
  );
}
