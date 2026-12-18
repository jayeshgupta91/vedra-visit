/**
 * @file features/ring/ApprovalRinger.tsx
 * @module web/features/ring
 *
 * Mounted once in the host layout. Polls `GET /approvals/mine` every 3 s and, when a visit is
 * waiting, opens the full-screen RingOverlay, rings (looping WebAudio tone, only if the host
 * enabled alerts) and vibrates. Also puts the count in the tab title. A visit
 * the host chose "Later" for stays quiet until a new one arrives.
 * Autoplay policy: sound needs one tap per page load; when alerts are enabled the first tap
 * anywhere re-unlocks the audio context. Governing permission: approval.decide (host area).
 * Since Step 5 the live stream (`approval.requested`) and Web Push make it instant; the 3 s poll
 * (`useApprovalsMine`) stays as the safety net.
 * Push "calls": a tap on an approval notification opens `/host/approvals?visit=<id>`, which brings
 * that visit's overlay back even when it was snoozed; and when a visit is no longer waiting (decided
 * here, elsewhere or timed out) its stay-until-acted-on notification is closed.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { closeStaleApprovalNotifications } from '@/pwa/closeApprovalNotifications';
import { useApprovalsMine } from '@/api/visits';
import { useCan } from '@/auth/authContext';
import { createRinger, unlockAudio, type Ringer } from '@/lib/sound';
import { useAlertsEnabled } from './alertsStore';
import { DecisionNoticeBanner } from './DecisionNoticeBanner';
import { RingOverlay } from './RingOverlay';

/** Polls approvals and shows the ring overlay. Renders nothing when nothing is waiting. */
export function ApprovalRinger() {
  const canDecide = useCan('approval.decide');
  const alerts = useAlertsEnabled();
  const query = useApprovalsMine(canDecide);
  const [snoozed, setSnoozed] = useState<ReadonlySet<string>>(new Set());
  const pending = useMemo(() => query.data ?? [], [query.data]);
  const current = pending.find((v) => !snoozed.has(v.id)) ?? null;
  const ringer = useRef<Ringer | null>(null);
  const [params] = useSearchParams();
  const linked = params.get('visit');

  // A notification tap names the visit: show its overlay again even if the host chose "Later".
  useEffect(() => {
    if (!linked) return;
    // Functional update that returns the same set when nothing changes: no extra render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSnoozed((s) => {
      if (!s.has(linked)) return s;
      const next = new Set(s);
      next.delete(linked);
      return next;
    });
  }, [linked]);

  // Close "incoming call" notifications of visits that are no longer waiting.
  useEffect(() => {
    if (!query.isSuccess) return;
    void closeStaleApprovalNotifications(new Set(pending.map((v) => v.id)));
  }, [query.isSuccess, pending]);

  // Re-unlock audio after a reload: the first tap anywhere counts as the user gesture.
  useEffect(() => {
    if (!alerts) return;
    const unlock = () => void unlockAudio();
    window.addEventListener('pointerdown', unlock, { once: true });
    return () => window.removeEventListener('pointerdown', unlock);
  }, [alerts]);

  // Ring while an un-snoozed visit is waiting.
  const currentId = current?.id ?? null;
  useEffect(() => {
    if (!currentId) return;
    if (alerts) ringer.current = createRinger();
    else navigator.vibrate?.([300, 150, 300]);
    return () => {
      ringer.current?.stop();
      ringer.current = null;
    };
  }, [currentId, alerts]);

  // The tab title shows how many visitors wait. The app icon badge is the unread notification
  // count (features/notifications/NotificationBell.tsx), so the two never fight over it.
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\)\s*/, '');
    document.title = pending.length ? `(${pending.length}) ${base}` : base;
    return () => {
      document.title = base;
    };
  }, [pending.length]);

  return (
    <>
      <DecisionNoticeBanner />
      {current && (
        <RingOverlay
          key={current.id}
          visit={current}
          onLater={() => setSnoozed((s) => new Set(s).add(current.id))}
        />
      )}
    </>
  );
}
