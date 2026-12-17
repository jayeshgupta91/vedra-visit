/**
 * @file pwa/install.ts
 * @module web/pwa
 *
 * "Install app" support (SYSTEM_DESIGN §9.2):
 *   - Chrome/Edge/Android fire `beforeinstallprompt`; we keep the event and show our own button.
 *     `captureInstallPrompt()` is called from main.tsx before React renders, because the event
 *     can fire before any component has mounted.
 *   - iOS Safari has no install API: we detect it and show the "Add to Home Screen" guide.
 */
import { createStore, useStore } from './store';

/** The non-standard event Chromium fires when the app is installable. */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const deferred = createStore<BeforeInstallPromptEvent | null>(null);
const installed = createStore<boolean>(false);

/** True when running as an installed app (standalone window or iOS Home Screen). */
export function isStandalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return window.matchMedia('(display-mode: standalone)').matches || nav.standalone === true;
}

/** True on iPhone / iPad Safari (which has no `beforeinstallprompt`). */
export function isIos(): boolean {
  const ua = navigator.userAgent;
  const iPadOs = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  return /iPad|iPhone|iPod/.test(ua) || iPadOs;
}

/** Starts listening for the install events. Call once, before React renders. */
export function captureInstallPrompt(): void {
  installed.set(isStandalone());
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault(); // Stop the mini-infobar: we show our own button.
    deferred.set(event as BeforeInstallPromptEvent);
  });
  window.addEventListener('appinstalled', () => {
    deferred.set(null);
    installed.set(true);
  });
}

/** What the install button needs. */
export interface InstallState {
  /** Already running as an installed app. */
  installed: boolean;
  /** The browser can show its install dialog right now. */
  canPrompt: boolean;
  /** iOS Safari, not installed: show the manual guide instead. */
  needsIosGuide: boolean;
  /** Opens the browser's install dialog. */
  prompt: () => Promise<void>;
}

/** Install state for the install button. */
export function useInstall(): InstallState {
  const event = useStore(deferred);
  const isInstalled = useStore(installed);
  return {
    installed: isInstalled,
    canPrompt: event !== null,
    needsIosGuide: !isInstalled && event === null && isIos(),
    prompt: async () => {
      if (!event) return;
      await event.prompt();
      await event.userChoice;
      deferred.set(null); // The event can only be used once.
    },
  };
}
