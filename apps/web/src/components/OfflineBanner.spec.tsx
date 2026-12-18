/**
 * @file components/OfflineBanner.spec.tsx
 * @module web/components
 *
 * The offline banner: shown while the browser has no network, replaced by a short "back online"
 * confirmation when the connection returns, and hidden again afterwards.
 */
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OfflineBanner } from './OfflineBanner';

/** Sets `navigator.onLine` for one test (jsdom always reports online by default). */
function setOnline(value: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => value });
}

beforeEach(() => setOnline(true));
afterEach(() => setOnline(true));

describe('OfflineBanner', () => {
  it('shows nothing while online', () => {
    render(<OfflineBanner />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says that nothing can be saved while offline', () => {
    setOnline(false);
    render(<OfflineBanner />);
    expect(screen.getByRole('status').textContent).toMatch(/Nothing can be saved or sent/);
  });

  it('confirms the connection is back, then hides itself', async () => {
    setOnline(false);
    render(<OfflineBanner />);

    act(() => {
      setOnline(true);
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.getByRole('status').textContent).toMatch(/Back online/);

    // Hidden again after the confirmation time (4 s); the timer is real here, so wait for it.
    await act(() => new Promise((resolve) => setTimeout(resolve, 4200)));
    expect(screen.queryByRole('status')).toBeNull();
  }, 10_000);
});
