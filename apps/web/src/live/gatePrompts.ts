/**
 * @file live/gatePrompts.ts
 * @module web/live
 *
 * The gate's "call the host" requests. The server's notification ladder can raise
 * `approval.callHost { visitId, siteId }` (action `SHOW_CALL_HOST_TO_GUARD`, SYSTEM_DESIGN §6.5):
 * the host has not answered and the guard should phone them. The live stream (`LiveSync`) records
 * the request here; the guard layout then shows a prompt (`features/gate/CallHostPrompt.tsx`) and
 * the waiting screen shows its "Call host" button at once, alongside the existing
 * `approval.callHostAfterSeconds` timer (whichever comes first wins; the server does not duplicate
 * the timer, ADR-034). Holds visit ids only, in memory (no personal data, nothing persisted).
 * Tiny on purpose: the guard layout imports it (guard route size budget).
 */
import { createStore, useStore } from '@/pwa/store';

/** One request to call the host of a waiting visit. */
export interface CallHostRequest {
  visitId: string;
  /** When the event arrived (ms). */
  at: number;
  /** The guard closed the prompt; the waiting screen still shows its Call button. */
  dismissed: boolean;
}

/** Requests older than this are forgotten (a visit never waits that long on one prompt). */
const MAX_AGE_MS = 2 * 60 * 60_000;

const store = createStore<readonly CallHostRequest[]>([]);

/**
 * Records a call-host request (an existing one for the same visit is refreshed and shown again).
 *
 * @param visitId - The waiting visit.
 * @param now - Current time in ms (tests).
 */
export function requestCallHost(visitId: string, now: number = Date.now()): void {
  const fresh = store.get().filter((r) => r.visitId !== visitId && now - r.at < MAX_AGE_MS);
  store.set([...fresh, { visitId, at: now, dismissed: false }].slice(-20));
}

/** Hides the prompt for one visit. */
export function dismissCallHost(visitId: string): void {
  store.set(store.get().map((r) => (r.visitId === visitId ? { ...r, dismissed: true } : r)));
}

/** Forgets every request (sign-out and tests). */
export function clearCallHostRequests(): void {
  store.set([]);
}

/** All requests, newest last. */
export function useCallHostRequests(): readonly CallHostRequest[] {
  return useStore(store);
}

/** Whether the server asked the gate to call this visit's host. */
export function useCallHostRequested(visitId: string): boolean {
  return useStore(store).some((r) => r.visitId === visitId);
}
