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
 *   - placeholder `push` / `notificationclick` handlers.
 *
 * TODO(step-2): runtime caching with stale-while-revalidate for the config snapshot, labels,
 *   lookups and host list (non-personal data only).
 * TODO(step-4): offline check-out queue with Background Sync.
 * TODO(step-5): real push handling: notification actions (Approve / Reject), badge count,
 *   focus-or-open the right screen, fetch the visitor photo with auth when the app opens.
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

// TODO(step-5): decrypted payload is `{ title, body, visitId }`, minimal data only (SYSTEM_DESIGN §10).
self.addEventListener('push', (event) => {
  // A malformed or non-JSON payload must still show a notification: browsers may penalise a push
  // that shows nothing, and an uncaught throw here would drop the whole event.
  let data: { title?: string; body?: string } = {};
  try {
    data = (event.data?.json() ?? {}) as { title?: string; body?: string };
  } catch {
    // Fall back to the generic notification below.
  }
  event.waitUntil(
    self.registration.showNotification(data.title ?? 'Vedra Visit', { body: data.body ?? '' }),
  );
});

// TODO(step-5): handle `event.action` (approve / reject) and focus or open the right screen.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow('/'));
});
