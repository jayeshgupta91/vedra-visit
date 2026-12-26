/**
 * @file pwa/busy.ts
 * @module web/pwa
 *
 * Tracks whether the user is in the middle of a form. The "Update available" prompt only lets
 * the user reload when nothing is in progress, so a new version never throws away a half-filled
 * check-in (SYSTEM_DESIGN §9.2 "no forced reload mid check-in").
 * The check-in runner, the editors and the dialogs with typed text call `useFormInProgress(isDirty)`
 * or `useUnsavedChanges(values)`, so the automatic reload (idleUpdate.ts) never discards work.
 */
import { useEffect, useId, useState } from 'react';
import { createStore, useStore } from './store';

const busyIds = createStore<ReadonlySet<string>>(new Set());

/**
 * Marks the calling component's form as in progress while `active` is true.
 *
 * @param active - True while the form has unsaved input.
 */
export function useFormInProgress(active: boolean): void {
  const id = useId();
  useEffect(() => {
    if (!active) return;
    busyIds.set(new Set(busyIds.get()).add(id));
    return () => {
      const next = new Set(busyIds.get());
      next.delete(id);
      busyIds.set(next);
    };
  }, [active, id]);
}

/**
 * Marks the calling form as in progress while its values differ from the saved ones.
 *
 * @param values - What is on screen (JSON-serialisable).
 * @param saved - What is saved; by default the values the form opened with (a form that closes,
 *   or is remounted, when it is saved).
 */
export function useUnsavedChanges(values: unknown, saved?: unknown): void {
  const [opened] = useState(values);
  useFormInProgress(JSON.stringify(values) !== JSON.stringify(saved ?? opened));
}

/** True while any form is in progress. */
export function useAnyFormInProgress(): boolean {
  return useStore(busyIds).size > 0;
}
