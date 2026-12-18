/**
 * @file auth-config-defaults.spec.ts
 * @module auth
 *
 * Guards the ADR-032 move of the auth constants to the config registry: the registry defaults
 * must equal the documented constants, so a tenant without overrides behaves exactly as before.
 */
import { getConfigDefinition } from '@entrygate/shared';
import { describe, expect, it } from 'vitest';
import { LOCKOUT_POLICY, REFRESH_TOKEN_TTL_DAYS } from './auth.constants.js';

describe('auth registry defaults', () => {
  it('match the auth constants', () => {
    expect(getConfigDefinition('auth.lockout.maxAttempts').default).toBe(
      LOCKOUT_POLICY.maxAttempts,
    );
    expect(getConfigDefinition('auth.lockout.minutes').default).toBe(LOCKOUT_POLICY.lockMinutes);
    expect(getConfigDefinition('auth.sessionDays').default).toBe(REFRESH_TOKEN_TTL_DAYS);
  });
});
