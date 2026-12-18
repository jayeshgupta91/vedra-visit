/**
 * @file components/OfflineBanner.tsx
 * @module web/components
 *
 * Sticky banner shown while the browser is offline (SYSTEM_DESIGN §9.2 "Offline shell"), and for a
 * few seconds after the connection returns, so the user sees that they can carry on.
 * Status is communicated by icon + text, not colour alone. Announced politely to screen readers.
 */
import { useEffect, useRef, useState } from 'react';
import { Alert } from 'antd';
import { useLabel } from '@/i18n/labels';
import { useOnlineStatus } from '@/pwa/online';

/** How long the "Back online" message stays on screen. */
const BACK_ONLINE_MS = 4000;

/** The offline banner, the "back online" confirmation, or nothing. */
export function OfflineBanner() {
  const online = useOnlineStatus();
  const offlineText = useLabel('pwa.offline');
  const backText = useLabel('pwa.online');
  const [wentBack, setWentBack] = useState(false);
  // Last known state, so a transition offline -> online is detected once (not on first render).
  const previous = useRef(online);

  useEffect(() => {
    if (online && !previous.current) setWentBack(true);
    previous.current = online;
  }, [online]);

  // Separate effect so the timer survives React StrictMode's double effect run in development.
  useEffect(() => {
    if (!wentBack) return;
    const timer = window.setTimeout(() => setWentBack(false), BACK_ONLINE_MS);
    return () => window.clearTimeout(timer);
  }, [wentBack]);

  if (!online) {
    return (
      <Alert
        banner
        showIcon
        type="warning"
        title={offlineText}
        role="status"
        style={{ position: 'sticky', top: 0, zIndex: 1000 }}
      />
    );
  }
  if (!wentBack) return null;
  return (
    <Alert
      banner
      showIcon
      type="success"
      title={backText}
      role="status"
      style={{ position: 'sticky', top: 0, zIndex: 1000 }}
    />
  );
}
