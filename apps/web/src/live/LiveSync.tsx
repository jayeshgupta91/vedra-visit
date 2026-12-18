/**
 * @file live/LiveSync.tsx
 * @module web/live
 *
 * Opens the live-update stream for the signed-in user and turns its events into TanStack Query
 * invalidations (SYSTEM_DESIGN §5.9, §8.3). Renders nothing. Loaded as a lazy chunk after sign-in
 * (`app/LiveMount.tsx`), so it is not part of the guard route's first download.
 *
 *   config.changed      -> refetch the config snapshot, the visitor types / check-in flow and any
 *                          open Config Studio query
 *   visit.updated       -> refetch visit lists / details, the dashboard and the host approvals
 *   approval.requested  -> refetch the host approvals (the ring screen) and the visit lists
 *   approval.escalated  -> refetch the approval chains and visit lists (the open step moved on)
 *   approval.callHost   -> the gate should phone the host: record it for the guard prompt
 *                          (live/gatePrompts.ts) and refetch the visits
 *   invite.updated      -> refetch the host / admin invite lists and the guard's expected list
 *   notification.created -> refetch the inbox and the bell's unread count
 *   ready (after a reconnect) -> refetch all of the above: events may have been missed
 *
 * Events carry ids and status only (CLAUDE.md rule 5); the screens refetch what they show.
 * The stream is skipped when the tenant switched it off (`live.sseEnabled`); screens then poll
 * every `live.pollSeconds`. It is restarted when the user or the selected gate changes, because
 * the ticket (and so the events a connection receives) is bound to both.
 * Governing permission: none (every signed-in user may listen; the server filters by site/role).
 */
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { API_BASE, apiRequest } from '@/api/client';
import { gateHeaders, useStoredGateId } from '@/api/gate';
import { useAuth } from '@/auth/authContext';
import { useConfig } from '@/config/appConfig';
import { ConfigSync } from '@/config/ConfigSync';
import { SNAPSHOT_QUERY_KEY, STUDIO_QUERY_KEY } from '@/config/queryKeys';
import { openStream, startLiveClient, streamsAvailable } from './liveClient';
import { requestCallHost } from './gatePrompts';
import { setLiveStatus } from './liveStatus';

/** What a published configuration change can alter on the guard and host screens. */
const CONFIG_KEYS = [
  SNAPSHOT_QUERY_KEY,
  STUDIO_QUERY_KEY,
  ['visitor-types'],
  ['checkin-flow'],
  ['badge-template'],
] as const;
/** Query keys refreshed by a visit change. */
const VISIT_KEYS = [['visits'], ['dashboard'], ['approvals']] as const;
/** Query keys refreshed by an invite change (`['visits']` covers the guard's expected list). */
const INVITE_EVENT_KEYS = [['invites'], ['visits']] as const;

/** Keeps the live stream open while the user is signed in and the tenant allows it. */
export default function LiveSync(): React.ReactNode {
  const { user } = useAuth();
  const { sseEnabled } = useConfig();
  const gateId = useStoredGateId();
  const queryClient = useQueryClient();
  const userId = user?.id ?? null;

  useEffect(() => {
    if (userId === null || !sseEnabled || !streamsAvailable()) {
      setLiveStatus('off');
      return undefined;
    }
    const invalidate = (keys: readonly (readonly string[])[]): void => {
      for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey });
    };
    const stop = startLiveClient({
      getTicket: async () =>
        (
          await apiRequest<{ ticket: string }>('/events/ticket', {
            method: 'POST',
            headers: gateHeaders(),
          })
        ).ticket,
      openStream: (ticket) => openStream(`${API_BASE}/events?ticket=${encodeURIComponent(ticket)}`),
      onStatus: setLiveStatus,
      onEvent: (name, data) => {
        if (name === 'config.changed') invalidate(CONFIG_KEYS);
        else if (name === 'visit.updated') invalidate(VISIT_KEYS);
        else if (name === 'approval.requested' || name === 'approval.escalated')
          invalidate([['approvals'], ['visits']]);
        else if (name === 'approval.callHost') {
          // The gate should phone the host: remember it for the guard prompt (ids only).
          const visitId = (data as { visitId?: unknown } | null)?.visitId;
          if (typeof visitId === 'string') requestCallHost(visitId);
          invalidate([['approvals'], ['visits']]);
        } else if (name === 'invite.updated') invalidate(INVITE_EVENT_KEYS);
        else if (name === 'notification.created') invalidate([['notifications']]);
        else if (name === 'ready')
          invalidate([...CONFIG_KEYS, ...VISIT_KEYS, ...INVITE_EVENT_KEYS, ['notifications']]);
      },
    });
    return stop;
  }, [userId, sseEnabled, gateId, queryClient]);

  // The snapshot loader shares this lazy chunk (see app/LiveMount.tsx).
  return <ConfigSync />;
}
