/**
 * @file sw.ts
 * @module web/sw
 *
 * The Vedra Visit service worker (vite-plugin-pwa `injectManifest`, SYSTEM_DESIGN §9.2).
 *
 * Step 1 skeleton:
 *   - precaches the app shell (the build's JS/CSS/HTML/icons, injected as `__WB_MANIFEST`) so the
 *     app opens instantly and offline;
 *   - serves `/index.html` for navigations (the SPA shell is the offline fallback; the app shows
 *     its own offline banner);
 *   - NEVER caches `/api`: privacy rule. Visitor photos, ID images and every other API response
 *     are personal data and always go to the network (ADR-008, CONVENTIONS §7);
 *   - waits for the user to accept an update (`SKIP_WAITING` message) so a reload never happens
 *     in the middle of a check-in form;
 *   - Web Push (ADR-036): `push` shows the notification from the strict payload (ids, event code and
 *     rendered template text only, validated in pwa/pushPayload.ts; a generic text when empty or
 *     malformed), sets the app badge from `badgeCount` and tells open pages to refetch;
 *     `notificationclick` focuses an open window (and asks it to go to the route) or opens one.
 *     Approval requests behave like an incoming call as far as a PWA can: they stay until acted on
 *     (`requireInteraction`), re-alert on repeats (`renotify` + tag `approval:<visitId>`), vibrate
 *     in a long pattern and are never silent; the page closes them by tag when the host has decided
 *     elsewhere (pwa/closeApprovalNotifications.ts) and a decided push closes the visit's call here.
 *     The Approve / Reject buttons only OPEN the app on the decision page: the worker holds no
 *     token (the access token lives in page memory, the refresh cookie is httpOnly), so nothing is
 *     decided from the notification itself; they open the visit's ring screen.
 *
 * TODO(step-2): runtime caching with stale-while-revalidate for the config snapshot, labels,
 *   lookups and host list (non-personal data only).
 * Offline check-out queue (SYSTEM_DESIGN §9.2): the queue itself lives in IndexedDB and is sent BY
 *   THE PAGE (offline/offlineSync.ts), because only the page holds the access token. This worker
 *   handles the Background Sync event and wakes the open pages with a `FLUSH_CHECKOUT_QUEUE` message.
 */
/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
} from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { NetworkOnly } from 'workbox-strategies';
import {
  approvalTag,
  buildNotification,
  clickTarget,
  parsePushPayload,
  workerLanguage,
} from './pwa/pushPayload';

declare const self: ServiceWorkerGlobalScope & {
  /** Injected at build time: the list of files to precache. */
  __WB_MANIFEST: Array<string | { url: string; revision: string | null }>;
};

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);
clientsClaim();

// Registered BEFORE the navigation route, so API URLs are never answered from any cache.
registerRoute(({ url }) => url.pathname.startsWith('/api/'), new NetworkOnly());

// SPA navigations: always the precached shell, except for API paths.
registerRoute(
  new NavigationRoute(createHandlerBoundToURL('/index.html'), {
    denylist: [/^\/api\//, /^\/manifest\.webmanifest$/],
  }),
);

// The page asks us to take over after the user taps "Reload" in the update prompt.
self.addEventListener('message', (event) => {
  if ((event.data as { type?: string } | null)?.type === 'SKIP_WAITING') {
    void self.skipWaiting();
  }
});

/** The Background Sync event (not in the TypeScript worker lib). */
interface SyncEventLike extends Event {
  tag: string;
  waitUntil: (promise: Promise<unknown>) => void;
}

// Background Sync: the browser fires this when the network is back (even if the tab was closed,
// where supported). Tag and message names must match offline/offlineSync.ts.
self.addEventListener('sync', (event) => {
  const sync = event as SyncEventLike;
  if (sync.tag !== 'eg-checkout-flush') return;
  sync.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      // No open page: fail the sync so the browser tries again later, when the app is opened. The
      // page also flushes by itself at start-up, so nothing is lost either way.
      if (windows.length === 0) throw new Error('no open window to send the queue');
      for (const client of windows) client.postMessage({ type: 'FLUSH_CHECKOUT_QUEUE' });
    }),
  );
});

/** Badging API on the worker's navigator (not in the TypeScript worker lib). */
type BadgeNavigator = {
  setAppBadge?: (count?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
};

// Push: show the notification, update the badge, tell open pages. Every path shows a notification
// (a push that shows nothing can get the subscription revoked by the browser).
self.addEventListener('push', (event) => {
  let raw: unknown = null;
  try {
    raw = event.data?.json() ?? null;
  } catch {
    // Not JSON: fall back to the generic notification below.
  }
  const parsed = parsePushPayload(raw);
  const plan = buildNotification(parsed, workerLanguage(self.navigator.language));
  const badge = self.navigator as unknown as BadgeNavigator;
  event.waitUntil(
    (async () => {
      if (parsed && parsed.badgeCount !== null) {
        await (
          parsed.badgeCount > 0 ? badge.setAppBadge?.(parsed.badgeCount) : badge.clearAppBadge?.()
        )?.catch(() => undefined);
      }
      // A decision or timeout for a visit takes that visit's stale "call" off the screen first.
      if (
        parsed?.visitId &&
        !plan.options.requireInteraction &&
        parsed.event !== 'VISITOR_ARRIVED'
      ) {
        const stale = await self.registration.getNotifications({
          tag: approvalTag(parsed.visitId),
        });
        for (const n of stale) n.close();
      }
      await self.registration.showNotification(plan.title, plan.options);
      // Open pages refetch their inbox (the live stream may be down while the push got through).
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) client.postMessage({ type: 'PUSH_RECEIVED' });
    })(),
  );
});

// Click on the notification or one of its buttons: focus an open window and ask it to go to the
// route (the page's bell listens for NAVIGATE), or open the app there.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = clickTarget(
    event.notification.data as { url?: unknown; visitId?: unknown } | null,
    event.action,
  );
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((w) => w.url.startsWith(self.location.origin));
      if (open) {
        await open.focus();
        open.postMessage({ type: 'NAVIGATE', url: target });
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});
