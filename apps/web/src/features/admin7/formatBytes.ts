/**
 * @file features/admin7/formatBytes.ts
 * @module web/features/admin7
 *
 * Human-readable byte sizes for the audit archives list. The API sends sizes as strings because
 * a bigint column can exceed 2^53; anything that is not a number is shown as received.
 */

/**
 * Formats a byte count as "1.4 MB".
 *
 * @param raw - Size in bytes, as a string (contracts/jobs.ts `fileBytes`).
 * @returns `512 B`, `1.5 KB`, `2.0 MB`, `1.0 GB`, or `raw` when it is not a number.
 */
export function formatBytes(raw: string): string {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return raw;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
