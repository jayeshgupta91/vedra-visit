/**
 * @file config/ConfigSync.tsx
 * @module web/config
 *
 * Keeps the config snapshot store current (SYSTEM_DESIGN §5.9). Renders nothing. While a user is
 * signed in it loads `GET /config/snapshot` with `If-None-Match` (a 304 costs no body), writes the
 * result to the snapshot store and refreshes it when the query is invalidated: by the live
 * stream's `config.changed` event (live/LiveSync.tsx), on window focus and when the connection
 * returns. The query key includes the user and the selected gate, because the snapshot is scoped
 * by both (a gate switch is a new scope and refetches without a stale ETag).
 *
 * Failures are silent by design: the store still holds the last snapshot (also mirrored to
 * localStorage for an offline start), and the registry defaults apply when there is none, so a
 * guard at a gate never sees an error because configuration could not be refreshed.
 * Governing permission: none (every signed-in user needs the snapshot).
 */
import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ConfigSnapshot } from '@entrygate/shared';
import { apiRequest } from '@/api/client';
import { gateHeaders, useStoredGateId } from '@/api/gate';
import { useAuth } from '@/auth/authContext';
import { SNAPSHOT_QUERY_KEY } from './queryKeys';
import { clearSnapshot, getSnapshotState, setSnapshotState } from './snapshotStore';

/** Loads and refreshes the config snapshot for the signed-in user. Mount once inside the auth provider. */
export function ConfigSync(): null {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const gateId = useStoredGateId();

  useQuery({
    queryKey: [...SNAPSHOT_QUERY_KEY, userId, gateId],
    enabled: userId !== null,
    queryFn: async ({ signal }) => {
      const previous = getSnapshotState();
      // The stored ETag only counts for the user and gate it was issued to.
      const reusable =
        previous.snapshot !== null && previous.userId === userId && previous.gateId === gateId;
      let etag: string | null = null;
      const fresh = await apiRequest<ConfigSnapshot | undefined>('/config/snapshot', {
        signal,
        allowNotModified: true,
        headers: {
          ...gateHeaders(),
          ...(reusable && previous.etag ? { 'If-None-Match': previous.etag } : {}),
        },
        onHeaders: (headers) => {
          etag = headers.get('ETag');
        },
      });
      if (!fresh) return previous.snapshot; // 304: what we hold is current.
      setSnapshotState({ snapshot: fresh, etag, userId, gateId });
      return fresh;
    },
    // Fresh enough between events; `config.changed` and focus/reconnect refetches do the rest.
    staleTime: 5 * 60_000,
    retry: false,
  });

  // A different user on a shared tablet must not inherit the previous user's configuration. The
  // store is also wiped on logout (clearLocalData); this covers a login without a logout.
  useEffect(() => {
    const held = getSnapshotState();
    if (userId !== null && held.userId !== null && held.userId !== userId) clearSnapshot();
  }, [userId]);
  return null;
}
