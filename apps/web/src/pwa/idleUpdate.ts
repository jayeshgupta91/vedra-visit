/**
 * @file pwa/idleUpdate.ts
 * @module web/pwa
 *
 * Guard tablets apply a waiting app update by themselves when nobody is using them (SYSTEM_DESIGN
 * §9.2 "guard tablets auto-apply when idle"). A tablet at a gate is never "reloaded" by a person,
 * so without this it would run an old version for weeks. The rule is deliberately conservative:
 * only on guard screens, only after no touch / key / mouse input for the configured time, and
 * never while a form is in progress (a check-in being filled in, pwa/busy.ts).
 * The idle time is the `guardAutoUpdateIdleMinutes` setting (0 turns it off).
 */
import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { useConfig } from '@/config/appConfig';
import { useAnyFormInProgress } from './busy';
import { applyUpdate, useUpdateAvailable } from './serviceWorker';

/** Inputs of {@link shouldAutoApplyUpdate}. */
export interface AutoUpdateState {
  /** A new version is installed and waiting. */
  updateAvailable: boolean;
  /** A form (e.g. the check-in) is in progress. */
  formInProgress: boolean;
  /** The current route is a guard screen. */
  onGuardRoute: boolean;
  /** Milliseconds since the last input event. */
  idleMs: number;
  /** Required idle time in minutes; 0 = never auto-apply. */
  idleMinutes: number;
}

/** Whether the waiting update should be applied now. Pure, so it is unit-tested. */
export function shouldAutoApplyUpdate(state: AutoUpdateState): boolean {
  return (
    state.updateAvailable &&
    state.onGuardRoute &&
    !state.formInProgress &&
    state.idleMinutes > 0 &&
    state.idleMs >= state.idleMinutes * 60_000
  );
}

/** Input events that count as "someone is using the tablet". */
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'wheel', 'mousemove'] as const;

/** How often idleness is checked (ms). */
const CHECK_EVERY_MS = 15_000;

/** Mounted by the update prompt: reloads into the new version when the rule above allows. */
export function useIdleAutoUpdate(): void {
  const available = useUpdateAvailable();
  const busy = useAnyFormInProgress();
  const { pathname } = useLocation();
  const { guardAutoUpdateIdleMinutes } = useConfig();
  const onGuardRoute = pathname === '/guard' || pathname.startsWith('/guard/');

  useEffect(() => {
    if (!available || !onGuardRoute || guardAutoUpdateIdleMinutes <= 0) return;
    let lastInput = Date.now();
    const touch = () => {
      lastInput = Date.now();
    };
    for (const name of ACTIVITY_EVENTS) window.addEventListener(name, touch, { passive: true });
    const timer = window.setInterval(() => {
      if (
        shouldAutoApplyUpdate({
          updateAvailable: available,
          formInProgress: busy,
          onGuardRoute,
          idleMs: Date.now() - lastInput,
          idleMinutes: guardAutoUpdateIdleMinutes,
        })
      ) {
        applyUpdate();
      }
    }, CHECK_EVERY_MS);
    return () => {
      for (const name of ACTIVITY_EVENTS) window.removeEventListener(name, touch);
      window.clearInterval(timer);
    };
  }, [available, busy, onGuardRoute, guardAutoUpdateIdleMinutes]);
}
