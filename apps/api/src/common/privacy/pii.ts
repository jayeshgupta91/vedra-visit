/**
 * @file pii.ts
 * @module common/privacy
 *
 * Small, pure helpers that keep personal data out of storage, lists and exports
 * (CLAUDE.md rule 5, SYSTEM_DESIGN §5.3, §11.4):
 *   - {@link maskMobile}: `98xxxxxx21` for lists, badges, host picker and Excel exports;
 *   - {@link maskIdNumber} / {@link hashIdNumber}: ID numbers (Aadhaar, PAN…) are stored only as
 *     the last 4 characters plus an HMAC for watchlist matching (db-engineer decision, D1);
 *   - {@link newQrToken}: the opaque random token printed as the badge QR;
 *   - {@link redactLogText}: strips emails and long numbers from error text before logging.
 * The masking and hashing schemes MUST stay identical to prisma/seed-visits.ts.
 */
import { createHmac, randomBytes } from 'node:crypto';

/**
 * Masks a phone number for display: first 2 and last 2 digits visible.
 *
 * @param mobile - A phone number (any length), or null.
 * @returns e.g. `98xxxxxx21`; short values are fully masked; null stays null.
 */
export function maskMobile(mobile: string | null | undefined): string | null {
  if (!mobile) return null;
  if (mobile.length <= 4) return 'x'.repeat(mobile.length);
  return `${mobile.slice(0, 2)}${'x'.repeat(mobile.length - 4)}${mobile.slice(-2)}`;
}

/**
 * Normalises an ID number before hashing: upper case, spaces and dashes removed, so
 * `abcde 1234-f` and `ABCDE1234F` match the same watchlist entry.
 *
 * @param id - Raw ID number as typed.
 * @returns The normalised value.
 */
export function normaliseIdNumber(id: string): string {
  return id.toUpperCase().replace(/[\s-]/g, '');
}

/**
 * Masks an ID number to its last 4 characters (same scheme as the seed).
 *
 * @param id - Raw ID number.
 * @returns e.g. `XXXXXXXX1234`.
 */
export function maskIdNumber(id: string): string {
  const n = normaliseIdNumber(id);
  return 'X'.repeat(Math.max(0, n.length - 4)) + n.slice(-4);
}

/**
 * HMAC-SHA256 of the normalised ID number. A keyed hash (not plain SHA-256) because ID numbers
 * have little entropy: without the key, a leaked hash could be brute-forced back to the number.
 *
 * @param key - ID_HASH_KEY (64 hex chars), used as the HMAC key string like the seed does.
 * @param id  - Raw ID number.
 * @returns Lower-case hex digest.
 */
export function hashIdNumber(key: string, id: string): string {
  return createHmac('sha256', key).update(normaliseIdNumber(id)).digest('hex');
}

/**
 * A new badge QR token: 144 random bits, base64url (24 chars). Random rather than derived from
 * the visit id, so a badge photo can't be used to guess other visits' tokens.
 *
 * @returns The token.
 */
export function newQrToken(): string {
  return randomBytes(18).toString('base64url');
}

/** Emails, digit runs of 6+ (mobiles, ID numbers; separators allowed) and quoted SQL values. */
const LOG_EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// Not inside a word or id (lookarounds), so UUIDs and hex hashes in the message stay readable.
const LOG_DIGITS = /(?<![\w-])\+?\d[\d\s-]{4,}\d(?![\w-])/g;

/**
 * Removes likely personal data from free text before it is written to a log line
 * (SECURITY_PLAN A10, CLAUDE.md rule 5). Error messages from the database driver or Prisma can
 * quote the offending value, e.g. a duplicate mobile number or email; PM2 keeps logs as plain
 * files. Emails become `[email]`, runs of 6 or more digits (with spaces or dashes) become
 * `[number]`. Short numbers (line numbers, ports, status codes) are kept.
 *
 * @param text - A message or stack trace.
 * @returns The text with emails and long numbers replaced.
 */
export function redactLogText(text: string): string {
  return text.replace(LOG_EMAIL, '[email]').replace(LOG_DIGITS, (m) => {
    const digits = m.replace(/\D/g, '');
    return digits.length >= 6 ? '[number]' : m;
  });
}
