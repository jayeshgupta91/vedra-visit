/**
 * @file push-payload.ts
 * @module notifications
 *
 * Pure helpers of the notification sender (ADR-034), unit tested without a database:
 *   - the push-service allowlist: subscriptions may only point at the browser vendors' push
 *     services, so a malicious client cannot make the server POST to an internal URL (SSRF);
 *   - the strict Web Push payload builder (ids + rendered template text, nothing else);
 *   - the default texts used when a tenant has no template for an event/channel/locale;
 *   - the app path a notification opens.
 */
import {
  type PushPayload,
  PushPayloadSchema,
  type TemplateVars,
  renderTemplate,
} from '@entrygate/shared';

/**
 * Hosts of the browser push services (Chrome/Edge FCM, Firefox autopush, Windows WNS, Safari).
 * A suffix entry starting with "." matches any subdomain.
 */
export const PUSH_SERVICE_HOSTS: readonly string[] = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  '.push.services.mozilla.com',
  '.notify.windows.com',
  'web.push.apple.com',
  '.push.apple.com',
];

/**
 * Whether a subscription endpoint points at a known push service over https.
 *
 * @param endpoint - `PushSubscription.endpoint`.
 * @returns true when allowed.
 */
export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port !== '' || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_SERVICE_HOSTS.some((h) => (h.startsWith('.') ? host.endsWith(h) : host === h));
}

/** Built-in texts (English) for events without a tenant template. Placeholders as in templates. */
export const DEFAULT_TEXTS: Record<string, { title: string; body: string }> = {
  APPROVAL_REQUESTED: { title: 'Visitor waiting for approval', body: '{{visitorType}} at {{gate}}. Tap to approve or reject.' },
  APPROVAL_DECIDED: { title: 'Approval decision', body: 'Visit {{badgeNo}}: {{decision}}.' },
  APPROVAL_TIMEOUT: { title: 'Approval timed out', body: 'No answer for a {{visitorType}} at {{gate}}.' },
  VISITOR_ARRIVED: { title: 'Your visitor has arrived', body: '{{visitorType}} checked in at {{gate}} ({{badgeNo}}).' },
  VISITOR_CHECKED_OUT: { title: 'Visitor checked out', body: 'Visit {{badgeNo}} has left.' },
  OVERSTAY: { title: 'Visitor overstaying', body: 'Visit {{badgeNo}} is {{minutes}} min past the expected time.' },
  WATCHLIST_HIT: { title: 'Watchlist match', body: 'A watchlist match at {{gate}}. Open the app for details.' },
  DAILY_SUMMARY: { title: 'Daily visitor summary', body: 'Open the app to see today\'s visitors.' },
  TEST: { title: 'Test alert', body: 'Notifications work on this device.' },
};

/**
 * The app path a notification opens (relative; the service worker resolves it).
 *
 * @param event   - Event code.
 * @param visitId - Visit, if any.
 * @returns e.g. `/host/approvals?visit=<id>`.
 */
export function notificationUrl(event: string, visitId: string | null): string {
  if (event === 'APPROVAL_REQUESTED' && visitId) return `/host/approvals?visit=${visitId}`;
  if (visitId) return `/visits/${visitId}`;
  return '/notifications';
}

/**
 * Renders title and body of a notification.
 *
 * @param template - Tenant template, or null for the built-in text.
 * @param event    - Event code (picks the built-in text).
 * @param vars     - Whitelisted placeholder values.
 * @returns Rendered title and body (never empty).
 */
export function renderNotification(
  template: { title: string; body: string } | null,
  event: string,
  vars: TemplateVars,
): { title: string; body: string } {
  const source = template ?? DEFAULT_TEXTS[event] ?? { title: 'Vedra Visit', body: 'Open the app for details.' };
  return {
    title: renderTemplate(source.title, vars) || 'Vedra Visit',
    body: renderTemplate(source.body, vars) || 'Open the app for details.',
  };
}

/**
 * Builds the strict push payload (validated, so an unexpected key can never slip in).
 *
 * @param input - Notification id, event, rendered texts, visit/approval ids, unread count.
 * @returns The payload object to JSON-encode and encrypt.
 */
export function buildPushPayload(input: {
  id: string;
  event: string;
  title: string;
  body: string;
  visitId: string | null;
  approvalId: string | null;
  badgeCount?: number | null;
}): PushPayload {
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  return PushPayloadSchema.parse({
    v: 1,
    id: input.id,
    event: input.event,
    title: clip(input.title, 120),
    body: clip(input.body, 500),
    // One notice per visit: a reminder replaces the earlier one instead of stacking.
    tag: input.visitId ? `visit-${input.visitId}` : `n-${input.id}`,
    url: notificationUrl(input.event, input.visitId),
    visitId: input.visitId,
    approvalId: input.approvalId,
    actions: input.event === 'APPROVAL_REQUESTED' && input.visitId ? ['APPROVE', 'REJECT'] : [],
    badgeCount: input.badgeCount ?? null,
  });
}
