# Entry Gate: System Design (MVP)

Status: Draft v2.1 · 2026-12-17 · Vedra Tech (v2.1: audit trail §11, UX + PWA §9.1–9.2, latest stack, local Postgres)

Scope: the MVP to demo to the client (features 1–13 in [PLAN.md](../PLAN.md)). It is built and run locally first, then deployed to the existing server (2 vCPU, 2 GB RAM, PostgreSQL), which is shared with 2 other backends.

**Changes in v2**
- **Configuration is the core of the system** (section 5). Every behaviour is driven by typed, scoped, versioned config: features, forms, check-in steps, approval rules, notification routing, roles, labels, lists, badges, retention.
- **Complete audit trail** (section 11): every action, data access and config change is recorded with who, when, where, what changed and why. Records are append-only and hash-chained, so tampering is detectable.
- **No WhatsApp or email available.** The main approval channel is now **PWA push notifications + an in-app ringing screen + the guard's "Call host" button**. Email, SMS, WhatsApp and voice are optional plug-in channels, off by default.

---

## 1. Goals and constraints

| # | Goal / constraint | Design consequence |
|---|---|---|
| G1 | **Highly configurable**: a new client is onboarded by configuration, not code | Config registry with typed keys, scope inheritance, rules in JSON, versioning, import/export, industry presets |
| G2 | Fast guard workflow (check-in < 60 s, check-out < 5 s) | Configurable step-based check-in; QR check-out; repeat-visitor auto-fill |
| G3 | Runs on a small shared server | Single Node process (modular monolith), no Redis/MinIO in the MVP, ~150 MB RAM |
| G4 | Disk is limited (~15 GB free) | Images compressed on upload (~50 KB); retention job purges old images |
| G5 | Reusable for future clients | `tenant_id` everywhere; config bundles copy a setup to a new tenant |
| G6 | Indian compliance (DPDP Act, Aadhaar Act) | Consent, masked/hashed ID numbers, retention, audit log |
| G7 | No paid messaging channels right now | Web Push (free) + in-app ring + guard phone fallback; other channels are adapters |
| G8 | Demo-able on a laptop with one command | Local PostgreSQL + `npm run dev` |
| G9 | Modern, very easy to use, full PWA | Latest React/Vite/AntD; UX rules §9.1; PWA capabilities §9.2 |

Out of scope for the MVP: kiosk, face recognition, ANPR, turnstiles, HRMS sync, offline mode, and real WhatsApp/SMS/voice providers (adapters are stubbed).

---

## 2. High-level architecture

```
   ┌──────────────────────────── Browser / installed PWA ─────────────────────────────┐
   │ Guard UI (tablet)        │ Host UI (phone)                │ Admin UI (desktop)   │
   │ camera · QR · print      │ push notifications · ring      │ config studio        │
   │                          │ Service Worker                 │                      │
   └──────────────┬───────────────────────────┬───────────────────────────────────────┘
                  │ HTTPS: REST + SSE          ▲ Web Push (VAPID, encrypted)
          ┌───────▼───────┐                   │
          │ nginx         │          ┌────────┴──────────┐
          └───────┬───────┘          │ Browser push svc  │ (Google FCM / Apple / Mozilla:
                  │                  │ free, no account) │  used by the browser itself)
   ┌──────────────▼──────────────────┴───────────────────────────────────────────┐
   │                        API (NestJS, one Node process)                       │
   │                                                                             │
   │  ┌──────────────── CONFIG CORE ────────────────┐                            │
   │  │ registry · resolver (scopes) · rules engine │◄── every module asks here  │
   │  │ forms · check-in flows · policies · labels  │                            │
   │  │ versioning · cache · import/export          │                            │
   │  └─────────────────────────────────────────────┘                            │
   │  auth/rbac · org · employees · visitors · visits(state machine) · approvals │
   │  badges · watchlist · files · notifications(router+channels) · reports      │
   │  audit · jobs(scheduler)                                                    │
   └──────┬────────────────────────┬──────────────────────────┬──────────────────┘
          │                        │                          │
   ┌──────▼────────┐      ┌────────▼────────┐      ┌──────────▼─────────────────┐
   │ PostgreSQL 16 │      │ Local disk      │      │ Channel adapters           │
   │ relational +  │      │ uploads         │      │ PUSH ✔  IN_APP ✔  CONSOLE ✔│
   │ JSONB         │      │ (S3 adapter     │      │ EMAIL · SMS · WHATSAPP ·   │
   └───────────────┘      │  later)         │      │ VOICE (off until creds)    │
                          └─────────────────┘      └────────────────────────────┘
```

**Style: modular monolith.** There is one deployable API. Each module owns its own tables. All behavioural decisions go through the **Config Core**: modules do not hard-code rules.

---

## 3. Tech stack

| Layer | Choice | Reason |
|---|---|---|
| Language | TypeScript everywhere | Types and config schemas shared between API and UI |
| Repo | npm workspaces monorepo | `apps/api`, `apps/web`, `packages/shared` |
| API | **NestJS 12** | Modules, DI, guards, cron |
| ORM | **Prisma 7** (with `@prisma/adapter-pg`, wrapped so each transaction sends its statements one at a time, ADR-060) | Typed queries, migrations |
| DB | **PostgreSQL 18** (local dev, ADR-006); production version to match the server | JSONB for config and custom data |
| Validation | **Zod** (shared) | Config keys, form definitions and API bodies share one schema language |
| Rules | **json-logic-js** | Conditions stored as JSON, evaluated safely (no `eval`); the same engine runs in the browser and the API |
| Auth | JWT access (15 min) + refresh cookie (7 d); argon2id | One login: email or mobile number + admin-issued password (ADR-041) |
| Web | **React 19.3 + Vite 8 + Ant Design 6 + React Router 8** | Latest stable; AntD 6 tokens give theming (brand colours, dark mode, compact) from config |
| PWA | **vite-plugin-pwa 2 (Workbox 7, `injectManifest`)** | Full PWA: installable, offline shell, update prompt, push, shortcuts. See §9.2 |
| Tests | Vitest 5, Playwright 1.66 | |

Versions checked on npm on 2026-12-17. Exact versions are pinned in `package.json` at scaffold time. TypeScript 7 (the native compiler) is used if it works with NestJS decorators and Prisma; otherwise the latest 6.x (recorded as an ADR). **Outcome: TypeScript 6.0.3** (typescript-eslint does not support TS 7 yet; ADR-011).
| Push | **Web Push / VAPID** (`web-push` npm) | Free; works on Android and on iOS 16.4+ (Home Screen app) |
| Camera / QR | `getUserMedia` + `html5-qrcode`; `qrcode` on the server | |
| Images | `sharp` | Resize to 640 px JPEG q70, strip EXIF |
| Export | `exceljs` | Reports |
| Live updates | Server-Sent Events | Guard screen + ringing screen |
| Scheduling | `@nestjs/schedule` + a `scheduled_tasks` table | Escalations, overstay, retention |
| Local infra | Docker Compose: `postgres:16` | |
| Prod | PM2 behind nginx | Matches the existing server |

---

## 4. Repository layout

```
entry-gate/
├── PLAN.md
├── docs/SYSTEM_DESIGN.md
├── scripts/db-setup.mjs              # creates entrygate DBs + roles (idempotent)
├── package.json                         # npm workspaces
├── .env.example
├── presets/                             # industry config bundles (JSON)
│   ├── corporate-office.json
│   ├── factory.json
│   └── hospital.json
├── packages/shared/src/
│   ├── enums.ts
│   ├── config/
│   │   ├── registry.ts                  # every config key: schema, default, scopes, UI hints
│   │   ├── form-definition.ts
│   │   ├── checkin-flow.ts
│   │   ├── approval-policy.ts
│   │   ├── notification-rule.ts
│   │   ├── badge-template.ts
│   │   └── permissions.ts               # permission catalogue
│   ├── rules/evaluate.ts                # json-logic wrapper + allowed vars
│   └── forms/build-validator.ts         # FormDefinition → zod
├── apps/api/
│   ├── prisma/{schema.prisma, migrations/, seed.ts}
│   └── src/
│       ├── common/                      # auth, permission guard, tenant ctx, audit, errors
│       └── modules/
│           ├── config/                  # CONFIG CORE: registry, resolver, cache, versions,
│           │                            # import/export, presets
│           ├── auth/  users/  roles/  org/  employees/  lookups/
│           ├── visitors/  visits/  approvals/  badges/  watchlist/  files/
│           ├── notifications/           # router + channels/{push,inapp,console,email,sms,
│           │                            # whatsapp,voice}
│           ├── reports/  audit/  jobs/
└── apps/web/src/
    ├── app/                             # router, auth, config provider, i18n/labels
    ├── sw/                              # service worker: push, notification actions
    ├── components/
    │   ├── DynamicForm/   FlowRunner/   CameraCapture/   QrScanner/
    │   ├── Badge/         RingScreen/   RuleBuilder/     ConfigField/
    └── pages/
        ├── guard/  host/  reports/  login/
        └── admin/                       # Config Studio (see section 9)
```

---

## 5. Configuration engine (the core)

### 5.1 Principles

1. **Nothing behavioural is hard-coded.** A module asks the Config Core: "is approval needed?", "which steps does check-in have?", "who gets notified, how and when?".
2. **Every config item is typed.** It is declared once in `registry.ts` with a Zod schema, default value, allowed scopes and UI metadata. An invalid config cannot be saved.
3. **Scoped with inheritance.** A value can be set at any level and the most specific one wins.
4. **Versioned and audited.** Every change creates a version with who, when and a diff. You can roll back.
5. **Portable.** A tenant's whole configuration exports to one JSON bundle; importing it (or an industry preset) sets up a new client in minutes.
6. **Safe defaults.** A new tenant works out of the box. Configuration is optional, not a hurdle.
7. **The admin UI is generated from the registry.** Adding a new setting needs no new admin screen.

### 5.2 Scope hierarchy

```
SYSTEM default (code)
   └─ TENANT (client company)
        └─ SITE (building / plant)
             └─ GATE
                  └─ VISITOR TYPE        (only for keys that declare this scope)
```

Resolution: `resolve(key, {tenant, site, gate, visitorType, role})` returns the most specific value that is set, in the order **GATE → SITE → VISITOR_TYPE → ROLE → TENANT → registry default**, using only the scopes the key declares (implemented, ADR-032: `ConfigService`, shared `resolveOverride`). The admin UI shows where each value comes from ("inherited from Site HQ") with an Override / Reset control.

### 5.3 Registry entry (example)

```ts
defineConfig({
  key: 'visit.maxDurationMinutes',
  group: 'Visit rules',
  label: 'Maximum visit duration (minutes)',
  schema: z.number().int().min(15).max(1440),
  default: 480,
  scopes: ['TENANT', 'SITE', 'VISITOR_TYPE'],
  ui: { widget: 'number', help: 'After this the visit is flagged as overstay.' },
});
```

### 5.4 What is configurable

| Area | What the admin controls | Stored as |
|---|---|---|
| **Feature switches** | Turn modules on/off: approval, photo, ID capture, OTP, badge printing, vehicle, materials, watchlist, overstay, auto check-out, host self-service | registry keys `feature.*` |
| **Visitor types** | Name, code, colour, icon, which form, which check-in flow, approval policy, badge template, max duration, retention | `visitor_types` |
| **Forms** | Fields, types, required, validation (min/max/regex), options (static or from a lookup list), default values, help text, **show-if / required-if rules**, sections, field visibility per role, sensitive handling (mask/hash), consent text | `form_versions.definition` |
| **Check-in flow** | Which steps, in what order, which are skippable, per visitor type and gate | `checkin_flows` |
| **Approval policies** | When approval is needed (rule), approver chain (host → manager → role), timeout per step, escalation, what happens on timeout (wait / guard override / auto-approve / auto-reject), auto-approve conditions (e.g. repeat visitor within 30 days) | `approval_policies` |
| **Notification routing** | For each event: who is notified, through which channels, an escalation ladder over time, quiet hours, templates per language | `notification_rules`, `templates` |
| **Channels** | Enable/disable each channel and set provider credentials (encrypted) | `channel_configs` |
| **Roles & permissions** | Custom roles built from a permission catalogue; field-level visibility per role | `roles`, `role_permissions` |
| **Lookup lists** | Departments, purposes of visit, ID types, vehicle types, materials. Admin-managed lists used by forms and reports | `lookup_lists`, `lookup_items` |
| **Labels & language** | Rename any UI term ("Visitor" → "Guest", "Host" → "Person to meet"), translations (en, hi, …) | `label_overrides` |
| **Badge templates** | Layout blocks (logo, photo, name, company, host, validity, QR), colours, paper size (58/80 mm thermal, A6, A4), copies | `badge_templates` |
| **Rules & limits** | Working hours per site, holidays, max visitors per host/day, max inside at once, block re-entry, overstay threshold, auto check-out time | registry keys |
| **Numbering** | Badge number pattern, e.g. `{SITE}-{YYMMDD}-{SEQ:4}` | registry key |
| **Data retention** | Image days, visit anonymise days. Per tenant and per visitor type | registry keys |
| **Auth** | Session lengths, password policy, lockout | registry keys |
| **Branding** | Name, logo, colours, login background | registry keys |
| **Reports & dashboard** | Visible columns, saved filters, which widgets appear for which role | `saved_reports`, registry |

**Visitor identifier (implemented, ADR-024).** The tenant admin chooses what identifies a returning visitor: mobile number (default), email, a government ID number or a custom code with an optional regex (`VisitorIdentifierConfig`, `packages/shared/src/contracts/visitor-identifier.ts`). Until Config Core exists it is stored in `tenants.settings.visitorIdentifier`; it moves to a registry key in step 2. An ID number is never stored in full (HMAC + masked last 4). Visitors created under one identifier type are not matched after switching to another.

### 5.5 Rules (json-logic)

Conditions are JSON, so they can be stored, versioned and built in a visual **Rule Builder**. Both the browser (live form behaviour) and the API (enforcement) evaluate them with the same code.

Only whitelisted variables are available:

```
visitor.isRepeat, visitor.visitCount, visitor.daysSinceLastVisit, visitor.watchlist (NONE|ALERT|BLOCK)
visit.typeCode, visit.siteCode, visit.gateCode, visit.purpose
form.<fieldKey>
host.department, host.isActive
time.hour, time.dayOfWeek, time.isWorkingHours, time.isHoliday
```

Examples:

```jsonc
// Form field: show "Laptop serial" only if laptop = yes
{ "showIf": { "==": [ { "var": "form.laptop" }, true ] } }

// Approval needed: contractors always; others only outside working hours or for first-time visitors
{ "or": [
    { "==": [ { "var": "visit.typeCode" }, "CONTRACTOR" ] },
    { "!":  { "var": "time.isWorkingHours" } },
    { "!":  { "var": "visitor.isRepeat" } }
] }
```

### 5.6 Check-in flow definition

```jsonc
{
  "steps": [
    { "id": "MOBILE",  "required": true },
    { "id": "OTP",     "enabledIf": { "var": "config.feature.otp" } },
    { "id": "TYPE" },
    { "id": "PHOTO",   "required": true },
    { "id": "FORM" },                         // dynamic form of the visitor type
    { "id": "ID_PROOF","enabledIf": { "==": [ { "var": "visit.typeCode" }, "VENDOR" ] } },
    { "id": "HOST" },
    { "id": "CONSENT" },
    { "id": "REVIEW" }
  ]
}
```

Step catalogue for the MVP: `MOBILE, OTP, TYPE, PHOTO, FORM, ID_PROOF, HOST, CONSENT, REVIEW`. Phase 2 adds `SIGNATURE, NDA, SAFETY_VIDEO, VEHICLE, MATERIALS`. The `FlowRunner` component renders whatever flow is configured.

### 5.7 Approval policy

```jsonc
{
  "name": "Contractors / after-hours",
  "priority": 10,                                  // first matching policy wins
  "when": { "or": [ { "==": [ { "var": "visit.typeCode" }, "CONTRACTOR" ] },
                    { "!": { "var": "time.isWorkingHours" } } ] },
  "autoApproveIf": { "and": [ { "var": "visitor.isRepeat" },
                              { "<=": [ { "var": "visitor.daysSinceLastVisit" }, 30 ] } ] },
  "steps": [
    { "approver": "HOST",                 "timeoutMinutes": 5 },
    { "approver": "HOST_MANAGER",         "timeoutMinutes": 5 },
    { "approver": "ROLE:SECURITY_ADMIN",  "timeoutMinutes": 5 }
  ],
  "onFinalTimeout": "GUARD_OVERRIDE"               // WAIT | GUARD_OVERRIDE | AUTO_APPROVE | AUTO_REJECT
}
```

If no policy matches, the default policy applies: no approval, so the visitor is checked in directly.

### 5.8 Notification rule (with escalation ladder)

```jsonc
{
  "event": "APPROVAL_REQUESTED",
  "recipient": "CURRENT_APPROVER",
  "ladder": [
    { "afterMinutes": 0, "channels": ["PUSH", "IN_APP_RING"] },
    { "afterMinutes": 2, "channels": ["PUSH"] },                     // reminder
    { "afterMinutes": 3, "channels": ["SMS"], "skipIfChannelOff": true },
    { "afterMinutes": 4, "action": "SHOW_CALL_HOST_TO_GUARD" }
  ],
  "stopWhen": "APPROVAL_DECIDED",
  "quietHours": null
}
```

Events: `VISITOR_ARRIVED, APPROVAL_REQUESTED, APPROVAL_DECIDED, VISITOR_CHECKED_OUT, OVERSTAY, WATCHLIST_HIT, APPROVAL_TIMEOUT, DAILY_SUMMARY`.
Recipients: `HOST, HOST_MANAGER, CURRENT_APPROVER, ROLE:<code>, GATE_GUARDS, USER:<id>`.

### 5.9 How the config is served

- **API:** the resolver keeps an in-memory cache keyed by `(tenant, version)`. Any config write bumps the tenant config version and clears the cache (after commit); a cached tenant re-reads its version at most every 5 s as a safety net for seed/SQL writes. There is one instance, so no Redis is needed.
- **UI:** at login and on change, the web app fetches `GET /config/snapshot`, the resolved config for the user's site and role, with an ETag. An SSE event `config.changed` tells open screens to refresh, so admin changes reach the guard tablets within seconds.
- **Safety:**
  - forms and policies have Draft → Publish, with a preview
  - every publish is a new version
  - one-click rollback
  - every change is in the audit log

### 5.9a Implemented registry (Steps 2–3, ADR-032)

Registry: `packages/shared/src/config/registry.ts`. Overrides live in `config_entries` (one row per key + scope); every write appends `config_history` and a `CONFIG.*` audit record in the same transaction.

| Key | Type / range | Default | Scopes |
|---|---|---|---|
| `visit.requiresApproval` · `visit.photoRequired` | boolean or null (null = visitor-type column) | null | TENANT, SITE, GATE |
| `visit.consentCheckbox` | boolean: on = the guard ticks "The visitor agrees"; off = privacy notice shown without a tick box, continuing counts as accepting it. The visit records the notice hash + time either way | `false` | TENANT, SITE, GATE |
| `visit.maxDurationMinutes` | 15–1440 or null (null = visitor-type column) | null | TENANT, SITE, GATE |
| `visit.overstayGraceMinutes` | 0–240 | 0 | TENANT, SITE |
| `visit.expirePendingAtDayEnd` | boolean: close unanswered approval requests when the site's day ends (ADR-067) | true | TENANT, SITE |
| `visit.hostConfirmsMeeting` | boolean: on = hosts get "Mark as met" for visitors inside; guards see "Met host · time" / "Not met yet" on Inside now, the visit drawer and check-out (a warning only, never blocks). Off = the API leaves `hostMetAt` out of summaries and refuses `POST /visits/:id/met` (ADR-050) | `true` | TENANT, SITE |
| `visitor.identifier` | VisitorIdentifierConfig (ADR-024) | MOBILE | TENANT |
| `approval.callHostAfterSeconds` | 0–3600 (guard "call host" countdown) | 60 | TENANT, SITE, GATE |
| `badge.numberFormat` | pattern: `{SITE}`, date tokens, one `{SEQ:4..6}` | `{SITE}-{YYMMDD}-{SEQ:4}` | TENANT, SITE |
| `badge.signatureLines` | boolean: print blank visitor + employee signature lines on the pass (signed by hand) | `true` | TENANT, SITE |
| `badge.mobileDisplay` | `MASKED` · `FULL` · `HIDDEN`: the visitor's mobile number on the pass (screen, print, PDF; ADR-072). `VisitDetail.passMobile` carries the text for `visit.checkin` users while the visitor is inside | `MASKED` | TENANT, SITE |
| `badge.instructionsEnabled` | boolean: print the safety instructions with the pass (print and PDF; ADR-073): lower half of an A4 sheet, a second page on small paper | `false` | TENANT, SITE |
| `badge.instructions` | text, one instruction per line, at most 10 × 100 characters | smoking, pan masala/tobacco, mobile phones not allowed | TENANT, SITE |
| `badge.shareEnabled` | boolean: "Share PDF" beside "Print badge" on the pass screen (ADR-064); off = button hidden, 403 BADGE_SHARE_DISABLED | `false` | TENANT, SITE |
| `live.sseEnabled` · `live.pollSeconds` | boolean · 3–120 | true · 5 | TENANT |
| `auth.lockout.maxAttempts` · `auth.lockout.maxDelayMinutes` | 3–20 (attempt number from which each try waits longer) · 1–60 (cap of the growing delay; replaced `auth.lockout.minutes`, ADR-047) | 5 · 5 | TENANT |
| `auth.sessionDays` | 1–90 (refresh-token lifetime; resolved for the user's role at login and on every refresh rotation, ADR-038 addendum) | 7 | TENANT, ROLE |
| `auth.sessionMaxDays` | 1–365 (absolute session lifetime since the password was entered, however often it is refreshed; ADR-047) | 30 (GUARD role: 90, a ROLE override created by the seed and the `session_max_age` migration) | TENANT, ROLE |
| `auth.password.minLength` | 10–64 (raises the schema floor) | 10 | TENANT |
| `retention.imageDays` · `retention.visitAnonymiseDays` | 1–3650 · 30–3650 | 90 · 365 | TENANT, VISITOR_TYPE |
| `audit.retentionDays` | 365–3650 | 1095 | TENANT |
| `branding.appName` · `branding.logoUrl` · `branding.primaryColor` | text · same-site image path only (`/brand/x.svg`; no external URLs, ADR-047) · #RRGGBB | Vedra Visit · `/brand/vedra-mark.svg` · `#1d4ed8` | TENANT (colour also SITE) |
| `i18n.defaultLocale` · `i18n.enabledLocales` | en / hi | en · [en, hi] | TENANT, SITE (+GATE for default) |
| `i18n.timeFormat` | 12h / 24h: every time on screen, the badge, the Excel register and the invite PDF (ADR-063) | 12h | TENANT |
| `pwa.guardAutoUpdateIdleMinutes` | 0–60 | 2 | TENANT |
| `integrations.webhookSigningSecret` | secret (encrypted, never returned) | null | TENANT |
| `visit.checkoutUndoSeconds` | 0–600 (0 = no undo) | 120 | TENANT, SITE, GATE |
| `visit.offlineCheckoutMaxHours` | 1–72 (oldest accepted `clientCheckedOutAt`) | 24 | TENANT, SITE |
| `approval.policyId` | approval policy uuid or null (forces a policy; not portable in bundles) | null | TENANT, SITE, GATE, VISITOR_TYPE |
| `approval.fallbackApprover` | `ROLE:<CODE>` · `USER:<uuid>` or null | null | TENANT, SITE |
| `approval.defaultTimeoutMinutes` | 1–1440 or null (step timeout when a step has none) | null | TENANT, SITE |
| `notify.retentionDays` | 7–365 (housekeeping of finished notification rows) | 90 | TENANT |
| `branding.shortName` · `branding.backgroundColor` | ≤ 12 chars · #RRGGBB (PWA manifest) | Vedra Visit · `#ffffff` | TENANT |
| `maintenance.nightlyHour` | 0–23 (local hour of the nightly jobs, first site's zone) | 2 | TENANT |
| `invite.enabled` · `invite.autoApprove` | boolean · boolean (arrival skips the approval chain) | true · true | TENANT, SITE |
| `invite.maxDaysAhead` · `invite.maxVisitorsPerInvite` | 1–365 · 1–20 | 30 · 20 | TENANT, SITE |
| `invite.shareDayList` | boolean (hosts may download / share a day's invite list as PDF, ADR-055) | true | TENANT |
| `invite.arrivalEarlyMinutes` · `invite.arrivalLateMinutes` | 0–720 · 0–1440 (arrival grace; late also = no-show cut-off) | 120 · 240 | TENANT, SITE |

- `visitor.identifier` falls back to the legacy `tenants.settings.visitorIdentifier` until it is saved through Config Core (the save removes the legacy copy).
- Sensitive keys: AES-256-GCM with `CONFIG_ENCRYPTION_KEY`, AAD bound to tenant/key/scope; shown as `{isSet}`, history `{"encrypted":true}`, not in the snapshot, not restorable by rollback.
- The login rate limit is deliberately not a key (per IP, before the tenant is known).
- **Rules (§5.5) are evaluated by our own whitelisted evaluator** (`packages/shared/src/rules/json-logic.ts`), the same code in browser and API. Operators: `var == != === !== ! !! and or if ?: < <= > >= in + - * / % min max cat`; depth ≤ 12, ≤ 300 nodes. Form `showIf` sees `form.<key>` and `visit.typeCode|siteCode|gateCode|purpose`; hidden fields are neither validated nor stored. Flow `enabledIf` also sees `config.<key>`.
- **Live updates:** SSE `GET /events?ticket=` (ticket from `POST /events/ticket`, single use, 30 s). Events: `ready`, `config.changed {version, siteId}`, `visit.updated {visitId, siteId, status}`, `approval.requested {visitId, siteId}`, `invite.updated {inviteId, siteId}` (to the host, `invite.manage` users and the site's guards); ids and status only. Heartbeat comment every 25 s.

### 5.10 Presets and bundles

- `presets/*.json` contain visitor types, forms, flows, policies, notification rules, lookups and badges for a type of business (office, factory, hospital, school, residential society).
- **New tenant = choose a preset, then adjust.** Export a tenant's config as a bundle to copy it to another site or client, or to keep as a backup.
- **Built (Step 7, ADR-034):** presets `office`, `factory`, `hospital` live in `packages/shared/src/presets` (school / residential later). Bundle schema `ConfigBundleSchema` (`packages/shared/src/contracts/bundles.ts`): sections settings (TENANT-scope, non-sensitive, portable keys only), lookups, labels, badgeTemplates, approvalPolicies, visitorTypes (with form definition and policy / badge names), flows (tenant- or type-scoped), notificationRules, notificationTemplates. Everything is matched by **natural key** (code, name, event+channel+locale, key+locale); there are no row ids in a bundle.
- Import = validate (schema, duplicate keys, setting values, references to users / policies / badges / types) → plan per item (CREATE / UPDATE with changed fields / UNCHANGED) → apply. `dryRun: true` runs the same code in a read-only transaction and returns the plan. Apply is ONE ConfigChangeService transaction: per-entity `config_history` rows (action `IMPORTED`), one `Bundle` history row, one `CONFIG.BUNDLE_IMPORTED` / `CONFIG.PRESET_APPLIED` audit record with counts, one config version bump. **Import never deletes.**

### 5.11 Guardrails (so flexibility doesn't break things)

- Core fields (name, mobile) and core steps (`MOBILE`, `REVIEW`) cannot be removed.
- Rules are validated on save: unknown variables and type mismatches are rejected.
- A "Test rule" panel evaluates a rule against a sample visit before publishing.
- Approval chains must end in a defined `onFinalTimeout`. No visit can be stuck forever.

---

## 6. Approval & alerts without WhatsApp/email

### 6.1 Channels

| Channel | MVP | How | Cost |
|---|---|---|---|
| `PUSH` | ✅ | Web Push (VAPID) to the host's installed PWA. Notification has photo, name, purpose and **Approve / Reject** action buttons (Android); on iOS, a tap opens the app | Free |
| `IN_APP_RING` | ✅ | If the host's app is open: full-screen "incoming visitor" with a looping ringtone + vibration until they answer (through SSE) | Free |
| `IN_APP` | ✅ | Badge counter / inbox inside the app | Free |
| `GUARD_CALL` | ✅ | "Call host" button on the guard screen (`tel:` link) after the configured delay | Guard's phone |
| `CONSOLE` | ✅ dev | Logs messages; used for OTP/SMS in the demo | — |
| `EMAIL` | adapter | SMTP | Optional |
| `SMS` | adapter | MSG91 / other | Paid |
| `WHATSAPP` | adapter | WhatsApp Business API | Paid |
| `VOICE` | adapter | Exotel / Twilio IVR "press 1 to approve" | Paid |

Every channel implements `send(recipient, template, payload)`. A channel is used only if it is **enabled and has credentials** in `channel_configs`. Otherwise the ladder step is skipped (`skipIfChannelOff`).

### 6.2 Platform limits (to tell the client)

| | Android Chrome | iPhone (iOS 16.4+) |
|---|---|---|
| Push when the app is closed | ✅ | ✅ only if the app is added to the Home Screen |
| Approve/Reject buttons on the notification | ✅ | ❌ (opens the app) |
| Sound | System notification sound | System notification sound |
| Continuous ringtone | Only while the app is open | Only while the app is open |
| Silent / DND mode | Respected (no sound) | Respected |

### 6.3 Host onboarding (one time)

The host opens the link, logs in (email or mobile number + password), installs the app (Add to Home Screen), allows notifications and taps "Send test alert". The device is saved in `push_subscriptions`. The admin sees per host whether they are **"Push ready"**, so it's clear who can receive approvals.

### 6.4 Approval sequence

```
Guard submits check-in ─► policy matches ─► visit PENDING_APPROVAL ─► approval step 1 (HOST)
   ─► notification ladder starts:
        t=0  PUSH + IN_APP_RING to host ──► host taps Approve (notification action or app)
                                              └► POST /approvals/:id/decision (auth'd)
        t=2  PUSH reminder
        t=4  guard screen shows "Call host  📞 98xxxxxx"
        t=5  step timeout ─► step 2 (HOST_MANAGER) ─► … ─► onFinalTimeout
   ─► decision ─► SSE to guard: green (print badge) / red (rejected + reason)
```

The notification's action buttons call the API from the service worker with the host's stored token. If the token has expired, the app opens to re-login and then shows the request.

### 6.5 Escalation execution

Ladder steps and approval timeouts are rows in `scheduled_tasks (run_at, type, payload, status)`. A 15-second poller picks up due tasks inside a transaction (`FOR UPDATE SKIP LOCKED`). This survives an API restart, unlike in-memory timers.

**As built (Steps 5–7, ADR-034):**

- **Scheduler** (`apps/api/src/modules/scheduler`): one poller per API process, started in `main.ts` after `listen` (`SCHEDULER_ENABLED`, `SCHEDULER_POLL_SECONDS` 2–300, default 15), stopped on shutdown after the running tick. A tick: reclaim RUNNING tasks locked > 10 min → plan recurring tasks (dedupe keys) → claim due tasks (`run_at <= clock_timestamp()`, DB clock, `FOR UPDATE SKIP LOCKED`) → run each handler in `RequestContext.runAsSystem({ tenantId })`. Failures retry with backoff (30 s … 1 h); the last failure marks FAILED and writes `SYSTEM.JOB_FAILED`. Task types: `APPROVAL_TIMEOUT`, `NOTIFY_LADDER_STEP`, `OVERSTAY_SCAN` (every 5 min), nightly at `maintenance.nightlyHour`: `AUDIT_VERIFY`, `RETENTION_PURGE`, `VISIT_ANONYMISE`, `AUDIT_ARCHIVE`, `HOUSEKEEPING`. Manual runs: `POST /admin/jobs/:type/run`.
- **Policy selection** (first match): `approval.policyId` setting (gate → site → type → tenant) → the visitor type's linked policy (when approval is required) → active policies whose `when` rule matches, by priority then name → implicit single HOST step (when approval is required) → no approval. `autoApproveIf` approves at once (`APPROVAL.AUTO_APPROVED`).
- **Modes:** `ESCALATION` (default; first decision ends the chain, a timeout opens the next step) and `SEQUENTIAL` (every step must approve; any rejection ends it). Each step lists any-of approvers (HOST, HOST_MANAGER, `ROLE:<CODE>`, `USER:<uuid>`); one PENDING row each, the first answer wins and siblings become SKIPPED. No approver → step `fallback` → `approval.fallbackApprover` → step skipped (`APPROVAL.ESCALATED`, reason NO_APPROVER). Step timeout = step `timeoutMinutes` → `approval.defaultTimeoutMinutes` → none (wait).
- **Final timeout** (`onFinalTimeout`): WAIT (last step stays open), GUARD_OVERRIDE (rows TIMED_OUT, visit stays PENDING_APPROVAL; a guard with `visit.checkin` may admit via `/visits/:id/override` with a reason), AUTO_APPROVE, AUTO_REJECT. A running chain keeps the policy version it started with.
- **ROLE steps and sites (ADR-068):** a `ROLE:<CODE>` step reaches only users of that role whose `site_ids` contain the visit's site, or whose role holds `visit.view_all_sites`; the same rule applies to the approvals list, deciding, the chain view, live events and approval notifications. HOST, HOST_MANAGER and `USER:` approvers may work at any site. A step nobody can answer is skipped; when no step has anybody, the policy's final action applies (GUARD_OVERRIDE lets a guard admit).
- **Notification router** (`modules/notifications`): event → active rules for the event → recipients (≤ 50; HOST, HOST_MANAGER, CURRENT_APPROVER, GATE_GUARDS, ROLE:, USER:) → one outbox row per recipient × channel for rung 0, later rungs as `NOTIFY_LADDER_STEP` tasks. `stopWhen: APPROVAL_DECIDED` is re-checked when a rung fires, and a decision cancels pending rungs. Quiet hours (site zone) skip loud channels only (PUSH, IN_APP_RING, SMS, WHATSAPP, VOICE); IN_APP still lands in the inbox. Built-in channels (IN_APP, IN_APP_RING, GUARD_CALL, CONSOLE, PUSH) are on unless a `channel_configs` row disables them; EMAIL / SMS / WHATSAPP / VOICE rows are SKIPPED (`CHANNEL_NOT_AVAILABLE`) until providers exist. In-app rows carry ids and status only; the inbox renders the template text at read time.
- **Defaults and recovery (ADR-040):** every tenant gets the default rules and templates (seed, or migration `notification_defaults` for tenants with none; single source `notification-defaults.ts`). Outbox rows left SENDING > 5 min (process died) go back to PENDING, or FAILED + `NOTIFY.FAILED` when out of attempts, at the start of the next sender pass.
- **Web Push:** VAPID keys in `.env` (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`); without them PUSH rows are SKIPPED (`PUSH_NOT_CONFIGURED`). Endpoints must be https on a known push service host (`PUSH_SERVICE_HOSTS`: FCM, Mozilla autopush, Windows WNS, Apple), default port, no credentials (SSRF guard). Payload = `PushPayloadSchema` (event, visitId/approvalId, rendered whitelisted template, `url`, APPROVE/REJECT actions); never personal data. 404/410 removes the subscription.
- **Live events added:** `approval.escalated {visitId, siteId, stepIndex}`, `approval.callHost {visitId, siteId}` (gate), `notification.created {notificationId, event}` (user stream).
- **Maintenance jobs:** see §11.4 (archive) and §5.9a (retention keys). OVERSTAY_SCAN flags each visit once per expected time (`VISIT.OVERSTAY_FLAGGED`) and raises the OVERSTAY event; RETENTION_PURGE clears photo references (longest `retention.imageDays` among the types that used the photo) and deletes the bytes after commit; VISIT_ANONYMISE clears answers, ID mask/hash, photo and approval remarks of finished visits past `retention.visitAnonymiseDays` and wipes visitors with no personal visit left; HOUSEKEEPING removes finished tasks after 7 days and notifications after `notify.retentionDays`.

---

## 7. Data model

All tables have `id (uuid)`, `tenant_id`, `created_at`, `updated_at` unless noted. Every query filters by `tenant_id` through a tenant-scoped Prisma helper. The helper is `TenantPrismaService.client` (`apps/api/src/common/prisma/tenant-scope.ts`): a Prisma extension that adds the RequestContext tenant to every `where`, sets it on creates and throws on cross-tenant filters or tenant moves. The base `PrismaService` is used only for the few deliberate cross-tenant lookups (login by email, refresh by token hash, boot) and by AuditService, each with a comment saying why.

Implemented so far: migration `init_org_access_audit` (step 1): the *Organisation & access* tables except `push_subscriptions`, plus `refresh_tokens`, `audit_logs` and `audit_checkpoints`. Migration `visitor_identifier` (D2b, ADR-024): `tenants.settings` and the `visitors.identifier_*` columns. Migration `watchlist_management` (D2d, ADR-026): `watchlist.id_number_masked`. Migration `visits_core` (demo track D1, docs/DEMO_PLAN.md): `visitor_types`, `form_versions`, `visitors`, `files`, `visits`, `approvals`, `watchlist`, `counters`, in the **simplified demo shape** marked "demo track" below (DEMO_PLAN §5: visitor-type flags as columns, no `forms` table, single-step approvals). The four migrations `config_core`, `forms_flows_badges`, `approvals_notifications` and `retention_archive` (ADR-029) **add every remaining table of Steps 2, 3, 5 and 6 additively** (all marked "built" below): new columns on existing tables are nullable or defaulted, so the demo-track API still works unchanged until the step backends switch to them. `apps/api/prisma/schema.prisma` and its migrations are the exact definition; this section is the overview. Conventions: UUID v7 ids generated by the app (no DB default); `timestamptz(3)`; code-list columns are text + CHECK constraints (ADR-014); every tenant table has an index starting with `tenant_id`.

```
── Organisation & access
tenants              id, name, slug UNIQUE, status (ACTIVE|SUSPENDED), config_version int,
                     settings jsonb (object; `visitorIdentifier` until Config Core, ADR-024)   ← no tenant_id (root)
sites                id, name, code, address?, timezone, is_active          UNIQUE(tenant_id, code)
gates                id, site_id, name, code, is_active                     UNIQUE(tenant_id, site_id, code)
roles                id, code, name, description?, is_system bool           UNIQUE(tenant_id, code)
role_permissions     role_id, permission  PK(role_id, permission)           ← from the permission catalogue
                     (no id; tenant_id denormalised for scoping)
users                id, name, phone? (10 digits, normalised), email? (lowercase), employee_code? (mirror of the
                     host record's code, not a login), password_hash?, pin_hash? (unused since ADR-041),
                     role_id, site_ids uuid[], employee_id? UNIQUE, is_active,
                     failed_login_count, locked_until?, last_login_at?
                     UNIQUE(tenant_id, email), UNIQUE(tenant_id, phone), UNIQUE(tenant_id, employee_code),
                     INDEX(email), INDEX(phone) for the cross-tenant login lookup
employees            id, code, name, phone?, email?, department? (free text, still what the API uses),
                     department_item_id? (→ lookup_items DEPARTMENT; built, not yet populated),
                     manager_id?, site_id, is_active   UNIQUE(tenant_id, code)  ← hosts
refresh_tokens       id, user_id, token_hash UNIQUE (HMAC-SHA256 keyed with JWT_REFRESH_SECRET), family_id,
                     session_started_at (login time, copied on rotation; ADR-047), expires_at, revoked_at?,
                     replaced_by_id?, created_ip?, user_agent?, device_id?, created_at   (no updated_at)
                     ← rotation; reuse of a rotated token revokes the whole family (a rotated token is accepted again while its successor is unused, ADR-019, ADR-058);
                       refresh refused after `auth.sessionMaxDays` since session_started_at
push_subscriptions   id, user_id (CASCADE), endpoint UNIQUE (https), p256dh, auth, user_agent?, device_id?,
                     last_seen_at, last_ok_at?, failed_count   INDEX(tenant_id, user_id)   (built, Step 5)

── Configuration (built: config_core, forms_flows_badges, approvals_notifications; ADR-029)
config_entries       id, key (dotted camelCase), scope_type (TENANT|SITE|GATE|VISITOR_TYPE|ROLE),
                     scope_id (NOT NULL; = tenant_id for TENANT), value jsonb? | is_encrypted +
                     value_enc bytea (AES-GCM, exactly one of the two), version ≥1, updated_by?
                     UNIQUE(tenant_id, key, scope_type, scope_id); only overrides, defaults are in code
config_history       id, entity (ConfigEntry|Form|CheckinFlow|BadgeTemplate|ApprovalPolicy|
                     NotificationRule|NotificationTemplate|ChannelConfig|LookupList|LookupItem|
                     LabelOverride|VisitorType|Bundle), entity_id text, config_key?/scope_type?/scope_id?
                     (set iff ConfigEntry), version, action (CREATED|UPDATED|DELETED|DRAFT_SAVED|PUBLISHED|
                     ROLLED_BACK|IMPORTED), before?, after? (secrets as {"encrypted":true}),
                     changed_by?, changed_by_name?, reason? (≥5 chars for ROLLED_BACK), request_id?,
                     rollback_of_id?, at     APPEND-ONLY (trigger + app role INSERT/SELECT only)
visitor_types        code (UPPER_SNAKE, CHECK), name, color (#RRGGBB, CHECK), requires_approval,
                     photo_required, max_duration_minutes (15–1440), max_stay_enabled (ADR-065), is_active, sort_order,
                     published_form_version_id? UNIQUE (the live form), badge_template_id? (NULL =
                     tenant default), approval_policy_id?        UNIQUE(tenant_id, code)
forms                id, visitor_type_id UNIQUE (1:1), name, draft_definition?, draft_updated_by?,
                     draft_updated_at? (set iff draft)   ← draft only; live = visitor_types pointer
form_versions        visitor_type_id, form_id (filled by trigger form_versions_fill_form when omitted;
                     CHECK NOT NULL), version ≥1, definition jsonb (FormDefinition), consent_text_hash,
                     created_by?, created_at (no updated_at)   UNIQUE(visitor_type_id, version)
                     IMMUTABLE: trigger form_versions_immutable blocks changing definition /
                     consent_text_hash / version / visitor_type_id / form_id; publishing inserts a new row
checkin_flows        id, name, visitor_type_id?, site_id?, gate_id? (needs site), definition
                     {steps:[{id, required?, skippable?, enabledIf?}]}, version ≥1, draft_definition?,
                     is_active, published_at, published_by?
                     one ACTIVE flow per (tenant, type, site, gate) NULLS NOT DISTINCT; most specific wins
approval_policies    id, name UNIQUE/tenant, priority (0–10000, lower first), definition {when?,
                     autoApproveIf?, steps:[{approver, timeoutMinutes}] (1–20)}, on_final_timeout
                     (WAIT|GUARD_OVERRIDE|AUTO_APPROVE|AUTO_REJECT), is_active, version, draft_definition?
notification_rules   id, name UNIQUE/tenant, event, recipient (HOST|HOST_MANAGER|CURRENT_APPROVER|
                     GATE_GUARDS|ROLE:<CODE>|USER:<uuid>), definition {ladder:[…] ≥1, stopWhen?,
                     quietHours?}, is_active, version
notification_templates id, event, channel, locale, title (≤120), body (≤2000), is_active, version
                     UNIQUE(tenant_id, event, channel, locale)   ← no personal-data placeholders in
                     PUSH/IN_APP: {{visitorType}} {{gate}} {{site}} {{badgeNo}} {{decision}} {{minutes}}
channel_configs      id, channel, is_enabled, settings jsonb, secrets_enc bytea?, secrets_key_id? (both
                     or neither), version      UNIQUE(tenant_id, channel)
lookup_lists         id, code (UPPER_SNAKE), name, description?, is_system, is_active  UNIQUE(tenant_id, code)
lookup_items         id, list_id (CASCADE), code, label, sort_order, is_active, meta jsonb
                     UNIQUE(list_id, code)            ← DEPARTMENT, PURPOSE, ID_TYPE, VEHICLE_TYPE, MATERIAL
label_overrides      id, locale (en, hi, en-IN …), key, text, updated_by?   UNIQUE(tenant_id, locale, key)
badge_templates      id, name UNIQUE/tenant, paper (THERMAL_58|THERMAL_80|A6|A4), copies 1–5,
                     definition {blocks:[…]}, is_default (one per tenant, must be active), is_active, version
saved_reports        id, owner_user_id? (NULL = tenant-wide), name, definition jsonb, is_shared   (built, Step 6)

Event codes: VISITOR_ARRIVED, APPROVAL_REQUESTED, APPROVAL_DECIDED, VISITOR_CHECKED_OUT, OVERSTAY,
WATCHLIST_HIT, APPROVAL_TIMEOUT, DAILY_SUMMARY (+ TEST in notifications only).
Channel codes: PUSH, IN_APP_RING, IN_APP, GUARD_CALL, CONSOLE, EMAIL, SMS, WHATSAPP, VOICE.
Versioning: flows, policies, rules, templates and badges hold the published definition + version;
each publish writes the previous JSON to config_history (ADR-029). Forms keep immutable rows.

── Operations
visitors             id, mobile (contact; CHECK ^[6-9]\d{9}$), full_name, photo_file_id?, last_visit_at?,
                     visit_count, profile jsonb (last custom answers per type code, never sensitive fields),
                     last_visitor_type_id?, last_host_employee_id?,
                     identifier_type (MOBILE|EMAIL|ID_NUMBER|CUSTOM), identifier_value (canonical;
                     HMAC for ID_NUMBER), identifier_display (masked for ID_NUMBER)   ← ADR-024
                     UNIQUE(tenant_id, identifier_type, identifier_value), INDEX(tenant_id, mobile),
                     INDEX(tenant_id, full_name); anonymised_at? (retention: CHECK name/mobile/display
                     '', identifier_value 'ANON:'||id, no photo, profile {}; mobile CHECK only when live)
visits               id, site_id, visitor_id, visitor_type_id, form_version_id, flow_version,
                     host_employee_id, purpose_item_id?, status, badge_no, qr_token UNIQUE,
                     custom_data jsonb, photo_file_id?, id_number_masked?, id_number_hash?,
                     consent_text_hash, consent_at, expected_out_at, overstay_flag,
                     check_in_at?, check_in_gate_id?, check_in_by?,
                     check_out_at?, check_out_gate_id?, check_out_by?,
                     override_by?, override_reason?
                     INDEX(tenant_id, site_id, status), (tenant_id, check_in_at), GIN(custom_data)
  ↳ built: as above with purpose text + purpose_item_id? (not yet populated), checkin_flow_id? +
                     flow_version? (NULL for fixed demo-track steps), no
                     overstay_flag (derived: CHECKED_IN and now > expected_out_at); adds
                     approval_requested_at?, anonymised_at? (retention: CHECK custom_data {}, no ID
                     mask/hash, no photo; partial INDEX(tenant_id, created_at) WHERE not anonymised). status CHECK = VISIT_STATUSES; badge_no
                     `SITE-YYMMDD-NNNN` UNIQUE(tenant_id, badge_no); CHECKs: check-in/out times match
                     status, out ≥ in, override needs a reason (≥5 chars).
                     "Met host" (ADR-050): host_met_at?, host_met_by? (FK users, SET NULL), set once
                     by the visit's own host while CHECKED_IN, never cleared, kept through
                     anonymisation (not personal data); CHECK host_met_by needs host_met_at.
                     INDEX also (tenant_id, created_at), (tenant_id, visitor_id),
                     (tenant_id, host_employee_id, status)
  ↳ invites (Phase 2 Step 8, ADR-038): + invite_id?, invitee_name?, invitee_mobile?,
                     invitee_company?, invitee_email? (host-entered details; nulled on anonymise);
                     status adds INVITED, CANCELLED, NO_SHOW, EXPIRED; consent_text_hash/consent_at nullable
                     ONLY for invite rows still pre-arrival (CHECK visits_consent_presence_check);
                     INDEX(tenant_id, invite_id)
invites              id, site_id, gate_id?, visitor_type_id, host_employee_id, created_by?,
                     expected_from, expected_to (CHECK to > from, ≤ 7 days), purpose,
                     purpose_item_id?, note? (for the guard), status (ACTIVE|COMPLETED|EXPIRED|
                     CANCELLED), visitor_count (1–20), cancelled_at?/cancelled_by?/cancel_reason?
                     (CHECK cancelled_at ⇔ CANCELLED), created_at, updated_at
                     INDEX(tenant_id, site_id, expected_from), (tenant_id, host_employee_id,
                     expected_from), (tenant_id, status, expected_to), partial (tenant_id,
                     expected_to) WHERE ACTIVE. One INVITED visit per person; status derived from them.
approvals            id, visit_id, policy_id, policy_version, step_index, approver_type,
                     approver_user_id?, status (PENDING|APPROVED|REJECTED|TIMED_OUT|SKIPPED),
                     due_at, decided_at?, remarks?
  ↳ built: visit_id (ON DELETE CASCADE), approver_employee_id? (nullable since migration
                     approval_chains; CHECK approvals_approver_employee_check: required for HOST /
                     HOST_MANAGER), policy_id?, policy_version?, step_index (default 0),
                     approver_type (HOST|HOST_MANAGER|ROLE|USER, default HOST), approver_role_code?
                     (iff ROLE), approver_user_id? (required for USER), due_at?, status
                     (PENDING|APPROVED|REJECTED|TIMED_OUT|SKIPPED|CANCELLED), decided_at? (set iff not
                     PENDING), decided_by_user_id?, remarks?. Partial UNIQUE approvals_one_pending_per_approver
                     (visit, step, approver identity) WHERE PENDING (any-of steps open one row per
                     approver) + partial INDEX approvals_pending_by_visit (replaced the old one-pending-
                     per-visit index, ADR-034). Demo-track rows = step 0 of an implicit HOST chain.
notifications        id, event, channel, recipient_user_id?, rule_id?, ladder_step?, template_id?,
                     visit_id?, approval_id?, payload jsonb (ids/codes only; CHECK refuses name/mobile/
                     email/idNumber/… keys), status (PENDING|SENDING|SENT|DELIVERED|FAILED|SKIPPED|
                     CANCELLED), attempts, max_attempts, next_attempt_at, last_error?, sent_at?, read_at?,
                     dedupe_key? UNIQUE/tenant   ← outbox + in-app inbox; no address/text columns
                     partial INDEX(next_attempt_at) WHERE PENDING; unread IN_APP index
scheduled_tasks      id, type (UPPER_SNAKE), run_at, payload jsonb, status (PENDING|RUNNING|DONE|FAILED|
                     CANCELLED), attempts, max_attempts, locked_at?/locked_by? (required when RUNNING),
                     last_error?, completed_at? (iff finished), dedupe_key? UNIQUE/tenant
                     INDEX(status, run_at); partial INDEX(run_at) WHERE PENDING (SKIP LOCKED claim),
                     partial INDEX(locked_at) WHERE RUNNING (stale-lock reclaim)
files                id, kind, path (relative to UPLOAD_DIR), mime, size_bytes, sha256, purged_at?,
                     created_by?, created_at (no updated_at)        INDEX(tenant_id, kind, created_at)
watchlist            id, mobile?, id_number_hash?, id_number_masked? (last 4, migration watchlist_management,
                     ADR-026), name, reason, action (ALERT|BLOCK), is_active, created_by?
                     CHECK(mobile or id_number_hash)  INDEX(tenant_id, mobile), (tenant_id, id_number_hash)
                     ← managed via /watchlist (`watchlist.manage`); at most one ACTIVE entry per mobile/ID hash (API)
counters             tenant_id, site_id, date (site-local), last_seq (0–9999)  PK(site_id, date)
                     ← badge numbers; increment with UPDATE … RETURNING inside the check-in transaction

── Audit (see section 11)
audit_logs           id bigserial, tenant_id, at, seq, request_id?,
                     actor_type (USER|SYSTEM|PUBLIC|API), actor_user_id?, actor_name?, actor_role?,
                     site_id?, gate_id?, ip?, user_agent?, device_id?,
                     category, action, entity?, entity_id? (text), entity_label?,
                     outcome (SUCCESS|DENIED|FAILED), reason?,
                     changes jsonb?, meta jsonb?,
                     prev_hash? (NULL only for seq 1), hash   (append-only, hash-chained; no updated_at)
                     UNIQUE(tenant_id, seq); INDEX(tenant_id, at), (tenant_id, entity, entity_id),
                     (tenant_id, actor_user_id, at), (tenant_id, category, action, at), (tenant_id, request_id)
                     No FKs except tenant_id. Not partitioned (ADR-007, decided in ADR-029: single table)
audit_archives       id, from_seq, to_seq (row_count = to−from+1), from_at, to_at, last_hash (chain anchor),
                     file_path (relative), file_sha256, file_bytes, signature (HMAC hex), created_by?,
                     created_at   UNIQUE(tenant_id, from_seq)   APPEND-ONLY (trigger + INSERT/SELECT only)
                     ← manifest of exported archive files (§11.4); deleting archived audit rows is an
                       owner-run reviewed maintenance step, never the API (built, retention_archive)
audit_checkpoints    id, tenant_id, upto_seq (0 = empty chain), hash? , status (OK|BROKEN),
                     broken_at_seq?, verified_at                         (append-only)
```

### 7.1 Visit state machine

```
 guard submits ─► policy says approval?
    ├─ no / autoApproveIf true ──────────────────────────► CHECKED_IN ─► scan out ─► CHECKED_OUT
    └─ yes ─► PENDING_APPROVAL ─ approved ───────────────►     │
                 │  ├─ rejected ─► REJECTED                     └─ past expected_out ─► overstay_flag
                 │  └─ all steps timed out ─► onFinalTimeout (WAIT | GUARD_OVERRIDE | AUTO_*)
                 │  still waiting when the site's day ends (≥ 60 min) ─► EXPIRED (PENDING_EXPIRY job)
 watchlist BLOCK ─► BLOCKED
 INVITED (ADR-038) ─► arrives (POST /visits + inviteVisitId) ─► same flow; invite.autoApprove
                   ─► CHECKED_IN directly (BLOCK still blocks; ALERT runs the normal chain)
    ├─ host cancels ─► CANCELLED
    └─ not arrived by expected_to + invite.arrivalLateMinutes ─► NO_SHOW (INVITE_EXPIRY job)
```

All transitions go through `VisitsService.transition()`. It checks that the move is allowed, writes the audit log, publishes an SSE event and emits a domain event that the notification router listens to.

---

## 8. API (REST, `/api/v1`, main endpoints)

| Method | Path | Permission | Purpose |
|---|---|---|---|
| POST | /auth/login · /auth/refresh · /auth/logout | public | Sessions |
| GET | /health | public | `{ status, db }`: 200 ok, 503 when the DB is unreachable |
| GET | /me · /config/snapshot | auth | User + resolved config (ETag) |
| POST/DELETE | /push/subscriptions | auth | Register / remove a device |
| POST | /push/test | auth | Send a test alert |
| GET | /visitors/lookup?mobile= | `visit.checkin` | Auto-fill |
| POST | /files | `visit.checkin` | Upload image |
| GET | /files/:id | auth + tenant | Stream image |
| POST | /visits | `visit.checkin` | Check-in |
| POST | /visits/checkout | `visit.checkout` | By `qrToken` / id |
| POST | /visits/:id/override | `visit.override` | Admit with reason |
| GET | /visits · /visits/inside · /visits/:id | `visit.view` | Search / live / detail |
| POST · GET | /events/ticket · /events?ticket= (SSE) | auth (ticket for the stream) | Visit + approval + config events (§8.3) |
| GET | /approvals/mine | `approval.decide` | Pending for me |
| POST | /approvals/:id/decision | `approval.decide` | Approve / reject |
| GET | /reports/summary · /reports/register · /reports/export | `report.view` / `report.export` | Same filters for all three (ADR-071) |
| **Config Studio** | | `config.manage` | |
| GET/PUT | /admin/config · /admin/config/:key (§8.3) | | Registry values with source/inheritance |
| CRUD | /admin/visitor-types · /admin/forms(/versions, /publish) · /admin/flows | | |
| CRUD | /admin/approval-policies · /admin/notification-rules · /admin/templates | | |
| CRUD | /admin/channels · /admin/lookups · /admin/labels · /admin/badges · /admin/roles | | |
| POST | /admin/rules/test | | Evaluate a rule against a sample |
| GET/POST | /admin/config/export · /admin/config/import · /admin/presets/:code/apply | | Bundles |
| GET/POST | /admin/config/history · /admin/config/rollback | | Versions |
| CRUD | /admin/sites · /admin/gates · /admin/users · /admin/employees(+import CSV) · /watchlist (implemented at `/watchlist`, §8.2, ADR-026) | | |
| GET | /audit/logs?from=&to=&user=&category=&action=&entity=&gate=&outcome=&q= | `audit.view` | Search the audit trail |
| GET | /audit/logs/:id | `audit.view` | Record detail + diff |
| GET | /audit/entity/:entity/:id | `audit.view` (or `visit.view` for visit timelines) | Entity history / visit timeline |
| GET | /audit/users/:id/activity | `audit.view` | User activity |
| GET | /audit/export | `audit.export` | Excel/CSV (itself audited) |
| GET/POST | /audit/integrity · /audit/integrity/verify | `audit.view` | Chain status / verify now |

### 8.1 Auth and session endpoints (implemented, step 1)

| Method | Path | Auth | Request | Success | Errors |
|---|---|---|---|---|---|
| POST | /auth/login | public, rate-limited | `{ login, password, tenantSlug? }`: `login` is an email (has "@", lower-cased) or a mobile number (normalised to 10 digits: +91 / 91 / 0, spaces, dashes). The old field `email` is still accepted (ADR-041) | 200 `{ accessToken, expiresIn: 900, user }` + `eg_refresh` cookie | 400 VALIDATION_FAILED, 401 INVALID_CREDENTIALS, 409 TENANT_REQUIRED (the email or mobile exists in several tenants and the password matched one: retry with `tenantSlug`; tenants are never listed; ADR-015, ADR-041), 429 LOGIN_DELAYED (too many wrong passwords in a row: `details.retryAfterSeconds`, `Retry-After`; replaced 423 ACCOUNT_LOCKED, ADR-047), 429 RATE_LIMITED (`details.retryAfterSeconds`, `Retry-After`) |
| POST | /auth/refresh | public (cookie), rate-limited | cookie `eg_refresh` | as login; the cookie is rotated | 401 UNAUTHENTICATED (missing/unknown/expired/revoked/reused token; the cookie is cleared; a 5xx keeps it), 403 FORBIDDEN_ORIGIN (cross-site, ADR-045), 429. A rotated token replayed while its successor is unused (any time later) gets that same successor (ADR-019, ADR-058) |
| POST | /auth/logout | public (cookie), rate-limited | cookie `eg_refresh` | 204, cookie cleared; idempotent | 403 FORBIDDEN_ORIGIN, 429 |
| GET | /me | bearer | | 200 `user` | 401 UNAUTHENTICATED |
| GET | /audit/integrity | `audit.view` | | 200 latest checkpoint or `null` | 401, 403 FORBIDDEN |
| POST | /audit/integrity/verify | `audit.view`, 3 per tenant per minute | | 200 new checkpoint `{ id, status, uptoSeq, hash, brokenAtSeq, verifiedAt }` | 401, 403, 429 RATE_LIMITED (`details.retryAfterSeconds`, `Retry-After`; audited `SECURITY.RATE_LIMITED` once per window, ADR-030) |

- `user` and the schemas: `packages/shared/src/contracts/auth.ts`, `contracts/audit.ts`; error codes: `contracts/errors.ts`.
- Access token: HS256 JWT, 15 min, claims `sub, tid, rol, sid` (ADR-017). Every non-`@Public()` route needs `Authorization: Bearer`; permissions are re-read from the DB per request, and a revoked session (logout, reuse) invalidates its access tokens immediately.
- Cookie `eg_refresh`: httpOnly, SameSite=Strict, `Path=/api/v1/auth`, Secure except plain-http development, 7 days sliding. Reusing a rotated refresh token revokes the whole session (`SECURITY.REFRESH_TOKEN_REUSED`, recorded when it revoked something; later replays of the dead session are not recorded again).
- Wrong passwords (ADR-047, replaces the lock of ADR-030): the account is never locked. Each attempt is counted atomically before the secret is verified; from the 5th in a row (`auth.lockout.maxAttempts`) the same statement sets a wait for the next try of 1 s, 2 s, 4 s … up to `auth.lockout.maxDelayMinutes` (default 5). During the wait attempts are refused unverified with 429 `LOGIN_DELAYED` (`retryAfterSeconds`), except one verified try from a client (IP) that has not tried this sign-in without success (bounded in-memory registry, HMAC keys), so the real guard still gets in while an attacker waits. A success or an admin unlock resets it. Audit: `AUTH.LOGIN_FAILED` per verified failure, `AUTH.LOGIN_DELAYED` once per episode, refused attempts once per account per 10 min. Sessions end `auth.sessionMaxDays` (30; guards 90) after the password was entered, however often they are refreshed (`AUTH.SESSION_REVOKED`, reason `SESSION_MAX_AGE`). Rate limits (ADR-045): login 10/min per IP and 10/min per login identifier, refresh 120/min and logout 30/min per IP (constants in `auth.constants.ts`, `AUTH_LIMITS`), plus the general per-IP/per-user limit on every route. The lockout values are config keys (`auth.lockout.*`).
- Optional request headers on every route: `x-request-id` (echoed; correlates audit rows), `x-device-id` (installed PWA id), `x-gate-id` (gate of a guard device; must belong to the user's tenant and sites, else 403 GATE_NOT_ALLOWED, audited; the web app then forgets its saved gate on any screen, ADR-059).
- Refused writes are logged (ADR-059): every 4xx other than 401 on POST/PUT/PATCH/DELETE writes one WARN line `Refused <METHOD> <route pattern> -> <status> <code> (role …, request …)`. Never the raw URL, the body or the message (they can hold a mobile number or a name). 5xx errors keep their redacted error log.
- Audit events: `AUTH.LOGGED_IN`, `AUTH.LOGIN_FAILED` (FAILED; DENIED when refused during a wait, deduplicated, or ambiguous), `AUTH.LOGIN_DELAYED` (once per episode; `AUTH.ACCOUNT_LOCKED` only in rows before ADR-047), `AUTH.LOGGED_OUT`, `AUTH.SESSION_REVOKED` (also reason `SESSION_MAX_AGE`), `SECURITY.PERMISSION_DENIED`, `SECURITY.RATE_LIMITED`, `SECURITY.REFRESH_TOKEN_REUSED`, `SYSTEM.APP_STARTED`, `SYSTEM.AUDIT_CHAIN_VERIFIED`. Login method goes in `meta.method`; secrets and emails are never recorded.

### 8.2 Visit journey endpoints (implemented, demo track D2)

Schemas: `packages/shared/src/contracts/visits.ts` + `forms.ts` (source of truth). All tenant-scoped; visit lists/detail/checkout are site-scoped to `users.site_ids` unless `visit.view_all_sites`.

| Method | Path | Permission | Notes | Audit |
|---|---|---|---|---|
| GET | /visitor-types | `visit.checkin` or `visit.view` | Active types + published form | |
| GET | /admin/visitor-types | `config.manage` | All types | |
| POST | /admin/visitor-types | `config.manage` | Creates the type and form v1 (empty fields, default consent) in one tx; 409 VISITOR_TYPE_CODE_TAKEN | `CONFIG.VISITOR_TYPE_CREATED` + `CONFIG.FORM_PUBLISHED` |
| PUT | /admin/visitor-types/:id | `config.manage` | Settings; no-op if unchanged | `CONFIG.VISITOR_TYPE_UPDATED` (diff) |
| PUT | /admin/visitor-types/:id/form | `config.manage` | New immutable version; 409 FORM_UNCHANGED | `CONFIG.FORM_PUBLISHED` (`changes`: `fields.<key>` added/removed/changed, `fieldOrder`, `consentText`) |
| GET | /employees?search=&limit= | `visit.checkin` | Host picker, user's sites, phone masked `98xxxxxx01`; bare array | |
| GET | /gates | `visit.checkin`/`visit.checkout`/`visit.view` | `{ items: [{ id, name, siteId, siteName }] }` for the gate selector (not yet in the shared contract) | |
| GET | /settings/visitor-identifier | any signed-in user | The tenant's `VisitorIdentifierConfig`, or the MOBILE default | |
| PUT | /admin/settings/visitor-identifier | `config.manage` | `VisitorIdentifierConfigSchema`; bumps `config_version`; 409 SETTING_UNCHANGED | `CONFIG.VISITOR_IDENTIFIER_CHANGED` (type/label/helpText/pattern/uppercase from→to) |
| GET | /visitors/lookup?identifier= (alias `?mobile=`) | `visit.checkin` | Normalised with the tenant setting (400 IDENTIFIER_INVALID), matched on (type, value; HMAC for ID_NUMBER). Visitor + `identifier {type, display}` + `lastCustomData` (no sensitive fields) + `watchlist` NONE/ALERT/BLOCK (mobile for MOBILE, hash for ID_NUMBER, else the found visitor's mobile). Contact number: `visitor.mobileMasked` always, `visitor.mobile` (full) only for `visitor.mobile_view` holders; a MOBILE identifier's `display` is masked too without it (ADR-053). `invites`: today's still-waiting invited people at the gate's site with that number (typed, or the found visitor's stored one), same shape as `/visits/expected`, empty on BLOCK (ADR-056) | |
| POST | /files?kind=VISITOR_PHOTO | `visit.checkin` | multipart `file` ≤ 5 MB (413 above); sharp decodes (400 INVALID_IMAGE otherwise), rotates, fits 640 px, JPEG q70, no EXIF; stored `UPLOAD_DIR/<tenant>/<yyyy>/<mm>/<uuid>.jpg` | `VISIT.PHOTO_UPLOADED` |
| GET | /files/:id | `visit.view` or `approval.decide` | `Cache-Control: private, no-store`; a host only sees photos of visits they host; 404 FILE_NOT_FOUND | `DATA_ACCESS.PHOTO_VIEWED` (batched) |
| POST | /visits | `visit.checkin` | Identifier: `mobile` when the setting is MOBILE, else `identifier` (400 IDENTIFIER_REQUIRED / IDENTIFIER_INVALID); the visitor is found/created by (type, value) and its contact mobile updated. `mobile` is optional (ADR-053): left out, the server uses the invite's number for an arrival (`inviteVisitId`), else (non-MOBILE identifier) the stored number of the visitor the identifier matches; neither → 400 MOBILE_REQUIRED. A typed `mobile` always wins (a new number); the watchlist checks the contact mobile and every ID hash. Site = `x-gate-id` gate's site, else the user's first site (400 GATE_REQUIRED). 404 VISITOR_TYPE_NOT_FOUND/HOST_NOT_FOUND, 409 FORM_OUTDATED (`details.formVersionId`), 400 VALIDATION_FAILED (`customData.<key>` paths), PHOTO_REQUIRED (a repeat visitor's last photo is reused), PHOTO_NOT_FOUND, 409 WATCHLIST_BLOCKED (visit stored as BLOCKED). Approval types → PENDING_APPROVAL + approval row for the host; else CHECKED_IN with badge `<SITE>-<YYMMDD>-<NNNN>` + QR | `VISIT.CHECKED_IN` / `VISIT.APPROVAL_REQUESTED` / `VISIT.BLOCKED` (`meta.mobileFrom` INPUT / INVITE / VISITOR, never the number); `WATCHLIST.MATCHED` on ALERT/BLOCK |
| POST | /visits/checkout | `visit.checkout` | `{qrToken}` or `{visitId}`; clears the QR (reuse → 404 VISIT_NOT_FOUND); 409 INVALID_STATE if not checked in | `VISIT.CHECKED_OUT` (`meta.method` QR/MANUAL, duration) |
| POST | /visits/:id/override | `visit.override` | `{reason}` ≥ 5 chars; PENDING → CHECKED_IN | `VISIT.OVERRIDDEN` (reason) + `VISIT.CHECKED_IN` (`via: OVERRIDE`) |
| GET | /visits/inside · /visits/pending · /visits?from&to&status&q | `visit.view` | `{ items }`; `/visits` defaults to today (site tz) unless `q` is given; ≤ 200. Every `VisitSummary` has `visitor.mobileMasked`; `visitor.mobile` (full) only for `visitor.mobile_view` holders (ADR-049; applies to every visit list, detail and write response) | |
| GET | /visits/mine?q=&status=&from=&to=&cursor=&limit= | `approval.decide` | All visits the host received, newest first, no date limit unless `from`/`to` is given, `{ items, nextCursor }`; `q` = name or mobile; `limit` ≤ 100, default 20 (ADR-062) | |
| POST | /visits/:id/met | `approval.decide` + only the visit's own host | "Met host" (ADR-050). No body. Only the employee linked to the caller is the visit's host (admins and other hosts: 403 NOT_YOUR_VISIT); `visit.hostConfirmsMeeting` on at the visit's site (403 HOST_MEET_DISABLED); CHECKED_IN only (409 INVALID_STATE). Idempotent: already marked → 200 with the unchanged visit, no second audit row. Not site-scoped (like `/visits/mine`). Returns `VisitSummary`; SSE `visit.updated`. Every `VisitSummary` carries `hostMetAt` (null = not yet) only where the setting is on at the visit's site; absent = off | `VISIT.HOST_MET` (`meta.minutesAfterCheckIn`) |
| POST | /visits/:id/badge/pdf | `visit.checkin` | Asked before the web app makes a PDF of the visitor pass to share (ADR-064). No body, 204. `badge.shareEnabled` on at the visit's site (403 BADGE_SHARE_DISABLED); CHECKED_IN only (409 INVALID_STATE); site-scoped (404 VISIT_NOT_FOUND) | `VISIT.BADGE_PDF_CREATED` |
| GET | /visits/:id | `visit.view` | Detail with answers + their form version; `hostPhone` (dialable) only for `visit.checkin` users | `DATA_ACCESS.VISIT_VIEWED` (batched) |
| GET | /approvals/mine | `approval.decide` | Pending visits hosted by the user's employee | |
| POST | /approvals/:visitId/decision | `approval.decide` | `{decision, remarks?}`; only the host; 409 INVALID_STATE if decided | `APPROVAL.APPROVED` + `VISIT.CHECKED_IN` (`via: APPROVAL`) / `APPROVAL.REJECTED` |
| GET | /dashboard/today | `visit.view` | Counters + last 7 days (admitted visits per site-local day) | |
| GET | /reports/summary?from&to&q&siteId&visitorTypeCode&hostEmployeeId&department&status | `report.view` | Default last 30 days, max 366 (400 INVALID_RANGE); buckets in the timezone of the chosen site, else the caller's. `topHosts[]` has the host's `id` | |
| GET | /reports/register?(filters)&page&pageSize | `report.view` | One page (25, max 100) of the visitor register, newest check-in first, with `total` and `timezone`. Without `visitor.mobile_view` mobiles are masked and `q` matches a mobile only by the complete number (ADR-071) | `DATA_ACCESS.REPORT_VIEWED` (period, filter names, total, `fullMobiles`), once per person and filter set in 10 minutes |
| GET | /reports/filter-options · /reports/hosts?q&id | `report.view` | Sites, visitor types, departments; up to 20 hosts. Only what belongs to the caller's sites; deactivated ones included | |
| GET | /reports/export?(filters)&format=xlsx | `report.export` | Visitor register .xlsx, ≤ 50 000 rows; mobiles in full when the exporter holds `visitor.mobile_view`, masked otherwise (ADR-049); takes the summary's filters; "Met host" = the time the host confirmed (blank = not confirmed, ADR-050); last column "Site" | `DATA_ACCESS.REPORT_EXPORTED` (period, filter names, rowCount, `fullMobiles` flag), written before streaming |
| GET | /audit/logs?from&to&category&action&q&cursor&limit | `audit.view` | Newest first; cursor = last `seq` | `DATA_ACCESS.AUDIT_TRAIL_VIEWED` (first page) |
| GET | /audit/entity/:entity/:id | `audit.view` | Timeline oldest first (visit: all VISIT/APPROVAL/WATCHLIST/DATA_ACCESS rows use entity `Visit`) | `DATA_ACCESS.AUDIT_TRAIL_VIEWED` |
| PATCH | /visits/:id | `visit.edit` | ADR-026. `EditVisit`: `purpose`, `customData` (partial, merged over the stored answers and validated against the visit's OWN form version; a sensitive ID equal to the stored masked value = unchanged, a new one is masked + HMAC'd), `expectedOutAt` (CHECKED_IN only, after check-in, else 400 INVALID_EXPECTED_OUT), mandatory `reason`. Only PENDING_APPROVAL / CHECKED_IN (409 INVALID_STATE). Site-scoped. No-op when nothing changed. Returns `VisitDetail` | `VISIT.EDITED` (entity `Visit`, reason; `changes`: `purpose` / `customData.<key>` as `"[changed]"`, `expectedOutAt` from→to) |
| GET | /audit/export?from&to&category&action&q&format=csv\|xlsx | `audit.export` | ADR-026. Same filters as `/audit/logs`; ≤ 366 days (400 INVALID_RANGE), ≤ 100 000 rows (413 EXPORT_TOO_LARGE); ordered by seq, frozen at the chain head read before counting; every hashed column + `time_local`, `changes`/`meta` as canonical JSON. CSV: UTF-8 BOM, CRLF, RFC 4180 quoting, formula triggers prefixed `'`. `Content-Disposition: attachment; filename="vedra-visit-audit-<from>-<to>.<ext>"`, `Cache-Control: no-store`; streamed in batches | `DATA_ACCESS.AUDIT_EXPORTED` (format, filters, `hasQuery`, rowCount), written before streaming |

- Every visit status change goes through `VisitsService.transition()` (state machine in `modules/visits/visit-state.ts`, optimistic `WHERE status = <from>`, audit in the same transaction). Overstay is derived: CHECKED_IN and now > `expected_out_at` (= check-in + type max duration; NULL = no limit when the type's `max_stay_enabled` is false, ADR-065).
- Sensitive form fields (`sensitive: 'id_number'`): `custom_data` and `visits.id_number_masked` hold only `XXXX…1234`; `id_number_hash` = HMAC-SHA256(ID_HASH_KEY, upper-cased, spaces/dashes removed).
- `@RequireAnyPermission(a, b)` (common/auth) is the "any of" variant of `@RequirePermission`.

#### People administration: one "Users" screen (implemented, demo track D2c, ADR-025, reworked by ADR-041)

Schemas and error codes: `packages/shared/src/contracts/admin-users.ts` (`AdminPeopleErrorCode`). Module `apps/api/src/modules/admin-users` (`UsersAdminService`). Tenant-wide (admin permissions). Lists return `{ items }`, by name, at most 500 (no cursor yet). Every person (staff or host) is one `users` row; SUPER_ADMIN users are hidden (404 USER_NOT_FOUND).

A user has a name, an optional email and an optional mobile (stored normalised to 10 digits, unique per tenant), one role, allowed sites and an optional password. **"Receives visitors"** (`receivesVisitors`) keeps the linked `employees` row (the host record behind `GET /employees`, approvals and invites): home site (one of the allowed sites, default the first), department, manager, optional employee code (a code `H-xxxxxxxx` is made up when none is given). Turning it off deactivates that row (never deletes it). The HOST role always receives visitors. `users.employee_code` mirrors the host record's code; it is not a login.

| Method | Path | Permission | Notes | Audit |
|---|---|---|---|---|
| GET | /admin/users?search=&roleId=&active=&receivesVisitors= | `user.manage` | Search on name, email, mobile, employee code. Returns `hasPassword`/`isLocked`/`receivesVisitors`/`homeSite`/`manager`/`canApprove`, never a hash | |
| POST | /admin/users | `user.manage` | Needs email, mobile or "Receives visitors"; a `password` needs email or mobile (400 VALIDATION_FAILED / LOGIN_METHOD_REQUIRED). 400 ROLE_NOT_ASSIGNABLE (unknown, SUPER_ADMIN), SITE_NOT_FOUND, MANAGER_NOT_FOUND, MANAGER_CYCLE; 409 EMAIL_TAKEN, PHONE_TAKEN, EMPLOYEE_CODE_TAKEN | `ADMIN.USER_CREATED` (+ `ADMIN.EMPLOYEE_CREATED`) |
| PUT | /admin/users/:id | `user.manage` | Full replacement. Removing both email and mobile removes the password and revokes sessions. Own role → 409 CANNOT_MODIFY_SELF. Switch off → host record deactivated; on → created or reactivated. No-op when unchanged | `ADMIN.USER_UPDATED` (+ `ADMIN.EMPLOYEE_CREATED/UPDATED/REACTIVATED/DEACTIVATED`, `AUTH.SESSION_REVOKED`) |
| POST | /admin/users/:id/password | `user.manage` | `{ password }` (≥ `auth.password.minLength`, at least 10, letter + digit) → 204. 400 PASSWORD_NEEDS_EMAIL (no email and no mobile). Clears the lockout, revokes sessions (an admin resetting their own keeps the current one) | `ADMIN.USER_PASSWORD_RESET` + `AUTH.SESSION_REVOKED` |
| POST | /admin/users/:id/status | `user.manage` | `{ isActive }` → user. Own deactivation → 409 CANNOT_MODIFY_SELF. Deactivating revokes every session and deactivates the host record; reactivating re-activates the host record for HOST users only. No-op when unchanged | `ADMIN.USER_DEACTIVATED` / `ADMIN.USER_REACTIVATED` (+ `ADMIN.EMPLOYEE_*`, `AUTH.SESSION_REVOKED`) |
| POST | /admin/users/:id/unlock | `user.manage` | → 204; `failed_login_count = 0`, `locked_until = null` | `ADMIN.USER_UNLOCKED` |
| GET | /admin/roles | `user.manage` | Assignable roles (every role but SUPER_ADMIN; HOST included) | |
| GET | /admin/sites | `user.manage` or `org.manage` | Active sites `{ id, code, name }[]` | |

Removed by ADR-041: the `/admin/employees` CRUD routes, `/admin/employees/:id/pin`, `/admin/users/:id/pin` and the `employeeId` link field (the switch replaces it).

- Audit `changes` hold field names plus non-personal values only: `roleCode` from→to, `siteCount`, `isActive`, `employeeCode`, `signInEnabled`, `linkedEmployeeId` (id only), employee `code`/`siteId`/`managerId`. Name, email, phone, department and the site list are recorded as `"[changed]"`; a password only as `"[redacted]"` ("was reset"). Host-record events carry `meta.userId`. Entity labels are `User <code>` / `User (<ROLE>)` / `Employee <code>`.
- New passwords use the login's argon2id parameters (`PasswordHasher`, ADR-025); session revocation is `AuthService.revokeUserSessions(tx, …)`, in the caller's transaction.

#### Watchlist management (implemented, demo track D2d, ADR-026)

Schemas: `packages/shared/src/contracts/security.ts`. Module `apps/api/src/modules/watchlist`. Tenant-wide (not site-scoped: a refused person is refused at every gate). The gate check (`/visitors/lookup`, `POST /visits`) reads the same rows, so changes apply at once.

| Method | Path | Permission | Notes | Audit |
|---|---|---|---|---|
| GET | /watchlist?search=&action=&active= | `watchlist.manage` | `{ items }`, active first then newest, ≤ 500. Search on name or mobile. Full mobile (the supervisor must recognise the person); ID only masked | |
| POST | /watchlist | `watchlist.manage` | Name, `mobile` and/or `idNumber` (normalised; stored as HMAC (same scheme as visits) + masked last 4), action, reason. 400 WATCHLIST_IDENTIFIER_REQUIRED; 409 WATCHLIST_DUPLICATE (`details.entryId`) when an ACTIVE entry has the same mobile or ID hash (per-tenant advisory lock) | `WATCHLIST.ENTRY_ADDED` |
| PUT | /watchlist/:id | `watchlist.manage` | Name, action, reason (identifiers are fixed: deactivate and add a new entry). 404 WATCHLIST_NOT_FOUND. No-op when unchanged | `WATCHLIST.ENTRY_UPDATED` |
| POST | /watchlist/:id/status | `watchlist.manage` | `{ isActive, reason }` → entry; reactivation re-checks duplicates (409). No-op when unchanged | `WATCHLIST.ENTRY_DEACTIVATED` / `ENTRY_REACTIVATED` (record `reason`) |

- Watchlist audit: entity `WatchlistEntry`, label `Watchlist entry (<ALERT|BLOCK>)`; `changes` hold field names plus `action` and `isActive` values; name, mobile, ID and the entry's reason only as `"[changed]"`; `meta.matchOn` lists the identifier kinds.
- Default grants: SECURITY_ADMIN has `watchlist.manage` + `visit.edit` (+ `audit.view`, not `audit.export`); AUDITOR has `audit.view` + `audit.export`; ADMIN has everything.

#### Organisation set-up: sites & gates, roles, employee import (implemented, demo track D2e, ADR-027)

Schemas and error codes: `packages/shared/src/contracts/org-admin.ts` (`OrgAdminErrorCode`, `LOCKED_ROLE_CODES`). Module `apps/api/src/modules/org-admin`. Tenant-wide.

| Method | Path | Permission | Notes | Audit |
|---|---|---|---|---|
| GET | /admin/sites/tree | `org.manage` | `{ items }`: every site (active or not) by name with its gates by code, `employeeCount` (active employees), `activeVisitCount` (PENDING_APPROVAL + CHECKED_IN) | |
| POST | /admin/sites | `org.manage` | `{ code, name, address?, timezone }`. Code upper-cased, fixed afterwards (it is in badge numbers). 400 INVALID_TIMEZONE (IANA names only, e.g. `Asia/Kolkata`; offsets refused); 409 SITE_CODE_TAKEN | `ADMIN.SITE_CREATED` |
| PUT | /admin/sites/:id | `org.manage` | Name, address, time zone. 404 SITE_NOT_FOUND. No-op when unchanged | `ADMIN.SITE_UPDATED` |
| POST | /admin/sites/:id/status | `org.manage` | `{ isActive }` → site. Deactivation refused while visitors wait or are inside (409 SITE_HAS_ACTIVE_VISITS, `details.activeVisitCount`) or for the last active site (409 LAST_ACTIVE_SITE) | `ADMIN.SITE_DEACTIVATED` / `SITE_REACTIVATED` |
| POST | /admin/sites/:siteId/gates | `org.manage` | `{ code, name }`; code unique per site (409 GATE_CODE_TAKEN), fixed afterwards. Allowed on an inactive site | `ADMIN.GATE_CREATED` |
| PUT | /admin/gates/:id | `org.manage` | `{ name }`. 404 GATE_NOT_FOUND | `ADMIN.GATE_UPDATED` |
| POST | /admin/gates/:id/status | `org.manage` | `{ isActive }` → gate. The last active gate of an ACTIVE site cannot be deactivated (409 LAST_ACTIVE_GATE) | `ADMIN.GATE_DEACTIVATED` / `GATE_REACTIVATED` |
| GET | /admin/roles/all | `user.manage` | `{ items }`: every role (system first), `isLocked` (ADMIN / SUPER_ADMIN), permissions, `userCount` | |
| GET | /admin/permissions | `user.manage` | The catalogue: `{ code, group, label, description }[]` from `PERMISSIONS` (shared) | |
| POST | /admin/roles | `user.manage` | Custom role `{ code, name, description?, permissions }`. 409 ROLE_CODE_TAKEN (also for the system codes, reserved); 400 UNKNOWN_PERMISSION; 403 CANNOT_GRANT_PERMISSION | `ADMIN.ROLE_CREATED` (denied: `SECURITY.PERMISSION_DENIED`) |
| PUT | /admin/roles/:id | `user.manage` | Name, description, permissions (code fixed). ADMIN / SUPER_ADMIN permissions → 409 ROLE_LOCKED (name/description may change). Adding a permission the actor lacks → 403 CANNOT_GRANT_PERMISSION; removing is always allowed | `ADMIN.ROLE_UPDATED` (`changes.permissions` = removed → added) |
| DELETE | /admin/roles/:id | `user.manage` | → 204. 409 ROLE_IS_SYSTEM, ROLE_IN_USE (`details.userCount`, inactive users count) | `ADMIN.ROLE_DELETED` |
| POST | /admin/employees/import | `user.manage` | "Import users" (ADR-041). `{ mode: create\|upsert, dryRun, rows }` → `EmployeeImportResult` (200 also with row errors). ≤ 2000 rows (400 IMPORT_TOO_LARGE). Per-row checks: schema (mobile normalised), duplicate code / email / mobile in the file, site exists + active, create vs existing code, code / email / mobile held by another user, manager in DB or file, no manager loop. Apply: all rows in ONE transaction or none; each row upserts the host record and a HOST user **without a password** (the admin sets one from the Users screen); upsert keeps stored values for empty optional cells and re-activates | ONE `ADMIN.EMPLOYEES_IMPORTED`, `meta` = mode + counts only (`rows, created, updated, reactivated, usersCreated`) |

- Inactive sites and gates: `GET /gates` lists active gates at active sites only; `GET /admin/sites` and `/me` sites list active sites only. An `x-gate-id` naming an inactive gate (or a gate of an inactive site) of the user's sites is accepted by JwtAuthGuard WITHOUT recording a location, so the device can still load `GET /gates` and check out; `POST /visits` then answers 409 GATE_INACTIVE. A gate outside the user's sites is still 403 GATE_NOT_ALLOWED.
- Site/gate writes run under a per-tenant advisory lock (`eg.org:<tenant>`), so "last active" checks cannot race. Audit `changes`: codes, names, time zone, isActive; the site address only as `"[changed]"`. Labels `Site <code>`, `Gate <site>/<code>`, `Role <code>`, `Employee import (<mode>)`.
- Role permissions are read from the database on every request (the JWT carries user, tenant, session and role code only), so a role change is enforced on the user's next API call; the web's `/me` copy refreshes on the next token refresh (≤ 15 min) or login.
- Import performance (ADR-027): validation + writes of 2000 rows take ~1–2 s (no hashing since ADR-041: imported users get no password). nginx gives this route a 180 s read timeout.
- JSON request bodies are accepted up to 3 MB (`JSON_BODY_LIMIT`, app.setup.ts) for the import (the web accepts CSV files up to 2 MB).

### 8.3 Config Core and Config Studio endpoints (implemented, Steps 2–3, ADR-032)

Contracts: `packages/shared/src/contracts/config.ts`, `rules.ts`, `flows.ts`, `badges.ts`, `lookups.ts`, `labels.ts`. Every write: Zod validation, `CONFIG.*` audit record + `config_history` row in the same transaction; publishes and setting changes bump the tenant config version and send SSE `config.changed`.

| Method | Path | Permission | Purpose | Audit |
|---|---|---|---|---|
| GET | /config/snapshot | auth | Effective non-sensitive values for the caller's gate/site/role, per-type values, label overrides, active lookups. `ETag`; `If-None-Match` → 304 | |
| GET | /admin/config?siteId=&gateId=&visitorTypeId=&roleId= | `config.manage` | Every key: effective value + source + all overrides | |
| PUT | /admin/config/:key | `config.manage` | `{ scopeType, scopeId?, value, reason? }`. 404 CONFIG_KEY_UNKNOWN / CONFIG_SCOPE_NOT_FOUND, 400 CONFIG_SCOPE_NOT_ALLOWED / VALIDATION_FAILED (`value…`), 409 CONFIG_UNCHANGED | `CONFIG.SETTING_CHANGED` |
| POST | /admin/config/:key/reset | `config.manage` | Remove one override. 404 CONFIG_OVERRIDE_NOT_FOUND | `CONFIG.SETTING_RESET` |
| GET | /admin/config/history?entity=&entityId=&key=&cursor=&limit= | `config.manage` | History, newest first, `canRollback` | |
| POST | /admin/config/rollback | `config.manage` | `{ historyId, reason ≥ 5 }` → new ROLLED_BACK row. 400 CONFIG_SECRET_NOT_RESTORABLE / ROLLBACK_NOT_SUPPORTED | `CONFIG.ROLLED_BACK` |
| POST | /admin/rules/test | `config.manage` | `{ rule, context, formKeys?, data }` → `{ valid, issues, result, matches }` | none (pure) |
| POST | /events/ticket | auth | `{ ticket, expiresIn: 30 }`; 429 SSE_TOO_MANY_CONNECTIONS | none (no state) |
| GET | /events?ticket= | ticket (`@Public`) | SSE stream; 401 SSE_TICKET_INVALID | |
| GET · PUT · DELETE | /admin/forms/:visitorTypeId · …/draft | `config.manage` | Published version + draft; save / discard draft. 409 FORM_UNCHANGED / FORM_NO_DRAFT | `CONFIG.FORM_DRAFT_SAVED` / `FORM_DRAFT_DISCARDED` |
| POST · GET | /admin/forms/:visitorTypeId/publish · …/versions | `config.manage` | Draft → next immutable form version; version list | `CONFIG.FORM_PUBLISHED` |
| GET · POST | /admin/checkin-flows | `config.manage` | List; create active v1 for a scope. 409 FLOW_SCOPE_TAKEN, 400 FLOW_SCOPE_INVALID | `CONFIG.FLOW_CREATED` |
| PUT · DELETE · POST | /admin/checkin-flows/:id/draft · …/publish · …/status | `config.manage` | Draft, publish (version+1), activate/deactivate | `CONFIG.FLOW_DRAFT_SAVED` / `FLOW_DRAFT_DISCARDED` / `FLOW_PUBLISHED` / `FLOW_ACTIVATED` / `FLOW_DEACTIVATED` |
| GET | /admin/checkin-flows/:id/versions | `config.manage` | Published versions (from history) | |
| GET | /checkin-flow?visitorTypeId= | `visit.checkin` | The flow for the device's gate/site (built-in default when none) | |
| GET · POST · PUT | /admin/badge-templates · /:id | `config.manage` | List, create (first = default), save (version+1). 409 BADGE_TEMPLATE_NAME_TAKEN / UNCHANGED | `CONFIG.BADGE_TEMPLATE_CREATED` / `UPDATED` |
| POST | /admin/badge-templates/:id/default · /:id/status | `config.manage` | Make default; (de)activate. 409 BADGE_TEMPLATE_IS_DEFAULT / INACTIVE | `CONFIG.BADGE_TEMPLATE_DEFAULT_CHANGED` / `ACTIVATED` / `DEACTIVATED` |
| GET | /badge-template?visitorTypeId= | `visit.checkin` or `visit.view` | Type template → tenant default → built-in. Read by the pass screen for print and PDF (ADR-066) | |
| GET · POST · PUT | /admin/lookups · /:id · /:id/items · /:id/items/:itemId | `config.manage` | Lists and items (codes fixed, no delete; system lists stay active). 409 LOOKUP_CODE_TAKEN / LOOKUP_ITEM_CODE_TAKEN / LOOKUP_IS_SYSTEM / LOOKUP_UNCHANGED | `CONFIG.LOOKUP_LIST_CREATED` / `UPDATED`, `CONFIG.LOOKUP_ITEM_CREATED` / `UPDATED` |
| GET · PUT · DELETE | /admin/labels?locale= · /admin/labels · /admin/labels/:locale/:key | `config.manage` | Label overrides per locale. 409 LABEL_UNCHANGED, 404 LABEL_NOT_FOUND | `CONFIG.LABEL_SET` / `LABEL_RESET` |

- `POST /visits` accepts `purposeItemId` (active PURPOSE item, else 400 PURPOSE_NOT_FOUND), validates `customData` with `showIf` context, applies the site/gate overrides of `visit.*`, formats the badge number with `badge.numberFormat`, and records `checkin_flow_id`/`flow_version`. Visit writes (create incl. BLOCKED, checkout, override, decision, edit) send `visit.updated`; a new pending visit also sends `approval.requested` to its host.
- `PUT /admin/visitor-types/*` writes now also append `config_history` (VisitorType, Form) and bump the config version.

### 8.4 Approvals, notifications, jobs, bundles and Step 6–7 endpoints (implemented, ADR-034)

Contracts: `packages/shared/src/contracts/approvals.ts`, `notifications.ts`, `jobs.ts`, `bundles.ts`, `visits.ts`, `security.ts`; presets in `packages/shared/src/presets`. Every write: Zod validation and an audit record in the same transaction (`apps/api/test/route-audit-coverage.int-spec.ts`).

| Method | Path | Permission | Purpose | Audit |
|---|---|---|---|---|
| GET · POST | /admin/approval-policies | `config.manage` | List; create v1. 409 APPROVAL_POLICY_NAME_TAKEN | `CONFIG.POLICY_CREATED` |
| PUT | /admin/approval-policies/:id | `config.manage` | Publish version + 1 (running chains keep their version). 409 APPROVAL_POLICY_UNCHANGED | `CONFIG.POLICY_PUBLISHED` |
| POST | /admin/approval-policies/:id/status | `config.manage` | `{ isActive }` | `CONFIG.POLICY_ACTIVATED` / `POLICY_DEACTIVATED` |
| GET | /admin/approval-policies/:id/versions | `config.manage` | Published versions (from config_history) | |
| PUT | /admin/visitor-types/:id/approval-policy | `config.manage` | `{ policyId \| null }`. 409 APPROVAL_POLICY_INACTIVE / UNCHANGED | `CONFIG.VISITOR_TYPE_POLICY_LINKED` |
| GET | /approvals/mine | `approval.decide` | Open approval rows for the caller (HOST/MANAGER by employee, ROLE by role, USER by id) | |
| POST | /approvals/:id/decision | `approval.decide` | APPROVE / REJECT one row; SEQUENTIAL chains advance | `APPROVAL.APPROVED` / `REJECTED` / `STEP_APPROVED` |
| GET | /approvals/visit/:visitId | `approval.decide` or `visit.view` | `ApprovalChain`: policy, mode, steps with rows, status, `dueAt` | |
| POST | /visits/:id/override | `visit.override` or `visit.checkin` | Admit despite approval; a `visit.checkin`-only caller only after a GUARD_OVERRIDE final timeout | `VISIT.OVERRIDDEN` + `APPROVAL.CANCELLED` |
| POST | /visits/:id/checkout | `visit.checkout` | Now accepts `clientCheckedOutAt` (offline queue; ≥ check-in, ≤ server + 2 min, ≤ `visit.offlineCheckoutMaxHours` old). `GET /visits/:id` returns `checkoutUndoUntil` | `VISIT.CHECKED_OUT` |
| POST | /visits/:id/checkout/undo | `visit.checkout` | `{ reason 5–300 }` within `visit.checkoutUndoSeconds`; back to CHECKED_IN, badge QR works again. 409 UNDO_WINDOW_PASSED / INVALID_STATE | `VISIT.CHECKOUT_UNDONE` |
| GET · POST | /admin/notification-rules | `config.manage` | List; create. 409 NOTIFICATION_RULE_NAME_TAKEN | `CONFIG.NOTIFICATION_RULE_CREATED` |
| PUT · POST | /admin/notification-rules/:id · /:id/status | `config.manage` | Save (version + 1); (de)activate | `CONFIG.NOTIFICATION_RULE_UPDATED` / `ACTIVATED` / `DEACTIVATED` |
| GET · PUT · DELETE | /admin/notification-templates · /:id | `config.manage` | List (built-ins + overrides); upsert by event+channel+locale; back to built-in (204) | `CONFIG.NOTIFICATION_TEMPLATE_SET` / `RESET` |
| GET · PUT | /admin/channels · /:channel | `config.manage` | Channel list with `isEnabled` / `available` / `hasSecrets`; `{ isEnabled, settings?, secrets? }` (secrets encrypted, never returned). 409 CHANNEL_UNCHANGED | `CONFIG.CHANNEL_UPDATED` |
| GET | /admin/push/readiness | `user.manage` or `config.manage` | Approvers and their push devices ("Push ready", §6.3) | |
| GET | /notifications?unread=&locale=&cursor=&limit= | signed in | Own inbox (rendered text), `unreadCount` | |
| POST | /notifications/:id/read (204) · /notifications/read-all | signed in | Mark read | `NOTIFY.MARKED_READ` |
| GET | /push/public-key | signed in | `{ enabled, publicKey }` | |
| GET · POST · DELETE | /push/subscriptions | signed in | Own devices; register (allow-listed push hosts only, 400 PUSH_ENDPOINT_NOT_ALLOWED); remove by `endpoint` (204) | `NOTIFY.DEVICE_SUBSCRIBED` / `DEVICE_UNSUBSCRIBED` |
| POST | /push/test (202) | signed in | Test alert to own devices + inbox. 409 PUSH_NOT_CONFIGURED | `NOTIFY.TEST_REQUESTED` |
| GET | /admin/jobs?type=&status=&limit= | `config.manage` or `audit.view` | Recent scheduled tasks + `{ running, pollSeconds }` | |
| POST | /admin/jobs/:type/run (202) | `config.manage` or `audit.view`; RETENTION_PURGE and VISIT_ANONYMISE (they delete data) `config.manage` only, else 403 | Queue OVERSTAY_SCAN / AUDIT_VERIFY / RETENTION_PURGE / VISIT_ANONYMISE / AUDIT_ARCHIVE now | `SYSTEM.JOB_REQUESTED` |
| GET | /admin/audit-archives | `audit.view` | Archive manifests (§11.4) | |
| GET | /admin/config/export | `config.manage` | `ConfigBundle` JSON | `CONFIG.BUNDLE_EXPORTED` |
| POST | /admin/config/import (200) | `config.manage` | `{ bundle, dryRun }` → plan (CREATE/UPDATE/UNCHANGED per item) and counts; 400 BUNDLE_INVALID / BUNDLE_REFERENCE_MISSING | `CONFIG.BUNDLE_IMPORTED` (apply only) |
| GET | /admin/presets | `config.manage` | Preset list (code, name, description, visitor type names) | |
| POST | /admin/presets/:code/apply (200) | `config.manage` | `{ dryRun }`; same plan/apply as import. 404 PRESET_NOT_FOUND | `CONFIG.PRESET_APPLIED` |
| GET · POST | /reports/saved | `report.view` | Own + shared + tenant-wide; create (tenant-wide needs `config.manage`). 409 SAVED_REPORT_NAME_TAKEN | `ADMIN.SAVED_REPORT_CREATED` |
| PUT · DELETE | /reports/saved/:id | `report.view` (owner, or `config.manage` for tenant-wide) | Update; delete (204). 403 SAVED_REPORT_NOT_OWNER | `ADMIN.SAVED_REPORT_UPDATED` / `DELETED` |
| GET | /pwa/manifest.webmanifest?tenant=<slug> | public | Per-tenant manifest from `branding.*` (unknown slug → product default). `Cache-Control: public, max-age=300` | |

- `GET /audit/logs` and `GET /audit/logs/export` accept `actorId` (uuid of the acting user).
- Approvals created by a chain send SSE `approval.requested` to each approver; escalation sends `approval.escalated`; the ladder action `SHOW_CALL_HOST_TO_GUARD` sends `approval.callHost` to the gate.

### 8.5 Pre-registration / invites (implemented, Phase 2 Step 8, ADR-038)

Contract: `packages/shared/src/contracts/invites.ts`. No e-mail, SMS, links or QR: the host enters the details, the guard reads them.

| Method | Path | Permission | Notes | Audit |
|---|---|---|---|---|
| POST | /invites (201) | `invite.create` or `invite.manage` | `CreateInvite`: site, visitor type, window (≤ 7 days, start ≥ now − 15 min, ≤ `invite.maxDaysAhead`; "any time that day" = 00:00–23:59 site time, whose past start is allowed, ADR-057), purpose, note?, gate?, hostEmployeeId? (others' only with `invite.manage`), visitors[1..`invite.maxVisitorsPerInvite`] `{name, mobile, company?, email?}`. One INVITED visit each | `INVITE.CREATED` |
| GET | /invites/mine?from=&to=&status=&siteId=&q= | `invite.create` or `invite.manage` | Invites the caller created or hosts, `{ items }` | |
| GET | /invites/mine/day-pdf?date= | `invite.create` or `invite.manage` | `application/pdf`, a minimal list "Visitors - <day> (<host>)": time window, name, mobile (full only with `visitor.mobile_view`), company of every person still on the caller's invites (created or hosted) whose window overlaps the day; removed people and cancelled invites left out; file `invites_<date>.pdf`, `no-store`. 403 `INVITE_SHARE_DISABLED` when `invite.shareDayList` is off; 404 `INVITE_DAY_EMPTY` (no file, no audit) when nobody would be listed (ADR-055) | `DATA_ACCESS.INVITE_LIST_EXPORTED` (date, inviteCount, peopleCount, `fullMobiles`), before the file is returned |
| GET | /invites?… | `invite.manage` | Every invite of the tenant | |
| GET | /invites/:id | `invite.create` or `invite.manage` | `Invite` with people and counts; someone else's → 404 INVITE_NOT_FOUND. People carry `mobileMasked`, plus the full `mobile` only for `visitor.mobile_view` holders (hosts by default; every invite response, ADR-053) | |
| PUT | /invites/:id | `invite.create` or `invite.manage` | Window, purpose, note, gate (ACTIVE only, 409 INVITE_NOT_ACTIVE) | `INVITE.UPDATED` (purpose/note redacted) |
| POST | /invites/:id/cancel (200) | `invite.create` or `invite.manage` | `{reason?}`; people still INVITED → CANCELLED | `INVITE.CANCELLED` + `INVITE.VISITOR_CANCELLED` each |
| POST | /invites/:id/visitors/:visitId/cancel (200) | `invite.create` or `invite.manage` | One person | `INVITE.VISITOR_CANCELLED` (+ `INVITE.COMPLETED/CANCELLED` when the last one closes) |
| GET | /visits/expected?siteId=&date=&q= | `visit.checkin` | Guard's list for a site-local day (default: device site, today): host-entered details, `arrival` state, `canArrive`, `autoApprove`; `mobileMasked` always, `mobile` (full) only for `visitor.mobile_view` holders, so never for the guard (ADR-053); `q` = name, mobile (matched on the stored number), company or host | |
| POST | /visits + `inviteVisitId` | `visit.checkin` | Arrival: same pipeline as a walk-in; no `mobile` = the invite's stored number (ADR-053); 409 INVITE_MISMATCH (site/type/host), INVITE_NOT_ARRIVABLE (outside window ± grace), INVITE_NOT_ACTIVE | `VISIT.CHECKED_IN` (`via: INVITE`) + `APPROVAL.AUTO_APPROVED`, or the normal chain; `INVITE.COMPLETED` when everyone has arrived |

- 403 INVITES_DISABLED when `invite.enabled` is off for the site. `GET /visits` and `/visits/mine` leave out INVITED/CANCELLED/NO_SHOW unless `status` asks for them; `VisitSummary.inviteId` is set for arrived invitees.
- Job `INVITE_EXPIRY` (5-minute slot, also `POST /admin/jobs/INVITE_EXPIRY/run`): people still INVITED after `expected_to + invite.arrivalLateMinutes` → NO_SHOW (`VISIT.MARKED_NO_SHOW`), invite → COMPLETED or EXPIRED.
- Job `PENDING_EXPIRY` (5-minute slot, also `POST /admin/jobs/PENDING_EXPIRY/run`; ADR-067): PENDING_APPROVAL visits requested on an earlier local day of the site and waiting at least 60 minutes → `EXPIRED` (final; `VISIT.PENDING_EXPIRED`, SYSTEM). Open approvals and timers are cancelled in the same transaction; screens get `visit.updated`, no notification.
- Seed: 3 demo invites (2 today, 1 tomorrow 10:00–12:00 IST, 6 people) for E001/E002, re-run safe.

Permission catalogue (MVP): `visit.checkin, visit.checkout, visit.override, visit.edit, visit.view, visit.view_all_sites, approval.decide, report.view, report.export, watchlist.manage, org.manage, user.manage, config.manage, audit.view, audit.export`; Phase 2 adds `invite.create` (HOST, SECURITY_ADMIN, ADMIN) and `invite.manage` (SECURITY_ADMIN, ADMIN); `visitor.mobile_view` (full visitor mobile numbers on screens and in the register export; every system role except GUARD; migration `visitor_mobile_view` grants it to existing tenants, ADR-049). System roles: `SUPER_ADMIN, ADMIN, SECURITY_ADMIN, GUARD, HOST, AUDITOR`. Custom roles are allowed.

Screen areas (web, `auth/roles.ts`, ADR-041/ADR-044): the HOST role sees host screens only; other roles get the areas their permissions open. Opening an area by link, bookmark or the Ctrl+K palette follows `canOpenArea` (ADR-061): the host area only for a user who receives visitors (HOST role, or `/me.employeeId` plus `approval.decide` / `invite.create` / `invite.manage`); a HOST-role login only the host area; guard, admin and auditor by their route permissions (`invite.manage` alone opens admin → Invites). A link to an area the user cannot use goes to their home screen. The palette also hides entries whose setting is off (Invites while `invite.enabled` is off). Opening the app (`/`) or logging in returns the user to the area they were last in on that device (`localStorage` `eg.area.v1.<userId>`, used only while the user may still open it). Without one, an admin who also receives visitors lands on host; otherwise the order is admin, guard, host, auditor.

---

## 9. Screens

| Role | Screen | Notes |
|---|---|---|
| All | Login | Email or mobile number + password (Organisation field only after 409 TENANT_REQUIRED) |
| Guard | **Check-in** | `FlowRunner` follows the configured flow (`GET /checkin-flow`): steps in the flow's order, a step's condition decides whether it is asked, TYPE / FORM / HOST always asked, OTP and ID proof skipped until the API supports them; purposes come from the PURPOSE lookup; fields hidden by a show-if rule are not asked; large touch targets |
| Guard | **Check-out** | Always-on QR scanner, manual search fallback. Done card keeps **Undo check-out** until `checkoutUndoUntil` (`visit.checkoutUndoSeconds`; reason 5-300 characters; 409 `UNDO_WINDOW_PASSED` / `INVALID_STATE` explained and the button removed). Offline items send `clientCheckedOutAt`; the pending-sync drawer says when the server used its own time instead (ADR-036) |
| Guard | **Visit status (waiting)** | Approval chain view (`GET /approvals/visit/:visitId`: step, approver, outcome, countdown to the open step's `dueAt`), "Call host" prompt on SSE `approval.callHost` (`tel:` link), **Override** when the chain says `guardMayAdmit` or the guard has `visit.override` (ADR-036) |
| Guard | **Inside now** | Live; overstay highlighted; pending approvals with countdown + "Call host"; "Met host · time" / "Not met yet" per row, and the two-tap check-out warns "Host has not confirmed the meeting" (not blocking; ADR-050). The check-out page shows the same chip on search results and warns on the done card; the visit drawer has a "Met host" row |
| Guard | Today's log | Status filters |
| Guard | **Expected today** (`/guard/expected`, tile on the guard home with the count; ADR-039) | Pre-invited people of a day at the gate's site (`GET /visits/expected`): search, date switch, Waiting / Arrived / All, the host's note, arrival tag (too early / early / on time / late / missed), "No approval needed: pre-invited". "Check in" runs the normal check-in pre-filled from the invite (identifier and type skipped, host locked, photo then details, `inviteVisitId` sent; a guard sees the invitee's number only masked, read-only with "Change number", and the arrival is sent without `mobile`, ADR-053); 409 INVITE_MISMATCH / INVITE_NOT_ARRIVABLE / INVITE_NOT_ACTIVE / WATCHLIST_BLOCKED have their own messages; too early / missed shows when the invite opens / closed and offers a walk-in. Live on SSE `invite.updated`. Hidden when `invite.enabled` is off. The same invite is also offered on the normal check-in: typing a waiting invitee's number shows "Pre-invited by <host>" with **Use invite** (same pre-filled flow) or "Check in as a walk-in instead" (ADR-056) |
| Host | **Ring screen** | Full-screen incoming visitor, Approve / Reject; push "calls" and a tap on one open `/host/approvals?visit=<id>`; "sent to the next approver" after a sequential step; approvals list with the chain view (ADR-036) |
| All signed-in | **Notifications bell + inbox** | Bell in every layout header (unread count, app icon badge), lazy drawer inbox (cursor paging, mark read / all, tap opens the item's screen), refreshed on SSE `notification.created`; text is the server's rendered template in the user's language (ADR-036) |
| Host | **Invites** (`/host/invites`, `/host/invites/new`; `invite.create`, hidden when `invite.enabled` is off; ADR-039) | "Invite visitors": date + time window or "Any time that day (no fixed time)" (ticked by default; stored 00:00–23:59, shown "Any time" on cards, guard lists and the PDF; ADR-057), site / gate, type, purpose chips + free text, note for the guard, 1 to `invite.maxVisitorsPerInvite` people (name, mobile, company, email) with inline validation, summary, save. "My invites": upcoming and earlier, per-person state, edit window / purpose / note while ACTIVE, cancel the invite or one person (confirm, optional reason). "Share day list" (`invite.shareDayList`): pick a day → Create PDF → Share (phone share sheet: WhatsApp…) or Download (ADR-055) |
| Host | **My visitors: Mark as met** (ADR-050) | A visitor who is inside gets a big one-tap "Mark as met" (no note), then "Met at 11:42"; only on the host's own visitors; hidden when `visit.hostConfirmsMeeting` is off. No push-notification action (the worker holds no token; the arrival push opens the app) |
| Host | My visitors · **Notifications on this device** (install, allow, subscribe with a device id, test alert, turn off; plain-language states for iOS, blocked, unsupported, push off on the server; Android battery-saver tip) | |
| Admin | Dashboard | Today's counts, 7-day chart, host push-readiness |
| Admin | **Config Studio** (`/admin/config?tab=`, built: ADR-035) | Tabs, each a lazy chunk: **Settings** (generated from the registry: widget per key, scope picker gate / site / visitor type / role / organisation, inheritance badge, reset, secrets write-only) · **Visitor types & forms** (form builder: add / reorder fields, per-field **show-if rule builder** with test, live preview, **draft / publish / versions**) · **Check-in flows** (steps, order, required / skippable, condition per step, draft / publish / versions, activate) · **Lookup lists** (visit purposes, departments, ID types) · **Labels & languages** (rename any text, English / Hindi) · **Badge designer** (blocks, paper, copies, colours, live preview with the badge number format) · **History** (before / after diff, rollback with a reason of at least 5 characters) · Visitor identifier. Also built (ADR-037): **Approval policies** (list, editor drawer: mode, steps with any-of approvers / fallback / timeout, final action, when and auto-approve rules, linked visitor types, publish = version + 1 with confirmation, versions, on / off, role-cannot-approve warning) · **Notifications** (Rules with ladder editor and quiet hours · Message texts per event / channel / language with preview and allowed placeholders · Channels with availability and write-only credentials · Push readiness per person) · **Presets & import / export** (dry-run plan before apply, export file, import file, BUNDLE_INVALID / BUNDLE_REFERENCE_MISSING shown, never deletes). Planned: Roles & permissions inside the studio |
| Admin | **Invites** (`/admin/invites`, `invite.manage`; ADR-039) | All invites with date / site / status / text filters, drawer with people and edit / cancel, "New invite" on behalf of a host (employee picker, `hostEmployeeId`). Users: **Receives visitors** switch (keeps the host record; warning when the role cannot approve; ADR-041) |
| Admin | Sites & gates · Users (one list for staff and hosts, "Import users" CSV; ADR-041) · Watchlist · Reports (with **saved reports**: save / update / rename / share / delete, organisation-wide needs config.manage) | |
| Admin / Auditor | **Background jobs** (`/admin/jobs`, `/auditor/jobs`; config.manage or audit.view) | Scheduler running / not running, "Run now" per manual job with confirmation, recent tasks with type / status filters, counts-only result, last error |
| Admin / Auditor | **User activity** (`/admin/activity?user=`, `/auditor/activity`; audit.view) · **Audit archives** (section of the Integrity page) | Audit log filtered by person (`actorId`; "Activity" button in the user drawer, "Done by" filter with user.manage); signed archive list with range, count, size, SHA-256 |
| Admin / Auditor | **Audit log** · **Visit timeline** · Entity history tabs · User activity · Integrity check | See section 11.7 |

### 9.1 UX principles (easy to use)

The users are security guards (often not tech-savvy, working on a tablet at a busy gate), hosts (on their phone, between meetings) and admins (at a desktop).

| Principle | How |
|---|---|
| **Fewest taps** | A repeat visitor takes 3 taps: mobile → confirm auto-filled details → print. A new visitor is one guided stepper, one step per screen, with a progress bar |
| **Big and clear** | Touch targets ≥ 48 px; large fonts on guard screens; one primary action per screen; status as colour + icon + text (never colour alone) |
| **Fast input** | Numeric keypad for mobile numbers; autofocus on the next field; typeahead host search (name, department, extension); recent hosts first; the camera captures with one tap and allows retake |
| **Instant feedback** | Sound + vibration on QR success/failure; toasts; skeleton loaders; optimistic updates; a 5-second **Undo** on check-out |
| **Works at the gate** | High-contrast theme for sunlight; dark mode for night shift; screen stays on (Wake Lock); no surprise logouts during a shift (long guard sessions on registered devices, configurable) |
| **Guided** | First-run tour per role; inline help from the config registry; plain-language errors ("Visitor is on the blocked list. Call security admin.") |
| **Localised** | All text through configurable labels; English + Hindi in the MVP; Indian formats (`DD MMM YYYY`, `+91`) |
| **Accessible** | WCAG 2.2 AA: keyboard navigation, focus rings, ARIA labels, contrast ≥ 4.5:1, respects reduced motion and the font-size setting |
| **Responsive per role** | Guard: tablet portrait/landscape. Host: phone first. Admin: desktop, with a Ctrl+K command palette to jump to any setting or visit |
| **Branded** | Logo, primary colour and app name from config (AntD design tokens), so each client sees their own app |
| **Fast** | Route-level code splitting per role; guard route ≤ 250 KB JS gzipped; LCP < 2 s on a mid-range Android tablet; Lighthouse performance and accessibility ≥ 90 |

### 9.2 PWA (fully enabled)

| Capability | Implementation |
|---|---|
| **Installable** | Web App Manifest served **per tenant** (`/manifest.webmanifest` built from branding config): name, short name, theme colour, icons 192/512 + maskable, screenshots (richer install dialog). Custom **Install** button (`beforeinstallprompt`) and an iOS "Add to Home Screen" guide |
| **App-like display** | `display: standalone`; guard tablets can use `fullscreen` / kiosk mode; splash screen and theme colour from branding |
| **App shortcuts** | Long-press icon: *Check-in*, *Check-out*, *Inside now*, *My approvals* |
| **Offline shell** | Workbox precaches the app shell; it opens instantly and shows an **offline banner** when there is no network, then a short "Back online" confirmation when it returns |
| **Connection errors** (ADR-028) | Every API call has a time limit (20 s default, 150 s for the employee import). While the browser reports offline, a call fails at once with `OFFLINE` and **nothing is sent**; no answer in time is `TIMEOUT`; a transport failure is `NETWORK_ERROR` (all status 0). Each has its own message: OFFLINE says nothing was saved, TIMEOUT/NETWORK_ERROR tell the user to check the list before repeating. Queries and mutations use TanStack `networkMode: 'always'` so nothing waits silently; OFFLINE is not retried, queries refetch on reconnect, mutations are never retried. If the session cannot be restored at startup because of the connection, the app shows a "You are offline / Cannot reach the server" screen with Try again (and retries by itself on reconnect), not the login form: the session cookie is kept |
| **Config snapshot and live updates** (ADR-035) | `GET /config/snapshot` with `If-None-Match` after sign-in; the last snapshot is mirrored to localStorage (configuration only, wiped on logout) so an offline start still has the tenant labels, timings and branding. A one-time ticket opens the SSE stream; `config.changed` refreshes the snapshot and the studio, `visit.updated` / `approval.*` refresh lists. Reconnect with back-off and a new ticket each time, nothing is sent while offline, and polling takes over when the stream is off or fails |
| **Runtime caching** | Config snapshot, labels, lookups, host list: stale-while-revalidate. API data: network-first. **Visitor photos and ID images are never cached by the service worker** (privacy) |
| **Offline check-out queue** (ADR-031) | A check-out (QR scan or search) that fails with OFFLINE / TIMEOUT / NETWORK_ERROR is saved in an IndexedDB queue (token or visit id + gate id + time; no names or photos) and the guard sees "Saved on this device… (N pending)". The page sends it on app start, the `online` event, tab focus, every 30 s, and when the service worker's Background Sync event wakes it (the worker cannot hold the token). 409 INVALID_STATE counts as done ("already out"), other 4xx become visible failed items the guard dismisses. Chip "N pending sync" + drawer in the guard header; logout warns when items are pending and wipes the queue. The server stamps the check-out time when it receives it. Offline *check-in* is Phase 3 |
| **Emergency list offline** (ADR-031) | Every successful "Inside now" load is kept in memory and IndexedDB (name, type, host, badge, check-in time; no photos or phones). When the server cannot be reached the page, the printable emergency list and the pre-login "Cannot connect" screen show it under "Offline copy from <time>" (also printed on paper); the check-out search filters it too. Cleared on logout |
| **Updates** | New version detected → "Update available: Reload" prompt (no forced reload mid check-in: the check-in page registers as "form in progress"). Every screen auto-applies it, with no tap, when the app goes to the background or after `pwa.guardAutoUpdateIdleMinutes` (default 2) without input, never mid-form (ADR-031, ADR-042) |
| **Push notifications** (ADR-036) | Service worker handles `push` (rendered template title/body, no personal data), notification **actions** (Approve / Reject, which only OPEN the visit's ring screen: the worker holds no token), `notificationclick` → focus or open the right screen. Approval requests behave like an incoming call as far as a PWA can: `requireInteraction`, `renotify` with tag `approval:<visitId>`, vibration `[500,250,500,250,500,250,500]`, never silent; the page closes the notification by tag when the visit is no longer waiting. The host can turn push on per device in the setup card |
| **App badge** | Badging API shows the unread notification count (the bell owns it; the service worker also sets it from a push's `badgeCount`) |
| **Per-tenant manifest** (ADR-036) | After sign-in the page points `link[rel=manifest]` at `/api/v1/pwa/manifest.webmanifest?tenant=<slug>` when the tenant slug is known (kept in localStorage; not personal data), so an installed app carries the tenant's name, colours and icons |
| **Device APIs** | Camera (`getUserMedia`), QR scanning, Vibration, Wake Lock, Screen Orientation, Web Share (share a visitor pass), Print |
| **Quality gates** | Lighthouse PWA installability + performance + accessibility checks in the test suite; tested on Android Chrome, iOS Safari (Home Screen), desktop Chrome/Edge |

---

## 10. Security & compliance

| Concern | Control |
|---|---|
| Authentication | argon2id for passwords; growing delay after repeated wrong passwords, never a lock, with one try for a client that has not failed (`auth.lockout.*`, 429 `LOGIN_DELAYED`, ADR-047); JWT 15 min + rotating refresh cookie (httpOnly, Secure, SameSite=Strict) with an absolute session lifetime (`auth.sessionMaxDays`, 30 days, guards 90); auth rate limits: login 10/min per IP and 10/min per account (HMAC of the identifier; only clients that already failed count), refresh 120/min, logout 30/min per IP (ADR-045) |
| Rate limiting | Every route: 1200/min per client IP (before authentication) and 600/min per user (`RATE_LIMIT_*` env; `GET /health` exempt); 429 `RATE_LIMITED` + `Retry-After`, audited `SECURITY.RATE_LIMITED` once per key per window. All stores in memory and bounded (20 000 keys). nginx adds 20 r/s per address (burst 100), login 10/min, 100 connections (ADR-045, ADR-046) |
| CSRF | Refresh/logout accept only `Sec-Fetch-Site: same-origin` or `Origin` = WEB_ORIGIN (or no browser headers at all); otherwise 403 `FORBIDDEN_ORIGIN`, audited (ADR-045) |
| Capacity | Photo decoding: 24 MP max (checked from the header before decoding), at most 2 at once, else 503 `SERVICE_BUSY`; report and audit exports stream in batches; exports, integrity verify and user import: one per tenant per kind, two per process, else 429 `BUSY_TRY_LATER` (ADR-045) |
| Authorisation | Permission guard per route + site scoping + tenant scoping in the data layer; field visibility per role applied server-side |
| ID numbers | Never stored in full: masked + HMAC-SHA256 for watchlist matching |
| Visitor mobiles | Stored in full. Masked **by the API**, never only on screen: a caller without `visitor.mobile_view` (every default role has it except GUARD) receives `98xxxxxx21` only, in every response (visit lists, detail, check-in/out, approvals, the repeat-visitor lookup incl. a MOBILE identifier's display, `GET /visits/expected`, invites) and the register export; SSE and push payloads carry ids only. The guard's check-in shows a known number masked with "Change number" and sends no `mobile`: the server takes the invite's or the stored visitor's number (ADR-053). The printed badge and the offline evacuation copy are always masked. Never in audit `changes`, logs or push payloads (ADR-049, ADR-053). Not covered: a phone-type custom form field (form answer), host/employee phones, watchlist entries (`watchlist.manage`) |
| Photos | JPEG, PNG and WebP only, recognised by magic bytes (400 `UNSUPPORTED_IMAGE_FORMAT` for HEIC, GIF, TIFF…; ADR-047); outside the web root; authenticated streaming; EXIF stripped; retention purge; decompression bombs refused; refusals audited `SECURITY.UPLOAD_BLOCKED` |
| Push payloads | Encrypted end-to-end by the Web Push protocol; minimal data (name, type, gate, visit id); the photo is loaded from the authenticated API, not sent in the payload |
| Channel secrets | Encrypted at rest (AES-256-GCM, key in `.env`); never returned by the API |
| Config | Zod-validated; rules evaluated by json-logic (no code execution); every change versioned and audited |
| Consent (DPDP) | Configurable text; a hash of the exact text + timestamp stored per visit |
| QR / approval | Random 128-bit QR token, invalid after check-out; approvals only by an authenticated approver |
| Transport | HTTPS (also needed for camera + push); HSTS (`max-age=86400` at first, ADR-046); http→https redirect when the edge reports http; strict CORS; CSP with `frame-ancestors 'none'` and images from this site only (`img-src 'self' data: blob:`; the logo is a same-site path, ADR-047), X-Frame-Options DENY, COOP on the web app (nginx headers snippet); Node drops slow requests (headers 20 s, request 60 s) |
| Logs | No personal data in 5xx logs: Prisma errors as code/model/target, other messages redacted (emails, long numbers) (ADR-045) |
| Environment | Production refuses reused secrets, http origins and a public `API_HOST` (unless `API_HOST_PUBLIC_OK=true`) |
| Server | nginx limits/headers/timeouts are files in `deploy/vps`; firewall, sshd, fail2ban and updates are in the opt-in `harden-server.sh` (dry run by default; shared server) (ADR-046); the runtime DB role has a 120 s statement and idle-in-transaction timeout (ADR-047) |
| Push devices | At most 10 per user; the least recently seen is removed and audited (ADR-047) |
| Backups | Nightly `pg_dump` + uploads rsync; 14 days |
| Audit | Complete, tamper-evident audit trail: see section 11 |

---

## 11. Audit trail

**Goal:** for any visitor, visit, user or setting, we can answer **who did what, when, from where, on which gate/device, what exactly changed and why**. Nobody, not even an admin, can silently edit or delete that history.

### 11.1 What is audited

| Category | Events (examples) |
|---|---|
| `AUTH` | Login success/failure, lockout, logout, token refresh, password reset by admin, session revoked |
| `VISIT` | Check-in submitted, each step completed (photo captured, ID captured, consent given), status change, badge printed / **re-printed**, check-out (scan or manual), auto check-out, overstay flagged, **guard override with reason**, visit edited after the fact, **host confirmed the meeting** (`VISIT.HOST_MET`, ADR-050) |
| `APPROVAL` | Requested, notification sent per channel, viewed/opened by approver, approved/rejected (with device), escalated to next step, timed out |
| `WATCHLIST` | Hit (ALERT/BLOCK) at check-in, entry added/edited/removed |
| `DATA_ACCESS` | Viewing a visitor's photo or ID image, opening a visit's details, searching visitors, **every report export** (filters + row count) |
| `CONFIG` | Every config key change (scope + before/after), form/flow/policy draft saved, **published**, **rolled back**, preset applied, bundle imported/exported, channel enabled/credentials changed (secret values never logged) |
| `ADMIN` | Users, roles, permissions, sites, gates, employees (incl. CSV import summary), lookup lists, labels |
| `NOTIFY` | Push/SMS/etc. sent, delivered, failed (with error), device subscription added/removed |
| `SYSTEM` | Scheduled jobs: retention purge (counts), anonymisation, escalations fired, audit chain verification result, app start/version |
| `SECURITY` | Permission denied (403, incl. refused origin on refresh/logout), cross-tenant/site access attempt, invalid QR/approval token, rate-limit hit, blocked upload (`SECURITY.UPLOAD_BLOCKED`) |

### 11.2 What each record contains

| Field | Example |
|---|---|
| When | `at` (UTC, ms), per-tenant sequence `seq` |
| Who | `actor_type`, user id, **name and role at that moment** (kept even if the user is renamed later) |
| Where | site, gate, IP, user agent, device id (from the installed PWA) |
| What | `category`, `action` (e.g. `VISIT.CHECKED_OUT`), entity + id + readable label (`Visit HQ-261217-0042`) |
| Result | `SUCCESS` / `DENIED` / `FAILED` |
| Why | `reason`, mandatory for override, manual check-out, re-print, visit edit, watchlist removal, rollback |
| Changes | Field-level diff: `[{field, from, to}]`; sensitive fields shown as `"changed"` without values |
| Correlation | `request_id` links all records produced by one action (e.g. check-in → watchlist check → approval request → push sent) |

### 11.3 Tamper-evidence & immutability

- **Append-only:** the app's DB role has only `INSERT, SELECT` on `audit_logs` and `audit_checkpoints`. A trigger (`eg_block_append_only_change`) also blocks `UPDATE`/`DELETE` (row level) and `TRUNCATE` (statement level) for every role, including the owner (SQLSTATE 42501). CHECK constraints enforce `action` = `category.*`, hex SHA-256 hashes and `prev_hash` NULL only at `seq` 1. There is no API to change audit records.
- **Hash chain per tenant:** `hash = SHA-256(prev_hash ‖ canonical_json(record))`. Changing or removing any row breaks the chain from that point onward.
- **Nightly verification job** recomputes the chain, writes an `audit_checkpoints` row and alerts admins if it is broken. A **"Verify integrity"** button lets the admin run the check from the UI.
- **Checkpoint export:** the daily checkpoint hash can be exported or printed, so the client holds proof outside the system.
- **Clock:** all times come from the server; client-reported times are kept separately in `meta`.

### 11.4 Audit and privacy (DPDP)

- Audit records store **ids and labels, not personal data values**. Visitor name/mobile changes are recorded as "changed", and the detail view loads the current value from the live record.
- When retention anonymises a visit, the audit trail keeps the **fact** of every action, but the personal data it points to is gone. This satisfies both "prove what happened" and "delete personal data".
- The audit log itself has its own retention, `audit.retentionDays` (default 3 years). Older monthly partitions are **exported to a compressed, signed archive file** and then dropped.
- **As built (ADR-034):** the nightly `AUDIT_ARCHIVE` job takes the next contiguous seq range (from the last archive's `to_seq + 1`) whose rows are older than `audit.retentionDays`, at most 50 000 rows per run. It re-verifies the hash chain of that segment (refuses to archive a broken chain), streams the rows as gzip JSON lines to `AUDIT_ARCHIVE_DIR/<tenantId>/audit-<from>-<to>.jsonl.gz`, and inserts an `audit_archives` row (seq range, times, `last_hash`, file SHA-256 and size, HMAC-SHA256 signature over `entrygate.audit-archive.v1|tenant|from|to|rowCount|lastHash|fileSha256`) plus `SYSTEM.AUDIT_ARCHIVED` in one transaction. Signing key: `AUDIT_ARCHIVE_KEY`, else HKDF-SHA256 of `CONFIG_ENCRYPTION_KEY` (label `audit-archive`). **The API never deletes audit rows**, so chain verification from seq 1 keeps working; dropping archived rows is a reviewed owner-run maintenance step. `GET /admin/audit-archives` lists the manifests.

### 11.5 Configurable

| Key | Default | Meaning |
|---|---|---|
| `audit.logDataAccess` | `true` | Log views of photos, ID images and visit details |
| `audit.logSearches` | `false` | Log every search query (high volume) |
| `audit.reasonRequired` | override, manual checkout, reprint, visit edit, watchlist remove, rollback | Actions that ask the user for a reason |
| `audit.retentionDays` | `1095` | Before archiving |
| `audit.alertOn` | watchlist hit, integrity failure, 5+ failed logins, after-hours config change | Events that also notify admins (through the notification router) |

### 11.6 How it is implemented

- **Explicit domain events:** services call `audit.record({...})` for business actions (check-in, approval, override). These are meaningful entries, not raw SQL changes.
- **Automatic entity diffs:** a Prisma client extension captures before/after for admin/config CRUD, so nothing is missed when a new admin screen is added.
- **Same transaction:** audit rows for writes are inserted **in the same DB transaction** as the change. If the audit write fails, the action fails, so there is never a change without a record.
- **Reads and notifications:** data-access and notify events are queued in memory and batch-inserted every few seconds, so they don't slow down screens.
- **Request context:** `request_id`, actor, IP, device and gate come from an `AsyncLocalStorage` context, so services don't pass them by hand.
- **Chain ordering:** a per-tenant advisory lock while assigning `seq` + `hash`. This is cheap at this volume.

Implementation details (step 1, `apps/api/src/modules/audit`):
- `AuditService.record(tx, event)` inside the caller's transaction (which must be READ COMMITTED, see its JSDoc); `recordOutcome(event)` in its own short transaction for refusals/failures whose business transaction rolls back (403, failed login, rate limit); `recordAccess(event)` queued and flushed every 2 s (or at 200 rows), one transaction per tenant, with the real access time in `meta.accessedAt` (the row's `at` is the flush time); on shutdown the queue is flushed in a loop for at most 5 s and the number of records it could not write is logged; `verifyChain(tenantId)` + `latestCheckpoint()`.
- Append: `pg_advisory_xact_lock(hashtextextended('eg.audit:' || tenant_id, 0))`, then the chain head (last `seq`, `hash`) and the DB clock (`clock_timestamp()` truncated to ms) are read under the lock, so `at` never decreases along the chain.
- Hashed record: `tenantId, seq (decimal string), at (ISO-8601 ms UTC), requestId, actorType, actorUserId, actorName, actorRole, siteId, gateId, ip, userAgent, deviceId, category, action, entity, entityId, entityLabel, outcome, reason, changes, meta`, every field present (null when empty). Canonical JSON = sorted keys, no whitespace, Dates → ISO, bigints → strings, lone UTF-16 surrogates and NUL → U+FFFD in every string and key (`toStoredText`, also applied to the text columns, so the hashed text is exactly the stored text; ADR-030) (`packages/shared/src/audit/canonical-json.ts`, so the web app can recompute it). `hash = sha256_hex(prev_hash ‖ canonical_json)`, with an empty prefix at seq 1.
- Verification checks seq continuity from 1, `prev_hash` links, every hash, and the latest OK checkpoint as an anchor (catches a fully recomputed or truncated history). It appends an `audit_checkpoints` row (`upto_seq` = last intact seq) and `SYSTEM.AUDIT_CHAIN_VERIFIED` (outcome FAILED when broken).
- `diff(before, after, { redact, secret, ignore })` builds `changes`; personal-data fields become `"[changed]"`, secrets `"[redacted]"`; `redactSecrets()` re-masks secret-looking keys in every `changes`/`meta` as a safety net. The automatic Prisma diff extension is TODO(step-2) (no admin CRUD exists yet).
- Events without a tenant: ADR-016. Token rotation is not audited: ADR-017.

### 11.7 Viewing the audit trail

| Screen | Who | What |
|---|---|---|
| **Audit log** | Admin, auditor | Filter by date, user, category, action, entity, gate, outcome; full-text on label/reason; record detail with diff; export Excel/CSV (the export itself is audited) |
| **Visit timeline** | Guard (own site), admin | Every event for one visit in order: arrived → photo → approval sent → push delivered → approved by X on phone → badge printed → checked out at Gate 2 |
| **Entity history** | Admin | "History" tab on every config item, user, employee, visitor type, form |
| **User activity** | Admin | Everything one user did in a period, e.g. a guard's shift |
| **Integrity** | Admin | Last verification result, checkpoints, "Verify now" |

A dedicated **`AUDITOR`** role (permissions `audit.view`, `audit.export`) can read everything but change nothing.

### 11.8 Volume

About 15–25 audit rows per visit (incl. notifications and data access), ~300–500 bytes each. At 200 visits/day that is **~2 MB/day, ~0.7 GB/year**. Monthly partitions keep queries fast and make archiving a simple partition drop.

---

## 12. Capacity & sizing (shared 2 GB server)

Assumption: 1 site, 200 visits/day, peak 30 check-ins in 15 minutes.

| Resource | Estimate | Verdict |
|---|---|---|
| API RAM | 120–180 MB (`--max-old-space-size=256`, PM2 restart at 300 MB) | OK |
| CPU | ~2 req/s at peak; sharp ≈ 50 ms/image; json-logic is microseconds | OK |
| DB | ~75 MB/year of visits; config is a few MB | Negligible |
| Images | ~20 MB/day → **~1.8 GB at 90-day retention** | OK with retention |
| Postgres connections | Prisma pool = 5 | Leaves room for the other apps |
| SSE connections | ~1 per open guard/host screen (tens) | OK |
| Audit log | ~2 MB/day → ~0.7 GB/year; archived after 3 years | OK |

Server: add 1–2 GB swap, disk alert at 80%.

---

## 13. Local development

PostgreSQL 18 is installed locally as a Windows service (ADR-006). There is no Docker for the DB.

```
npm install
npm run db:setup                                   # creates entrygate + entrygate_test DBs and roles (idempotent)
npm run db:migrate && npm run db:seed              # applies the "corporate-office" preset + demo data
npm run dev                                        # api :4100, web :5173
```

Full instructions: [SETUP.md](SETUP.md).

- Demo accounts: admin, guard, director and 5 hosts (email or mobile + password). Credentials are in the README.
- **Push on a phone needs HTTPS.** Locally, `localhost` works on the laptop itself. For a real phone, use a tunnel (e.g. `cloudflared tunnel`) or deploy to the server.
- The demo works without a phone: open the host account in a second browser window and the ring screen and desktop push work there.
- SMS/OTP go to the API console.

---

## 14. Deployment (later, on the existing server)

```
nginx (visitors.<domain>, Let's Encrypt)
 ├── /       → /var/www/entrygate/web      (static PWA build, service worker)
 └── /api/   → 127.0.0.1:4100              (PM2 entrygate-api, max mem 300M; SSE: proxy_buffering off)
PostgreSQL: database entrygate, user entrygate_app (no superuser)
Uploads:    /var/entrygate/uploads
Secrets:    VAPID keys, JWT secret, HMAC key, config encryption key in .env
```

---

## 15. Testing strategy

| Level | What |
|---|---|
| Unit | Config resolver (scope inheritance), registry validation, rules evaluation, form → zod, flow resolution, policy matching, ladder scheduling, state machine, masking |
| Integration | API + Postgres: tenant/site isolation, approval chain with timeouts (fake clock), config publish/rollback, import/export round-trip |
| Audit | Every write endpoint produces an audit row (a test walks all routes); a write fails if its audit insert fails; UPDATE/DELETE on `audit_logs` is rejected; a tampered row is detected by the chain verification; no personal data values in `changes` |
| E2E | Playwright: admin adds a field + approval rule → guard check-in → host approves in a second context → badge → check-out → report |
| Manual | Android + iPhone push, notification actions, camera, QR, thermal print |

---

## 16. MVP build order

| Step | Deliverable | Demo-able result |
|---|---|---|
| 1 | Monorepo, Docker, Prisma schema, auth (password; PIN removed by ADR-041), roles/permissions, **audit core** (context, append-only table, hash chain, auto-diff), seed | Login as each role; logins visible in the audit log |
| 2 | **Config Core**: registry, scoped resolver, history, snapshot API, generated settings UI | Change a setting at site level, see inheritance |
| 3 | Visitor types, lookups, **Form Builder** (rules, draft/publish), **Flow editor**, `DynamicForm` + `FlowRunner` | Admin adds a field/step, guard sees it |
| 4 | Check-in: auto-fill, camera, upload + compression, watchlist, visit create, badge + QR print, check-out, Inside-now (SSE) | Full in/out loop |
| 5 | Approval policies + **notification router**, PWA push, ring screen, scheduled tasks, escalation, guard "Call host" | Host approves from the phone |
| 6 | Reports + Excel, dashboard, **audit screens** (log, visit timeline, entity history, user activity, integrity), retention + audit archive jobs, labels/i18n, badge designer | Admin views, exports and traces every action |
| 7 | Presets, config import/export, branding, demo data, README, Playwright smoke | **Client demo** |

---

## 17. Decisions & trade-offs

| Decision | Alternative | Why |
|---|---|---|
| Typed config registry + scope inheritance | Ad-hoc settings table | Validated, self-documenting, auto-generated UI, per-site/gate/type overrides |
| json-logic rules | Custom DSL / JS snippets | Safe (no code execution), JSON-storable, same engine in the browser and the API |
| Versioned forms/policies with Draft → Publish | Edit in place | Old visits keep their exact form; safe rollback |
| Web Push + in-app ring + guard call | WhatsApp / SMS / email | Free and available now; paid channels plug in later via adapters |
| DB-backed scheduled tasks | In-memory timers / Redis queue | Survive restarts; no extra service on the 2 GB box |
| Audit in the same transaction + hash chain | Async log shipping / external SIEM | No action without a record; tamper-evident without extra infrastructure; can still forward to a SIEM later |
| Modular monolith | Microservices | Small server, small team, low load |
| JSONB custom data | EAV / column per field | Flexible, simple queries, GIN index |
| Shared DB with `tenant_id` | DB per tenant | Cheapest multi-client path; on-prem installs = one tenant |

## 18. Open questions for the client

1. Badge printer: thermal (58/80 mm) or A4/A6? Model?
2. Which visitor types need approval, and who approves when the host doesn't answer?
3. Will hosts use Android or iPhone? (iPhone needs Home Screen install for push.)
4. Retention period required by their policy?
5. Do they need to store the ID card image, or is the masked number enough?
6. Working hours and holidays per site?
