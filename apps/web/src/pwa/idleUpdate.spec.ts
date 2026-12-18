/**
 * @file pwa/idleUpdate.spec.ts
 * @module web/pwa
 *
 * When may the app reload into a waiting update by itself (SYSTEM_DESIGN §9.2)? On any screen,
 * when the app is in the background or after the idle time; never during a form, never when
 * switched off.
 */
import { describe, expect, it } from 'vitest';
import { shouldAutoApplyUpdate, type AutoUpdateState } from './idleUpdate';

const READY: AutoUpdateState = {
  updateAvailable: true,
  formInProgress: false,
  pageHidden: false,
  idleMs: 2 * 60_000,
  idleMinutes: 2,
};

describe('shouldAutoApplyUpdate', () => {
  it('applies after the idle time', () => {
    expect(shouldAutoApplyUpdate(READY)).toBe(true);
  });
  it('applies at once when the app is in the background, even if just used', () => {
    expect(shouldAutoApplyUpdate({ ...READY, pageHidden: true, idleMs: 0 })).toBe(true);
  });
  it.each([
    ['no update waiting', { updateAvailable: false }],
    ['a form is in progress', { formInProgress: true }],
    ['a form is in progress, even in the background', { formInProgress: true, pageHidden: true }],
    ['someone touched it a moment ago', { idleMs: 119_000 }],
    ['switched off in the config', { idleMinutes: 0, pageHidden: true }],
  ])('does not apply when %s', (_name, patch) => {
    expect(shouldAutoApplyUpdate({ ...READY, ...patch })).toBe(false);
  });
});
