/**
 * @file features/push/pushClient.ts
 * @module web/features/push
 *
 * The browser side of Web Push: ask for permission, subscribe this device with the service
 * worker's `PushManager` using the server's VAPID key, read or remove the subscription. The server
 * calls are in `api/push.ts`. Never uses `serviceWorker.ready` (it never resolves where no worker
 * is registered, such as the dev server); a missing worker is reported as `NO_SERVICE_WORKER`.
 * Everything here may throw a {@link PushClientError}; the card turns it into a plain message.
 */
import type { PushSubscribe } from '@entrygate/shared';
import { getDeviceId, urlBase64ToUint8Array } from './pushModel';

/** Why a browser step failed. */
export type PushClientErrorCode =
  | 'PERMISSION_DENIED'
  | 'PERMISSION_DISMISSED'
  | 'NO_SERVICE_WORKER'
  | 'SUBSCRIBE_FAILED'
  | 'BAD_SUBSCRIPTION';

/** A browser-side push failure with a code the UI maps to a label. */
export class PushClientError extends Error {
  /** @param code - What went wrong. */
  constructor(public readonly code: PushClientErrorCode) {
    super(code);
    this.name = 'PushClientError';
  }
}

/** The page's service worker registration, or null when none is registered (dev, unsupported). */
async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration()) ?? null;
}

/** This browser's current push subscription, or null (none, or no worker). */
export async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await registration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/**
 * Asks for notification permission (if not decided yet) and subscribes this device.
 *
 * @param publicKey - VAPID public key from `GET /push/public-key`.
 * @returns The body for `POST /push/subscriptions` (endpoint, keys, device id).
 * @throws PushClientError PERMISSION_DENIED / PERMISSION_DISMISSED / NO_SERVICE_WORKER /
 *   SUBSCRIBE_FAILED / BAD_SUBSCRIPTION.
 * @sideeffect Shows the browser's permission prompt; creates a subscription at the push service.
 */
export async function subscribeThisDevice(publicKey: string): Promise<PushSubscribe> {
  // The permission prompt must come from a tap; the caller is a click handler.
  const permission =
    Notification.permission === 'default'
      ? await Notification.requestPermission()
      : Notification.permission;
  if (permission === 'denied') throw new PushClientError('PERMISSION_DENIED');
  if (permission !== 'granted') throw new PushClientError('PERMISSION_DISMISSED');
  const reg = await registration();
  if (!reg) throw new PushClientError('NO_SERVICE_WORKER');
  let sub: PushSubscription;
  try {
    // Reuse an existing subscription: a new one with a different key would orphan the old one.
    sub =
      (await reg.pushManager.getSubscription()) ??
      (await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      }));
  } catch {
    throw new PushClientError('SUBSCRIBE_FAILED');
  }
  const json = sub.toJSON();
  const p256dh = json.keys?.['p256dh'];
  const auth = json.keys?.['auth'];
  if (!json.endpoint || !p256dh || !auth) throw new PushClientError('BAD_SUBSCRIPTION');
  return { endpoint: json.endpoint, keys: { p256dh, auth }, deviceId: getDeviceId() };
}
