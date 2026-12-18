/**
 * @file visit-label.ts
 * @module visits
 *
 * The audit label of a visit, shared by the visit service, the approval chain and the
 * maintenance jobs (a separate file so they need not import each other).
 */

/**
 * The audit label of a visit: its badge number, never the visitor's name (§11.4).
 *
 * @param badgeNo - Badge number, if assigned.
 * @returns e.g. `Visit HQ-261217-0042` or `Visit (no badge)`.
 */
export function visitAuditLabel(badgeNo: string | null): string {
  return badgeNo ? `Visit ${badgeNo}` : 'Visit (no badge)';
}
