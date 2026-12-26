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
  /** Phase 2 (Step 8, ADR-038): an invited person taken off the invite before arriving. */
  CANCELLED: 'CANCELLED',
  /** Phase 2 (Step 8, ADR-038): an invited person who did not arrive within the window + grace. */
  NO_SHOW: 'NO_SHOW',
  /** Waited at the gate, but nobody answered by the end of the site's day (PENDING_EXPIRY job). */
  EXPIRED: 'EXPIRED',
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
  /** Pre-registration (Phase 2 Step 8, ADR-038). */
  INVITE: 'INVITE',
} as const;
/** An audit category. See {@link AuditCategory}. */
export type AuditCategory = (typeof AuditCategory)[keyof typeof AuditCategory];
/** All audit categories. */
export const AUDIT_CATEGORIES = Object.values(AuditCategory) as [AuditCategory, ...AuditCategory[]];

/**
 * Audit actions for authentication (step 1). Naming: `CATEGORY.PAST_TENSE_VERB`
 * (CONVENTIONS §6). The login method goes into the record's `meta`, not into the action name,
 * so reports can count all logins with one filter. PIN login was removed (ADR-041); the PIN
 * actions stay in the catalogue because existing audit rows use them.
 */
export const AUTH_ACTIONS = [
  'AUTH.LOGGED_IN',
  'AUTH.LOGIN_FAILED',
  /**
   * Too many failed attempts; the account was locked for a while. No longer written since
   * ADR-047 (growing delay instead of a lock); kept because existing audit rows use it.
   */
  'AUTH.ACCOUNT_LOCKED',
  /**
   * Wrong passwords reached `auth.lockout.maxAttempts`: from now on each try on the account must
   * wait longer (1 s, 2 s, 4 s …). Once per episode; the account is never locked (ADR-047).
   */
  'AUTH.LOGIN_DELAYED',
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
  /**
   * An upload was refused because it is not a usable image (not an image, an unsupported
   * format, or too many pixels: a decompression bomb). `meta.reason`, no file content;
   * recorded at most once per user per 10 minutes (SECURITY_PLAN A2).
   */
  'SECURITY.UPLOAD_BLOCKED',
] as const;

/** Server/job events (SYSTEM_DESIGN §11.1 `SYSTEM`). The actor type is SYSTEM unless a user ran it. */
export const SYSTEM_ACTIONS = [
  /** The API process started (one row per active tenant, ADR-016). `meta` has the version. */
  'SYSTEM.APP_STARTED',
  /** The audit hash chain was verified; `meta.status` is OK or BROKEN (§11.3). */
  'SYSTEM.AUDIT_CHAIN_VERIFIED',
  /** Retention purge deleted old photos (`meta` = counts and cut-off; ADR-034). */
  'SYSTEM.RETENTION_PURGED',
  /** Retention anonymised old visits/visitors (`meta` = counts and cut-off). */
  'SYSTEM.VISITS_ANONYMISED',
  /** A signed audit archive file was written (`meta` = seq range, row count, file hash). */
  'SYSTEM.AUDIT_ARCHIVED',
  /** An admin asked for a job to run now (`meta.type`). */
  'SYSTEM.JOB_REQUESTED',
  /** A scheduled job gave up after its last attempt (`meta` = type, attempts; no payload). */
  'SYSTEM.JOB_FAILED',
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
  /**
   * The visitor register was opened on the Reports screen; `meta` = period, names of the filters
   * in use, total, `fullMobiles`; never the search text.
   */
  'DATA_ACCESS.REPORT_VIEWED',
  /** A report was exported; `meta` holds the period, the filter names and the row count. */
  'DATA_ACCESS.REPORT_EXPORTED',
  /** The audit trail was exported (`meta` = filters, format, row count). */
  'DATA_ACCESS.AUDIT_EXPORTED',
  /**
   * A host downloaded the PDF list of their invites for one day, to share it (ADR-055).
   * `meta` = date, invite and people counts, `fullMobiles`; never a name or number.
   */
  'DATA_ACCESS.INVITE_LIST_EXPORTED',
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
  /** A check-out was taken back within the undo window; `reason` mandatory (ADR-034). */
  'VISIT.CHECKOUT_UNDONE',
  /** The overstay job found the visit past its expected check-out (+ grace). */
  'VISIT.OVERSTAY_FLAGGED',
  /** An invited person did not arrive within the window + late grace (job, ADR-038). */
  'VISIT.MARKED_NO_SHOW',
  // The approval request ran out at the end of the site's day (SYSTEM actor).
  'VISIT.PENDING_EXPIRED',
  /**
   * The visit's own host confirmed in the app that the visitor has met them ("Met host",
   * ADR-050). `meta.minutesAfterCheckIn` only; no names or numbers.
   */
  'VISIT.HOST_MET',
  /**
   * A PDF of the visitor pass was made at the gate, to share it (ADR-064). The app that receives
   * it is chosen in the device's share sheet and is not known to the system.
   */
  'VISIT.BADGE_PDF_CREATED',
] as const;

/**
 * Pre-registration events (Phase 2 Step 8, ADR-038). Entity `Invite` (label `Invite <date>
 * (<n> people)`), except VISITOR_CANCELLED, which is recorded on the person's `Visit` so it shows
 * on the visit timeline. Names, mobiles, e-mails, purpose and notes are never recorded: `changes`
 * say `"[changed]"` for them, and the cancel reason is not copied (`meta.hasReason`).
 */
export const INVITE_ACTIONS = [
  'INVITE.CREATED',
  /** Window / gate (from→to), purpose or note (`"[changed]"`). */
  'INVITE.UPDATED',
  /** The whole invite was cancelled; `meta.visitorsCancelled`. */
  'INVITE.CANCELLED',
  /** One person was taken off the invite (entity Visit, `meta.inviteId`). */
  'INVITE.VISITOR_CANCELLED',
  /** Nobody is left to arrive and someone arrived (after an arrival, cancel or the job). */
  'INVITE.COMPLETED',
  /** Nobody arrived within the window + late grace (job). */
  'INVITE.EXPIRED',
] as const;

/** Approval chain events (SYSTEM_DESIGN §11.1 `APPROVAL`, §5.7). */
export const APPROVAL_ACTIONS = [
  'APPROVAL.APPROVED',
  'APPROVAL.REJECTED',
  /** A SEQUENTIAL chain step approved; the next step was asked (`meta.stepIndex`). */
  'APPROVAL.STEP_APPROVED',
  /** The policy's `autoApproveIf` matched (or onFinalTimeout AUTO_APPROVE): no human decision. */
  'APPROVAL.AUTO_APPROVED',
  /** onFinalTimeout AUTO_REJECT. */
  'APPROVAL.AUTO_REJECTED',
  /** A step's time ran out (`meta.stepIndex`, `meta.onFinalTimeout` for the last step). */
  'APPROVAL.TIMED_OUT',
  /** The request moved to the next step (after a timeout, or because nobody could decide). */
  'APPROVAL.ESCALATED',
  /** Open steps were closed because the visit ended another way (override, undo). */
  'APPROVAL.CANCELLED',
] as const;

/** Notification events (SYSTEM_DESIGN §11.1 `NOTIFY`, ADR-034). Never carry message text. */
export const NOTIFY_ACTIONS = [
  /** A notification was delivered to its channel (`meta` = channel, event, devices). */
  'NOTIFY.SENT',
  /** Delivery failed for good, or a channel was not usable (`meta.error` code only). */
  'NOTIFY.FAILED',
  /** A browser/device registered for Web Push. */
  'NOTIFY.DEVICE_SUBSCRIBED',
  /** A device was removed (by the user, or by the sender after 404/410 from the push service). */
  'NOTIFY.DEVICE_UNSUBSCRIBED',
  /** "Send test alert" (§6.3). */
  'NOTIFY.TEST_REQUESTED',
  /** In-app notifications were marked read (`meta.count`). */
  'NOTIFY.MARKED_READ',
] as const;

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
  /** A registry override was set (`changes` = key from→to; sensitive keys "[redacted]"). Step 2. */
  'CONFIG.SETTING_CHANGED',
  /** A registry override was removed (the scope inherits again). */
  'CONFIG.SETTING_RESET',
  /** A config history row was restored; `reason` mandatory. */
  'CONFIG.ROLLED_BACK',
  'CONFIG.FORM_DRAFT_SAVED',
  'CONFIG.FORM_DRAFT_DISCARDED',
  'CONFIG.FLOW_CREATED',
  'CONFIG.FLOW_DRAFT_SAVED',
  'CONFIG.FLOW_DRAFT_DISCARDED',
  'CONFIG.FLOW_PUBLISHED',
  'CONFIG.FLOW_ACTIVATED',
  'CONFIG.FLOW_DEACTIVATED',
  'CONFIG.BADGE_TEMPLATE_CREATED',
  'CONFIG.BADGE_TEMPLATE_UPDATED',
  'CONFIG.BADGE_TEMPLATE_DEFAULT_CHANGED',
  'CONFIG.BADGE_TEMPLATE_ACTIVATED',
  'CONFIG.BADGE_TEMPLATE_DEACTIVATED',
  'CONFIG.LOOKUP_LIST_CREATED',
  'CONFIG.LOOKUP_LIST_UPDATED',
  'CONFIG.LOOKUP_ITEM_CREATED',
  'CONFIG.LOOKUP_ITEM_UPDATED',
  'CONFIG.LABEL_SET',
  'CONFIG.LABEL_RESET',
  /* Approval policies, notification rules/templates, channels (Step 5, ADR-034). */
  'CONFIG.POLICY_CREATED',
  'CONFIG.POLICY_PUBLISHED',
  'CONFIG.POLICY_ACTIVATED',
  'CONFIG.POLICY_DEACTIVATED',
  /** A visitor type was linked to (or unlinked from) an approval policy. */
  'CONFIG.VISITOR_TYPE_POLICY_LINKED',
  'CONFIG.NOTIFICATION_RULE_CREATED',
  'CONFIG.NOTIFICATION_RULE_UPDATED',
  'CONFIG.NOTIFICATION_RULE_ACTIVATED',
  'CONFIG.NOTIFICATION_RULE_DEACTIVATED',
  'CONFIG.NOTIFICATION_TEMPLATE_SET',
  'CONFIG.NOTIFICATION_TEMPLATE_RESET',
  /** Channel switch / settings / credentials changed (secrets only as "[redacted]"). */
  'CONFIG.CHANNEL_UPDATED',
  /* Bundles and presets (Step 7). */
  /** The configuration was downloaded as a bundle (`meta` = counts). */
  'CONFIG.BUNDLE_EXPORTED',
  /** A bundle was applied (`meta` = counts per entity). */
  'CONFIG.BUNDLE_IMPORTED',
  /** An industry preset was applied (`meta.preset` + counts). */
  'CONFIG.PRESET_APPLIED',
] as const;

/** People administration (SYSTEM_DESIGN §11.1 `ADMIN`, ADR-025). `changes` never hold secrets or personal data. */
export const ADMIN_ACTIONS = [
  'ADMIN.USER_CREATED',
  'ADMIN.USER_UPDATED',
  'ADMIN.USER_DEACTIVATED',
  'ADMIN.USER_REACTIVATED',
  'ADMIN.USER_PASSWORD_RESET',
  /** Historical (PIN login removed, ADR-041): kept so older audit rows still label. */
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
  /** Saved report definitions (§5.4); `changes` = name/sharing, never filter values. */
  'ADMIN.SAVED_REPORT_CREATED',
  'ADMIN.SAVED_REPORT_UPDATED',
  'ADMIN.SAVED_REPORT_DELETED',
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
  ...NOTIFY_ACTIONS,
  ...WATCHLIST_ACTIONS,
  ...CONFIG_ACTIONS,
  ...ADMIN_ACTIONS,
  ...INVITE_ACTIONS,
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
