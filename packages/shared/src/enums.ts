/**
 * @file enums.ts
 * @module shared
 *
 * Fixed vocabularies shared by the API, the web app and the database: visit status, system
 * role codes, audit categories/actions/outcomes and actor types (SYSTEM_DESIGN §7, §8, §11).
 *
 * Each enum is a frozen `as const` object plus a string-union type of the same name, so it works
 * as a value (`VisitStatus.CHECKED_IN`), as a type and as a Zod enum (`z.enum(VISIT_STATUSES)`).
 * We avoid TypeScript `enum` because it does not survive per-file transpilation (Vite/Vitest)
 * cleanly and produces opaque runtime objects.
 *
 * These lists are deliberately NOT configurable: they are the stable codes that config, rules,
 * reports and the audit trail refer to. What admins configure are labels and behaviour.
 */

/**
 * Lifecycle states of a visit (SYSTEM_DESIGN §7.1). Every change goes through
 * `VisitsService.transition()`, which enforces the allowed moves.
 */
export const VisitStatus = {
  /** Phase 2: pre-registered by a host, not yet arrived. */
  INVITED: 'INVITED',
  /** Submitted at the gate; waiting for the approval chain. */
  PENDING_APPROVAL: 'PENDING_APPROVAL',
  /** Admitted and on the premises. */
  CHECKED_IN: 'CHECKED_IN',
  /** Left the premises (badge scanned out or manual check-out). */
  CHECKED_OUT: 'CHECKED_OUT',
  /** Rejected by an approver. */
  REJECTED: 'REJECTED',
  /** Stopped by a watchlist BLOCK entry. */
  BLOCKED: 'BLOCKED',
} as const;
/** A visit lifecycle state. See {@link VisitStatus}. */
export type VisitStatus = (typeof VisitStatus)[keyof typeof VisitStatus];
/** All visit states, for `z.enum()` and selects. */
export const VISIT_STATUSES = Object.values(VisitStatus) as [VisitStatus, ...VisitStatus[]];

/**
 * Codes of the built-in (system) roles seeded for every tenant (SYSTEM_DESIGN §8).
 * Tenants may add custom roles; those have their own codes, so code that receives a role code
 * from the database must accept any string and only use this list for the built-in defaults.
 */
export const RoleCode = {
  /** Vedra Tech operator: manages tenants and licences. */
  SUPER_ADMIN: 'SUPER_ADMIN',
  /** Client administrator: configures the tenant. */
  ADMIN: 'ADMIN',
  /** Head of security: oversees guards, watchlist and reports. */
  SECURITY_ADMIN: 'SECURITY_ADMIN',
  /** Gate guard / receptionist: checks visitors in and out. */
  GUARD: 'GUARD',
  /** Employee who receives visitors and approves them. */
  HOST: 'HOST',
  /** Read-only access to the audit trail. */
  AUDITOR: 'AUDITOR',
} as const;
/** A system role code. See {@link RoleCode}. */
export type RoleCode = (typeof RoleCode)[keyof typeof RoleCode];
/** All system role codes. */
export const ROLE_CODES = Object.values(RoleCode) as [RoleCode, ...RoleCode[]];

/** Who performed an audited action (SYSTEM_DESIGN §7, `audit_logs.actor_type`). */
export const ActorType = {
  /** A logged-in user. */
  USER: 'USER',
  /** A scheduled job or the server itself. */
  SYSTEM: 'SYSTEM',
  /** An unauthenticated caller, e.g. a failed login or a visitor invite link. */
  PUBLIC: 'PUBLIC',
  /** An integration using an API key (Phase 3). */
  API: 'API',
} as const;
/** An audit actor type. See {@link ActorType}. */
export type ActorType = (typeof ActorType)[keyof typeof ActorType];
/** All actor types. */
export const ACTOR_TYPES = Object.values(ActorType) as [ActorType, ...ActorType[]];

/** Result of an audited action (SYSTEM_DESIGN §11.2). */
export const Outcome = {
  SUCCESS: 'SUCCESS',
  /** Refused for a business or permission reason (403, locked account, watchlist block). */
  DENIED: 'DENIED',
  /** Attempted but failed (bad credentials, technical error). */
  FAILED: 'FAILED',
} as const;
/** An audit outcome. See {@link Outcome}. */
export type Outcome = (typeof Outcome)[keyof typeof Outcome];
/** All outcomes. */
export const OUTCOMES = Object.values(Outcome) as [Outcome, ...Outcome[]];

/** Audit categories (SYSTEM_DESIGN §11.1). The first segment of every audit action. */
export const AuditCategory = {
  AUTH: 'AUTH',
  VISIT: 'VISIT',
  APPROVAL: 'APPROVAL',
  WATCHLIST: 'WATCHLIST',
  DATA_ACCESS: 'DATA_ACCESS',
  CONFIG: 'CONFIG',
  ADMIN: 'ADMIN',
  NOTIFY: 'NOTIFY',
  SYSTEM: 'SYSTEM',
  SECURITY: 'SECURITY',
} as const;
/** An audit category. See {@link AuditCategory}. */
export type AuditCategory = (typeof AuditCategory)[keyof typeof AuditCategory];
/** All audit categories. */
export const AUDIT_CATEGORIES = Object.values(AuditCategory) as [AuditCategory, ...AuditCategory[]];

/**
 * Audit actions for authentication (step 1). Naming: `CATEGORY.PAST_TENSE_VERB`
 * (CONVENTIONS §6). The login method (password or PIN) goes into the record's `meta`, not
 * into the action name, so reports can count all logins with one filter.
 */
export const AUTH_ACTIONS = [
  'AUTH.LOGGED_IN',
  'AUTH.LOGIN_FAILED',
  /** Too many failed attempts; the account is locked for a while (§10). */
  'AUTH.ACCOUNT_LOCKED',
  'AUTH.LOGGED_OUT',
  /**
   * Reserved. Not written in step 1: a refresh every 15 minutes per open tab would outgrow the
   * business events (ADR-017). Kept so a later `audit.logTokenRefresh` setting can enable it.
   */
  'AUTH.TOKEN_REFRESHED',
  'AUTH.PASSWORD_RESET',
  'AUTH.PIN_RESET',
  'AUTH.SESSION_REVOKED',
] as const;

/**
 * Security events step 1 also needs: the permission guard and the login rate limiter
 * record refusals (SYSTEM_DESIGN §11.1 `SECURITY`).
 */
export const SECURITY_ACTIONS = [
  'SECURITY.PERMISSION_DENIED',
  'SECURITY.RATE_LIMITED',
  'SECURITY.CROSS_TENANT_ATTEMPTED',
  /**
   * A refresh token was presented again after it had been rotated (likely stolen): the whole
   * token family (session) is revoked.
   */
  'SECURITY.REFRESH_TOKEN_REUSED',
] as const;

/** Server/job events (SYSTEM_DESIGN §11.1 `SYSTEM`). The actor type is SYSTEM unless a user ran it. */
export const SYSTEM_ACTIONS = [
  /** The API process started (one row per active tenant, ADR-016). `meta` has the version. */
  'SYSTEM.APP_STARTED',
  /** The audit hash chain was verified; `meta.status` is OK or BROKEN (§11.3). */
  'SYSTEM.AUDIT_CHAIN_VERIFIED',
] as const;

/**
 * Sensitive reads (SYSTEM_DESIGN §11.1 `DATA_ACCESS`), written through the batched
 * `AuditService.recordAccess()`. Later steps add photo/ID/visit/export views here.
 */
export const DATA_ACCESS_ACTIONS = [
  'DATA_ACCESS.AUDIT_TRAIL_VIEWED',
  /** A visit detail (custom answers) was opened. */
  'DATA_ACCESS.VISIT_VIEWED',
  /** A stored photo was streamed (`GET /files/:id`). */
  'DATA_ACCESS.PHOTO_VIEWED',
  /** A report was exported; `meta` holds the filters and the row count. */
  'DATA_ACCESS.REPORT_EXPORTED',
  /** The audit trail was exported (`meta` = filters, format, row count). */
  'DATA_ACCESS.AUDIT_EXPORTED',
] as const;

/** Visit lifecycle events (SYSTEM_DESIGN §11.1 `VISIT`), written by `VisitsService.transition()`. */
export const VISIT_ACTIONS = [
  /** Admitted at the gate (directly, after approval, or by override). */
  'VISIT.CHECKED_IN',
  /** Submitted; waiting for the host's decision. */
  'VISIT.APPROVAL_REQUESTED',
  'VISIT.CHECKED_OUT',
  /** Corrected by a supervisor (visit.edit); `changes` = field names, `reason` mandatory. */
  'VISIT.EDITED',
  /** A guard admitted a pending visit without the host's answer; `reason` is mandatory. */
  'VISIT.OVERRIDDEN',
  /** Refused at the gate by a watchlist BLOCK entry. */
  'VISIT.BLOCKED',
  /** A visitor photo was uploaded (metadata only; the image is never in the audit row). */
  'VISIT.PHOTO_UPLOADED',
] as const;

/** Host decisions (SYSTEM_DESIGN §11.1 `APPROVAL`). */
export const APPROVAL_ACTIONS = ['APPROVAL.APPROVED', 'APPROVAL.REJECTED'] as const;

/** Watchlist events (SYSTEM_DESIGN §11.1 `WATCHLIST`). */
export const WATCHLIST_ACTIONS = [
  /** A check-in matched a watchlist entry; `meta.action` is ALERT or BLOCK. */
  'WATCHLIST.MATCHED',
  'WATCHLIST.ENTRY_ADDED',
  'WATCHLIST.ENTRY_UPDATED',
  'WATCHLIST.ENTRY_DEACTIVATED',
  'WATCHLIST.ENTRY_REACTIVATED',
] as const;

/** Configuration changes (SYSTEM_DESIGN §11.1 `CONFIG`). */
export const CONFIG_ACTIONS = [
  'CONFIG.VISITOR_TYPE_CREATED',
  'CONFIG.VISITOR_TYPE_UPDATED',
  /** A new form version was published; `changes` lists added/removed/changed fields. */
  'CONFIG.FORM_PUBLISHED',
  'CONFIG.VISITOR_IDENTIFIER_CHANGED',
] as const;

/** People administration (SYSTEM_DESIGN §11.1 `ADMIN`, ADR-025). `changes` never hold secrets or personal data. */
export const ADMIN_ACTIONS = [
  'ADMIN.USER_CREATED',
  'ADMIN.USER_UPDATED',
  'ADMIN.USER_DEACTIVATED',
  'ADMIN.USER_REACTIVATED',
  'ADMIN.USER_PASSWORD_RESET',
  'ADMIN.USER_PIN_RESET',
  'ADMIN.USER_UNLOCKED',
  'ADMIN.EMPLOYEE_CREATED',
  'ADMIN.EMPLOYEE_UPDATED',
  'ADMIN.EMPLOYEE_DEACTIVATED',
  'ADMIN.EMPLOYEE_REACTIVATED',
  /** CSV import applied; `meta` = mode + counts only. */
  'ADMIN.EMPLOYEES_IMPORTED',
  'ADMIN.SITE_CREATED',
  'ADMIN.SITE_UPDATED',
  'ADMIN.SITE_DEACTIVATED',
  'ADMIN.SITE_REACTIVATED',
  'ADMIN.GATE_CREATED',
  'ADMIN.GATE_UPDATED',
  'ADMIN.GATE_DEACTIVATED',
  'ADMIN.GATE_REACTIVATED',
  'ADMIN.ROLE_CREATED',
  /** `changes.permissions` = codes added / removed. */
  'ADMIN.ROLE_UPDATED',
  'ADMIN.ROLE_DELETED',
] as const;

/**
 * Every audit action known to the code. Later steps append their own lists here
 * (`VISIT_ACTIONS`, `CONFIG_ACTIONS`, …) so the union stays the single source of truth.
 */
export const AUDIT_ACTIONS = [
  ...AUTH_ACTIONS,
  ...SECURITY_ACTIONS,
  ...SYSTEM_ACTIONS,
  ...DATA_ACCESS_ACTIONS,
  ...VISIT_ACTIONS,
  ...APPROVAL_ACTIONS,
  ...WATCHLIST_ACTIONS,
  ...CONFIG_ACTIONS,
  ...ADMIN_ACTIONS,
] as const;
/** An audit action string such as `AUTH.LOGIN_FAILED`. */
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/**
 * Returns the category part of an audit action (`AUTH.LOGGED_IN` → `AUTH`).
 *
 * @param action - A known audit action.
 * @returns Its category; the type system guarantees the prefix is a valid category.
 */
export function categoryOfAction(action: AuditAction): AuditCategory {
  return action.slice(0, action.indexOf('.')) as AuditCategory;
}
