/**
 * @file config/codes.ts
 * @module shared/config
 *
 * Code lists of the configuration, forms/flows/badges and approvals/notifications tables
 * (migrations config_core, forms_flows_badges, approvals_notifications; ADR-029). The database
 * guards each list with a CHECK constraint (text + CHECK, ADR-014); these constants are the
 * TypeScript side of the same lists. **Keep both in sync**: a value added here without a
 * migration is refused by the database, and a value added in a migration but not here cannot be
 * produced by the code.
 *
 * Each list is a readonly tuple usable with `z.enum(...)` plus a union type of the same name.
 */

/** Scopes a config override can be set at (`config_entries.scope_type`, SYSTEM_DESIGN §5.2). */
export const CONFIG_SCOPE_TYPES = ['TENANT', 'SITE', 'GATE', 'VISITOR_TYPE', 'ROLE'] as const;
/** A config scope type. */
export type ConfigScopeType = (typeof CONFIG_SCOPE_TYPES)[number];

/**
 * Resolution order, most specific first (ADR-032): GATE → SITE → VISITOR_TYPE → ROLE → TENANT →
 * registry default. A key only takes part at the scopes its registry entry allows.
 */
export const CONFIG_SCOPE_PRECEDENCE: readonly ConfigScopeType[] = [
  'GATE',
  'SITE',
  'VISITOR_TYPE',
  'ROLE',
  'TENANT',
];

/** Entities whose changes are kept in `config_history.entity`. */
export const CONFIG_HISTORY_ENTITIES = [
  'ConfigEntry',
  'Form',
  'CheckinFlow',
  'BadgeTemplate',
  'ApprovalPolicy',
  'NotificationRule',
  'NotificationTemplate',
  'ChannelConfig',
  'LookupList',
  'LookupItem',
  'LabelOverride',
  'VisitorType',
  'Bundle',
] as const;
/** An entity kept in config history. */
export type ConfigHistoryEntity = (typeof CONFIG_HISTORY_ENTITIES)[number];

/** What a config history row records (`config_history.action`). */
export const CONFIG_HISTORY_ACTIONS = [
  'CREATED',
  'UPDATED',
  'DELETED',
  'DRAFT_SAVED',
  'PUBLISHED',
  'ROLLED_BACK',
  'IMPORTED',
] as const;
/** A config history action. */
export type ConfigHistoryAction = (typeof CONFIG_HISTORY_ACTIONS)[number];

/** Badge paper sizes (`badge_templates.paper`). */
export const BADGE_PAPER_SIZES = ['THERMAL_58', 'THERMAL_80', 'A6', 'A4'] as const;
/** A badge paper size. */
export type BadgePaperSize = (typeof BADGE_PAPER_SIZES)[number];

/** Blocks a badge template can print (`badge_templates.definition.blocks[].type`). */
export const BADGE_BLOCK_TYPES = [
  'TYPE_BAND',
  'LOGO',
  'PHOTO',
  'NAME',
  'COMPANY',
  'HOST',
  'BADGE_NO',
  'VALID_UNTIL',
  'QR',
  'ORG_NAME',
  'TEXT',
] as const;
/** A badge block type. */
export type BadgeBlockType = (typeof BADGE_BLOCK_TYPES)[number];

/**
 * Check-in step ids (SYSTEM_DESIGN §5.6). MVP catalogue; Phase 2 adds SIGNATURE, NDA,
 * SAFETY_VIDEO, VEHICLE, MATERIALS. `MOBILE` is the visitor-identifier step (ADR-024).
 */
export const CHECKIN_STEP_IDS = [
  'MOBILE',
  'OTP',
  'TYPE',
  'PHOTO',
  'FORM',
  'ID_PROOF',
  'HOST',
  'CONSENT',
  'REVIEW',
] as const;
/** A check-in step id. */
export type CheckinStepId = (typeof CHECKIN_STEP_IDS)[number];

/** Steps every flow must contain (guardrail §5.11). */
export const REQUIRED_CHECKIN_STEPS: readonly CheckinStepId[] = ['MOBILE', 'REVIEW'];

/** What happens when the last approval step times out (`approval_policies.on_final_timeout`). */
export const APPROVAL_FINAL_TIMEOUT_ACTIONS = [
  'WAIT',
  'GUARD_OVERRIDE',
  'AUTO_APPROVE',
  'AUTO_REJECT',
] as const;
/** An approval final-timeout action. */
export type ApprovalFinalTimeoutAction = (typeof APPROVAL_FINAL_TIMEOUT_ACTIONS)[number];

/** Approver kinds of an approval step (`approvals.approver_type`). */
export const APPROVER_TYPES = ['HOST', 'HOST_MANAGER', 'ROLE', 'USER'] as const;
/** An approver kind. */
export type ApproverType = (typeof APPROVER_TYPES)[number];

/** Approval step statuses (`approvals.status`). */
export const APPROVAL_STATUSES = [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'TIMED_OUT',
  'SKIPPED',
  'CANCELLED',
] as const;
/** An approval step status. */
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

/** Notification events (`notification_rules.event`, templates, outbox; §5.8). */
export const NOTIFICATION_EVENTS = [
  'VISITOR_ARRIVED',
  'APPROVAL_REQUESTED',
  'APPROVAL_DECIDED',
  'VISITOR_CHECKED_OUT',
  'OVERSTAY',
  'WATCHLIST_HIT',
  'APPROVAL_TIMEOUT',
  'DAILY_SUMMARY',
] as const;
/** A notification event. */
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

/** Delivery channels (§6.1). */
export const NOTIFICATION_CHANNELS = [
  'PUSH',
  'IN_APP_RING',
  'IN_APP',
  'GUARD_CALL',
  'CONSOLE',
  'EMAIL',
  'SMS',
  'WHATSAPP',
  'VOICE',
] as const;
/** A notification channel. */
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

/** Outbox statuses (`notifications.status`). */
export const NOTIFICATION_STATUSES = [
  'PENDING',
  'SENDING',
  'SENT',
  'DELIVERED',
  'FAILED',
  'SKIPPED',
  'CANCELLED',
] as const;
/** An outbox status. */
export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];

/** Scheduled task statuses (`scheduled_tasks.status`). */
export const SCHEDULED_TASK_STATUSES = ['PENDING', 'RUNNING', 'DONE', 'FAILED', 'CANCELLED'] as const;
/** A scheduled task status. */
export type ScheduledTaskStatus = (typeof SCHEDULED_TASK_STATUSES)[number];

/**
 * How the steps of an approval policy combine (ROADMAP Step 5, ADR-034). Stored in
 * `approval_policies.definition.mode` (JSON, no DB CHECK; the API validates it).
 *   - ESCALATION (default, SYSTEM_DESIGN §5.7): one decision ends the chain; a step's timeout
 *     hands the request to the next step; after the last step `onFinalTimeout` applies.
 *   - SEQUENTIAL: every step must approve, in order (e.g. host, then security). A rejection at
 *     any step rejects; a step timeout applies `onFinalTimeout` at once.
 */
export const APPROVAL_CHAIN_MODES = ['ESCALATION', 'SEQUENTIAL'] as const;
/** An approval chain mode. */
export type ApprovalChainMode = (typeof APPROVAL_CHAIN_MODES)[number];

/** `notification_rules.recipient` CHECK (§5.8). */
export const NOTIFICATION_RECIPIENT_PATTERN =
  /^(HOST|HOST_MANAGER|CURRENT_APPROVER|GATE_GUARDS|ROLE:[A-Z][A-Z0-9_]{1,29}|USER:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** An approver reference in a policy step: HOST, HOST_MANAGER, ROLE:<CODE> or USER:<uuid>. */
export const APPROVER_REF_PATTERN =
  /^(HOST|HOST_MANAGER|ROLE:[A-Z][A-Z0-9_]{1,29}|USER:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** Ladder step actions that are not a message (§5.8). */
export const LADDER_ACTIONS = ['SHOW_CALL_HOST_TO_GUARD'] as const;
/** A ladder action. */
export type LadderAction = (typeof LADDER_ACTIONS)[number];

/**
 * Scheduled task types (`scheduled_tasks.type`; the DB only checks the UPPER_SNAKE format).
 *   APPROVAL_TIMEOUT    an approval step's due time (payload: visitId, stepIndex)
 *   NOTIFY_LADDER_STEP  a later rung of a notification ladder (payload: ruleId, ladderStep, …)
 *   OVERSTAY_SCAN       flags visits past their expected check-out (every few minutes)
 *   AUDIT_VERIFY        nightly hash-chain verification
 *   RETENTION_PURGE     nightly photo purge (retention.imageDays)
 *   VISIT_ANONYMISE     nightly visit/visitor anonymisation (retention.visitAnonymiseDays)
 *   AUDIT_ARCHIVE       nightly signed export of audit rows older than audit.retentionDays
 *   HOUSEKEEPING        nightly removal of finished tasks / old notifications
 *   INVITE_EXPIRY       invited people past window + late grace → NO_SHOW, invites closed
 *                       (every few minutes, Step 8, ADR-038)
 *   PENDING_EXPIRY      visits still waiting for approval after the site's day ended → EXPIRED
 *                       (every few minutes, `visit.expirePendingAtDayEnd`)
 */
export const SCHEDULED_TASK_TYPES = [
  'APPROVAL_TIMEOUT',
  'NOTIFY_LADDER_STEP',
  'OVERSTAY_SCAN',
  'AUDIT_VERIFY',
  'RETENTION_PURGE',
  'VISIT_ANONYMISE',
  'AUDIT_ARCHIVE',
  'HOUSEKEEPING',
  'INVITE_EXPIRY',
  'PENDING_EXPIRY',
] as const;
/** A scheduled task type. */
export type ScheduledTaskType = (typeof SCHEDULED_TASK_TYPES)[number];

/** Task types an admin may start on demand (`POST /admin/jobs/:type/run`). */
export const MANUAL_JOB_TYPES = [
  'OVERSTAY_SCAN',
  'AUDIT_VERIFY',
  'RETENTION_PURGE',
  'VISIT_ANONYMISE',
  'AUDIT_ARCHIVE',
  'INVITE_EXPIRY',
  'PENDING_EXPIRY',
] as const satisfies readonly ScheduledTaskType[];
/** A job an admin may start. */
export type ManualJobType = (typeof MANUAL_JOB_TYPES)[number];

/** `config_entries.key` CHECK: dotted camelCase with at least two segments. */
export const CONFIG_KEY_PATTERN = /^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9]+)+$/;
/** `lookup_lists.code` CHECK. */
export const LOOKUP_LIST_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,39}$/;
/** `lookup_items.code` CHECK. */
export const LOOKUP_ITEM_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_]{0,59}$/;
/** `label_overrides.locale` / `notification_templates.locale` CHECK (`en`, `hi`, `en-IN`). */
export const LOCALE_PATTERN = /^[a-z]{2}(-[A-Z]{2})?$/;
/** `label_overrides.key` CHECK (`visitor.singular`, `lookup.PURPOSE.INTERVIEW`). */
export const LABEL_KEY_PATTERN = /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/;
