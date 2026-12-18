/**
 * @file features/notifications/notificationModel.ts
 * @module web/features/notifications
 *
 * Pure helpers of the notification bell and inbox (ADR-036): the safe in-app path of a
 * notification's link, the fallback label key for an event, and the app-badge number. The link
 * comes from the server (`NotificationItem.url`) or from a push payload; it is still checked here
 * because a notification must never be able to navigate the app to another site.
 * Unit-tested in `notificationModel.spec.ts`.
 */
import type { LabelKey } from '@/i18n/en';

/**
 * Accepts only an absolute path inside this app (`/host/approvals?visit=…`).
 *
 * @param url - A link from a notification or push payload (untrusted).
 * @param fallback - Where to go when the link is not a safe app path.
 * @returns The path (with query and hash), or `fallback`.
 */
export function safeAppPath(url: string | null | undefined, fallback = '/'): string {
  if (!url || !url.startsWith('/') || url.startsWith('//') || url.includes('\\')) return fallback;
  // A control character or scheme-like text could still be turned into a different location.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(url)) return fallback;
  return url;
}

/** Events the app has generic texts for (`NOTIFICATION_EVENTS` of the shared contract). */
const KNOWN_EVENTS = new Set([
  'VISITOR_ARRIVED',
  'APPROVAL_REQUESTED',
  'APPROVAL_DECIDED',
  'VISITOR_CHECKED_OUT',
  'OVERSTAY',
  'WATCHLIST_HIT',
  'APPROVAL_TIMEOUT',
  'DAILY_SUMMARY',
]);

/**
 * The label key of an event's generic title, used when the server sent no rendered text (or the
 * template was empty). Unknown events get the generic "New notification".
 *
 * @param event - Event code of the notification.
 */
export function eventTitleKey(event: string): LabelKey {
  return (KNOWN_EVENTS.has(event) ? `notify.event.${event}` : 'notify.event.other') as LabelKey;
}

/**
 * The number for the app icon badge: unread notifications, capped like OS badges are.
 *
 * @param unread - Unread count, or undefined while unknown.
 * @returns A whole number, or null when it is unknown (leave the badge alone).
 */
export function badgeNumber(unread: number | undefined): number | null {
  if (typeof unread !== 'number' || !Number.isFinite(unread)) return null;
  return Math.max(0, Math.min(999, Math.floor(unread)));
}
