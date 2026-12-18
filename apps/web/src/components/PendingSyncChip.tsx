/**
 * @file components/PendingSyncChip.tsx
 * @module web/components
 *
 * The "N pending sync" chip in the guard header (SYSTEM_DESIGN §9.2 "Offline check-out queue").
 * Hidden when nothing is waiting. Shows how many saved check-outs still have to be sent (or how
 * many the server refused), "Syncing…" while the queue is being sent, and for a few seconds after
 * a send what was sent. Tapping it opens the drawer listing the items (lazy chunk: it brings
 * Ant Design's Drawer, which the guard's first download must not carry).
 * Plain elements on purpose (like GateSelector), to keep the guard route within its size budget.
 * Governing permission: the guard area (the queue only ever holds this user's check-outs).
 */
import { lazy, Suspense, useEffect, useState } from 'react';
import { theme } from 'antd';
import { CloudSyncOutlined } from '@ant-design/icons';
import { useLabels } from '@/i18n/labels';
import { checkoutQueue, useCheckoutQueue } from '@/offline/offlineSync';

const loadDrawer = () => import('./PendingSyncDrawer');
const PendingSyncDrawer = lazy(loadDrawer);

/** How long the "sent" confirmation stays in the header (ms). */
const RESULT_VISIBLE_MS = 8000;

/** The chip (or nothing when the queue is empty and there is no recent result). */
export function PendingSyncChip() {
  const t = useLabels();
  const { token } = theme.useToken();
  const { pending, failed, syncing, lastResult } = useCheckoutQueue();
  const [open, setOpen] = useState(false);

  // Fetch the drawer's code shortly after start-up, while the connection is good: the drawer is
  // needed exactly when the connection is NOT (a failed lazy import would show the error page).
  useEffect(() => {
    const id = window.setTimeout(() => void loadDrawer().catch(() => undefined), 3000);
    return () => window.clearTimeout(id);
  }, []);

  // The confirmation hides itself; it is only a courtesy, the log shows the visits anyway.
  const resultAt = lastResult?.at;
  // A result that carries the "recorded at send time" warning stays until the guard has read it
  // in the drawer (it concerns the records, not just a courtesy).
  const keepResult = !!lastResult?.serverTime;
  useEffect(() => {
    if (!resultAt || keepResult) return;
    const id = window.setTimeout(() => checkoutQueue.clearResult(), RESULT_VISIBLE_MS);
    return () => window.clearTimeout(id);
  }, [resultAt, keepResult]);

  const waiting = pending.length + failed.length > 0;
  const showResult =
    !waiting && !syncing && lastResult && lastResult.sent + lastResult.alreadyOut > 0;
  if (!waiting && !syncing && !showResult && !open) return null;

  let text: string;
  if (syncing) text = t('offline.syncing');
  else if (pending.length > 0) text = t('offline.pending', { count: pending.length });
  else if (failed.length > 0) text = t('offline.failed', { count: failed.length });
  else if (lastResult?.serverTime)
    text = t('offline.result.serverTime', {
      count:
        lastResult.serverTime.tooOld +
        lastResult.serverTime.beforeCheckIn +
        lastResult.serverTime.future,
    });
  else
    text = [
      t('offline.result.sent', { count: (lastResult?.sent ?? 0) + (lastResult?.alreadyOut ?? 0) }),
      lastResult && lastResult.alreadyOut > 0
        ? t('offline.result.already', { count: lastResult.alreadyOut })
        : '',
    ]
      .filter(Boolean)
      .join(' · ');

  // Red when the server refused something (needs the guard), amber while merely waiting.
  const attention = pending.length === 0 && failed.length > 0;
  const color = attention ? token.colorError : token.colorWarning;
  return (
    <>
      <button
        type="button"
        aria-live="polite"
        onClick={() => setOpen(true)}
        style={{
          minHeight: 48,
          padding: '0 14px',
          borderRadius: 24,
          border: `2px solid ${showResult && !lastResult?.serverTime ? token.colorSuccess : color}`,
          background: token.colorBgContainer,
          color: token.colorText,
          fontSize: 16,
          fontWeight: 600,
          cursor: 'pointer',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 8,
          whiteSpace: 'nowrap',
        }}
      >
        <CloudSyncOutlined spin={syncing} aria-hidden />
        {text}
      </button>
      {open && (
        <Suspense fallback={null}>
          <PendingSyncDrawer open={open} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}
