/**
 * @file pwa/serviceWorker.ts
 * @module web/pwa
 *
 * Registers the service worker (`src/sw.ts`, built by vite-plugin-pwa `injectManifest`) with
 * workbox-window and exposes the "a new version is waiting" state to the update prompt.
 *
 * Update flow (SYSTEM_DESIGN §9.2): the new worker installs and WAITS (it does not call
 * skipWaiting by itself). `UpdatePrompt` shows "Update available: Reload"; only when the user taps
 * it do we message the waiting worker to take over, and reload once it controls the page.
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
  // Long-lived guard tablets never reload on their own: check for a new version every 30 min.
  setInterval(() => void registration.update(), 30 * 60 * 1000);
}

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
  workbox.addEventListener('controlling', () => window.location.reload());
  workbox.messageSkipWaiting();
}
