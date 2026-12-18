/**
 * @file features/admin7/bundleModel.ts
 * @module web/features/admin7
 *
 * Pure helpers of the presets and import / export screens (contracts/bundles.ts, ADR-034): reading
 * a chosen JSON file safely, grouping an import plan by section, and turning the two bundle error
 * codes (BUNDLE_INVALID with `details.issues`, BUNDLE_REFERENCE_MISSING) into readable lines.
 * No React, so it is unit-tested directly.
 */
import {
  BUNDLE_SECTIONS,
  type BundleImportResult,
  type BundlePlanItem,
  type BundleSection,
} from '@entrygate/shared';
import { ApiRequestError } from '@/api/client';

/** Largest file the screen will read (a bundle is text; anything bigger is not one). */
export const MAX_BUNDLE_BYTES = 2 * 1024 * 1024;

/** Result of reading a file the admin chose. */
export type ParsedBundle =
  { ok: true; bundle: unknown } | { ok: false; reason: 'TOO_LARGE' | 'NOT_JSON' | 'NOT_OBJECT' };

/**
 * Parses the text of a chosen file. The server does the real validation (schema, references);
 * this only refuses what cannot be a bundle at all, so the admin gets an instant, plain message.
 *
 * @param text - File content.
 * @param bytes - File size in bytes.
 */
export function parseBundleText(text: string, bytes: number): ParsedBundle {
  if (bytes > MAX_BUNDLE_BYTES) return { ok: false, reason: 'TOO_LARGE' };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'NOT_JSON' };
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, reason: 'NOT_OBJECT' };
  }
  return { ok: true, bundle: value };
}

/** Plan items of one section. */
export interface PlanGroup {
  section: BundleSection;
  items: BundlePlanItem[];
}

/**
 * Groups plan items by section in apply order.
 *
 * @param result - The dry-run or apply result.
 * @param showUnchanged - Include UNCHANGED items (hidden by default: they are noise).
 * @returns Only sections that have something to show.
 */
export function groupPlan(result: BundleImportResult, showUnchanged: boolean): PlanGroup[] {
  return BUNDLE_SECTIONS.map((section) => ({
    section,
    items: result.items.filter(
      (i) => i.section === section && (showUnchanged || i.action !== 'UNCHANGED'),
    ),
  })).filter((g) => g.items.length > 0);
}

/** True when applying would change nothing. */
export function isNoop(result: BundleImportResult): boolean {
  return result.counts.create === 0 && result.counts.update === 0;
}

/** Most issue lines shown before "and N more". */
const MAX_ISSUE_LINES = 12;

/** A readable error of a bundle call. */
export interface BundleProblem {
  code: 'BUNDLE_INVALID' | 'BUNDLE_REFERENCE_MISSING';
  /** One line per issue (`path: message`), capped. */
  lines: string[];
  /** How many more issues were left out. */
  more: number;
  /** The server's own message (English; shown as a secondary line). */
  message: string;
}

/** Turns `details` of a bundle error into lines. Accepts `{ issues: [...] }` or a bare array. */
function issueLines(details: unknown): string[] {
  const raw = Array.isArray(details)
    ? details
    : details &&
        typeof details === 'object' &&
        Array.isArray((details as { issues?: unknown }).issues)
      ? (details as { issues: unknown[] }).issues
      : [];
  return raw.map((i) => {
    if (typeof i === 'string') return i;
    if (i && typeof i === 'object') {
      const { path, message } = i as { path?: unknown; message?: unknown };
      const where = Array.isArray(path) ? path.join('.') : typeof path === 'string' ? path : '';
      const what = typeof message === 'string' ? message : JSON.stringify(i);
      return where ? `${where}: ${what}` : what;
    }
    return String(i);
  });
}

/**
 * Recognises the two bundle errors.
 *
 * @param error - Anything thrown by an import / apply call.
 * @returns The readable problem, or null for any other error (the caller shows the generic text).
 */
export function bundleProblem(error: unknown): BundleProblem | null {
  if (!(error instanceof ApiRequestError)) return null;
  if (error.code !== 'BUNDLE_INVALID' && error.code !== 'BUNDLE_REFERENCE_MISSING') return null;
  const all = issueLines(error.details);
  return {
    code: error.code,
    lines: all.slice(0, MAX_ISSUE_LINES),
    more: Math.max(0, all.length - MAX_ISSUE_LINES),
    message: error.message,
  };
}

/** File name offered for an export: `vedra-config-2026-12-18.json`. */
export function exportFileName(today: string): string {
  return `vedra-config-${today}.json`;
}
