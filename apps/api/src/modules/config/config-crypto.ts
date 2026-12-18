/**
 * @file config-crypto.ts
 * @module config
 *
 * Encryption at rest of sensitive config values (registry `sensitive: true`, SYSTEM_DESIGN §5.4
 * "Channels … credentials (encrypted)", ADR-029/ADR-032). AES-256-GCM with the env key
 * `CONFIG_ENCRYPTION_KEY` (32 random bytes as hex; never in the DB, never logged).
 *
 * Stored format (`config_entries.value_enc`): iv (12 bytes) ‖ auth tag (16 bytes) ‖ ciphertext of
 * the value's JSON text. The additional authenticated data binds the ciphertext to its row
 * (`tenant|key|scopeType|scopeId`), so a ciphertext copied to another tenant, key or scope fails
 * to decrypt instead of silently becoming that row's secret.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Thrown when a stored secret cannot be decrypted (wrong key, tampering, moved ciphertext). */
export class ConfigDecryptError extends Error {
  /** @param message - Description without any value. */
  constructor(message = 'Config value could not be decrypted') {
    super(message);
    this.name = 'ConfigDecryptError';
  }
}

/**
 * The AAD of one row.
 *
 * @returns `tenant|key|scopeType|scopeId`, lower-cased ids.
 */
export function configAad(
  tenantId: string,
  key: string,
  scopeType: string,
  scopeId: string,
): string {
  return `${tenantId.toLowerCase()}|${key}|${scopeType}|${scopeId.toLowerCase()}`;
}

/** AES-256-GCM sealing of JSON values. */
export class ConfigCrypto {
  private readonly key: Buffer;

  /**
   * @param hexKey - 64 hex characters (validated by the env schema).
   * @throws Error when the key is not 32 bytes.
   */
  constructor(hexKey: string) {
    this.key = Buffer.from(hexKey, 'hex');
    if (this.key.length !== 32) throw new Error('CONFIG_ENCRYPTION_KEY must be 32 bytes');
  }

  /**
   * Encrypts a JSON value.
   *
   * @param value - Any JSON-serialisable value.
   * @param aad   - Row binding from {@link configAad}.
   * @returns iv ‖ tag ‖ ciphertext.
   */
  encrypt(value: unknown, aad: string): Uint8Array<ArrayBuffer> {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    const out = new Uint8Array(new ArrayBuffer(IV_BYTES + TAG_BYTES + data.length));
    out.set(iv, 0);
    out.set(cipher.getAuthTag(), IV_BYTES);
    out.set(data, IV_BYTES + TAG_BYTES);
    return out;
  }

  /**
   * Decrypts a value sealed by {@link encrypt}.
   *
   * @param sealed - iv ‖ tag ‖ ciphertext.
   * @param aad    - The same row binding used to encrypt.
   * @returns The JSON value.
   * @throws ConfigDecryptError on any failure (the cause is not exposed).
   */
  decrypt(sealed: Uint8Array, aad: string): unknown {
    try {
      const buf = Buffer.from(sealed);
      if (buf.length < IV_BYTES + TAG_BYTES) throw new Error('short');
      const decipher = createDecipheriv('aes-256-gcm', this.key, buf.subarray(0, IV_BYTES));
      decipher.setAAD(Buffer.from(aad, 'utf8'));
      decipher.setAuthTag(buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
      const text = Buffer.concat([
        decipher.update(buf.subarray(IV_BYTES + TAG_BYTES)),
        decipher.final(),
      ]).toString('utf8');
      return JSON.parse(text) as unknown;
    } catch {
      throw new ConfigDecryptError();
    }
  }
}
