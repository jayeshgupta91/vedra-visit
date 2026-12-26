/**
 * @file features/push/unsubscribeOnLogout.ts
 * @module web/features/push
 *
 * On logout, stops this device from receiving the signed-out user's alerts: removes the push
 * subscription from the server (`DELETE /push/subscriptions`, the same call as the "Notifications on
 * this device" card) and from the browser. Best effort and quiet: offline, no service worker, no
 * subscription or a server error never blocks the logout. The local subscription is dropped even
 * when the server call fails, so the push service refuses later messages (the server then prunes
 * the endpoint). Lazy-loaded by the sign-out (api/signInOut.ts), so it is not in the guard's first
 * download.
 */
import { apiRequest } from '@/api/client';
import { currentSubscription } from './pushClient';

/** Unsubscribes this browser from push, ignoring every failure. */
export async function unsubscribeThisDevice(): Promise<void> {
  try {
    const sub = await currentSubscription();
    if (!sub) return;
    await apiRequest<void>('/push/subscriptions', {
      method: 'DELETE',
      body: { endpoint: sub.endpoint },
    }).catch(() => undefined);
    await sub.unsubscribe().catch(() => false);
  } catch {
    // Nothing to do: the logout must go on.
  }
}
