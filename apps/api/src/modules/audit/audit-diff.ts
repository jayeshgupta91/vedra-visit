/**
 * @file audit-diff.ts
 * @module audit
 *
 * Builds the field-level `changes` of an audit record (SYSTEM_DESIGN §11.2) and keeps personal
 * data and secrets out of it (§11.4, CLAUDE.md rule 5):
 *   - `redact` fields (personal data: name, mobile, email…) are recorded as `"[changed]"`;
 *   - secret fields (password/PIN hashes, tokens, keys) are always `"[redacted]"`, whether or
 *     not the caller lists them;
 *   - `null` stays `null`, so "phone added" / "PIN removed" remain visible without the value.
 *
 * {@link redactSecrets} is the safety net AuditService applies to every `changes`/`meta` it
 * writes, in case a caller forgets.
 *
 * TODO(step-2): the automatic Prisma extension of §11.6 (before/after capture for admin CRUD)
 * will call `diff()`; it is not wired yet because step 1 has no admin CRUD endpoints.
 */
import {
  AUDIT_CHANGED,
  AUDIT_REDACTED,
  type JsonValue,
  canonicalJson,
  toJsonValue,
} from '@entrygate/shared';

/** One changed field: `{ field, from, to }`. */
export interface AuditChange {
  field: string;
  from: JsonValue;
  to: JsonValue;
}

/** Options of {@link diff}. */
export interface DiffOptions {
  /** Personal-data fields: values become `"[changed]"`. */
  redact?: readonly string[];
  /** Extra secret fields: values become `"[redacted]"` (added to the built-in list). */
  secret?: readonly string[];
  /** Fields to leave out (added to the built-in list). */
  ignore?: readonly string[];
}

/** Fields that are never written with their value, in any entity. */
export const ALWAYS_SECRET_FIELDS: readonly string[] = [
  'password',
  'passwordHash',
  'pin',
  'pinHash',
  'token',
  'tokenHash',
  'secret',
  'secretsEnc',
];

/** Bookkeeping fields that change on every write and say nothing about the action. */
export const ALWAYS_IGNORED_FIELDS: readonly string[] = ['createdAt', 'updatedAt'];

// Key names that look like secrets anywhere in a JSON tree (lower-cased suffix match).
const SECRET_KEY_SUFFIXES = [
  'password',
  'passwordhash',
  'pin',
  'pinhash',
  'secret',
  'token',
  'tokenhash',
  'apikey',
];

function isSecretKey(key: string): boolean {
  const k = key.toLowerCase();
  return SECRET_KEY_SUFFIXES.some((suffix) => k.endsWith(suffix));
}

function mask(value: unknown, placeholder: string): JsonValue {
  return value === null || value === undefined ? null : placeholder;
}

/**
 * Field-level difference between two versions of an entity.
 *
 * @param before  - The entity before the change (null for a create).
 * @param after   - The entity after the change (null for a delete).
 * @param options - Personal-data, secret and ignored fields.
 * @returns Changed fields in alphabetical order; empty when nothing changed.
 */
export function diff(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
  options: DiffOptions = {},
): AuditChange[] {
  const ignore = new Set([...ALWAYS_IGNORED_FIELDS, ...(options.ignore ?? [])]);
  const secret = new Set([...ALWAYS_SECRET_FIELDS, ...(options.secret ?? [])]);
  const redact = new Set(options.redact ?? []);
  const fields = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);

  const changes: AuditChange[] = [];
  for (const field of [...fields].sort()) {
    if (ignore.has(field)) continue;
    const from = before?.[field] ?? null;
    const to = after?.[field] ?? null;
    // Canonical comparison: Dates, bigints, arrays and JSON objects compare by value.
    if (canonicalJson(from) === canonicalJson(to)) continue;
    if (secret.has(field) || isSecretKey(field)) {
      changes.push({ field, from: mask(from, AUDIT_REDACTED), to: mask(to, AUDIT_REDACTED) });
    } else if (redact.has(field)) {
      changes.push({ field, from: mask(from, AUDIT_CHANGED), to: mask(to, AUDIT_CHANGED) });
    } else {
      changes.push({ field, from: toJsonValue(from), to: toJsonValue(to) });
    }
  }
  return changes;
}

/**
 * Replaces secret-looking values anywhere in a JSON tree with `"[redacted]"`: object members
 * whose key looks like a secret, and `{ field, from, to }` entries whose `field` does.
 * Applied by AuditService to every `changes` and `meta` before hashing and storing.
 *
 * @param value - Any JSON-like value.
 * @returns A normalised copy with secrets masked.
 */
export function redactSecrets(value: unknown): JsonValue {
  const json = toJsonValue(value);
  return walk(json);
}

function walk(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(walk);
  if (value === null || typeof value !== 'object') return value;
  // A diff entry: mask by its `field` name, keep the structure.
  if (
    typeof value.field === 'string' &&
    'from' in value &&
    'to' in value &&
    isSecretKey(value.field)
  ) {
    return { ...value, from: mask(value.from, AUDIT_REDACTED), to: mask(value.to, AUDIT_REDACTED) };
  }
  const out: { [key: string]: JsonValue } = {};
  for (const [key, member] of Object.entries(value)) {
    out[key] = isSecretKey(key) ? mask(member, AUDIT_REDACTED) : walk(member);
  }
  return out;
}
