/**
 * @file audit-export.ts
 * @module audit
 *
 * Pure parts of `GET /audit/export` (ADR-026, contracts/security.ts `AuditExportQuery`): the
 * column list, the mapping of a stored `audit_logs` row to export cells, and RFC 4180 CSV
 * encoding. AuditLogService streams the rows through these in batches.
 *
 * Columns: every field the hash chain covers (audit-chain.ts `hashRecordFromRow`), plus a
 * local-time column for people, so an external auditor can recompute
 * `hash = SHA-256(prev_hash ‖ canonical_json(record))` from the file alone. `changes` and `meta`
 * are written as canonical JSON (the exact form that was hashed).
 *
 * CSV safety: a cell starting with `=`, `+`, `-`, `@`, tab or CR is prefixed with `'` so that
 * Excel/Sheets never evaluate it as a formula (CSV injection; actor names and labels are typed by
 * users). This alters those cells, so the xlsx export (cells are typed as text, nothing is
 * evaluated) is the format for re-verifying the chain byte for byte.
 */
import { canonicalJson } from '@entrygate/shared';
import type { StoredAuditRow } from './audit-chain.js';

/** One export column: the cell key and its header text (also the CSV header). */
export interface AuditExportColumn {
  key: AuditExportKey;
  header: string;
  /** xlsx column width (characters). */
  width: number;
}

/** Keys of {@link AuditExportRecord}. */
export type AuditExportKey =
  | 'seq'
  | 'timeUtc'
  | 'timeLocal'
  | 'actorName'
  | 'actorRole'
  | 'actorType'
  | 'ip'
  | 'category'
  | 'action'
  | 'outcome'
  | 'entity'
  | 'entityId'
  | 'entityLabel'
  | 'reason'
  | 'changes'
  | 'meta'
  | 'prevHash'
  | 'hash'
  | 'tenantId'
  | 'requestId'
  | 'actorUserId'
  | 'siteId'
  | 'gateId'
  | 'deviceId'
  | 'userAgent';

/** One exported row: every cell as text (empty string for SQL NULL). */
export type AuditExportRecord = Record<AuditExportKey, string>;

/** The export columns, in file order: human-relevant first, chain/technical fields after. */
export const AUDIT_EXPORT_COLUMNS: readonly AuditExportColumn[] = [
  { key: 'seq', header: 'seq', width: 8 },
  { key: 'timeUtc', header: 'time_utc', width: 26 },
  { key: 'timeLocal', header: 'time_local', width: 20 },
  { key: 'actorName', header: 'actor', width: 22 },
  { key: 'actorRole', header: 'role', width: 16 },
  { key: 'actorType', header: 'actor_type', width: 10 },
  { key: 'ip', header: 'ip', width: 16 },
  { key: 'category', header: 'category', width: 12 },
  { key: 'action', header: 'action', width: 30 },
  { key: 'outcome', header: 'outcome', width: 10 },
  { key: 'entity', header: 'entity', width: 14 },
  { key: 'entityId', header: 'entity_id', width: 38 },
  { key: 'entityLabel', header: 'entity_label', width: 26 },
  { key: 'reason', header: 'reason', width: 30 },
  { key: 'changes', header: 'changes_json', width: 40 },
  { key: 'meta', header: 'meta_json', width: 40 },
  { key: 'prevHash', header: 'prev_hash', width: 66 },
  { key: 'hash', header: 'hash', width: 66 },
  { key: 'tenantId', header: 'tenant_id', width: 38 },
  { key: 'requestId', header: 'request_id', width: 38 },
  { key: 'actorUserId', header: 'actor_user_id', width: 38 },
  { key: 'siteId', header: 'site_id', width: 38 },
  { key: 'gateId', header: 'gate_id', width: 38 },
  { key: 'deviceId', header: 'device_id', width: 24 },
  { key: 'userAgent', header: 'user_agent', width: 40 },
];

/** Most rows one export may contain (contract; memory and time on the 2 GB server). */
export const AUDIT_EXPORT_MAX_ROWS = 100_000;
/** Longest export range in days (contract). */
export const AUDIT_EXPORT_MAX_DAYS = 366;

/**
 * Number of calendar days from `from` to `to`, both included.
 *
 * @param from - `YYYY-MM-DD`.
 * @param to   - `YYYY-MM-DD`.
 * @returns e.g. 1 for the same day; ≤ 0 when `to` is before `from`.
 */
export function rangeDays(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
}

/**
 * Maps a stored row to export cells.
 *
 * @param row       - An `audit_logs` row.
 * @param localTime - Formats a Date in the site timezone (`YYYY-MM-DD HH:mm:ss`).
 * @returns Every cell as text; `changes`/`meta` as canonical JSON, empty when NULL.
 */
export function toAuditExportRecord(
  row: StoredAuditRow,
  localTime: (at: Date) => string,
): AuditExportRecord {
  const json = (v: unknown): string => (v === null || v === undefined ? '' : canonicalJson(v));
  return {
    seq: row.seq.toString(),
    timeUtc: row.at.toISOString(),
    timeLocal: localTime(row.at),
    actorName: row.actorName ?? '',
    actorRole: row.actorRole ?? '',
    actorType: row.actorType,
    ip: row.ip ?? '',
    category: row.category,
    action: row.action,
    outcome: row.outcome,
    entity: row.entity ?? '',
    entityId: row.entityId ?? '',
    entityLabel: row.entityLabel ?? '',
    reason: row.reason ?? '',
    changes: json(row.changes),
    meta: json(row.meta),
    prevHash: row.prevHash ?? '',
    hash: row.hash,
    tenantId: row.tenantId,
    requestId: row.requestId ?? '',
    actorUserId: row.actorUserId ?? '',
    siteId: row.siteId ?? '',
    gateId: row.gateId ?? '',
    deviceId: row.deviceId ?? '',
    userAgent: row.userAgent ?? '',
  };
}

// Characters that make a spreadsheet treat a cell as a formula (OWASP CSV injection).
const FORMULA_TRIGGER = /^[=+\-@\t\r]/;
// Characters that force RFC 4180 quoting.
const NEEDS_QUOTES = /[",\r\n]/;

/**
 * Encodes one CSV cell (RFC 4180): formula triggers neutralised with a leading `'`, then the
 * value quoted when it holds a quote, comma or line break, with inner quotes doubled.
 *
 * @param value - Cell text.
 * @returns The encoded cell.
 */
export function csvCell(value: string): string {
  const safe = FORMULA_TRIGGER.test(value) ? `'${value}` : value;
  return NEEDS_QUOTES.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/**
 * Encodes one CSV line (CRLF-terminated, as RFC 4180 and Excel expect).
 *
 * @param cells - Cell texts in column order.
 * @returns The line.
 */
export function csvLine(cells: readonly string[]): string {
  return `${cells.map(csvCell).join(',')}\r\n`;
}

/** The UTF-8 byte order mark: makes Excel open the CSV as UTF-8 (names in any script). */
export const CSV_BOM = '﻿';

/**
 * The download file name.
 *
 * @param from   - Range start.
 * @param to     - Range end.
 * @param format - `csv` or `xlsx`.
 * @returns e.g. `vedra-visit-audit-2026-12-01-2026-12-17.csv`.
 */
export function auditExportFileName(from: string, to: string, format: 'csv' | 'xlsx'): string {
  return `vedra-visit-audit-${from}-${to}.${format}`;
}
