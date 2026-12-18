/**
 * @file pwa/serviceWorker.ts
 * @module web/pwa
 *
 * Registers the service worker (`src/sw.ts`, built by vite-plugin-pwa `injectManifest`) with
 * workbox-window and exposes the "a new version is waiting" state to the update prompt.
 *
 * Update flow (SYSTEM_DESIGN §9.2): the new worker installs and WAITS (it does not call
 * skipWaiting by itself). `UpdatePrompt` shows "Update available: Reload"; only when the user taps
 * it (or auto-update decides, pwa/idleUpdate.ts) do we message the waiting worker to take over,
 * and reload once it controls the page, or after a short fallback wait if that event is late.
 * New versions are looked for when the app comes back to the front and every 10 minutes.
 * Registration only happens in production builds; in dev a SW would serve stale files.
 */
import type { Workbox } from 'workbox-window';
import { createStore, useStore } from './store';

const updateWaiting = createStore<boolean>(false);
let workbox: Workbox | null = null;

/** Registers the service worker. No-op in dev and in browsers without service workers. */
export async function registerServiceWorker(): Promise<void> {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;

  // workbox-window is loaded after the first render so it never delays the screen.
  const { Workbox } = await import('workbox-window');
  workbox = new Workbox('/sw.js');
  workbox.addEventListener('waiting', () => updateWaiting.set(true));
  const registration = await workbox.register();
  if (!registration) return;
  // Notice a new version soon after a deploy: whenever the app comes back to the front (phone
  // unlocked, tab switched back) and every 10 minutes while it stays open (gate tablets). Each
  // check only fetches the small sw.js; nothing downloads unless it changed.
  const check = () => void registration.update().catch(() => undefined);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') check();
  });
  setInterval(check, UPDATE_CHECK_MS);
}

/** How often an open app checks for a new version. */
const UPDATE_CHECK_MS = 10 * 60 * 1000;

/** Reload anyway if the new version has not reported taking control by then. */
const RELOAD_FALLBACK_MS = 2500;

/** True when a newer version is installed and waiting for the user to reload. */
export function useUpdateAvailable(): boolean {
  return useStore(updateWaiting);
}

/**
 * Activates the waiting version and reloads the page once it takes control.
 * Callers must check that no form is in progress first (see pwa/busy.ts).
 */
export function applyUpdate(): void {
  if (!workbox) return;
  let reloaded = false;
  const reload = () => {
    if (reloaded) return;
    reloaded = true;
    window.location.reload();
  };
  workbox.addEventListener('controlling', reload);
  workbox.messageSkipWaiting();
  // The "controlling" event can arrive late or never (the app open in two tabs, a phone that
  // was asleep), which left "Reload" looking stuck. The new worker is already installed and
  // asked to take over, so a plain reload after a short wait loads the new version all the same.
  window.setTimeout(reload, RELOAD_FALLBACK_MS);
}
