/**
 * @file live/liveStatus.ts
 * @module web/live
 *
 * The state of the live-update stream (server-sent events, SYSTEM_DESIGN §5.9 / §8.3) and the
 * polling interval the live screens derive from it. The stream itself is `LiveSync.tsx`, loaded
 * as a separate chunk after sign-in; only this tiny store is in the first download, so the query
 * hooks can ask "may I poll slowly?" without pulling the stream code into the guard route.
 *
 * Rule (SYSTEM_DESIGN §9.2, `live.sseEnabled` / `live.pollSeconds`): while the stream is `live`,
 * events invalidate the right queries and the screens only run a slow safety poll (in case an
 * event was lost); in every other state (stream off by config, connecting, failed, signed out)
 * they poll every `live.pollSeconds`, exactly like before the stream existed.
 */
import { useSyncExternalStore } from 'react';
import { useConfig } from '@/config/appConfig';

/** `off` = no stream wanted or signed out; `connecting`; `live` = events flowing; `failed` = waiting to retry. */
export type LiveStatus = 'off' | 'connecting' | 'live' | 'failed';

/** Safety poll while the stream is healthy: a lost event is repaired within this time. */
export const LIVE_SAFETY_POLL_MS = 30_000;

let status: LiveStatus = 'off';
const listeners = new Set<() => void>();

/**
 * Records the stream state. Called by `LiveSync` only.
 *
 * @param next - The new state.
 */
export function setLiveStatus(next: LiveStatus): void {
  if (next === status) return;
  status = next;
  listeners.forEach((listener) => listener());
}

/** The current stream state (re-renders on change). */
export function useLiveStatus(): LiveStatus {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => status,
    () => 'off',
  );
}

/**
 * The `refetchInterval` (ms) for a screen that must stay current: the slow safety poll while the
 * live stream works, otherwise `live.pollSeconds` from the config snapshot.
 */
export function useLivePollMs(): number {
  const { pollSeconds } = useConfig();
  return useLiveStatus() === 'live' ? LIVE_SAFETY_POLL_MS : pollSeconds * 1000;
}
