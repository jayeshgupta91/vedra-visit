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
    // Review n7: loopback unless set otherwise.
    expect(env.API_HOST).toBe('127.0.0.1');
  });

  it('accepts an API_HOST address and rejects garbage', () => {
    expect(parseEnv({ ...valid, API_HOST: '0.0.0.0' }).API_HOST).toBe('0.0.0.0');
    expect(parseEnv({ ...valid, API_HOST: '::' }).API_HOST).toBe('::');
    expect(() => parseEnv({ ...valid, API_HOST: 'http://x/' })).toThrow(/API_HOST/);
    expect(() => parseEnv({ ...valid, API_HOST: '' })).toThrow(/API_HOST/);
  });

  it('defaults and validates the scheduler and archive settings (ADR-034)', () => {
    const env = parseEnv(valid);
    expect(env.SCHEDULER_ENABLED).toBe(true);
    expect(env.SCHEDULER_POLL_SECONDS).toBe(15);
    expect(env.AUDIT_ARCHIVE_KEY).toBe('');
    expect(parseEnv({ ...valid, SCHEDULER_ENABLED: 'false' }).SCHEDULER_ENABLED).toBe(false);
    expect(() => parseEnv({ ...valid, SCHEDULER_POLL_SECONDS: '1' })).toThrow(
      /SCHEDULER_POLL_SECONDS/,
    );
    expect(() => parseEnv({ ...valid, AUDIT_ARCHIVE_KEY: 'nothex' })).toThrow(/AUDIT_ARCHIVE_KEY/);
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

  it('defaults the general API rate limits (A1)', () => {
    const env = parseEnv(valid);
    expect(env.RATE_LIMIT_IP_PER_MIN).toBe(1200);
    expect(env.RATE_LIMIT_USER_PER_MIN).toBe(600);
    expect(() => parseEnv({ ...valid, RATE_LIMIT_IP_PER_MIN: '0' })).toThrow(
      /RATE_LIMIT_IP_PER_MIN/,
    );
  });
});

describe('parseEnv in production (SECURITY_PLAN A9)', () => {
  const hex = (c: string) => c.repeat(64);
  const prod = {
    ...valid,
    NODE_ENV: 'production',
    WEB_ORIGIN: 'https://visit.example.com',
    PUBLIC_WEB_URL: 'https://visit.example.com',
    JWT_ACCESS_SECRET: hex('1'),
    JWT_REFRESH_SECRET: hex('2'),
    ID_HASH_KEY: hex('3'),
    CONFIG_ENCRYPTION_KEY: hex('4'),
  };

  it('accepts distinct secrets, https origins and a loopback API_HOST', () => {
    expect(parseEnv(prod).NODE_ENV).toBe('production');
  });

  it('refuses a secret reused for two purposes, naming both but not the value', () => {
    try {
      parseEnv({ ...prod, JWT_REFRESH_SECRET: hex('1') });
      expect.unreachable('parseEnv should have thrown');
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain('JWT_REFRESH_SECRET');
      expect(message).toContain('JWT_ACCESS_SECRET');
      expect(message).not.toContain(hex('1'));
    }
    expect(() => parseEnv({ ...prod, AUDIT_ARCHIVE_KEY: hex('3').toUpperCase() })).toThrow(
      /AUDIT_ARCHIVE_KEY/,
    );
  });

  it('refuses plain-http origins', () => {
    expect(() => parseEnv({ ...prod, WEB_ORIGIN: 'http://visit.example.com' })).toThrow(
      /WEB_ORIGIN/,
    );
    expect(() => parseEnv({ ...prod, PUBLIC_WEB_URL: 'http://visit.example.com' })).toThrow(
      /PUBLIC_WEB_URL/,
    );
  });

  it('refuses a public API_HOST unless explicitly allowed', () => {
    expect(() => parseEnv({ ...prod, API_HOST: '0.0.0.0' })).toThrow(/API_HOST/);
    expect(parseEnv({ ...prod, API_HOST: '0.0.0.0', API_HOST_PUBLIC_OK: 'true' }).API_HOST).toBe(
      '0.0.0.0',
    );
    expect(parseEnv({ ...prod, API_HOST: '::1' }).API_HOST).toBe('::1');
  });

  it('keeps development lenient (same key everywhere, http origin)', () => {
    expect(parseEnv(valid).NODE_ENV).toBe('development');
  });
});
