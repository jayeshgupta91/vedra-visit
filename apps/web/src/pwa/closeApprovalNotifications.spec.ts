/**
 * @file pwa/closeApprovalNotifications.spec.ts
 * @module web/pwa
 *
 * Unit test: only approval notifications of visits that are no longer waiting are closed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeStaleApprovalNotifications } from './closeApprovalNotifications';

afterEach(() => Reflect.deleteProperty(navigator, 'serviceWorker'));

describe('closeStaleApprovalNotifications', () => {
  it('returns 0 without a service worker', async () => {
    expect(await closeStaleApprovalNotifications(new Set())).toBe(0);
  });
  it('closes the answered ones and keeps the waiting and unrelated ones', async () => {
    const mk = (tag: string) => ({ tag, close: vi.fn() });
    const shown = [mk('approval:a'), mk('approval:b'), mk('other')];
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: () => Promise.resolve({ getNotifications: () => Promise.resolve(shown) }),
      },
    });
    expect(await closeStaleApprovalNotifications(new Set(['a']))).toBe(1);
    expect(shown[0]?.close).not.toHaveBeenCalled();
    expect(shown[1]?.close).toHaveBeenCalled();
    expect(shown[2]?.close).not.toHaveBeenCalled();
  });
});
