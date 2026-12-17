/**
 * @file api/mockHint.ts
 * @module web/api
 *
 * Holds the "demo mode" hint text that the login page shows. It is empty in every real build; the
 * dev-only mock API fills it in at start-up. Keeping the text here (instead of in the label
 * dictionary) means the demo credentials never end up in a production bundle.
 */
import { createStore, useStore } from '@/pwa/store';

const hint = createStore<string | null>(null);

/** Sets the hint (called by the mock API installer only). */
export function setMockHint(text: string | null): void {
  hint.set(text);
}

/** The demo-mode hint, or null when running against the real API. */
export function useMockHint(): string | null {
  return useStore(hint);
}
