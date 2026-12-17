/**
 * @file watchlist-rules.ts
 * @module watchlist
 *
 * Pure helpers of watchlist management (ADR-026, contracts/security.ts), kept free of Nest and
 * Prisma so the privacy rules are unit-tested:
 *   - {@link watchlistAuditSnapshot}: the fields an audit `changes` may mention. Name, mobile, ID
 *     and the free-text reason are personal data, so `diff()` records them only as `"[changed]"`
 *     ({@link WATCHLIST_REDACTED_FIELDS}); `action` and `isActive` are kept with their values.
 *   - {@link watchlistAuditLabel}: an entity label without personal data, e.g.
 *     `Watchlist entry (BLOCK)`.
 *   - {@link WatchlistErrorCode}: the stable error codes of the module.
 */
/** Error codes of the watchlist endpoints (contracts/security.ts header). */
export const WatchlistErrorCode = {
  /** 400: neither a mobile nor an ID number was given. */
  IDENTIFIER_REQUIRED: 'WATCHLIST_IDENTIFIER_REQUIRED',
  /** 409: an ACTIVE entry already matches the same mobile or ID number. */
  DUPLICATE: 'WATCHLIST_DUPLICATE',
  /** 404: no entry with this id in the caller's tenant. */
  NOT_FOUND: 'WATCHLIST_NOT_FOUND',
} as const;

/**
 * Snapshot fields whose values are personal data or free text that may contain it
 * (CLAUDE.md rule 5): recorded as `"[changed]"`, never with the value.
 */
export const WATCHLIST_REDACTED_FIELDS: readonly string[] = [
  'name',
  'mobile',
  'idNumber',
  'reason',
];

/** The columns of a watchlist entry an audit snapshot is built from. */
export interface WatchlistAuditSource {
  name: string;
  mobile: string | null;
  /** Any non-null value means "an ID number is set" (the hash or the masked form). */
  idNumberHash: string | null;
  action: string;
  reason: string;
  isActive: boolean;
}

/**
 * The audit view of an entry, for `diff(before, after, { redact: WATCHLIST_REDACTED_FIELDS })`.
 * The ID number is represented by a marker, not by its hash: a hash of a low-entropy number is
 * still a stable identifier of the person and has no place in the audit trail.
 *
 * @param e - Entry columns.
 * @returns Field → value; personal fields are redacted by the caller's `diff()`.
 */
export function watchlistAuditSnapshot(e: WatchlistAuditSource): Record<string, unknown> {
  return {
    name: e.name,
    mobile: e.mobile,
    idNumber: e.idNumberHash ? 'set' : null,
    action: e.action,
    reason: e.reason,
    isActive: e.isActive,
  };
}

/**
 * The audit entity label of an entry: its action only, never the person's name (§11.4).
 *
 * @param action - ALERT or BLOCK (`WatchlistActionType`; the DB column is plain text).
 * @returns e.g. `Watchlist entry (BLOCK)`.
 */
export function watchlistAuditLabel(action: string): string {
  return `Watchlist entry (${action})`;
}

/**
 * Which identifiers an entry is matched on, for the audit `meta` (kinds, never values).
 *
 * @param e - Mobile and ID hash of the entry.
 * @returns e.g. `['mobile', 'idNumber']`.
 */
export function watchlistMatchKinds(e: {
  mobile: string | null;
  idNumberHash: string | null;
}): string[] {
  return [...(e.mobile ? ['mobile'] : []), ...(e.idNumberHash ? ['idNumber'] : [])];
}
