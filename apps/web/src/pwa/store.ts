/**
 * @file pwa/store.ts
 * @module web/pwa
 *
 * A tiny external-store helper (`useSyncExternalStore`) for browser-level state that lives
 * outside React: online status, the install prompt event, "update waiting", forms in progress.
 */
import { useSyncExternalStore } from 'react';

/** A subscribable value holder. */
export interface Store<T> {
  /** Current value. */
  get: () => T;
  /** Replaces the value and notifies subscribers (no-op when unchanged). */
  set: (value: T) => void;
  /** Subscribes; returns an unsubscribe function. */
  subscribe: (listener: () => void) => () => void;
}

/**
 * Creates a store.
 *
 * @param initial - Initial value.
 */
export function createStore<T>(initial: T): Store<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next) => {
      if (Object.is(next, value)) return;
      value = next;
      listeners.forEach((l) => l());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Reads a store inside a component and re-renders when it changes. */
export function useStore<T>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
