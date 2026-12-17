/**
 * @file contracts/org-admin.ts
 * @module shared/contracts
 *
 * Organisation set-up screens (ADR-027): sites & gates, roles & permissions, and employee CSV
 * import. Used by the API (`modules/org-admin`, `modules/admin-users`) and the web app
 * (`/admin/sites`, `/admin/roles`, `/admin/users?tab=employees` → Import).
 *
 *   Sites & gates (permission `org.manage`)
 *     GET  /admin/sites/tree                     → SiteTreeResponse (all sites with their gates, incl. inactive)
 *     POST /admin/sites                          CreateSite  → SiteAdmin
 *     PUT  /admin/sites/:id                      UpdateSite  → SiteAdmin   (code is fixed: it is in badge numbers)
 *     POST /admin/sites/:id/status               SetActive (admin-users) → SiteAdmin
 *     POST /admin/sites/:siteId/gates            CreateGate  → GateAdmin
 *     PUT  /admin/gates/:id                      UpdateGate  → GateAdmin   (code is fixed)
 *     POST /admin/gates/:id/status               SetActive   → GateAdmin
 *   Rules: a site with visitors inside (PENDING_APPROVAL / CHECKED_IN) cannot be deactivated
 *   (409 SITE_HAS_ACTIVE_VISITS); the last active site cannot be deactivated (409 LAST_ACTIVE_SITE);
 *   a gate cannot be deactivated while it is the last active gate of an active site
 *   (409 LAST_ACTIVE_GATE). Inactive sites/gates disappear from pickers (`GET /gates`, site lists),
 *   and check-in through an inactive gate is refused (409 GATE_INACTIVE). Codes are unique
 *   (409 SITE_CODE_TAKEN / GATE_CODE_TAKEN). Timezone must be a valid IANA zone (400 INVALID_TIMEZONE).
 *
 *   Roles & permissions (permission `user.manage`)
 *     GET    /admin/roles/all                    → RoleAdminListResponse (every role incl. system ones, with permissions + user count)
 *     GET    /admin/permissions                  → PermissionInfo[] (the catalogue, for the matrix)
 *     POST   /admin/roles                        CreateRole → RoleAdmin
 *     PUT    /admin/roles/:id                    UpdateRole → RoleAdmin
 *     DELETE /admin/roles/:id                    → 204 (custom roles with no users only: 409 ROLE_IN_USE / ROLE_IS_SYSTEM)
 *   Rules: ADMIN and SUPER_ADMIN permissions cannot be edited (409 ROLE_LOCKED; prevents locking
 *   everyone out). System roles keep their code and cannot be deleted, but their name, description
 *   and permissions can change. Nobody can grant a permission they do not hold themselves
 *   (403 CANNOT_GRANT_PERMISSION: no privilege escalation). Role codes are unique (409 ROLE_CODE_TAKEN).
 *   Permission changes apply to a user's next token (≤ 15 min) or next login.
 *   Custom roles are assignable to staff users (they appear in `GET /admin/roles`).
 *
 *   Employee CSV import (permission `org.manage`)
 *     POST /admin/employees/import               EmployeeImportRequest → EmployeeImportResult
 *   The browser parses the file with {@link parseCsv} and sends rows as JSON; the API validates
 *   every row again. `dryRun: true` only validates and reports; `dryRun: false` applies ALL rows in
 *   one transaction, or none if any row is invalid. Max 2000 rows (400 IMPORT_TOO_LARGE).
 *   Mode `create`: existing codes are errors. Mode `upsert`: existing codes are updated (name,
 *   phone, email, department, site, manager) and re-activated. A `pin` column creates or resets
 *   the HOST PIN login. One `ADMIN.EMPLOYEES_IMPORTED` audit record (counts only, no personal data).
 *
 * Audit: every write records its `ADMIN.*` action in the same transaction; `changes` hold field
 * names and non-personal values (codes, isActive, timezone, permission codes added/removed).
 */
import { z } from 'zod';
import { MobileSchema } from './forms.js';
import { EmployeeCodeSchema, NewPinSchema } from './admin-users.js';

const Uuid = z.uuid();
const IsoDateTime = z.iso.datetime({ offset: true });

/* ----------------------------------------------------------------------------- error codes -- */

/**
 * Stable error codes of the organisation set-up endpoints (added by the API, ADR-027). The
 * HTTP status is in each comment; the web maps them to messages.
 */
export const OrgAdminErrorCode = {
  /** 404: no site with this id in the tenant. */
  SITE_NOT_FOUND: 'SITE_NOT_FOUND',
  /** 404: no gate with this id in the tenant. */
  GATE_NOT_FOUND: 'GATE_NOT_FOUND',
  /** 404: no role with this id in the tenant. */
  ROLE_NOT_FOUND: 'ROLE_NOT_FOUND',
  /** 409: another site of the tenant has this code. */
  SITE_CODE_TAKEN: 'SITE_CODE_TAKEN',
  /** 409: another gate of the same site has this code. */
  GATE_CODE_TAKEN: 'GATE_CODE_TAKEN',
  /** 400: not an IANA time zone such as `Asia/Kolkata`. */
  INVALID_TIMEZONE: 'INVALID_TIMEZONE',
  /** 409: the site has visitors waiting or inside; check them out first. */
  SITE_HAS_ACTIVE_VISITS: 'SITE_HAS_ACTIVE_VISITS',
  /** 409: the organisation needs at least one active site. */
  LAST_ACTIVE_SITE: 'LAST_ACTIVE_SITE',
  /** 409: an active site needs at least one active gate. */
  LAST_ACTIVE_GATE: 'LAST_ACTIVE_GATE',
  /** 409: check-in through a gate (or at a site) that was deactivated. */
  GATE_INACTIVE: 'GATE_INACTIVE',
  /** 409: another role of the tenant has this code, or the code is a reserved system code. */
  ROLE_CODE_TAKEN: 'ROLE_CODE_TAKEN',
  /** 409: ADMIN / SUPER_ADMIN permissions cannot be edited. */
  ROLE_LOCKED: 'ROLE_LOCKED',
  /** 409: system roles cannot be deleted. */
  ROLE_IS_SYSTEM: 'ROLE_IS_SYSTEM',
  /** 409: users still have this role; move them to another role first. */
  ROLE_IN_USE: 'ROLE_IN_USE',
  /** 403: the actor tried to grant a permission they do not hold. */
  CANNOT_GRANT_PERMISSION: 'CANNOT_GRANT_PERMISSION',
  /** 400: a permission code is not in the catalogue. */
  UNKNOWN_PERMISSION: 'UNKNOWN_PERMISSION',
  /** 400: more than {@link EMPLOYEE_IMPORT_MAX_ROWS} rows. */
  IMPORT_TOO_LARGE: 'IMPORT_TOO_LARGE',
  /** 400: more than {@link EMPLOYEE_IMPORT_MAX_PIN_ROWS} rows carry a PIN; details `{ max, found }`. */
  IMPORT_TOO_MANY_PINS: 'IMPORT_TOO_MANY_PINS',
} as const;
/** An organisation set-up error code. */
export type OrgAdminErrorCode = (typeof OrgAdminErrorCode)[keyof typeof OrgAdminErrorCode];

/** Roles whose permissions cannot be edited (409 ROLE_LOCKED): editing them could lock everyone out. */
export const LOCKED_ROLE_CODES: readonly string[] = ['ADMIN', 'SUPER_ADMIN'];

/* --------------------------------------------------------------------------- sites & gates -- */

/** Site/gate code: upper-case letters, digits, dash; 1–10 chars (short: it is in badge numbers). */
export const OrgCodeSchema = z
  .string()
  .trim()
  .min(1)
  .max(10)
  .regex(/^[A-Za-z0-9-]+$/, 'Letters, digits and dashes only')
  .transform((v) => v.toUpperCase());

/** A gate in the admin tree. */
export const GateAdminSchema = z.object({
  id: Uuid,
  siteId: Uuid,
  code: z.string(),
  name: z.string(),
  isActive: z.boolean(),
  createdAt: IsoDateTime,
});
/** Gate (admin view). */
export type GateAdmin = z.infer<typeof GateAdminSchema>;

/** A site in the admin tree, with its gates. */
export const SiteAdminSchema = z.object({
  id: Uuid,
  code: z.string(),
  name: z.string(),
  address: z.string().nullable(),
  timezone: z.string(),
  isActive: z.boolean(),
  gates: z.array(GateAdminSchema),
  /** Active employees (hosts) at this site. */
  employeeCount: z.number().int(),
  /** Visitors currently PENDING_APPROVAL or CHECKED_IN at this site. */
  activeVisitCount: z.number().int(),
  createdAt: IsoDateTime,
});
/** Site (admin view). */
export type SiteAdmin = z.infer<typeof SiteAdminSchema>;

/** `GET /admin/sites/tree` response. */
export const SiteTreeResponseSchema = z.object({ items: z.array(SiteAdminSchema) });
/** Site tree. */
export type SiteTreeResponse = z.infer<typeof SiteTreeResponseSchema>;

const SiteFields = z.object({
  name: z.string().trim().min(2).max(100),
  address: z.string().trim().max(300).optional(),
  /** IANA zone, e.g. `Asia/Kolkata`. */
  timezone: z.string().trim().min(3).max(64),
});
/** `POST /admin/sites`. */
export const CreateSiteSchema = SiteFields.extend({ code: OrgCodeSchema });
/** Create site body. */
export type CreateSite = z.infer<typeof CreateSiteSchema>;
/** `PUT /admin/sites/:id` (code is fixed). */
export const UpdateSiteSchema = SiteFields;
/** Update site body. */
export type UpdateSite = z.infer<typeof UpdateSiteSchema>;

/** `POST /admin/sites/:siteId/gates`. */
export const CreateGateSchema = z.object({
  code: OrgCodeSchema,
  name: z.string().trim().min(2).max(100),
});
/** Create gate body. */
export type CreateGate = z.infer<typeof CreateGateSchema>;
/** `PUT /admin/gates/:id` (code is fixed). */
export const UpdateGateSchema = z.object({ name: z.string().trim().min(2).max(100) });
/** Update gate body. */
export type UpdateGate = z.infer<typeof UpdateGateSchema>;

// Activate/deactivate bodies reuse `SetActiveSchema` from ./admin-users.

/* ------------------------------------------------------------------- roles & permissions -- */

/** One permission of the catalogue, for the role matrix. */
export const PermissionInfoSchema = z.object({
  code: z.string(),
  /** Group heading, e.g. "Visits", "Administration". */
  group: z.string(),
  label: z.string(),
  description: z.string(),
});
/** Permission info. */
export type PermissionInfo = z.infer<typeof PermissionInfoSchema>;

/** A role in the admin list. */
export const RoleAdminSchema = z.object({
  id: Uuid,
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  isSystem: z.boolean(),
  /** ADMIN / SUPER_ADMIN: permissions cannot be edited. */
  isLocked: z.boolean(),
  permissions: z.array(z.string()),
  userCount: z.number().int(),
});
/** Role (admin view). */
export type RoleAdmin = z.infer<typeof RoleAdminSchema>;

/** `GET /admin/roles/all` response. */
export const RoleAdminListResponseSchema = z.object({ items: z.array(RoleAdminSchema) });
/** Role list. */
export type RoleAdminListResponse = z.infer<typeof RoleAdminListResponseSchema>;

/** Role code: upper snake case, 2–30 chars. */
export const RoleCodeSchema = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase().replace(/[\s-]+/g, '_'))
  .pipe(
    z.string().regex(/^[A-Z][A-Z0-9_]{1,29}$/, 'Letters, digits and underscores, e.g. RECEPTION'),
  );

const RoleFields = z.object({
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(200).optional(),
  /** Permission codes from the catalogue (unknown codes: 400 UNKNOWN_PERMISSION). */
  permissions: z.array(z.string().max(40)).max(50),
});
/** `POST /admin/roles` (a custom role). */
export const CreateRoleSchema = RoleFields.extend({ code: RoleCodeSchema });
/** Create role body. */
export type CreateRole = z.infer<typeof CreateRoleSchema>;
/** `PUT /admin/roles/:id` (code is fixed). */
export const UpdateRoleSchema = RoleFields;
/** Update role body. */
export type UpdateRole = z.infer<typeof UpdateRoleSchema>;

/* -------------------------------------------------------------------- employee CSV import -- */

/** CSV columns, in template order. `code` and `name` and `siteCode` are required. */
export const EMPLOYEE_IMPORT_COLUMNS = [
  'code',
  'name',
  'department',
  'phone',
  'email',
  'siteCode',
  'managerCode',
  'pin',
] as const;

/** Max rows per import. */
export const EMPLOYEE_IMPORT_MAX_ROWS = 2000;

/**
 * Max rows with a `pin` per import (400 IMPORT_TOO_MANY_PINS). Each PIN is one argon2id hash at
 * the login parameters (~35 ms of CPU); 500 keeps an import well under a minute on one vCPU
 * (ADR-027). Larger sets of PINs are imported in several files.
 */
export const EMPLOYEE_IMPORT_MAX_PIN_ROWS = 500;

/** One CSV row (empty cells → undefined before validation). */
export const EmployeeImportRowSchema = z.object({
  code: EmployeeCodeSchema,
  name: z.string().trim().min(2).max(100),
  department: z.string().trim().min(1).max(80).optional(),
  phone: MobileSchema.optional(),
  email: z
    .email()
    .max(254)
    .transform((v) => v.toLowerCase())
    .optional(),
  siteCode: OrgCodeSchema,
  managerCode: EmployeeCodeSchema.optional(),
  pin: NewPinSchema.optional(),
});
/** Import row. */
export type EmployeeImportRow = z.infer<typeof EmployeeImportRowSchema>;

/** `POST /admin/employees/import` body. Rows are raw strings; the API validates each one. */
export const EmployeeImportRequestSchema = z.object({
  mode: z.enum(['create', 'upsert']),
  dryRun: z.boolean(),
  rows: z
    .array(z.record(z.string(), z.string().max(500)))
    .min(1)
    .max(EMPLOYEE_IMPORT_MAX_ROWS),
});
/** Import request. */
export type EmployeeImportRequest = z.infer<typeof EmployeeImportRequestSchema>;

/** Per-row outcome. `row` is 1-based and counts data rows (the header is row 0). */
export const EmployeeImportRowResultSchema = z.object({
  row: z.number().int(),
  code: z.string(),
  status: z.enum(['create', 'update', 'error']),
  /** Field-level problems, e.g. `[{ field: 'siteCode', message: 'Unknown site HQ2' }]`. */
  errors: z.array(z.object({ field: z.string(), message: z.string() })),
});
/** Row result. */
export type EmployeeImportRowResult = z.infer<typeof EmployeeImportRowResultSchema>;

/** `POST /admin/employees/import` response. */
export const EmployeeImportResultSchema = z.object({
  dryRun: z.boolean(),
  /** True when the rows were written (dryRun false and no errors). */
  applied: z.boolean(),
  counts: z.object({
    create: z.number().int(),
    update: z.number().int(),
    error: z.number().int(),
    pinLogins: z.number().int(),
  }),
  rows: z.array(EmployeeImportRowResultSchema),
});
/** Import result. */
export type EmployeeImportResult = z.infer<typeof EmployeeImportResultSchema>;

/**
 * Parses CSV text (RFC 4180: quoted fields, doubled quotes, CRLF/LF, a UTF-8 BOM) into rows of
 * header → value. Empty lines are skipped; cells are trimmed; empty cells are omitted, so optional
 * fields come out `undefined`. Header names are matched case-insensitively against
 * {@link EMPLOYEE_IMPORT_COLUMNS} when `columns` is given (unknown headers are dropped).
 *
 * @param text    - The file contents.
 * @param columns - Known column names (canonical spelling) to normalise headers to.
 * @returns The header row as found and the data rows.
 */
export function parseCsv(
  text: string,
  columns?: readonly string[],
): { headers: string[]; rows: Record<string, string>[] } {
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let quoted = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      record.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      record.push(field);
      records.push(record);
      record = [];
      field = '';
    } else field += ch;
  }
  if (field.length > 0 || record.length > 0) {
    record.push(field);
    records.push(record);
  }

  const nonEmpty = records.filter((r) => r.some((c) => c.trim().length > 0));
  if (nonEmpty.length === 0) return { headers: [], rows: [] };
  const [headerRow = []] = nonEmpty;
  const rawHeaders = headerRow.map((h) => h.trim());
  const canonical = new Map((columns ?? []).map((c) => [c.toLowerCase(), c]));
  const keys = rawHeaders.map((h) => (columns ? (canonical.get(h.toLowerCase()) ?? null) : h));

  const rows = nonEmpty.slice(1).map((r) => {
    const row: Record<string, string> = {};
    keys.forEach((key, idx) => {
      const value = (r[idx] ?? '').trim();
      if (key && value.length > 0) row[key] = value;
    });
    return row;
  });
  return { headers: rawHeaders, rows };
}
