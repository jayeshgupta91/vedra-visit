/**
 * @file pwa/closeApprovalNotifications.ts
 * @module web/pwa
 *
 * Takes stale "incoming call" notifications off the screen. A call-like approval notification
 * (pwa/pushPayload.ts) stays until acted on, so when the host answers somewhere else (another
 * device, the ring screen in the app, a timeout) the page closes the notifications whose visit is
 * no longer waiting. It asks the service worker registration for the notifications by their
 * `approval:<visitId>` tag; no data is read from them and nothing leaves the device.
 */
import { APPROVAL_TAG_PREFIX } from './pushPayload';

/**
 * Closes every shown approval notification whose visit is not in `stillWaiting`.
 *
 * @param stillWaiting - Ids of the visits that still need this host's answer.
 * @returns How many notifications were closed (0 when the browser has none or no worker).
 */
export async function closeStaleApprovalNotifications(
  stillWaiting: ReadonlySet<string>,
): Promise<number> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return 0;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration?.getNotifications) return 0;
    const shown = await registration.getNotifications();
    let closed = 0;
    for (const n of shown) {
      if (!n.tag.startsWith(APPROVAL_TAG_PREFIX)) continue;
      if (stillWaiting.has(n.tag.slice(APPROVAL_TAG_PREFIX.length))) continue;
      n.close();
      closed += 1;
    }
    return closed;
  } catch {
    // Closing is a courtesy: never break the screen for it.
    return 0;
  }
}
