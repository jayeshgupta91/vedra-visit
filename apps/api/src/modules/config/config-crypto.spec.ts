/**
 * @file config-crypto.spec.ts
 * @module config
 *
 * Unit tests of the AES-256-GCM sealing of sensitive config values: round trip, row binding
 * (AAD), tamper detection, and that the plaintext never appears in the stored bytes.
 */
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ConfigCrypto, ConfigDecryptError, configAad } from './config-crypto.js';

const crypto = new ConfigCrypto(randomBytes(32).toString('hex'));
const aad = configAad('T-1', 'integrations.webhookSigningSecret', 'TENANT', 'T-1');

describe('ConfigCrypto', () => {
  it('round-trips JSON values', () => {
    for (const value of ['s3cret-value-123456', 42, { a: [1, 2] }, null]) {
      expect(crypto.decrypt(crypto.encrypt(value, aad), aad)).toEqual(value);
    }
  });

  it('never stores the plaintext and uses a fresh IV each time', () => {
    const a = crypto.encrypt('very-secret-text-1', aad);
    const b = crypto.encrypt('very-secret-text-1', aad);
    expect(Buffer.from(a).toString('utf8')).not.toContain('very-secret');
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
  });

  it('refuses a ciphertext moved to another row (AAD) or tampered with', () => {
    const sealed = crypto.encrypt('x-secret', aad);
    const other = configAad('T-2', 'integrations.webhookSigningSecret', 'TENANT', 'T-2');
    expect(() => crypto.decrypt(sealed, other)).toThrow(ConfigDecryptError);
    const bad = Uint8Array.from(sealed);
    bad[bad.length - 1] = (bad[bad.length - 1] ?? 0) ^ 1;
    expect(() => crypto.decrypt(bad, aad)).toThrow(ConfigDecryptError);
    expect(() => crypto.decrypt(new Uint8Array(5), aad)).toThrow(ConfigDecryptError);
  });

  it('refuses another key', () => {
    const other = new ConfigCrypto(randomBytes(32).toString('hex'));
    expect(() => other.decrypt(crypto.encrypt('k', aad), aad)).toThrow(ConfigDecryptError);
  });

  it('binds ids case-insensitively', () => {
    expect(configAad('ABC', 'k.x', 'SITE', 'DEF')).toBe(configAad('abc', 'k.x', 'SITE', 'def'));
  });

  it('rejects a short key', () => {
    expect(() => new ConfigCrypto('abcd')).toThrow();
  });
});
