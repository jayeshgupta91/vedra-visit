/**
 * @file env.spec.ts
 * @module common/config
 *
 * Tests environment validation: defaults apply, bad values are rejected, and the error message
 * names the variable but never echoes its value (secrets must not reach logs).
 */
import { describe, expect, it } from 'vitest';
import { EnvValidationError, parseEnv } from './env.js';

const KEY = 'a'.repeat(64);
const valid = {
  WEB_ORIGIN: 'http://localhost:5173',
  PUBLIC_WEB_URL: 'http://localhost:5173',
  DATABASE_URL: 'postgresql://entrygate_app:pw@localhost:5432/entrygate',
  JWT_ACCESS_SECRET: KEY,
  JWT_REFRESH_SECRET: KEY,
  ID_HASH_KEY: KEY,
  CONFIG_ENCRYPTION_KEY: KEY,
};

describe('parseEnv', () => {
  it('applies defaults', () => {
    const env = parseEnv(valid);
    expect(env.API_PORT).toBe(4100);
    expect(env.NODE_ENV).toBe('development');
    expect(env.DB_POOL_MAX).toBe(10);
  });

  it('coerces the port from a string', () => {
    expect(parseEnv({ ...valid, API_PORT: '5000' }).API_PORT).toBe(5000);
  });

  it('rejects a weak secret without leaking its value', () => {
    const secret = 'short-secret-value';
    try {
      parseEnv({ ...valid, JWT_ACCESS_SECRET: secret });
      expect.unreachable('parseEnv should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(EnvValidationError);
      const message = (err as Error).message;
      expect(message).toContain('JWT_ACCESS_SECRET');
      expect(message).not.toContain(secret);
    }
  });

  it('rejects a non-postgres database URL and a missing origin', () => {
    expect(() =>
      parseEnv({ ...valid, DATABASE_URL: 'mysql://x@localhost/db', WEB_ORIGIN: undefined }),
    ).toThrow(/DATABASE_URL[\s\S]*WEB_ORIGIN|WEB_ORIGIN[\s\S]*DATABASE_URL/);
  });
});
