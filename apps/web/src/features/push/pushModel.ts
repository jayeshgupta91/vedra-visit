/**
 * @file features/push/pushModel.ts
 * @module web/features/push
 *
 * Pure logic of "Notifications on this device" (ADR-036): what this browser can do about Web Push
 * (`detectPushSupport`), the VAPID key conversion the PushManager needs, and the stable device id.
 * The browser calls themselves are in `pushClient.ts`; the card is `PushSetupCard.tsx`. No React.
 * Unit-tested in `pushModel.spec.ts`.
 */

/** What the browser reports (injected, so the decision is testable). */
export interface PushEnvironment {
  /** `'serviceWorker' in navigator`. */
  hasServiceWorker: boolean;
  /** `'PushManager' in window`. */
  hasPushManager: boolean;
  /** `'Notification' in window`. */
  hasNotification: boolean;
  /** `Notification.permission`, or 'default' when unavailable. */
  permission: NotificationPermission;
  /** iPhone / iPad Safari. */
  isIos: boolean;
  /** Running as an installed app (Home Screen / standalone window). */
  isStandalone: boolean;
}

/** What the card should offer. */
export type PushSupport =
  /** iOS only delivers Web Push to an app added to the Home Screen: show the install guide. */
  | 'ios-install'
  /** No service worker, PushManager or Notification API (old or locked-down browser). */
  | 'unsupported'
  /** The user blocked notifications for this site: only the browser settings can undo that. */
  | 'denied'
  /** Permission not asked yet (the Turn on button asks). */
  | 'prompt'
  /** Permission granted. */
  | 'granted';

/**
 * Decides what to offer on this browser. iOS comes first: in a Safari tab `PushManager` does not
 * exist, which would otherwise read as "unsupported" although installing the app fixes it.
 *
 * @param env - Browser capabilities.
 */
export function detectPushSupport(env: PushEnvironment): PushSupport {
  if (env.isIos && !env.isStandalone) return 'ios-install';
  if (!env.hasServiceWorker || !env.hasPushManager || !env.hasNotification) return 'unsupported';
  if (env.permission === 'denied') return 'denied';
  return env.permission === 'granted' ? 'granted' : 'prompt';
}

/**
 * Converts the VAPID public key (URL-safe base64) to the bytes `PushManager.subscribe` wants.
 *
 * @param base64Url - `GET /push/public-key` → `publicKey`.
 * @returns A fresh buffer-backed array (an `ArrayBuffer`, as `applicationServerKey` requires).
 */
export function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

/** localStorage key of the device id (a random id, not personal data). */
export const DEVICE_ID_KEY = 'eg.push.deviceId';

/**
 * The stable id of this browser profile, sent with the subscription so the server can tell the
 * user's devices apart (and so the card can recognise "this device" in the list). Random, created
 * once, never derived from the person or the hardware.
 *
 * @param storage - localStorage (injectable for tests).
 * @returns The id; an in-memory one when storage is unavailable.
 */
export function getDeviceId(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = safeStorage(),
): string {
  try {
    const existing = storage?.getItem(DEVICE_ID_KEY);
    if (existing && existing.length >= 8) return existing;
  } catch {
    // Blocked storage: fall through to a fresh id.
  }
  const fresh =
    globalThis.crypto?.randomUUID?.() ?? `dev-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    storage?.setItem(DEVICE_ID_KEY, fresh);
  } catch {
    // Not persisted: the server sees a new device next time, which only costs a duplicate row.
  }
  return fresh;
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
