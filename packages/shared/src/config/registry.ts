/**
 * @file config/registry.ts
 * @module shared/config
 *
 * The configuration registry (SYSTEM_DESIGN §5.1–§5.4): every configurable behaviour is declared
 * ONCE here with its Zod schema, default, allowed scopes, sensitivity and UI metadata.
 *   - The API resolves values with `ConfigService.resolve(key, scope)` (GATE → SITE →
 *     VISITOR_TYPE → ROLE → TENANT → this default; ADR-032), validates admin writes with the
 *     schema and encrypts `sensitive` keys at rest.
 *   - The web app reads the resolved values from `GET /config/snapshot` and generates the Config
 *     Studio settings pages from this list (label, help, widget), so a new key needs no new screen.
 *
 * Defaults equal the behaviour the product had before the key existed (§5.1 "safe defaults"),
 * so an untouched tenant behaves exactly as before (and the demo script keeps working).
 * Rows in `config_entries` exist only for overrides.
 *
 * Adding a key: use the `add-config-key` skill. Keys are dotted camelCase (DB CHECK
 * `CONFIG_KEY_PATTERN`); never rename a key that may have overrides stored.
 */
import { z } from 'zod';
import {
  DEFAULT_VISITOR_IDENTIFIER,
  VisitorIdentifierConfigSchema,
} from '../contracts/visitor-identifier.js';
import { PASS_MOBILE_DISPLAYS, type PassMobileDisplay } from '../contracts/visits.js';
import { DEFAULT_BADGE_NUMBER_FORMAT, badgeNumberFormatProblem } from './badge-number.js';
import { CONFIG_KEY_PATTERN, type ConfigScopeType } from './codes.js';
import { TIME_FORMATS, type TimeFormat } from './time-format.js';

/** Group headings of the generated settings pages. */
export const CONFIG_CATEGORIES = [
  'Visits',
  'Visitors',
  'Approvals',
  'Badges',
  'Live updates',
  'Authentication',
  'Data retention',
  'Branding',
  'Language',
  'App',
  'Integrations',
] as const;
/** A settings group. */
export type ConfigCategory = (typeof CONFIG_CATEGORIES)[number];

/** How the generated settings page edits a value. */
export type ConfigWidget =
  | 'switch'
  | 'number'
  | 'text'
  /** Several lines of text. */
  | 'textarea'
  | 'color'
  | 'url'
  | 'select'
  | 'multiselect'
  | 'secret'
  | 'json'
  | 'triState';

/** UI metadata of a key (CONVENTIONS §1.4: label and help are user-facing documentation). */
export interface ConfigUi {
  widget: ConfigWidget;
  /** Unit shown after a number ("minutes", "days"). */
  unit?: string;
  /** Choices for select / multiselect: value + English label. */
  options?: ReadonlyArray<{ value: string; label: string }>;
}

/** One registry entry. `T` is the value type after parsing. */
export interface ConfigDefinition<T = unknown> {
  /** Dotted camelCase key stored in `config_entries.key`. */
  readonly key: string;
  readonly category: ConfigCategory;
  /** Short English label; the web translates it with `labelKey`. */
  readonly label: string;
  /** Label dictionary key (`config.<key>.label`), overridable per tenant (label_overrides). */
  readonly labelKey: string;
  /** One or two sentences for admins (the field's help text). */
  readonly description: string;
  /** Validates admin writes and stored values. */
  readonly schema: z.ZodType<T>;
  /** Used when no scope has an override. */
  readonly default: T;
  /** Scopes an override may be set at. */
  readonly scopes: readonly ConfigScopeType[];
  /** Encrypted at rest, never returned by the API, never in history/audit/snapshot. */
  readonly sensitive: boolean;
  readonly ui: ConfigUi;
}

/**
 * Declares a registry entry. Checks the key format and that the default passes the schema, so a
 * broken entry fails at import time (and in the unit test), not when an admin opens the screen.
 *
 * @param def - The entry without `labelKey` / `sensitive` (derived / default false).
 * @returns The complete, frozen entry.
 * @throws Error when the key or the default is invalid (a programming error).
 */
export function defineConfig<const K extends string, T>(
  def: Omit<ConfigDefinition<T>, 'labelKey' | 'sensitive' | 'key'> & {
    key: K;
    sensitive?: boolean;
  },
): ConfigDefinition<T> & { readonly key: K } {
  if (!CONFIG_KEY_PATTERN.test(def.key)) throw new Error(`Config key "${def.key}" is malformed`);
  if (def.scopes.length === 0) throw new Error(`Config key "${def.key}" allows no scope`);
  const check = def.schema.safeParse(def.default);
  if (!check.success) throw new Error(`Default of config key "${def.key}" fails its schema`);
  return Object.freeze({
    ...def,
    labelKey: `config.${def.key}.label`,
    sensitive: def.sensitive ?? false,
  });
}

/** Hex colour `#RRGGBB`. */
const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #1d4ed8');
/**
 * A same-site image path served by the web app, e.g. `/brand/acme-logo.svg` (SECURITY_PLAN A15,
 * ADR-047). Never an external URL: every guard and host device would otherwise load an image
 * from a host the tenant admin chose (IP and usage tracking), and the web CSP would have to allow
 * `img-src https:`. Refused: `https://…`, protocol-relative `//host/…`, `..` segments, anything
 * under `/api/`, query strings, and files that are not an image (svg, png, webp, jpg/jpeg).
 */
export const SameSiteImagePath = z
  .string()
  .trim()
  .max(200)
  .refine(
    (v) =>
      /^\/(?:[\w-]+(?:\.[\w-]+)*\/)*[\w-]+(?:\.[\w-]+)*\.(?:svg|png|webp|jpe?g)$/i.test(v) &&
      !/^\/api\//i.test(v),
    'Use a path of an image on this site, e.g. /brand/logo.svg',
  );
/** UI languages the product ships dictionaries for. */
export const SUPPORTED_LOCALES = ['en', 'hi'] as const;
/** A UI language. */
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

const TRI_STATE = 'triState' as const;

/**
 * The registry. Order = display order inside each category.
 *
 * Note on `visit.requiresApproval`, `visit.photoRequired`, `visit.maxDurationMinutes` (ADR-032):
 * the per-visitor-type value stays the visitor type's own column (edited on the visitor type
 * screen). These keys are OVERRIDES above it: `null` (the default) means "use the visitor type's
 * setting"; a TENANT, SITE or GATE override forces a value for every type there. Exception: a type
 * with `maxStayEnabled` off has no maximum stay, whatever `visit.maxDurationMinutes` says (ADR-065).
 */
export const CONFIG_REGISTRY = [
  /* ---------------------------------------------------------------------------- Visits -- */
  defineConfig({
    key: 'visit.requiresApproval',
    category: 'Visits',
    label: 'Host approval needed',
    description:
      'Force host approval on or off at this level. "Use visitor type setting" keeps each type’s own choice.',
    schema: z.boolean().nullable(),
    default: null,
    scopes: ['TENANT', 'SITE', 'GATE'],
    ui: { widget: TRI_STATE },
  }),
  defineConfig({
    key: 'visit.photoRequired',
    category: 'Visits',
    label: 'Visitor photo required',
    description:
      'Force the photo step to be required or optional at this level. "Use visitor type setting" keeps each type’s own choice.',
    schema: z.boolean().nullable(),
    default: null,
    scopes: ['TENANT', 'SITE', 'GATE'],
    ui: { widget: TRI_STATE },
  }),
  defineConfig({
    key: 'visit.consentCheckbox',
    category: 'Visits',
    label: 'Consent tick box at check-in',
    description:
      'On: the guard must tick "The visitor agrees" below the privacy notice. Off: the notice is shown without a tick box and continuing counts as accepting it. Either way the visit records which notice was shown and when.',
    schema: z.boolean(),
    default: false,
    scopes: ['TENANT', 'SITE', 'GATE'],
    ui: { widget: 'switch' },
  }),
  defineConfig({
    key: 'visit.hostConfirmsMeeting',
    category: 'Visits',
    label: 'Host confirms the meeting ("Met host")',
    description:
      'On: hosts get a "Mark as met" button for visitors who are inside, and guards see "Met host" or "Not met yet" on Inside now, the visit details and check-out (check-out still works, with a warning). Off: no button and no status.',
    schema: z.boolean(),
    default: true,
    scopes: ['TENANT', 'SITE'],
    ui: { widget: 'switch' },
  }),
  defineConfig({
    key: 'visit.maxDurationMinutes',
    category: 'Visits',
    label: 'Maximum visit duration',
    description:
      'After this the visit is flagged as overstay. Empty = use the visitor type’s own maximum. Visitor types with "Limit the length of stay" switched off have no limit, whatever is set here.',
    schema: z.number().int().min(15).max(1440).nullable(),
    default: null,
    scopes: ['TENANT', 'SITE', 'GATE'],
    ui: { widget: 'number', unit: 'minutes' },
  }),
  defineConfig({
    key: 'visit.overstayGraceMinutes',
    category: 'Visits',
    label: 'Overstay grace period',
    description:
      'Extra minutes after the expected check-out time before a visitor is shown as overstaying.',
    schema: z.number().int().min(0).max(240),
    default: 0,
    scopes: ['TENANT', 'SITE'],
    ui: { widget: 'number', unit: 'minutes' },
  }),
  defineConfig({
    key: 'visit.checkoutUndoSeconds',
    category: 'Visits',
    label: 'Undo a check-out within',
    description:
      'How long after a check-out the guard can take it back (a reason is required and recorded). 0 = no undo.',
    schema: z.number().int().min(0).max(600),
    default: 120,
    scopes: ['TENANT', 'SITE', 'GATE'],
    ui: { widget: 'number', unit: 'seconds' },
  }),
  defineConfig({
    key: 'visit.offlineCheckoutMaxHours',
    category: 'Visits',
    label: 'Accept offline check-outs up to',
    description:
      'A check-out saved on a guard device while offline keeps the time it really happened when it is sent within this many hours; older ones use the time the server receives them.',
    schema: z.number().int().min(1).max(72),
    default: 24,
    scopes: ['TENANT', 'SITE'],
    ui: { widget: 'number', unit: 'hours' },
  }),
  defineConfig({
    key: 'visit.expirePendingAtDayEnd',
    category: 'Visits',
    label: 'Close unanswered requests at the end of the day',
    description:
      'On: a visitor still waiting for approval when the day ends at the site is closed as "Expired" (after at least one hour of waiting), so the waiting list starts empty the next morning. Off: the request stays open until somebody answers.',
    schema: z.boolean(),
    default: true,
    scopes: ['TENANT', 'SITE'],
    ui: { widget: 'switch' },
  }),
  /* ------------------------------------------------- Visits: invites (Step 8, ADR-038) -- */
  defineConfig({
    key: 'invite.enabled',
    category: 'Visits',
    label: 'Hosts can invite visitors',
    description:
      'Hosts pre-register visitors (name, mobile, date and time) and the gate sees them on its "Expected" list. Off = no new invites at this level; existing ones stay.',
    schema: z.boolean(),
    default: true,
    scopes: ['TENANT', 'SITE'],
    ui: { widget: 'switch' },
  }),
  defineConfig({
    key: 'invite.autoApprove',
    category: 'Visits',
    label: 'Invited visitors skip host approval',
    description:
      'An invited visitor is let in without waiting for the host, who is told the visitor has arrived. Not applied when the watchlist raises an alert. Off = the normal approval rules apply.',
    schema: z.boolean(),
    default: true,
    scopes: ['TENANT', 'SITE'],
    ui: { widget: 'switch' },
  }),
  defineConfig({
    key: 'invite.shareDayList',
    category: 'Visits',
    label: 'Hosts can share a day’s invite list as PDF',
    description:
      'On "My invites" a host can make one PDF of who is coming on a chosen day (time, name, mobile, company) and share it, for example on WhatsApp. Full mobile numbers only for users allowed to see them. Every PDF made is recorded in the audit trail. Off = the button is hidden and the server refuses the PDF.',
    schema: z.boolean(),
    default: true,
    // Tenant-wide: one day's list can span several sites.
    scopes: ['TENANT'],
    ui: { widget: 'switch' },
  }),
  defineConfig({
    key: 'invite.maxDaysAhead',
    category: 'Visits',
    label: 'Invite up to',
    description: 'How far ahead a visit can be booked.',
    schema: z.number().int().min(1).max(365),
    default: 30,
    scopes: ['TENANT', 'SITE'],
    ui: { widget: 'number', unit: 'days' },
  }),
  defineConfig({
    key: 'invite.maxVisitorsPerInvite',
    category: 'Visits',
    label: 'People per invite',
    description: 'Most people one invite can name (at most 20).',
    schema: z.number().int().min(1).max(20),
    default: 20,
    scopes: ['TENANT', 'SITE'],
    ui: { widget: 'number', unit: 'people' },
  }),
  defineConfig({
    key: 'invite.arrivalEarlyMinutes',
    category: 'Visits',
    label: 'Invited visitors may arrive early by',
    description:
      'The gate can use the invite this many minutes before the expected time. Earlier, the visitor is checked in as a walk-in.',
    schema: z.number().int().min(0).max(720),
    default: 120,
    scopes: ['TENANT', 'SITE'],
    ui: { widget: 'number', unit: 'minutes' },
  }),
  defineConfig({
    key: 'invite.arrivalLateMinutes',
    category: 'Visits',
    label: 'Invited visitors may arrive late by',
    description:
      'The invite stays usable this many minutes after the expected window ends; then the visitor is marked as not arrived.',
    schema: z.number().int().min(0).max(1440),
    default: 240,
    scopes: ['TENANT', 'SITE'],
    ui: { widget: 'number', unit: 'minutes' },
  }),
  /* -------------------------------------------------------------------------- Visitors -- */
  defineConfig({
    key: 'visitor.identifier',
    category: 'Visitors',
    label: 'Visitor identifier',
    description:
      'What identifies a returning visitor: mobile number, email, an ID number or a custom code (ADR-024).',
    schema: VisitorIdentifierConfigSchema,
    default: DEFAULT_VISITOR_IDENTIFIER,
    scopes: ['TENANT'],
    ui: { widget: 'json' },
  }),
  /* ------------------------------------------------------------------------- Approvals -- */
  defineConfig({
    key: 'approval.callHostAfterSeconds',
    category: 'Approvals',
    label: 'Show "Call host" after',
    description:
      'How long the guard waits for the host’s answer before the "Call host" button appears.',
    schema: z.number().int().min(0).max(3600),
    default: 60,
    scopes: ['TENANT', 'SITE', 'GATE'],
    ui: { widget: 'number', unit: 'seconds' },
  }),
  defineConfig({
    key: 'approval.policyId',
    category: 'Approvals',
    label: 'Approval policy',
    description:
      'Use this approval policy here instead of the one linked to the visitor type. Empty = the visitor type’s policy, then the rule-based policies.',
    schema: z.uuid().nullable(),
    default: null,
    scopes: ['TENANT', 'SITE', 'GATE', 'VISITOR_TYPE'],
    ui: { widget: 'text' },
  }),
  defineConfig({
    key: 'approval.fallbackApprover',
    category: 'Approvals',
    label: 'Fallback approver',
    description:
      'Who decides when nobody in an approval step can (for example the host has no app login): ROLE:<CODE> or USER:<id>. Empty = skip to the next step.',
    schema: z
      .string()
      .regex(/^(ROLE:[A-Z][A-Z0-9_]{1,29}|USER:[0-9a-f-]{36})$/, 'Use ROLE:<CODE> or USER:<id>')
      .nullable(),
    default: null,
    scopes: ['TENANT', 'SITE'],
    ui: { widget: 'text' },
  }),
  defineConfig({
    key: 'approval.defaultTimeoutMinutes',
    category: 'Approvals',
    label: 'Host answer time (no policy)',
    description:
      'For visitor types that need approval but have no policy: after this many minutes the gate is told the host did not answer. Empty = wait without a time limit.',
    schema: z.number().int().min(1).max(1440).nullable(),
    default: null,
    scopes: ['TENANT', 'SITE', 'GATE'],
    ui: { widget: 'number', unit: 'minutes' },
  }),
  /* ---------------------------------------------------------------------------- Badges -- */
  defineConfig({
    key: 'badge.numberFormat',
    category: 'Badges',
    label: 'Badge number format',
    description:
      'Tokens: {SITE}, {YYMMDD} (or {YYYY}/{YY}, {MM}, {DD}) and {SEQ:4}. Site, full date and sequence are required.',
    schema: z
      .string()
      .trim()
      .superRefine((v, ctx) => {
        const problem = badgeNumberFormatProblem(v);
        if (problem) ctx.addIssue({ code: 'custom', message: problem });
      }),
    default: DEFAULT_BADGE_NUMBER_FORMAT,
    scopes: ['TENANT', 'SITE'],
    ui: { widget: 'text' },
  }),
  defineConfig({
    key: 'badge.signatureLines',
    category: 'Badges',
    label: 'Signature space on the pass',
    description:
      'Print two blank lines at the bottom of the visitor pass, one for the visitor and one for the employee they met, to sign by hand.',
    schema: z.boolean(),
    default: true,
    scopes: ['TENANT', 'SITE'],
    ui: { widget: 'switch' },
  }),
  defineConfig({
    key: 'badge.shareEnabled',
    category: 'Badges',
    label: 'Share the visitor pass as PDF',
    description:
      'Shows a "Share PDF" button beside "Print badge", so the guard can send the pass on WhatsApp, Telegram, e-mail or any app on the device. The PDF has the same details as the printed pass, including the photo and the check-out QR code. Every PDF made is recorded in the audit trail. Off = the button is hidden.',
    schema: z.boolean(),
    // Off by default: a shared file leaves the organisation, so an admin decides (ADR-064).
    default: false,
    scopes: ['TENANT', 'SITE'],
    ui: { widget: 'switch' },
  }),
  defineConfig<'badge.mobileDisplay', PassMobileDisplay>({
    key: 'badge.mobileDisplay',
    category: 'Badges',
    label: 'Mobile number on the visitor pass',
    description:
      'How the visitor’s mobile number appears on the pass: on screen, on paper and in the shared PDF. With "Full number" guards see the number of the visitors who are inside when they open the pass, and so does everyone who sees the pass.',
    schema: z.enum(PASS_MOBILE_DISPLAYS),
    // Masked by default: the pass is worn all day and may be lost or forwarded (ADR-072).
    default: 'MASKED',
    scopes: ['TENANT', 'SITE'],
    ui: {
      widget: 'select',
      options: [
        { value: 'MASKED', label: 'Masked (98xxxxxx21)' },
        { value: 'FULL', label: 'Full number' },
        { value: 'HIDDEN', label: 'Hidden' },
      ],
    },
  }),
  defineConfig({
    key: 'badge.instructionsEnabled',
    category: 'Badges',
    label: 'Safety instructions with the pass',
    description:
      'Prints the safety instructions together with the visitor pass and puts them in the shared PDF: on an A4 sheet they fill the lower half, below the pass; on A6 paper and badge rolls they come out as a second page.',
    schema: z.boolean(),
    // Off by default: a pass prints as it always did until an admin chooses this (ADR-073).
    default: false,
    scopes: ['TENANT', 'SITE'],
    ui: { widget: 'switch' },
  }),
  defineConfig({
    key: 'badge.instructions',
    category: 'Badges',
    label: 'Safety instructions text',
    description:
      'One instruction per line, in any language: at most 10 lines of 100 characters. Printed only when "Safety instructions with the pass" is on.',
    schema: z
      .string()
      .trim()
      .refine(
        (v) => v.split('\n').filter((l) => l.trim()).length <= 10,
        'At most 10 instructions, one per line',
      )
      .refine(
        (v) => v.split('\n').every((l) => l.trim().length <= 100),
        'At most 100 characters per line',
      ),
    // The usual rules of a factory or office; an admin removes what does not apply.
    default: [
      'Smoking is not allowed.',
      'Pan masala, gutkha and tobacco are not allowed.',
      'Mobile phones are not allowed.',
      'Photography and video recording are not allowed.',
      'Alcohol, drugs and weapons are not allowed.',
      'Do not touch machines or equipment.',
      'Wear a helmet, safety shoes and other safety gear where required.',
      'Wear your visitor pass where it can be seen.',
      'Stay with your host and keep out of restricted areas.',
      'In an emergency, follow the alarm and go to the assembly point.',
    ].join('\n'),
    scopes: ['TENANT', 'SITE'],
    ui: { widget: 'textarea' },
  }),
  /* ---------------------------------------------------------------------- Live updates -- */
  defineConfig({
    key: 'live.sseEnabled',
    category: 'Live updates',
    label: 'Instant screen updates',
    description:
      'Push changes to open screens at once (server-sent events). When off, screens refresh on a timer only.',
    schema: z.boolean(),
    default: true,
    scopes: ['TENANT', 'SITE', 'GATE'],
    ui: { widget: 'switch' },
  }),
  defineConfig({
    key: 'live.pollSeconds',
    category: 'Live updates',
    label: 'Refresh interval',
    description:
      'How often guard and host screens re-check for changes when instant updates are off or unavailable.',
    schema: z.number().int().min(3).max(120),
    default: 5,
    scopes: ['TENANT', 'SITE', 'GATE'],
    ui: { widget: 'number', unit: 'seconds' },
  }),
  /* -------------------------------------------------------------------- Authentication -- */
  defineConfig({
    key: 'auth.lockout.maxAttempts',
    category: 'Authentication',
    label: 'Wrong passwords before sign-in slows down',
    description:
      'After this many wrong passwords in a row, each further try on the account must wait longer (1 s, 2 s, 4 s … up to the longest wait). The account is never locked: a device that has not entered a wrong password for it can still try, so nobody can lock a guard out by typing wrong passwords. A correct password or an admin unlock resets it.',
    schema: z.number().int().min(3).max(20),
    default: 5,
    scopes: ['TENANT'],
    ui: { widget: 'number', unit: 'attempts' },
  }),
  defineConfig({
    key: 'auth.lockout.maxDelayMinutes',
    category: 'Authentication',
    label: 'Longest wait between sign-in tries',
    description:
      'The wait after repeated wrong passwords doubles with each one and stops growing at this value. Replaces the former lock duration (auth.lockout.minutes).',
    schema: z.number().int().min(1).max(60),
    default: 5,
    scopes: ['TENANT'],
    ui: { widget: 'number', unit: 'minutes' },
  }),
  defineConfig({
    key: 'auth.sessionDays',
    category: 'Authentication',
    label: 'Stay signed in for',
    description:
      "A device used at least this often stays signed in. Can differ per role (e.g. longer for guards' shared gate devices); the user's role value wins over the organisation value. Applies from the next sign-in or session refresh.",
    schema: z.number().int().min(1).max(90),
    default: 7,
    scopes: ['TENANT', 'ROLE'],
    ui: { widget: 'number', unit: 'days' },
  }),
  defineConfig({
    key: 'auth.sessionMaxDays',
    category: 'Authentication',
    label: 'Sign in again after at most',
    description:
      "However often a device is used, its sign-in ends this many days after the password was entered, so a stolen session cannot live forever. Can differ per role (new organisations give guards' shared gate devices 90 days); the user's role value wins over the organisation value. Applies from the next session refresh.",
    schema: z.number().int().min(1).max(365),
    default: 30,
    scopes: ['TENANT', 'ROLE'],
    ui: { widget: 'number', unit: 'days' },
  }),
  defineConfig({
    key: 'auth.password.minLength',
    category: 'Authentication',
    label: 'Minimum password length',
    description:
      'For new passwords set by an admin. At least 10; passwords also need a letter and a digit.',
    schema: z.number().int().min(10).max(64),
    default: 10,
    scopes: ['TENANT'],
    ui: { widget: 'number', unit: 'characters' },
  }),
  /* -------------------------------------------------------------------- Data retention -- */
  defineConfig({
    key: 'retention.imageDays',
    category: 'Data retention',
    label: 'Keep visitor photos for',
    description: 'Photos older than this are deleted by the nightly retention job.',
    schema: z.number().int().min(1).max(3650),
    default: 90,
    scopes: ['TENANT', 'VISITOR_TYPE'],
    ui: { widget: 'number', unit: 'days' },
  }),
  defineConfig({
    key: 'retention.visitAnonymiseDays',
    category: 'Data retention',
    label: 'Anonymise visits after',
    description:
      'Visit answers and visitor details are removed after this; the audit trail keeps the facts.',
    schema: z.number().int().min(30).max(3650),
    default: 365,
    scopes: ['TENANT', 'VISITOR_TYPE'],
    ui: { widget: 'number', unit: 'days' },
  }),
  defineConfig({
    key: 'audit.retentionDays',
    category: 'Data retention',
    label: 'Keep the audit trail for',
    description: 'Older audit records are exported to a signed archive file (SYSTEM_DESIGN §11.4).',
    schema: z.number().int().min(365).max(3650),
    default: 1095,
    scopes: ['TENANT'],
    ui: { widget: 'number', unit: 'days' },
  }),
  defineConfig({
    key: 'notify.retentionDays',
    category: 'Data retention',
    label: 'Keep in-app notifications for',
    description:
      'Older notifications are removed from the in-app inbox by the nightly job. The audit trail keeps the record that they were sent.',
    schema: z.number().int().min(7).max(365),
    default: 90,
    scopes: ['TENANT'],
    ui: { widget: 'number', unit: 'days' },
  }),
  /* -------------------------------------------------------------------------- Branding -- */
  defineConfig({
    key: 'branding.appName',
    category: 'Branding',
    label: 'App name',
    description: 'Shown in headers and on badges.',
    schema: z.string().trim().min(1).max(40),
    default: 'Vedra Visit',
    scopes: ['TENANT'],
    ui: { widget: 'text' },
  }),
  defineConfig({
    key: 'branding.logoUrl',
    category: 'Branding',
    label: 'Logo',
    description:
      'Path of the logo image on this site (installed with the app, e.g. /brand/logo.svg). Addresses of other websites are not allowed. Empty = the product logo.',
    schema: SameSiteImagePath.nullable(),
    default: '/brand/vedra-mark.svg',
    scopes: ['TENANT'],
    ui: { widget: 'url' },
  }),
  defineConfig({
    key: 'branding.primaryColor',
    category: 'Branding',
    label: 'Brand colour',
    description: 'Main colour of buttons, links and highlights.',
    schema: HexColor,
    default: '#1d4ed8',
    scopes: ['TENANT', 'SITE'],
    ui: { widget: 'color' },
  }),
  defineConfig({
    key: 'branding.shortName',
    category: 'Branding',
    label: 'Short app name',
    description: 'Name under the app icon on phones and tablets (at most 12 characters).',
    schema: z.string().trim().min(1).max(12),
    default: 'Vedra Visit',
    scopes: ['TENANT'],
    ui: { widget: 'text' },
  }),
  defineConfig({
    key: 'branding.backgroundColor',
    category: 'Branding',
    label: 'App start screen colour',
    description: 'Background of the splash screen shown while the installed app opens.',
    schema: HexColor,
    default: '#ffffff',
    scopes: ['TENANT'],
    ui: { widget: 'color' },
  }),
  /* -------------------------------------------------------------------------- Language -- */
  defineConfig({
    key: 'i18n.defaultLocale',
    category: 'Language',
    label: 'Default language',
    description: 'Language of a device that has not chosen one.',
    schema: z.enum(SUPPORTED_LOCALES),
    default: 'en',
    scopes: ['TENANT', 'SITE', 'GATE'],
    ui: {
      widget: 'select',
      options: [
        { value: 'en', label: 'English' },
        { value: 'hi', label: 'हिन्दी (Hindi)' },
      ],
    },
  }),
  defineConfig({
    key: 'i18n.enabledLocales',
    category: 'Language',
    label: 'Languages offered',
    description: 'Languages users can switch to.',
    schema: z
      .array(z.enum(SUPPORTED_LOCALES))
      .min(1)
      .refine((v) => new Set(v).size === v.length, 'Each language once'),
    default: ['en', 'hi'],
    scopes: ['TENANT', 'SITE'],
    ui: {
      widget: 'multiselect',
      options: [
        { value: 'en', label: 'English' },
        { value: 'hi', label: 'हिन्दी (Hindi)' },
      ],
    },
  }),
  defineConfig<'i18n.timeFormat', TimeFormat>({
    key: 'i18n.timeFormat',
    category: 'Language',
    label: 'Time format',
    description:
      'How times are shown on every screen, on the badge, in the Excel visitor register and in the invite PDF.',
    schema: z.enum(TIME_FORMATS),
    default: '12h',
    // Organisation-wide on purpose: one common format, also in files that cover several sites.
    scopes: ['TENANT'],
    ui: {
      widget: 'select',
      options: [
        { value: '12h', label: '12-hour (02:35 pm)' },
        { value: '24h', label: '24-hour (14:35)' },
      ],
    },
  }),
  /* ------------------------------------------------------------------------------- App -- */
  defineConfig({
    key: 'pwa.guardAutoUpdateIdleMinutes',
    category: 'App',
    label: 'Auto-update the app after idle',
    description:
      'On every screen, a waiting app update is applied when the app goes to the background or after this many minutes without input, never while a form is being filled in. 0 = off (users tap Reload).',
    schema: z.number().int().min(0).max(60),
    default: 2,
    scopes: ['TENANT', 'SITE', 'GATE'],
    ui: { widget: 'number', unit: 'minutes' },
  }),
  defineConfig({
    key: 'maintenance.nightlyHour',
    category: 'App',
    label: 'Nightly maintenance hour',
    description:
      'Local hour (0–23, time zone of the first site) at which the audit check, photo purge, anonymisation and audit archive run.',
    schema: z.number().int().min(0).max(23),
    default: 2,
    scopes: ['TENANT'],
    ui: { widget: 'number', unit: 'hour' },
  }),
  /* ---------------------------------------------------------------------- Integrations -- */
  defineConfig({
    key: 'integrations.webhookSigningSecret',
    category: 'Integrations',
    label: 'Webhook signing secret',
    description:
      'Signs outgoing integration webhooks (Phase 3). Stored encrypted; it is never shown again after saving.',
    schema: z.string().min(16).max(200).nullable(),
    default: null,
    scopes: ['TENANT'],
    sensitive: true,
    ui: { widget: 'secret' },
  }),
] as const;

/** Every registry key. */
export type ConfigKey = (typeof CONFIG_REGISTRY)[number]['key'];

/** The value type of one key, e.g. `ConfigValue<'live.pollSeconds'>` = number. */
export type ConfigValue<K extends ConfigKey> =
  Extract<(typeof CONFIG_REGISTRY)[number], { key: K }> extends ConfigDefinition<infer T>
    ? T
    : never;

/** All keys, for `z.enum()`. */
export const CONFIG_KEYS = CONFIG_REGISTRY.map((d) => d.key) as [ConfigKey, ...ConfigKey[]];

const BY_KEY: ReadonlyMap<string, ConfigDefinition> = new Map(
  CONFIG_REGISTRY.map((d) => [d.key, d as ConfigDefinition]),
);

/**
 * Type guard for registry keys (e.g. `config_entries.key` read from the DB, or a route param).
 *
 * @param key - Any string.
 * @returns true when the registry declares it.
 */
export function isConfigKey(key: string): key is ConfigKey {
  return BY_KEY.has(key);
}

/**
 * The registry entry of a key.
 *
 * @param key - A registry key.
 * @returns The entry.
 */
export function getConfigDefinition<K extends ConfigKey>(key: K): ConfigDefinition<ConfigValue<K>> {
  // isConfigKey-typed keys are always present: the map is built from the same tuple.
  return BY_KEY.get(key) as ConfigDefinition<ConfigValue<K>>;
}

/** The keys that are never sent to a browser in values (sensitive). */
export const SENSITIVE_CONFIG_KEYS: readonly ConfigKey[] = CONFIG_REGISTRY.filter(
  (d) => d.sensitive,
).map((d) => d.key);
