/**
 * @file credentials.ts
 * @module auth
 *
 * Secret handling for authentication:
 *   - {@link PasswordHasher}: argon2id verification of passwords and PINs. Unknown accounts and
 *     accounts without a password/PIN are verified against a dummy hash, so the response time
 *     doesn't reveal whether an account exists (constant-time behaviour, §10).
 *   - {@link RefreshTokenCrypto}: opaque refresh tokens (256 random bits). Only an HMAC-SHA256
 *     of the token, keyed with JWT_REFRESH_SECRET, is stored (`refresh_tokens.token_hash`), so a
 *     database leak alone does not yield usable tokens.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import argon2 from 'argon2';
import { APP_ENV, type AppEnv } from '../../common/config/env.js';
import { ARGON2_OPTIONS } from './auth.constants.js';

/** argon2id verify with a dummy-hash fallback. */
@Injectable()
export class PasswordHasher implements OnModuleInit {
  private dummyHash: string | undefined;

  /** Computes the dummy hash once at startup (same parameters as real hashes). */
  async onModuleInit(): Promise<void> {
    await this.getDummyHash();
  }

  /**
   * Hashes a new password or PIN.
   *
   * @param plain - The secret.
   * @returns The argon2id hash string (embeds its parameters and salt).
   */
  hash(plain: string): Promise<string> {
    return argon2.hash(plain, ARGON2_OPTIONS);
  }

  /**
   * Verifies a secret. With no stored hash it still runs a full argon2 verification against
   * the dummy hash and returns false, so "no such account" and "wrong password" take the same
   * time.
   *
   * @param hash  - Stored hash, or null when the account (or this login method) doesn't exist.
   * @param plain - The secret the user typed.
   * @returns True only when `hash` is set and matches.
   */
  async verify(hash: string | null, plain: string): Promise<boolean> {
    if (!hash) {
      await this.safeVerify(await this.getDummyHash(), plain);
      return false;
    }
    return this.safeVerify(hash, plain);
  }

  private async safeVerify(hash: string, plain: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, plain);
    } catch {
      // A malformed stored hash must not turn into a 500 that tells the caller the account exists.
      return false;
    }
  }

  private async getDummyHash(): Promise<string> {
    this.dummyHash ??= await argon2.hash(randomBytes(32).toString('hex'), ARGON2_OPTIONS);
    return this.dummyHash;
  }
}

/** A freshly generated refresh token: the raw value (cookie) and its stored hash. */
export interface NewRefreshToken {
  raw: string;
  hash: string;
}

/** Generates and hashes opaque refresh tokens. */
@Injectable()
export class RefreshTokenCrypto {
  /** @param env - Provides JWT_REFRESH_SECRET (the HMAC key). */
  constructor(@Inject(APP_ENV) private readonly env: AppEnv) {}

  /** @returns A new 256-bit token (base64url) and its hash. */
  generate(): NewRefreshToken {
    const raw = randomBytes(32).toString('base64url');
    return { raw, hash: this.hash(raw) };
  }

  /**
   * The token that replaces `raw` on rotation. Deterministic (HMAC of the presented token under
   * a key derived from JWT_REFRESH_SECRET) so that a request presenting the same token again
   * within the grace window (lost response, two tabs refreshing at once) gets the very same
   * successor instead of a sibling, and every client ends up with one identical cookie
   * (ADR-019). Only the server can compute it: it needs the secret AND the raw predecessor,
   * which is never stored.
   *
   * @param raw - The token being rotated (from the cookie).
   * @returns The successor's raw value (base64url, 256 bits) and its stored hash.
   */
  successorOf(raw: string): NewRefreshToken {
    const key = createHmac('sha256', Buffer.from(this.env.JWT_REFRESH_SECRET, 'hex'))
      .update('eg.refresh.successor', 'utf8')
      .digest();
    const next = createHmac('sha256', key).update(raw, 'utf8').digest('base64url');
    return { raw: next, hash: this.hash(next) };
  }

  /**
   * @param raw - Token from the cookie.
   * @returns Lowercase hex HMAC-SHA256, as stored in `refresh_tokens.token_hash`.
   */
  hash(raw: string): string {
    return createHmac('sha256', Buffer.from(this.env.JWT_REFRESH_SECRET, 'hex'))
      .update(raw, 'utf8')
      .digest('hex');
  }
}
