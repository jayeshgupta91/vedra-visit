/**
 * @file test/setup.ts
 * @module web/test
 *
 * Vitest setup for jsdom: Testing Library cleanup, jest-dom matchers and the browser APIs that
 * jsdom lacks but Ant Design uses (matchMedia, ResizeObserver, scrollTo).
 */
import * as matchers from '@testing-library/jest-dom/matchers';
import { cleanup, configure } from '@testing-library/react';
import { afterEach, expect, vi } from 'vitest';
// The lazy screen labels are registered by routes in the app; component tests need them too.
import '@/i18n/screens';
import '@/i18n/admin7';

// Registered explicitly (not via '@testing-library/jest-dom/vitest') so the matchers attach to
// the same `expect` instance the tests use. Types come from tsconfig "types".
expect.extend(matchers);

// Routes and pages are lazy chunks: the first import of antd in a worker can take seconds.
configure({ asyncUtilTimeout: 10_000 });

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }),
});

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver = ResizeObserverStub;

window.scrollTo = vi.fn();
