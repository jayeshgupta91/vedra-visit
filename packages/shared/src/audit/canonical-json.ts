/**
 * @file audit/canonical-json.ts
 * @module shared/audit
 *
 * Canonical JSON and the audit hash-chain input (SYSTEM_DESIGN §11.3, §11.6).
 *
 * Every audit record is hashed as `SHA-256(prev_hash ‖ canonical_json(record))`. "Canonical"
 * means the same logical value always produces the same bytes, whatever the key order the
 * object was built with and whatever Postgres `jsonb` did to it (jsonb re-orders keys and drops
 * whitespace). So: object keys are sorted, `undefined` members are dropped, Dates become ISO
 * strings and bigints become decimal strings.
 *
 * Strings (values and keys) are also made Postgres-safe with {@link toStoredText} (review #7,
 * ADR-030): a lone UTF-16 surrogate would be rewritten to U+FFFD on the way into Postgres (so the
 * stored row no longer hashes to what was hashed: a false BROKEN chain, forever), and U+0000 is
 * refused by both `text` and `jsonb` (a 500 that loses the audit row). Both become U+FFFD before
 * hashing, so what is hashed is exactly what is stored. For every string that was storable
 * before this rule the function is the identity, so existing hashes stay valid.
 *
 * This file is pure (no Node or DOM APIs) so the API, the web app's integrity screen and tests
 * can all rebuild the exact hash input. The SHA-256 itself is done by the caller: Node uses
 * `node:crypto` (apps/api/src/modules/audit/audit-chain.ts), a browser can use SubtleCrypto.
 */

/** A JSON value after normalisation (what is stored in jsonb and what is hashed). */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** The Unicode replacement character, written instead of unstorable code units. */
const REPLACEMENT_CHAR = '\uFFFD';

/**
 * A lone high surrogate (not followed by a low one), a lone low surrogate (not preceded by a
 * high one), or NUL. The lookbehind is safe: every supported runtime (Node 22+, evergreen
 * browsers) has it.
 */
const UNSTORABLE_SOURCE = String.raw`[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|\u0000`;
/** Non-global copy for the stateless fast-path test (a /g regex keeps `lastIndex`). */
const HAS_UNSTORABLE_TEXT = new RegExp(UNSTORABLE_SOURCE);
const UNSTORABLE_TEXT = new RegExp(UNSTORABLE_SOURCE, 'g');

/**
 * Makes a string storable in Postgres unchanged: lone surrogates become U+FFFD (what
 * `String.prototype.toWellFormed()` does; written out because the shared lib targets ES2023) and
 * NUL (U+0000), which Postgres `text`/`jsonb` refuse, becomes U+FFFD too. A replacement rather
 * than removal keeps a visible trace that something was there. Well-formed, NUL-free strings
 * (everything that could be stored before) are returned unchanged.
 *
 * @param value - Any string.
 * @returns The string as it will be stored (and hashed).
 */
export function toStoredText(value: string): string {
  // Fast path: almost every audit string is plain text.
  if (!HAS_UNSTORABLE_TEXT.test(value)) return value;
  return value.replace(UNSTORABLE_TEXT, REPLACEMENT_CHAR);
}

/**
 * Converts a value into plain JSON the same way {@link canonicalJson} sees it: Dates → ISO
 * strings, bigints → decimal strings, `undefined` object members dropped (and `undefined`
 * array items → null, like `JSON.stringify`), strings and keys passed through
 * {@link toStoredText}. Store this normalised value in jsonb, so what is read back hashes to
 * exactly what was hashed at write time.
 *
 * @param value - Any JSON-like value.
 * @returns The normalised JSON value.
 * @throws TypeError for values JSON cannot represent (functions, symbols, NaN, Infinity,
 *         class instances other than Date).
 */
export function toJsonValue(value: unknown): JsonValue {
  if (value === null || value === undefined) return null;
  switch (typeof value) {
    case 'string':
      return toStoredText(value);
    case 'boolean':
      return value;
    case 'number':
      // NaN/Infinity would silently become null in JSON.stringify and break the hash later.
      if (!Number.isFinite(value)) throw new TypeError('Non-finite number in audit JSON');
      // -0 and 0 are the same JSON number.
      return value === 0 ? 0 : value;
    case 'bigint':
      return value.toString();
    case 'object': {
      if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) throw new TypeError('Invalid Date in audit JSON');
        return value.toISOString();
      }
      if (Array.isArray(value)) return value.map((item) => toJsonValue(item));
      const proto: unknown = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        throw new TypeError('Only plain objects can be stored in audit JSON');
      }
      const out: { [key: string]: JsonValue } = {};
      for (const [key, member] of Object.entries(value)) {
        // Keys are stored in jsonb too. Two keys that differ only in unstorable characters
        // collapse into one (the later wins), exactly as they would in the stored jsonb.
        if (member !== undefined) out[toStoredText(key)] = toJsonValue(member);
      }
      return out;
    }
    default:
      throw new TypeError(`Cannot store a ${typeof value} in audit JSON`);
  }
}

/**
 * Serialises a value as canonical JSON: no whitespace, object keys sorted by UTF-16 code unit
 * (JavaScript's default sort), values normalised by {@link toJsonValue}.
 *
 * @param value - Any JSON-like value.
 * @returns The canonical JSON text.
 * @throws TypeError for values JSON cannot represent.
 */
export function canonicalJson(value: unknown): string {
  return serialise(toJsonValue(value));
}

function serialise(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(serialise).join(',')}]`;
  const keys = Object.keys(value).sort();
  // `value[k]` is always defined here: toJsonValue already dropped undefined members.
  return `{${keys.map((k) => `${JSON.stringify(k)}:${serialise(value[k] as JsonValue)}`).join(',')}}`;
}

/**
 * The audit record fields covered by the hash (SYSTEM_DESIGN §11.2). Every field is present
 * (null when empty) so that adding a value later can't collide with a record that lacked it.
 * `seq` is a decimal string because it is a Postgres bigint; `at` is an ISO-8601 UTC string
 * with millisecond precision (the column is `timestamptz(3)`).
 *
 * The database `id` (bigserial) and `prev_hash`/`hash` themselves are not part of the record:
 * `id` is assigned by Postgres after hashing, and the hashes are the chain links.
 */
export interface AuditHashRecord {
  tenantId: string;
  seq: string;
  at: string;
  requestId: string | null;
  actorType: string;
  actorUserId: string | null;
  actorName: string | null;
  actorRole: string | null;
  siteId: string | null;
  gateId: string | null;
  ip: string | null;
  userAgent: string | null;
  deviceId: string | null;
  category: string;
  action: string;
  entity: string | null;
  entityId: string | null;
  entityLabel: string | null;
  outcome: string;
  reason: string | null;
  changes: JsonValue;
  meta: JsonValue;
}

/**
 * Builds the exact text that is SHA-256-hashed for one audit record:
 * `prev_hash ‖ canonical_json(record)`. The previous hash is always 64 hex characters or empty
 * (first record of a tenant), so plain concatenation is unambiguous.
 *
 * @param prevHash - Hash of the tenant's previous record, or null for `seq` 1.
 * @param record   - The record fields.
 * @returns The UTF-8 text to hash.
 */
export function auditHashInput(prevHash: string | null, record: AuditHashRecord): string {
  return `${prevHash ?? ''}${canonicalJson(record)}`;
}

/** Placeholder written into audit `changes` instead of a personal-data value (§11.4). */
export const AUDIT_CHANGED = '[changed]';
/** Placeholder written into audit `changes` instead of a secret (password hash, token, key). */
export const AUDIT_REDACTED = '[redacted]';
