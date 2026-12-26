/**
 * @file report-filter.ts
 * @module reports
 *
 * The one place that turns the report filters (`ReportQuerySchema`) into a database condition.
 * The summary, the on-screen register and the Excel export all use {@link reportWhere}, so the
 * three can never show different visits for the same filters. Raw SQL is not tenant-scoped by
 * the Prisma extension: the condition always starts with the tenant and the caller's sites
 * (CONVENTIONS §4), and every value is a bound parameter.
 */
import { type ReportQuery, normalizeLoginMobile } from '@entrygate/shared';
import { Prisma } from '../../generated/prisma/client.js';

/** Who asks, and for which period. */
export interface ReportScope {
  tenantId: string;
  /** Sites the caller may see; null = every site of the tenant. */
  siteIds: string[] | null;
  /** The caller holds `visitor.mobile_view`. */
  fullMobiles: boolean;
  /** First moment of the period. */
  start: Date;
  /** End of the period, not included. */
  end: Date;
}

/** The filter fields next to the period, in the order they are reported to the audit trail. */
const FILTER_FIELDS = [
  'siteId',
  'visitorTypeCode',
  'hostEmployeeId',
  'department',
  'status',
  'q',
] as const satisfies ReadonlyArray<keyof ReportQuery>;

/**
 * Names of the filters in use. Only names go to the audit trail: `q` is usually a person's name
 * or number.
 *
 * @param query - The report query.
 * @returns Field names, e.g. `['siteId', 'q']`.
 */
export function reportFilterNames(query: ReportQuery): string[] {
  return FILTER_FIELDS.filter((f) => Boolean(query[f]));
}

/**
 * Identifies "the same report" for the access-audit deduplication (kept in memory only, never
 * stored). The search text is left out: a search only narrows a list whose opening is recorded,
 * and typing a name would otherwise write a record per keystroke.
 *
 * @param query - The report query.
 * @returns A key without the search text.
 */
export function reportAccessKey(query: ReportQuery): string {
  return JSON.stringify(
    FILTER_FIELDS.map((f) => (f === 'q' ? Boolean(query.q) : (query[f] ?? null))),
  );
}

/**
 * A "contains" pattern in which `%`, `_` and `\` of the user's text stand for themselves.
 *
 * @param text - What the user typed.
 * @returns The LIKE pattern (PostgreSQL's default escape character `\`).
 */
export function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, '\\$&')}%`;
}

/**
 * How a search text matches mobile numbers. A complete number (also with +91, spaces or dashes)
 * matches exactly. Part of a number matches only for callers who see full numbers: for the others
 * the list would reveal a masked number digit by digit.
 *
 * @param q           - The search text.
 * @param fullMobiles - The caller holds `visitor.mobile_view`.
 * @returns The match, or null when the text does not look for a mobile.
 */
export function mobileMatch(
  q: string,
  fullMobiles: boolean,
): { exact: string } | { part: string } | null {
  const exact = normalizeLoginMobile(q);
  if (exact) return { exact };
  const digits = q.replace(/[\s-]/g, '');
  return fullMobiles && /^\d+$/.test(digits) ? { part: digits } : null;
}

/** The search over name, badge number and mobile. */
function searchSql(q: string, scope: ReportScope): Prisma.Sql {
  const pattern = containsPattern(q);
  const mobile = mobileMatch(q, scope.fullMobiles);
  const byMobile =
    mobile === null
      ? Prisma.empty
      : 'exact' in mobile
        ? Prisma.sql`OR fv.mobile = ${mobile.exact}`
        : Prisma.sql`OR fv.mobile LIKE ${containsPattern(mobile.part)}`;
  return Prisma.sql`AND (v.badge_no ILIKE ${pattern} OR v.visitor_id IN (
    SELECT fv.id FROM visitors fv
     WHERE fv.tenant_id = ${scope.tenantId}::uuid
       AND (fv.full_name ILIKE ${pattern} ${byMobile})))`;
}

/**
 * The `WHERE` condition of every report: admitted visits (check-in in the period) of the tenant,
 * at the caller's sites, matching the filters. A site filter outside the caller's sites matches
 * nothing, because the caller's own sites are always required as well.
 *
 * @param query - The report query.
 * @param scope - Tenant, sites, permission and period.
 * @returns A condition on `visits v` (needs no other table in the query).
 */
export function reportWhere(query: ReportQuery, scope: ReportScope): Prisma.Sql {
  const parts: Prisma.Sql[] = [
    Prisma.sql`v.tenant_id = ${scope.tenantId}::uuid
      AND v.check_in_at >= ${scope.start} AND v.check_in_at < ${scope.end}`,
  ];
  if (scope.siteIds !== null) parts.push(Prisma.sql`AND v.site_id = ANY(${scope.siteIds}::uuid[])`);
  if (query.siteId) parts.push(Prisma.sql`AND v.site_id = ${query.siteId}::uuid`);
  if (query.visitorTypeCode) {
    parts.push(Prisma.sql`AND v.visitor_type_id IN (
      SELECT ft.id FROM visitor_types ft
       WHERE ft.tenant_id = ${scope.tenantId}::uuid AND ft.code = ${query.visitorTypeCode})`);
  }
  if (query.hostEmployeeId) {
    parts.push(Prisma.sql`AND v.host_employee_id = ${query.hostEmployeeId}::uuid`);
  }
  if (query.department) {
    // Trimmed like the choices of `GET /reports/filter-options`.
    parts.push(Prisma.sql`AND v.host_employee_id IN (
      SELECT fe.id FROM employees fe
       WHERE fe.tenant_id = ${scope.tenantId}::uuid AND btrim(fe.department) = ${query.department})`);
  }
  if (query.status) parts.push(Prisma.sql`AND v.status = ${query.status}`);
  if (query.q) parts.push(searchSql(query.q, scope));
  return Prisma.join(parts, ' ');
}
