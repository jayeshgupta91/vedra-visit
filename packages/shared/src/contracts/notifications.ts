/**
 * @file contracts/notifications.ts
 * @module shared/contracts
 *
 * Notification router, channels, in-app inbox and Web Push (ROADMAP Step 5; SYSTEM_DESIGN
 * §5.8, §6; ADR-029, ADR-034). Privacy rule (CLAUDE.md rule 5): nothing here carries a name,
 * mobile, email or ID number. Templates may only use the placeholders in
 * {@link TEMPLATE_PLACEHOLDERS}; push payloads hold ids, codes and the rendered template text.
 *
 * Routes (all `/api/v1`):
 *   Admin (config.manage)
 *     GET  /admin/notification-rules                    → { items: NotificationRule[] }
 *     POST /admin/notification-rules                    NotificationRuleUpsert → NotificationRule
 *     PUT  /admin/notification-rules/:id                NotificationRuleUpsert → version + 1
 *     POST /admin/notification-rules/:id/status         { isActive }
 *     GET  /admin/notification-templates                → { items: NotificationTemplate[] }
 *     PUT  /admin/notification-templates                NotificationTemplateUpsert (upsert on event+channel+locale)
 *     DELETE /admin/notification-templates/:id          → 204
 *     GET  /admin/channels                              → { items: ChannelConfig[] }
 *     PUT  /admin/channels/:channel                     ChannelConfigUpdate → ChannelConfig
 *   Admin (user.manage or org.manage)
 *     GET  /admin/push/readiness                        → { items: PushReadiness[] }
 *   Any signed-in user (own data only)
 *     GET  /notifications?unread=&cursor=&limit=        → NotificationPage (in-app inbox)
 *     POST /notifications/:id/read                      → 204
 *     POST /notifications/read-all                      → { count }
 *     GET  /push/public-key                             → PushPublicKey
 *     GET  /push/subscriptions                          → { items: PushDevice[] }
 *     POST /push/subscriptions                          PushSubscribe → PushDevice
 *     DELETE /push/subscriptions                        { endpoint } → 204
 *     POST /push/test                                   → PushTestResult
 *
 * SSE events added for Step 5 (contracts/config.ts `SSE_EVENT_NAMES`): `notification.created`
 * { notificationId, event } to the recipient; `approval.escalated` { visitId, siteId, stepIndex }
 * and `approval.callHost` { visitId, siteId } to gate users of the site.
 */
import { z } from 'zod';
import {
  LADDER_ACTIONS,
  LOCALE_PATTERN,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_EVENTS,
  NOTIFICATION_RECIPIENT_PATTERN,
  NOTIFICATION_STATUSES,
} from '../config/codes.js';

const Uuid = z.uuid();
const IsoDateTime = z.iso.datetime({ offset: true });

/** Error codes of the notification routes. */
export const NotificationErrorCode = {
  NOTIFICATION_RULE_NOT_FOUND: 'NOTIFICATION_RULE_NOT_FOUND',
  NOTIFICATION_RULE_NAME_TAKEN: 'NOTIFICATION_RULE_NAME_TAKEN',
  NOTIFICATION_RULE_UNCHANGED: 'NOTIFICATION_RULE_UNCHANGED',
  NOTIFICATION_TEMPLATE_NOT_FOUND: 'NOTIFICATION_TEMPLATE_NOT_FOUND',
  NOTIFICATION_TEMPLATE_UNCHANGED: 'NOTIFICATION_TEMPLATE_UNCHANGED',
  CHANNEL_UNCHANGED: 'CHANNEL_UNCHANGED',
  NOTIFICATION_NOT_FOUND: 'NOTIFICATION_NOT_FOUND',
  /** 400: the push endpoint is not a known browser push service (SSRF guard). */
  PUSH_ENDPOINT_NOT_ALLOWED: 'PUSH_ENDPOINT_NOT_ALLOWED',
  /** 404 on unsubscribe: no such device of the caller. */
  PUSH_SUBSCRIPTION_NOT_FOUND: 'PUSH_SUBSCRIPTION_NOT_FOUND',
  /** 409 on test: the server has no VAPID keys (push is switched off for this installation). */
  PUSH_NOT_CONFIGURED: 'PUSH_NOT_CONFIGURED',
} as const;
/** A notification error code. */
export type NotificationErrorCode =
  (typeof NotificationErrorCode)[keyof typeof NotificationErrorCode];

/* --------------------------------------------------------------------------- templates -- */

/**
 * The only placeholders a template may use. None of them is personal data: the app shows
 * names and photos after the recipient signs in.
 */
export const TEMPLATE_PLACEHOLDERS = [
  'visitorType',
  'gate',
  'site',
  'badgeNo',
  'decision',
  'minutes',
] as const;
/** A template placeholder. */
export type TemplatePlaceholder = (typeof TEMPLATE_PLACEHOLDERS)[number];
/** Values to fill a template with (missing values render as an empty string). */
export type TemplateVars = Partial<Record<TemplatePlaceholder, string | number | null>>;

const PLACEHOLDER_RE = /\{\{\s*([A-Za-z0-9_.]+)\s*\}\}/g;

/**
 * Lists placeholders a template text uses that are not allowed.
 *
 * @param text - Title or body.
 * @returns Unknown placeholder names (empty when the text is fine).
 */
export function unknownTemplatePlaceholders(text: string): string[] {
  const allowed = new Set<string>(TEMPLATE_PLACEHOLDERS);
  const bad = new Set<string>();
  for (const m of text.matchAll(PLACEHOLDER_RE)) {
    const name = m[1] ?? '';
    if (!allowed.has(name)) bad.add(name);
  }
  return [...bad];
}

/**
 * Fills `{{placeholder}}`s. Unknown or missing values become an empty string, so a template can
 * never leak something that was not deliberately passed in.
 *
 * @param text - Template text.
 * @param vars - Values.
 * @returns The rendered text (whitespace runs collapsed, trimmed).
 */
export function renderTemplate(text: string, vars: TemplateVars): string {
  return text
    .replace(PLACEHOLDER_RE, (_, name: string) => {
      const v = (vars as Record<string, unknown>)[name];
      return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
    })
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

const TemplateText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .superRefine((t, ctx) => {
      const bad = unknownTemplatePlaceholders(t);
      if (bad.length > 0) {
        ctx.addIssue({
          code: 'custom',
          message: `Unknown placeholder(s): ${bad.join(', ')}. Allowed: ${TEMPLATE_PLACEHOLDERS.join(', ')}`,
        });
      }
    });

/** `PUT /admin/notification-templates` body (upsert on event + channel + locale). */
export const NotificationTemplateUpsertSchema = z.object({
  event: z.enum(NOTIFICATION_EVENTS),
  channel: z.enum(NOTIFICATION_CHANNELS),
  locale: z.string().regex(LOCALE_PATTERN),
  title: TemplateText(120),
  body: TemplateText(2000),
  isActive: z.boolean().default(true),
});
/** Template upsert body. */
export type NotificationTemplateUpsert = z.input<typeof NotificationTemplateUpsertSchema>;

/** A template. */
export const NotificationTemplateSchema = z.object({
  id: Uuid,
  event: z.enum(NOTIFICATION_EVENTS),
  channel: z.enum(NOTIFICATION_CHANNELS),
  locale: z.string(),
  title: z.string(),
  body: z.string(),
  isActive: z.boolean(),
  version: z.number().int(),
  updatedAt: IsoDateTime,
});
/** A notification template. */
export type NotificationTemplate = z.infer<typeof NotificationTemplateSchema>;

/* ------------------------------------------------------------------------------- rules -- */

/** One rung of an escalation ladder (§5.8). Either channels or an action. */
export const LadderStepSchema = z
  .object({
    /** Minutes after the event (0 = at once). */
    afterMinutes: z.number().int().min(0).max(1440),
    channels: z.array(z.enum(NOTIFICATION_CHANNELS)).min(1).max(9).optional(),
    action: z.enum(LADDER_ACTIONS).optional(),
    /** Skip a channel that is switched off (default true; false = record it as SKIPPED). */
    skipIfChannelOff: z.boolean().optional(),
  })
  .refine((s) => (s.channels ? 1 : 0) + (s.action ? 1 : 0) === 1, {
    message: 'A ladder step has either channels or an action',
  });
/** A ladder step. */
export type LadderStep = z.infer<typeof LadderStepSchema>;

/** Local "HH:mm". */
const HhMm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm');

/** `notification_rules.definition`. */
export const NotificationRuleDefinitionSchema = z.object({
  ladder: z
    .array(LadderStepSchema)
    .min(1)
    .max(10)
    .refine(
      (l) => l.every((s, i) => i === 0 || s.afterMinutes >= (l[i - 1]?.afterMinutes ?? 0)),
      'Ladder steps must be in time order',
    ),
  /** The ladder stops (later rungs are cancelled) once this happens; APPROVAL_DECIDED for approvals. */
  stopWhen: z.enum(['APPROVAL_DECIDED']).nullable().optional(),
  /**
   * PUSH, IN_APP_RING, SMS, WHATSAPP and VOICE are not sent between `from` and `to` (site local
   * time); IN_APP still lands in the inbox. `from` > `to` spans midnight.
   */
  quietHours: z.object({ from: HhMm, to: HhMm }).nullable().optional(),
});
/** A rule definition. */
export type NotificationRuleDefinition = z.infer<typeof NotificationRuleDefinitionSchema>;

/** `POST|PUT /admin/notification-rules` body. */
export const NotificationRuleUpsertSchema = z.object({
  name: z.string().trim().min(1).max(80),
  event: z.enum(NOTIFICATION_EVENTS),
  /** HOST | HOST_MANAGER | CURRENT_APPROVER | GATE_GUARDS | ROLE:<CODE> | USER:<uuid>. */
  recipient: z.string().regex(NOTIFICATION_RECIPIENT_PATTERN),
  definition: NotificationRuleDefinitionSchema,
});
/** Rule upsert body. */
export type NotificationRuleUpsert = z.input<typeof NotificationRuleUpsertSchema>;

/** A rule. */
export const NotificationRuleSchema = z.object({
  id: Uuid,
  name: z.string(),
  event: z.enum(NOTIFICATION_EVENTS),
  recipient: z.string(),
  definition: NotificationRuleDefinitionSchema,
  isActive: z.boolean(),
  version: z.number().int(),
  updatedAt: IsoDateTime,
});
/** A notification rule. */
export type NotificationRule = z.infer<typeof NotificationRuleSchema>;

/** `POST /admin/notification-rules/:id/status` body. */
export const NotificationRuleStatusSchema = z.object({ isActive: z.boolean() });

/* ---------------------------------------------------------------------------- channels -- */

/** `PUT /admin/channels/:channel` body. `secrets` replaces the stored credentials (never returned). */
export const ChannelConfigUpdateSchema = z.object({
  isEnabled: z.boolean(),
  settings: z
    .record(z.string(), z.union([z.string().max(500), z.number(), z.boolean()]))
    .default({}),
  /** Provider credentials; `null` removes them; omitted keeps them. */
  secrets: z.record(z.string(), z.string().max(2000)).nullable().optional(),
});
/** Channel update body. */
export type ChannelConfigUpdate = z.input<typeof ChannelConfigUpdateSchema>;

/** A channel as the admin sees it. */
export const ChannelConfigSchema = z.object({
  channel: z.enum(NOTIFICATION_CHANNELS),
  isEnabled: z.boolean(),
  settings: z.record(z.string(), z.unknown()),
  hasSecrets: z.boolean(),
  /**
   * Whether the server can actually deliver on this channel: PUSH needs VAPID keys in the
   * server environment; EMAIL/SMS/WHATSAPP/VOICE are adapters not built in the MVP (always false).
   */
  available: z.boolean(),
  version: z.number().int(),
});
/** A channel config. */
export type ChannelConfig = z.infer<typeof ChannelConfigSchema>;

/* ------------------------------------------------------------------------------- inbox -- */

/** One in-app notification (rendered in the requested locale; no personal data). */
export const NotificationItemSchema = z.object({
  id: Uuid,
  event: z.string(),
  channel: z.enum(NOTIFICATION_CHANNELS),
  status: z.enum(NOTIFICATION_STATUSES),
  visitId: Uuid.nullable(),
  approvalId: Uuid.nullable(),
  title: z.string(),
  body: z.string(),
  /** App path to open (e.g. `/host/approvals?visit=<id>`). */
  url: z.string(),
  createdAt: IsoDateTime,
  readAt: IsoDateTime.nullable(),
});
/** An inbox item. */
export type NotificationItem = z.infer<typeof NotificationItemSchema>;

/** Query of `GET /notifications`. */
export const NotificationQuerySchema = z.object({
  unread: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  locale: z.string().regex(LOCALE_PATTERN).optional(),
  cursor: Uuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

/** `GET /notifications` response. */
export const NotificationPageSchema = z.object({
  items: z.array(NotificationItemSchema),
  nextCursor: Uuid.nullable(),
  /** Unread in-app notifications of the caller (app badge). */
  unreadCount: z.number().int(),
});
/** One inbox page. */
export type NotificationPage = z.infer<typeof NotificationPageSchema>;

/* -------------------------------------------------------------------------------- push -- */

/** `GET /push/public-key`. `enabled` false = the server has no VAPID keys (push off). */
export const PushPublicKeySchema = z.object({
  enabled: z.boolean(),
  publicKey: z.string().nullable(),
});
/** VAPID public key response. */
export type PushPublicKey = z.infer<typeof PushPublicKeySchema>;

/** `POST /push/subscriptions` body: `PushSubscription.toJSON()` plus the app's device id. */
export const PushSubscribeSchema = z.object({
  endpoint: z
    .url()
    .max(1000)
    .refine((u) => u.startsWith('https://'), 'Must be https'),
  keys: z.object({
    p256dh: z.string().regex(/^[A-Za-z0-9_-]{80,100}={0,2}$/, 'Invalid p256dh key'),
    auth: z.string().regex(/^[A-Za-z0-9_-]{16,32}={0,2}$/, 'Invalid auth secret'),
  }),
  deviceId: z.string().trim().max(100).optional(),
});
/** Push subscribe body. */
export type PushSubscribe = z.infer<typeof PushSubscribeSchema>;

/** `DELETE /push/subscriptions` body. */
export const PushUnsubscribeSchema = z.object({ endpoint: z.url().max(1000) });

/** A registered device (the endpoint URL itself is never returned). */
export const PushDeviceSchema = z.object({
  id: Uuid,
  userAgent: z.string().nullable(),
  deviceId: z.string().nullable(),
  createdAt: IsoDateTime,
  lastSeenAt: IsoDateTime,
  lastOkAt: IsoDateTime.nullable(),
  failedCount: z.number().int(),
});
/** A push device. */
export type PushDevice = z.infer<typeof PushDeviceSchema>;

/** `POST /push/test` response. */
export const PushTestResultSchema = z.object({
  /** Outbox rows created (PUSH + IN_APP); they are delivered by the sender within seconds. */
  notificationIds: z.array(Uuid),
  devices: z.number().int(),
});
/** Push test result. */
export type PushTestResult = z.infer<typeof PushTestResultSchema>;

/** `GET /admin/push/readiness`: who can receive approval requests (§6.3 "Push ready"). */
export const PushReadinessSchema = z.object({
  userId: Uuid,
  name: z.string(),
  employeeCode: z.string().nullable(),
  roleCode: z.string(),
  devices: z.number().int(),
  lastOkAt: IsoDateTime.nullable(),
  /** At least one device and no device in permanent failure. */
  ready: z.boolean(),
});
/** Push readiness row. */
export type PushReadiness = z.infer<typeof PushReadinessSchema>;

/**
 * The encrypted Web Push message the service worker receives (`event.data.json()`).
 * STRICT: ids, codes and the rendered template text only. The worker shows `title`/`body`,
 * uses `tag` to replace an older notice of the same approval, opens `url` on click, and for
 * `actions` APPROVE/REJECT calls `POST /approvals/:visitId/decision` with the stored token.
 */
export const PushPayloadSchema = z
  .object({
    v: z.literal(1),
    /** Notification id (`notifications.id`). */
    id: Uuid,
    event: z.string(),
    title: z.string().max(120),
    body: z.string().max(500),
    tag: z.string().max(100),
    url: z.string().max(300),
    visitId: Uuid.nullable(),
    approvalId: Uuid.nullable(),
    actions: z.array(z.enum(['APPROVE', 'REJECT'])),
    /** Unread in-app count for the app badge, when known. */
    badgeCount: z.number().int().nullable(),
  })
  .strict();
/** A push payload. */
export type PushPayload = z.infer<typeof PushPayloadSchema>;

/* ------------------------------------------------------------------------- SSE payloads -- */

/** `notification.created`: a new inbox row for this user. */
export const NotificationCreatedEventSchema = z.object({ notificationId: Uuid, event: z.string() });
/** `approval.escalated`: an approval moved to the next step (guard screens refresh the chain). */
export const ApprovalEscalatedEventSchema = z.object({
  visitId: Uuid,
  siteId: Uuid,
  stepIndex: z.number().int(),
});
/** `approval.callHost`: the ladder says the guard should now phone the host. */
export const ApprovalCallHostEventSchema = z.object({ visitId: Uuid, siteId: Uuid });
