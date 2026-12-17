/**
 * @file features/ring/ApprovalRinger.tsx
 * @module web/features/ring
 *
 * Mounted once in the host layout. Polls `GET /approvals/mine` every 3 s and, when a visit is
 * waiting, opens the full-screen RingOverlay, rings (looping WebAudio tone, only if the host
 * enabled alerts) and vibrates. Also puts the count in the tab title and the app badge. A visit
 * the host chose "Later" for stays quiet until a new one arrives.
 * Autoplay policy: sound needs one tap per page load; when alerts are enabled the first tap
 * anywhere re-unlocks the audio context. Governing permission: approval.decide (host area).
 * TODO(step-5): replace polling by Web Push + SSE.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useApprovalsMine } from '@/api/visits';
import { useCan } from '@/auth/authContext';
import { createRinger, unlockAudio, type Ringer } from '@/lib/sound';
import { useAlertsEnabled } from './alertsStore';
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

  // Tab title + app badge show how many visitors wait.
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\)\s*/, '');
    document.title = pending.length ? `(${pending.length}) ${base}` : base;
    const nav = navigator as Navigator & {
      setAppBadge?: (n?: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };
    if (pending.length) void nav.setAppBadge?.(pending.length).catch(() => undefined);
    else void nav.clearAppBadge?.().catch(() => undefined);
    return () => {
      document.title = base;
    };
  }, [pending.length]);

  if (!current) return null;
  return (
    <RingOverlay
      key={current.id}
      visit={current}
      onLater={() => setSnoozed((s) => new Set(s).add(current.id))}
    />
  );
}
