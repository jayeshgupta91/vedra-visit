/**
 * @file pwa/idleUpdate.ts
 * @module web/pwa
 *
 * Applies a waiting app update by itself, with no tap, on every screen (guard, host, admin).
 * After a deploy nobody should have to press "Reload": a gate tablet is never reloaded by a
 * person, and hosts and admins should not run an old version against a new API.
 * The rule stays safe: never while a form is in progress (a check-in being filled in, an edit
 * drawer with unsaved input: pwa/busy.ts), and only when the user is not actively using the app:
 * either the app is in the background (tab hidden, phone locked, other app in front) or there
 * has been no touch / key / mouse input for the configured idle time.
 * The idle time is the `pwa.guardAutoUpdateIdleMinutes` setting (key name kept from when only
 * guard screens auto-updated; 0 turns auto-update off and leaves only the manual Reload prompt).
 */
import { useEffect } from 'react';
import { useConfig } from '@/config/appConfig';
import { useAnyFormInProgress } from './busy';
import { applyUpdate, useUpdateAvailable } from './serviceWorker';

/** Inputs of {@link shouldAutoApplyUpdate}. */
export interface AutoUpdateState {
  /** A new version is installed and waiting. */
  updateAvailable: boolean;
  /** A form (e.g. the check-in) is in progress. */
  formInProgress: boolean;
  /** The app is in the background (document hidden), so a reload interrupts nobody. */
  pageHidden: boolean;
  /** Milliseconds since the last input event. */
  idleMs: number;
  /** Required idle time in minutes; 0 = never auto-apply. */
  idleMinutes: number;
}

/** Whether the waiting update should be applied now. Pure, so it is unit-tested. */
export function shouldAutoApplyUpdate(state: AutoUpdateState): boolean {
  if (!state.updateAvailable || state.formInProgress || state.idleMinutes <= 0) return false;
  return state.pageHidden || state.idleMs >= state.idleMinutes * 60_000;
}

/** Input events that count as "someone is using the app". */
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'wheel', 'mousemove'] as const;

/** How often idleness is checked (ms). */
const CHECK_EVERY_MS = 15_000;

/** Mounted by the update prompt: reloads into the new version when the rule above allows. */
export function useIdleAutoUpdate(): void {
  const available = useUpdateAvailable();
  const busy = useAnyFormInProgress();
  const { guardAutoUpdateIdleMinutes } = useConfig();

  useEffect(() => {
    if (!available || guardAutoUpdateIdleMinutes <= 0) return;
    let lastInput = Date.now();
    const touch = () => {
      lastInput = Date.now();
    };
    const check = () => {
      if (
        shouldAutoApplyUpdate({
          updateAvailable: available,
          formInProgress: busy,
          pageHidden: document.visibilityState === 'hidden',
          idleMs: Date.now() - lastInput,
          idleMinutes: guardAutoUpdateIdleMinutes,
        })
      ) {
        applyUpdate();
      }
    };
    for (const name of ACTIVITY_EVENTS) window.addEventListener(name, touch, { passive: true });
    // Going to the background is the best moment: the reload happens while nobody is looking.
    document.addEventListener('visibilitychange', check);
    const timer = window.setInterval(check, CHECK_EVERY_MS);
    return () => {
      for (const name of ACTIVITY_EVENTS) window.removeEventListener(name, touch);
      document.removeEventListener('visibilitychange', check);
      window.clearInterval(timer);
    };
  }, [available, busy, guardAutoUpdateIdleMinutes]);
}
