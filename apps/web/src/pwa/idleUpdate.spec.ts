/**
 * @file pwa/idleUpdate.spec.ts
 * @module web/pwa
 *
 * When may a guard tablet reload into a waiting update (SYSTEM_DESIGN §9.2)? Only on guard
 * screens, only after the idle time, never during a check-in, never when switched off.
 */
import { describe, expect, it } from 'vitest';
import { shouldAutoApplyUpdate, type AutoUpdateState } from './idleUpdate';

const READY: AutoUpdateState = {
  updateAvailable: true,
  formInProgress: false,
  onGuardRoute: true,
  idleMs: 2 * 60_000,
  idleMinutes: 2,
};

describe('shouldAutoApplyUpdate', () => {
  it('applies after the idle time on a guard screen', () => {
    expect(shouldAutoApplyUpdate(READY)).toBe(true);
  });
  it.each([
    ['no update waiting', { updateAvailable: false }],
    ['a check-in is in progress', { formInProgress: true }],
    ['not a guard screen (a host or admin is using it)', { onGuardRoute: false }],
    ['someone touched it a moment ago', { idleMs: 119_000 }],
    ['switched off in the config', { idleMinutes: 0 }],
  ])('does not apply when %s', (_name, patch) => {
    expect(shouldAutoApplyUpdate({ ...READY, ...patch })).toBe(false);
  });
});
