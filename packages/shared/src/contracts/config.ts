/**
 * @file contracts/config.ts
 * @module shared/contracts
 *
 * Config Core API contract (ROADMAP Step 2, SYSTEM_DESIGN §5, §8; ADR-032). All routes are under
 * `/api/v1`, need a Bearer token, are tenant-scoped on the server and audited when they write.
 *
 *   GET  /config/snapshot                      any signed-in user  resolved config + labels + lookups (ETag)
 *   GET  /admin/config?siteId=&gateId=&visitorTypeId=&roleId=
 *                                              config.manage       every registry key: effective value
 *                                                                  for that scope + all its overrides
 *   PUT  /admin/config/:key                    config.manage       set an override     CONFIG.SETTING_CHANGED
 *   POST /admin/config/:key/reset              config.manage       remove an override  CONFIG.SETTING_RESET
 *   GET  /admin/config/history?entity=&entityId=&key=&cursor=&limit=
 *                                              config.manage       config_history, newest first
 *   POST /admin/config/rollback                config.manage       restore a history row  CONFIG.ROLLED_BACK
 *   POST /events/ticket                        any signed-in user  one-time SSE ticket (30 s)
 *   GET  /events?ticket=                       ticket              text/event-stream (see SSE below)
 *
 * The registry itself (labels, schemas, scopes, widgets) is NOT served: the web imports
 * `CONFIG_REGISTRY` from this package.
 *
 * Every write bumps `tenants.config_version`, writes `config_history` and its CONFIG audit record
 * in the same transaction, then publishes SSE `config.changed`.
 *
 * Sensitive keys (`sensitive: true`): the value is encrypted at rest (AES-256-GCM) and NEVER
 * returned: reads show `{ isSet: true }`; history stores `{"encrypted":true}`, so a secret
 * cannot be rolled back (409 CONFIG_SECRET_NOT_RESTORABLE) and must be entered again.
 */
import { z } from 'zod';
import {
  CONFIG_HISTORY_ACTIONS,
  CONFIG_HISTORY_ENTITIES,
  CONFIG_SCOPE_TYPES,
} from '../config/codes.js';

const Uuid = z.uuid();
const IsoDateTime = z.iso.datetime({ offset: true });

/** Error codes of the config routes (all `{ code, message, details? }`). */
export const ConfigErrorCode = {
  /** 404: the key is not in the registry. */
  CONFIG_KEY_UNKNOWN: 'CONFIG_KEY_UNKNOWN',
  /** 400: the key cannot be set at this scope (`details.allowedScopes`). */
  CONFIG_SCOPE_NOT_ALLOWED: 'CONFIG_SCOPE_NOT_ALLOWED',
  /** 404: the site / gate / visitor type / role of `scopeId` does not exist in the tenant. */
  CONFIG_SCOPE_NOT_FOUND: 'CONFIG_SCOPE_NOT_FOUND',
  /** 400 VALIDATION_FAILED is used for a value that fails the key's schema (path `value`). */
  /** 409: the new value equals the current override. */
  CONFIG_UNCHANGED: 'CONFIG_UNCHANGED',
  /** 404: reset of a scope that has no override. */
  CONFIG_OVERRIDE_NOT_FOUND: 'CONFIG_OVERRIDE_NOT_FOUND',
  /** 404: rollback of an unknown history row. */
  CONFIG_HISTORY_NOT_FOUND: 'CONFIG_HISTORY_NOT_FOUND',
  /** 409: the history row holds an encrypted value; secrets are entered again, not restored. */
  CONFIG_SECRET_NOT_RESTORABLE: 'CONFIG_SECRET_NOT_RESTORABLE',
  /** 400: rollback is not available for this entity/action (`details.entity`). */
  ROLLBACK_NOT_SUPPORTED: 'ROLLBACK_NOT_SUPPORTED',
  /** 401: SSE ticket unknown, used or expired. */
  SSE_TICKET_INVALID: 'SSE_TICKET_INVALID',
  /** 429: too many open live connections for this user (`details.max`). */
  SSE_TOO_MANY_CONNECTIONS: 'SSE_TOO_MANY_CONNECTIONS',
} as const;
/** A config error code. */
export type ConfigErrorCode = (typeof ConfigErrorCode)[keyof typeof ConfigErrorCode];

/* ------------------------------------------------------------------------- admin values -- */

/** Where an effective value comes from (`'DEFAULT'` = the registry default). */
export const ConfigSourceSchema = z.union([
  z.literal('DEFAULT'),
  z.object({ scopeType: z.enum(CONFIG_SCOPE_TYPES), scopeId: Uuid }),
]);

/**
 * A value as the admin API shows it. Plain keys: the JSON value. Sensitive keys: never the
 * value, only `{ isSet }`.
 */
export const ConfigShownValueSchema = z.union([
  z.object({ value: z.unknown() }),
  z.object({ isSet: z.boolean() }),
]);

/** One stored override of a key. */
export const ConfigOverrideItemSchema = z.object({
  scopeType: z.enum(CONFIG_SCOPE_TYPES),
  scopeId: Uuid,
  /** Site/gate/type/role name for display ("Head Office", "HQ / Main Gate"), tenant name for TENANT. */
  scopeLabel: z.string(),
  shown: ConfigShownValueSchema,
  version: z.number().int().min(1),
  updatedAt: IsoDateTime,
  updatedByName: z.string().nullable(),
});
/** One override. */
export type ConfigOverrideItem = z.infer<typeof ConfigOverrideItemSchema>;

/** `GET /admin/config` item: one registry key. */
export const ConfigAdminItemSchema = z.object({
  key: z.string(),
  sensitive: z.boolean(),
  /** Effective value for the requested scope. */
  effective: ConfigShownValueSchema,
  source: ConfigSourceSchema,
  /** Every override of this key in the tenant (all scopes). */
  overrides: z.array(ConfigOverrideItemSchema),
});
/** One key in the admin list. */
export type ConfigAdminItem = z.infer<typeof ConfigAdminItemSchema>;

/** `GET /admin/config` response. */
export const ConfigAdminListSchema = z.object({
  /** Tenant config version (bumped on every config write). */
  version: z.number().int(),
  items: z.array(ConfigAdminItemSchema),
});
/** Admin list response. */
export type ConfigAdminList = z.infer<typeof ConfigAdminListSchema>;

/** `GET /admin/config` query: the scope to compute effective values for (all optional). */
export const ConfigAdminQuerySchema = z.object({
  siteId: Uuid.optional(),
  /** A gate implies its site. */
  gateId: Uuid.optional(),
  visitorTypeId: Uuid.optional(),
  roleId: Uuid.optional(),
});
/** Admin list query. */
export type ConfigAdminQuery = z.infer<typeof ConfigAdminQuerySchema>;

/** Scope of a write. `scopeId` is omitted for TENANT (the server uses the tenant id). */
export const ConfigScopeRefSchema = z
  .object({
    scopeType: z.enum(CONFIG_SCOPE_TYPES),
    scopeId: Uuid.optional(),
  })
  .refine((s) => s.scopeType === 'TENANT' || s.scopeId !== undefined, {
    message: 'scopeId is required for this scope',
    path: ['scopeId'],
  });

/**
 * `PUT /admin/config/:key` body. `value` is validated with the key's registry schema (400
 * VALIDATION_FAILED, path `value`). Returns the key's `ConfigAdminItem` (tenant scope).
 * 409 CONFIG_UNCHANGED when equal to the stored override (sensitive keys are always written).
 */
export const ConfigSetSchema = z
  .object({
    scopeType: z.enum(CONFIG_SCOPE_TYPES),
    scopeId: Uuid.optional(),
    value: z.unknown(),
    /** Optional note, stored in history and the audit record. */
    reason: z.string().trim().min(1).max(300).optional(),
  })
  .refine((s) => s.scopeType === 'TENANT' || s.scopeId !== undefined, {
    message: 'scopeId is required for this scope',
    path: ['scopeId'],
  });
/** Set-override body. */
export type ConfigSet = z.infer<typeof ConfigSetSchema>;

/** `POST /admin/config/:key/reset` body: removes the override at that scope (→ inherits). */
export const ConfigResetSchema = z
  .object({
    scopeType: z.enum(CONFIG_SCOPE_TYPES),
    scopeId: Uuid.optional(),
    reason: z.string().trim().min(1).max(300).optional(),
  })
  .refine((s) => s.scopeType === 'TENANT' || s.scopeId !== undefined, {
    message: 'scopeId is required for this scope',
    path: ['scopeId'],
  });
/** Reset body. */
export type ConfigReset = z.infer<typeof ConfigResetSchema>;

/* ------------------------------------------------------------------------------ history -- */

/** `GET /admin/config/history` query. Cursor = the last item's id (UUID v7, time-ordered). */
export const ConfigHistoryQuerySchema = z.object({
  entity: z.enum(CONFIG_HISTORY_ENTITIES).optional(),
  entityId: z.string().max(80).optional(),
  key: z.string().max(80).optional(),
  cursor: Uuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
/** History query. */
export type ConfigHistoryQuery = z.infer<typeof ConfigHistoryQuerySchema>;

/** One `config_history` row. `before`/`after` never hold a secret (`{"encrypted":true}`). */
export const ConfigHistoryItemSchema = z.object({
  id: Uuid,
  entity: z.enum(CONFIG_HISTORY_ENTITIES),
  entityId: z.string(),
  configKey: z.string().nullable(),
  scopeType: z.enum(CONFIG_SCOPE_TYPES).nullable(),
  scopeId: Uuid.nullable(),
  version: z.number().int(),
  action: z.enum(CONFIG_HISTORY_ACTIONS),
  before: z.unknown().nullable(),
  after: z.unknown().nullable(),
  changedByName: z.string().nullable(),
  reason: z.string().nullable(),
  rollbackOfId: Uuid.nullable(),
  at: IsoDateTime,
  /** True when `POST /admin/config/rollback` accepts this row. */
  canRollback: z.boolean(),
});
/** A history row. */
export type ConfigHistoryItem = z.infer<typeof ConfigHistoryItemSchema>;

/** History page. */
export const ConfigHistoryPageSchema = z.object({
  items: z.array(ConfigHistoryItemSchema),
  nextCursor: Uuid.nullable(),
});
/** History page. */
export type ConfigHistoryPage = z.infer<typeof ConfigHistoryPageSchema>;

/**
 * `POST /admin/config/rollback`: restores the state a history row recorded as `after`
 * ("go back to this version"). ConfigEntry: sets the value (or removes the override when
 * `after` is null). CheckinFlow / BadgeTemplate: saves that definition as a new version.
 * LabelOverride: sets (or removes) the text. Other entities → 400 ROLLBACK_NOT_SUPPORTED.
 * Writes a ROLLED_BACK history row (`rollbackOfId`, reason) + `CONFIG.ROLLED_BACK`.
 * 409 CONFIG_UNCHANGED when the current state already equals it.
 */
export const ConfigRollbackSchema = z.object({
  historyId: Uuid,
  /** Mandatory (audit.reasonRequired includes rollback; DB CHECK ≥ 5 characters). */
  reason: z.string().trim().min(5).max(300),
});
/** Rollback body. */
export type ConfigRollback = z.infer<typeof ConfigRollbackSchema>;

/** `POST /admin/config/rollback` response: the new history row. */
export const ConfigRollbackResultSchema = z.object({ history: ConfigHistoryItemSchema });

/* ----------------------------------------------------------------------------- snapshot -- */

/** One active lookup list with its active items, as served to every screen. */
export const SnapshotLookupSchema = z.object({
  id: Uuid,
  code: z.string(),
  name: z.string(),
  items: z.array(
    z.object({
      id: Uuid,
      code: z.string(),
      label: z.string(),
      meta: z.record(z.string(), z.unknown()),
    }),
  ),
});

/**
 * `GET /config/snapshot` (any signed-in user). The resolved configuration for the caller's
 * scope: site and gate from `x-gate-id` (else the user's first site), the user's role.
 *
 * Caching: the response has a strong `ETag`; send it back as `If-None-Match` → `304 Not
 * Modified` (no body) while nothing changed. Refetch on SSE `config.changed`.
 */
export const ConfigSnapshotSchema = z.object({
  /** Tenant config version the snapshot was built from. */
  version: z.number().int(),
  scope: z.object({
    siteId: Uuid.nullable(),
    gateId: Uuid.nullable(),
    roleCode: z.string(),
  }),
  /** Effective value of every NON-sensitive registry key for this scope. */
  values: z.record(z.string(), z.unknown()),
  /**
   * Values that differ per visitor type (keys allowing scope VISITOR_TYPE that have type
   * overrides): `{ [visitorTypeId]: { [key]: value } }`. Missing = use `values`.
   */
  visitorTypeValues: z.record(z.string(), z.record(z.string(), z.unknown())),
  /** Tenant label overrides per locale: `{ en: { 'visitor.singular': 'Guest' } }`. */
  labels: z.record(z.string(), z.record(z.string(), z.string())),
  /** Active lookup lists with active items, by display order. */
  lookups: z.array(SnapshotLookupSchema),
});
/** The config snapshot. */
export type ConfigSnapshot = z.infer<typeof ConfigSnapshotSchema>;

/* ---------------------------------------------------------------------------------- SSE -- */

/**
 * `POST /events/ticket` response. EventSource cannot send an Authorization header, so the page
 * first asks for a ticket with its Bearer token and then opens
 * `new EventSource('/api/v1/events?ticket=' + ticket)`. A ticket is single-use and expires after
 * `expiresIn` seconds. When the stream ends (server restart, logout, 401) get a NEW ticket before
 * reconnecting: the browser's automatic retry reuses the old URL, which answers 401.
 */
export const SseTicketSchema = z.object({
  ticket: z.string(),
  expiresIn: z.number().int(),
});
/** SSE ticket. */
export type SseTicket = z.infer<typeof SseTicketSchema>;

/** SSE event names. */
export const SSE_EVENT_NAMES = [
  'ready',
  'config.changed',
  'visit.updated',
  'approval.requested',
  // Step 5 (contracts/notifications.ts has the payload schemas).
  'approval.escalated',
  'approval.callHost',
  'notification.created',
  // Step 8 (contracts/invites.ts `InviteUpdatedEventSchema`): { inviteId, siteId }.
  'invite.updated',
] as const;
/** An SSE event name. */
export type SseEventName = (typeof SSE_EVENT_NAMES)[number];

/**
 * `config.changed`: some configuration changed → refetch `/config/snapshot` (ETag makes an
 * unaffected screen cheap). `siteId` is set when only one site's values changed. Sent to every
 * connection of the tenant (site-specific changes: users of that site and config admins).
 */
export const ConfigChangedEventSchema = z.object({
  version: z.number().int(),
  siteId: Uuid.nullable(),
});
/** `config.changed` payload. */
export type ConfigChangedEvent = z.infer<typeof ConfigChangedEventSchema>;

/**
 * `visit.updated`: a visit was created or changed status/details (check-in, approval decision,
 * override, check-out, edit). IDs and status only, never personal data (CLAUDE.md rule 5): the
 * screen refetches what it shows. Sent to users who can view visits at that site and to the host.
 */
export const VisitUpdatedEventSchema = z.object({
  visitId: Uuid,
  siteId: Uuid,
  status: z.string(),
});
/** `visit.updated` payload. */
export type VisitUpdatedEvent = z.infer<typeof VisitUpdatedEventSchema>;

/** `approval.requested`: a visit waits for this host (ring screen). Sent to the host only. */
export const ApprovalRequestedEventSchema = z.object({
  visitId: Uuid,
  siteId: Uuid,
});
/** `approval.requested` payload. */
export type ApprovalRequestedEvent = z.infer<typeof ApprovalRequestedEventSchema>;

/** `ready`: sent once after connecting; `heartbeatSeconds` tells how often `: ping` comments come. */
export const SseReadyEventSchema = z.object({
  connectionId: z.string(),
  heartbeatSeconds: z.number().int(),
});
