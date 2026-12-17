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
| ORM | **Prisma 7** (with `@prisma/adapter-pg`) | Typed queries, migrations |
| DB | **PostgreSQL 18** (local dev, ADR-006); production version to match the server | JSONB for config and custom data |
| Validation | **Zod** (shared) | Config keys, form definitions and API bodies share one schema language |
| Rules | **json-logic-js** | Conditions stored as JSON, evaluated safely (no `eval`); the same engine runs in the browser and the API |
| Auth | JWT access (15 min) + refresh cookie (7 d); argon2id | No email needed: admin-issued credentials or employee code + PIN |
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

Resolution: `resolve(key, {tenant, site, gate, visitorType})` returns the most specific value that is set. The admin UI shows where each value comes from ("inherited from Site HQ") with an Override / Reset control.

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
| **Auth** | Host login method (password / employee code + PIN), session lengths, password policy | registry keys |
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

- **API:** the resolver keeps an in-memory cache keyed by `(tenant, version)`. Any config write bumps the tenant config version and clears the cache. There is one instance, so no Redis is needed.
- **UI:** at login and on change, the web app fetches `GET /config/snapshot`, the resolved config for the user's site and role, with an ETag. An SSE event `config.changed` tells open screens to refresh, so admin changes reach the guard tablets within seconds.
- **Safety:**
  - forms and policies have Draft → Publish, with a preview
  - every publish is a new version
  - one-click rollback
  - every change is in the audit log

### 5.10 Presets and bundles

- `presets/*.json` contain visitor types, forms, flows, policies, notification rules, lookups and badges for a type of business (office, factory, hospital, school, residential society).
- **New tenant = choose a preset, then adjust.** Export a tenant's config as a bundle to copy it to another site or client, or to keep as a backup.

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

The host opens the link, logs in (employee code + PIN), installs the app (Add to Home Screen), allows notifications and taps "Send test alert". The device is saved in `push_subscriptions`. The admin sees per host whether they are **"Push ready"**, so it's clear who can receive approvals.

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

---

## 7. Data model

All tables have `id (uuid)`, `tenant_id`, `created_at`, `updated_at` unless noted. Every query filters by `tenant_id` through a tenant-scoped Prisma helper. The helper is `TenantPrismaService.client` (`apps/api/src/common/prisma/tenant-scope.ts`): a Prisma extension that adds the RequestContext tenant to every `where`, sets it on creates and throws on cross-tenant filters or tenant moves. The base `PrismaService` is used only for the few deliberate cross-tenant lookups (login by email, refresh by token hash, boot) and by AuditService, each with a comment saying why.

Implemented so far: migration `init_org_access_audit` (step 1): the *Organisation & access* tables except `push_subscriptions`, plus `refresh_tokens`, `audit_logs` and `audit_checkpoints`. Migration `visitor_identifier` (D2b, ADR-024): `tenants.settings` and the `visitors.identifier_*` columns. Migration `watchlist_management` (D2d, ADR-026): `watchlist.id_number_masked`. Migration `visits_core` (demo track D1, docs/DEMO_PLAN.md): `visitor_types`, `form_versions`, `visitors`, `files`, `visits`, `approvals`, `watchlist`, `counters`, in the **simplified demo shape** marked "demo track" below (DEMO_PLAN §5: visitor-type flags as columns, no `forms` table, single-step approvals); Step 2+ moves them to the full design. `apps/api/prisma/schema.prisma` and its migrations are the exact definition; this section is the overview. Conventions: UUID v7 ids generated by the app (no DB default); `timestamptz(3)`; code-list columns are text + CHECK constraints (ADR-014); every tenant table has an index starting with `tenant_id`.

```
── Organisation & access
tenants              id, name, slug UNIQUE, status (ACTIVE|SUSPENDED), config_version int,
                     settings jsonb (object; `visitorIdentifier` until Config Core, ADR-024)   ← no tenant_id (root)
sites                id, name, code, address?, timezone, is_active          UNIQUE(tenant_id, code)
gates                id, site_id, name, code, is_active                     UNIQUE(tenant_id, site_id, code)
roles                id, code, name, description?, is_system bool           UNIQUE(tenant_id, code)
role_permissions     role_id, permission  PK(role_id, permission)           ← from the permission catalogue
                     (no id; tenant_id denormalised for scoping)
users                id, name, phone?, email? (lowercase), employee_code?, password_hash?, pin_hash?,
                     role_id, site_ids uuid[], employee_id? UNIQUE, is_active,
                     failed_login_count, locked_until?, last_login_at?
                     UNIQUE(tenant_id, email), UNIQUE(tenant_id, employee_code), INDEX(email) for login
employees            id, code, name, phone?, email?, department? (free text until step 2 →
                     department_item_id), manager_id?, site_id, is_active   UNIQUE(tenant_id, code)  ← hosts
refresh_tokens       id, user_id, token_hash UNIQUE (SHA-256), family_id, expires_at, revoked_at?,
                     replaced_by_id?, created_ip?, user_agent?, device_id?, created_at   (no updated_at)
                     ← rotation; reuse of a rotated token revokes the whole family (30 s grace, ADR-019)
push_subscriptions   id, user_id, endpoint, p256dh, auth, user_agent, last_ok_at, failed_count

── Configuration
config_entries       id, key, scope_type (TENANT|SITE|GATE|VISITOR_TYPE), scope_id?, value jsonb,
                     version int, updated_by    UNIQUE(tenant_id, key, scope_type, scope_id)
config_history       id, entity, entity_id, version, before jsonb, after jsonb, changed_by, at
visitor_types        id, code, name, color, icon, form_id, flow_id, approval_policy_id?,
                     badge_template_id, sort_order, is_active
  ↳ demo track (built): code (UPPER_SNAKE, CHECK), name, color (#RRGGBB, CHECK), requires_approval,
                     photo_required, max_duration_minutes (15–1440), is_active, sort_order,
                     published_form_version_id? UNIQUE        UNIQUE(tenant_id, code)
forms                id, name, published_version_id?                   ← not built in the demo track
form_versions        id, form_id, version, status (DRAFT|PUBLISHED|ARCHIVED), definition jsonb
  ↳ demo track (built): visitor_type_id, version ≥1, definition jsonb (FormDefinition), consent_text_hash,
                     created_by?, created_at (no updated_at)   UNIQUE(visitor_type_id, version)
                     IMMUTABLE: trigger form_versions_immutable blocks changing definition /
                     consent_text_hash / version / visitor_type_id; publishing inserts a new row
checkin_flows        id, name, definition jsonb, version
approval_policies    id, name, priority, definition jsonb, is_active, version
notification_rules   id, event, definition jsonb, is_active, version
templates            id, event, channel, locale, title, body          ← {{visitor.name}} placeholders
channel_configs      id, channel, is_enabled, settings jsonb, secrets_enc bytea
lookup_lists         id, code, name                                   ← DEPARTMENT, PURPOSE, ID_TYPE …
lookup_items         id, list_id, code, label, sort_order, is_active, meta jsonb
label_overrides      id, locale, key, text
badge_templates      id, name, paper, definition jsonb
saved_reports        id, name, owner_id?, definition jsonb

── Operations
visitors             id, mobile (contact; CHECK ^[6-9]\d{9}$), full_name, photo_file_id?, last_visit_at?,
                     visit_count, profile jsonb (last custom answers per type code, never sensitive fields),
                     last_visitor_type_id?, last_host_employee_id?,
                     identifier_type (MOBILE|EMAIL|ID_NUMBER|CUSTOM), identifier_value (canonical;
                     HMAC for ID_NUMBER), identifier_display (masked for ID_NUMBER)   ← ADR-024
                     UNIQUE(tenant_id, identifier_type, identifier_value), INDEX(tenant_id, mobile),
                     INDEX(tenant_id, full_name)
visits               id, site_id, visitor_id, visitor_type_id, form_version_id, flow_version,
                     host_employee_id, purpose_item_id?, status, badge_no, qr_token UNIQUE,
                     custom_data jsonb, photo_file_id?, id_number_masked?, id_number_hash?,
                     consent_text_hash, consent_at, expected_out_at, overstay_flag,
                     check_in_at?, check_in_gate_id?, check_in_by?,
                     check_out_at?, check_out_gate_id?, check_out_by?,
                     override_by?, override_reason?
                     INDEX(tenant_id, site_id, status), (tenant_id, check_in_at), GIN(custom_data)
  ↳ demo track (built): as above but purpose text (no purpose_item_id), no flow_version, no
                     overstay_flag (derived: CHECKED_IN and now > expected_out_at); adds
                     approval_requested_at?. status CHECK = VISIT_STATUSES; badge_no
                     `SITE-YYMMDD-NNNN` UNIQUE(tenant_id, badge_no); CHECKs: check-in/out times match
                     status, out ≥ in, override needs a reason (≥5 chars).
                     INDEX also (tenant_id, created_at), (tenant_id, visitor_id),
                     (tenant_id, host_employee_id, status)
approvals            id, visit_id, policy_id, policy_version, step_index, approver_type,
                     approver_user_id?, status (PENDING|APPROVED|REJECTED|TIMED_OUT|SKIPPED),
                     due_at, decided_at?, remarks?
  ↳ demo track (built): visit_id (ON DELETE CASCADE), approver_employee_id, status
                     (PENDING|APPROVED|REJECTED), decided_at? (set iff decided), decided_by_user_id?,
                     remarks?; partial UNIQUE(visit_id) WHERE status = PENDING
notifications        id, visit_id?, event, channel, recipient_user_id?, status, error?, sent_at
scheduled_tasks      id, run_at, type, payload jsonb, status, attempts   INDEX(status, run_at)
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
                     No FKs except tenant_id. Not partitioned yet (ADR-007; monthly partitions later)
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
 watchlist BLOCK ─► BLOCKED
 (Phase 2) INVITED ─► arrives ─► same flow
```

All transitions go through `VisitsService.transition()`. It checks that the move is allowed, writes the audit log, publishes an SSE event and emits a domain event that the notification router listens to.

---

## 8. API (REST, `/api/v1`, main endpoints)

| Method | Path | Permission | Purpose |
|---|---|---|---|
| POST | /auth/login · /auth/pin-login · /auth/refresh · /auth/logout | public | Sessions |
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
| GET | /events (SSE) | auth | Visit + approval + config events |
| GET | /approvals/mine | `approval.decide` | Pending for me |
| POST | /approvals/:id/decision | `approval.decide` | Approve / reject |
| GET | /reports/summary · /reports/export | `report.view` / `report.export` | |
| **Config Studio** | | `config.manage` | |
| GET/PUT | /admin/config?scope=&scopeId= | | Registry values with source/inheritance |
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
| POST | /auth/login | public, rate-limited | `{ email, password, tenantSlug? }` | 200 `{ accessToken, expiresIn: 900, user }` + `eg_refresh` cookie | 400 VALIDATION_FAILED, 401 INVALID_CREDENTIALS, 409 ACCOUNT_AMBIGUOUS (email in several tenants, retry with `tenantSlug`, ADR-015), 423 ACCOUNT_LOCKED (`details.retryAfterSeconds`), 429 RATE_LIMITED (`details.retryAfterSeconds`, `Retry-After`) |
| POST | /auth/pin-login | public, rate-limited | `{ tenantSlug, employeeCode, pin }` | as login | 400, 401, 423, 429 |
| POST | /auth/refresh | public (cookie), rate-limited | cookie `eg_refresh` | as login; the cookie is rotated | 401 UNAUTHENTICATED (missing/unknown/expired/revoked/reused token; the cookie is cleared; a 5xx keeps it), 429. A rotated token replayed within 30 s while its successor is unused gets that same successor (ADR-019) |
| POST | /auth/logout | public (cookie), rate-limited | cookie `eg_refresh` | 204, cookie cleared; idempotent | 429 |
| GET | /me | bearer | | 200 `user` | 401 UNAUTHENTICATED |
| GET | /audit/integrity | `audit.view` | | 200 latest checkpoint or `null` | 401, 403 FORBIDDEN |
| POST | /audit/integrity/verify | `audit.view` | | 200 new checkpoint `{ id, status, uptoSeq, hash, brokenAtSeq, verifiedAt }` | 401, 403 |

- `user` and the schemas: `packages/shared/src/contracts/auth.ts`, `contracts/audit.ts`; error codes: `contracts/errors.ts`.
- Access token: HS256 JWT, 15 min, claims `sub, tid, rol, sid` (ADR-017). Every non-`@Public()` route needs `Authorization: Bearer`; permissions are re-read from the DB per request, and a revoked session (logout, reuse) invalidates its access tokens immediately.
- Cookie `eg_refresh`: httpOnly, SameSite=Strict, `Path=/api/v1/auth`, Secure except plain-http development, 7 days sliding. Reusing a rotated refresh token revokes the whole session (`SECURITY.REFRESH_TOKEN_REUSED`).
- Lockout: 5 consecutive failures lock the account for 15 minutes (423 even with the right secret). Rate limit: 20 requests/min per IP per auth route. Both are constants until step 2 moves them to the config registry.
- Optional request headers on every route: `x-request-id` (echoed; correlates audit rows), `x-device-id` (installed PWA id), `x-gate-id` (gate of a guard device; must belong to the user's tenant and sites, else 403 GATE_NOT_ALLOWED, audited).
- Audit events: `AUTH.LOGGED_IN`, `AUTH.LOGIN_FAILED` (FAILED; DENIED when locked or ambiguous), `AUTH.ACCOUNT_LOCKED`, `AUTH.LOGGED_OUT`, `AUTH.SESSION_REVOKED`, `SECURITY.PERMISSION_DENIED`, `SECURITY.RATE_LIMITED`, `SECURITY.REFRESH_TOKEN_REUSED`, `SYSTEM.APP_STARTED`, `SYSTEM.AUDIT_CHAIN_VERIFIED`. Login method goes in `meta.method`; secrets and emails are never recorded.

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
| GET | /visitors/lookup?identifier= (alias `?mobile=`) | `visit.checkin` | Normalised with the tenant setting (400 IDENTIFIER_INVALID), matched on (type, value; HMAC for ID_NUMBER). Visitor + `identifier {type, display}` + `lastCustomData` (no sensitive fields) + `watchlist` NONE/ALERT/BLOCK (mobile for MOBILE, hash for ID_NUMBER, else the found visitor's mobile) | |
| POST | /files?kind=VISITOR_PHOTO | `visit.checkin` | multipart `file` ≤ 5 MB (413 above); sharp decodes (400 INVALID_IMAGE otherwise), rotates, fits 640 px, JPEG q70, no EXIF; stored `UPLOAD_DIR/<tenant>/<yyyy>/<mm>/<uuid>.jpg` | `VISIT.PHOTO_UPLOADED` |
| GET | /files/:id | `visit.view` or `approval.decide` | `Cache-Control: private, no-store`; a host only sees photos of visits they host; 404 FILE_NOT_FOUND | `DATA_ACCESS.PHOTO_VIEWED` (batched) |
| POST | /visits | `visit.checkin` | Identifier: `mobile` when the setting is MOBILE, else `identifier` (400 IDENTIFIER_REQUIRED / IDENTIFIER_INVALID); the visitor is found/created by (type, value) and its contact mobile updated; the watchlist checks the contact mobile and every ID hash. Site = `x-gate-id` gate's site, else the user's first site (400 GATE_REQUIRED). 404 VISITOR_TYPE_NOT_FOUND/HOST_NOT_FOUND, 409 FORM_OUTDATED (`details.formVersionId`), 400 VALIDATION_FAILED (`customData.<key>` paths), PHOTO_REQUIRED (a repeat visitor's last photo is reused), PHOTO_NOT_FOUND, 409 WATCHLIST_BLOCKED (visit stored as BLOCKED). Approval types → PENDING_APPROVAL + approval row for the host; else CHECKED_IN with badge `<SITE>-<YYMMDD>-<NNNN>` + QR | `VISIT.CHECKED_IN` / `VISIT.APPROVAL_REQUESTED` / `VISIT.BLOCKED`; `WATCHLIST.MATCHED` on ALERT/BLOCK |
| POST | /visits/checkout | `visit.checkout` | `{qrToken}` or `{visitId}`; clears the QR (reuse → 404 VISIT_NOT_FOUND); 409 INVALID_STATE if not checked in | `VISIT.CHECKED_OUT` (`meta.method` QR/MANUAL, duration) |
| POST | /visits/:id/override | `visit.override` | `{reason}` ≥ 5 chars; PENDING → CHECKED_IN | `VISIT.OVERRIDDEN` (reason) + `VISIT.CHECKED_IN` (`via: OVERRIDE`) |
| GET | /visits/inside · /visits/pending · /visits?from&to&status&q | `visit.view` | `{ items }`; `/visits` defaults to today (site tz) unless `q` is given; ≤ 200 | |
| GET | /visits/mine | `approval.decide` | The host's visits created today and in the previous 7 days, `{ items }`, ≤ 200 | |
| GET | /visits/:id | `visit.view` | Detail with answers + their form version; `hostPhone` (dialable) only for `visit.checkin` users | `DATA_ACCESS.VISIT_VIEWED` (batched) |
| GET | /approvals/mine | `approval.decide` | Pending visits hosted by the user's employee | |
| POST | /approvals/:visitId/decision | `approval.decide` | `{decision, remarks?}`; only the host; 409 INVALID_STATE if decided | `APPROVAL.APPROVED` + `VISIT.CHECKED_IN` (`via: APPROVAL`) / `APPROVAL.REJECTED` |
| GET | /dashboard/today | `visit.view` | Counters + last 7 days (admitted visits per site-local day) | |
| GET | /reports/summary?from&to | `report.view` | Default last 30 days, max 366 (400 INVALID_RANGE); buckets in the site timezone | |
| GET | /reports/export?from&to&format=xlsx | `report.export` | Visitor register .xlsx, mobiles masked, ≤ 50 000 rows | `DATA_ACCESS.REPORT_EXPORTED` (filters + rowCount), written before streaming |
| GET | /audit/logs?from&to&category&action&q&cursor&limit | `audit.view` | Newest first; cursor = last `seq` | `DATA_ACCESS.AUDIT_TRAIL_VIEWED` (first page) |
| GET | /audit/entity/:entity/:id | `audit.view` | Timeline oldest first (visit: all VISIT/APPROVAL/WATCHLIST/DATA_ACCESS rows use entity `Visit`) | `DATA_ACCESS.AUDIT_TRAIL_VIEWED` |
| PATCH | /visits/:id | `visit.edit` | ADR-026. `EditVisit`: `purpose`, `customData` (partial, merged over the stored answers and validated against the visit's OWN form version; a sensitive ID equal to the stored masked value = unchanged, a new one is masked + HMAC'd), `expectedOutAt` (CHECKED_IN only, after check-in, else 400 INVALID_EXPECTED_OUT), mandatory `reason`. Only PENDING_APPROVAL / CHECKED_IN (409 INVALID_STATE). Site-scoped. No-op when nothing changed. Returns `VisitDetail` | `VISIT.EDITED` (entity `Visit`, reason; `changes`: `purpose` / `customData.<key>` as `"[changed]"`, `expectedOutAt` from→to) |
| GET | /audit/export?from&to&category&action&q&format=csv\|xlsx | `audit.export` | ADR-026. Same filters as `/audit/logs`; ≤ 366 days (400 INVALID_RANGE), ≤ 100 000 rows (413 EXPORT_TOO_LARGE); ordered by seq, frozen at the chain head read before counting; every hashed column + `time_local`, `changes`/`meta` as canonical JSON. CSV: UTF-8 BOM, CRLF, RFC 4180 quoting, formula triggers prefixed `'`. `Content-Disposition: attachment; filename="vedra-visit-audit-<from>-<to>.<ext>"`, `Cache-Control: no-store`; streamed in batches | `DATA_ACCESS.AUDIT_EXPORTED` (format, filters, `hasQuery`, rowCount), written before streaming |

- Every visit status change goes through `VisitsService.transition()` (state machine in `modules/visits/visit-state.ts`, optimistic `WHERE status = <from>`, audit in the same transaction). Overstay is derived: CHECKED_IN and now > `expected_out_at` (= check-in + type max duration).
- Sensitive form fields (`sensitive: 'id_number'`): `custom_data` and `visits.id_number_masked` hold only `XXXX…1234`; `id_number_hash` = HMAC-SHA256(ID_HASH_KEY, upper-cased, spaces/dashes removed).
- `@RequireAnyPermission(a, b)` (common/auth) is the "any of" variant of `@RequirePermission`.

#### People administration (implemented, demo track D2c, ADR-025)

Schemas and error codes: `packages/shared/src/contracts/admin-users.ts` (`AdminPeopleErrorCode`). Module `apps/api/src/modules/admin-users`. Tenant-wide (admin permissions). Lists return `{ items }`, by name, at most 500 (no cursor yet).

| Method | Path | Permission | Notes | Audit |
|---|---|---|---|---|
| GET | /admin/users?search=&roleId=&active= | `user.manage` | Staff only: HOST and SUPER_ADMIN users are hidden (404 USER_NOT_FOUND on every staff route). Search on name, email, employee code. Returns `hasPassword`/`hasPin`/`isLocked`, never a hash | |
| POST | /admin/users | `user.manage` | Email + password and/or employee code + PIN (else 400 VALIDATION_FAILED from the schema). 400 ROLE_NOT_ASSIGNABLE (unknown, SUPER_ADMIN, HOST), SITE_NOT_FOUND; 409 EMAIL_TAKEN, EMPLOYEE_CODE_TAKEN (codes are one namespace across users and employees) | `ADMIN.USER_CREATED` |
| PUT | /admin/users/:id | `user.manage` | Full replacement of profile, role, sites. Removing the email (or code) removes the password (or PIN) login and revokes sessions; none left → 400 LOGIN_METHOD_REQUIRED. Own role → 409 CANNOT_MODIFY_SELF. No-op when unchanged | `ADMIN.USER_UPDATED` (+ `AUTH.SESSION_REVOKED`) |
| POST | /admin/users/:id/password | `user.manage` | `{ password }` (≥ 10, letter + digit) → 204. 400 PASSWORD_NEEDS_EMAIL. Clears the lockout, revokes sessions (an admin resetting their own keeps the current one) | `ADMIN.USER_PASSWORD_RESET` + `AUTH.SESSION_REVOKED` |
| POST | /admin/users/:id/pin | `user.manage` | `{ pin }` (4–8 digits) → 204. 400 PIN_NEEDS_EMPLOYEE_CODE. Same lockout/session handling | `ADMIN.USER_PIN_RESET` + `AUTH.SESSION_REVOKED` |
| POST | /admin/users/:id/status | `user.manage` | `{ isActive }` → user. Own deactivation → 409 CANNOT_MODIFY_SELF. Deactivating revokes every session (access tokens die at once). No-op when unchanged | `ADMIN.USER_DEACTIVATED` / `ADMIN.USER_REACTIVATED` (+ `AUTH.SESSION_REVOKED`) |
| POST | /admin/users/:id/unlock | `user.manage` | → 204; `failed_login_count = 0`, `locked_until = null` | `ADMIN.USER_UNLOCKED` |
| GET | /admin/roles | `user.manage` | Assignable roles (no SUPER_ADMIN, no HOST) | |
| GET | /admin/sites | `user.manage` or `org.manage` | Active sites `{ id, code, name }[]` | |
| GET | /admin/employees?search=&siteId=&active= | `org.manage` | Full phone (admins). `canLogin` = active linked login with a PIN | |
| POST | /admin/employees | `org.manage` | Code upper-cased, immutable. With `pin`, also creates the HOST login (code, role HOST, `site_ids = [siteId]`, `employee_id`) in the same tx. 400 SITE_NOT_FOUND, MANAGER_NOT_FOUND; 409 EMPLOYEE_CODE_TAKEN | `ADMIN.EMPLOYEE_CREATED` (+ `ADMIN.USER_CREATED`) |
| PUT | /admin/employees/:id | `org.manage` | No code in the body. A site or name change follows to the linked login (HOST: sites = [new site]). Manager: another employee of the tenant (400 MANAGER_NOT_FOUND), no reporting loop (400 MANAGER_CYCLE) | `ADMIN.EMPLOYEE_UPDATED` (+ `ADMIN.USER_UPDATED`) |
| POST | /admin/employees/:id/pin | `org.manage` | → 204. Creates the HOST login if missing, else sets the PIN, re-enables the login, clears the lockout, revokes sessions. 409 EMPLOYEE_INACTIVE, EMPLOYEE_CODE_TAKEN | `ADMIN.USER_CREATED` or `ADMIN.USER_PIN_RESET` (+ `AUTH.SESSION_REVOKED`) |
| POST | /admin/employees/:id/status | `org.manage` | `{ isActive }` → employee. Moves the linked login with it (deactivation revokes sessions; the host leaves the `GET /employees` picker, which lists active employees only). The admin's own login → 409 CANNOT_MODIFY_SELF | `ADMIN.EMPLOYEE_(DE/RE)ACTIVATED` + `ADMIN.USER_(DE/RE)ACTIVATED` (+ `AUTH.SESSION_REVOKED`) |

- Audit `changes` hold field names plus non-personal values only: `roleCode` from→to, `siteCount`, `isActive`, `employeeCode`, `passwordLoginEnabled`/`pinLoginEnabled`, employee `code`/`siteId`/`managerId`. Name, email, phone, department and the site list are recorded as `"[changed]"`; a password or PIN only as `"[redacted]"` ("was reset"). Entity labels are `User <code>` / `User (<ROLE>)` / `Employee <code>`.
- New secrets use the login's argon2id parameters (`PasswordHasher`, ADR-025); session revocation is `AuthService.revokeUserSessions(tx, …)`, in the caller's transaction.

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
| POST | /admin/employees/import | `org.manage` | `{ mode: create\|upsert, dryRun, rows }` → `EmployeeImportResult` (200 also with row errors). ≤ 2000 rows (400 IMPORT_TOO_LARGE); ≤ 500 rows with a PIN (400 IMPORT_TOO_MANY_PINS, `details { max, found }`, dry run too). Per-row checks: schema, duplicate code in the file, site exists + active, create vs existing code, code held by another login, manager in DB or file, no manager loop. Apply: all rows in ONE transaction or none; upsert keeps stored values for empty optional cells and re-activates; `pin` creates the HOST login or resets its PIN (sessions revoked) | ONE `ADMIN.EMPLOYEES_IMPORTED`, `meta` = mode + counts only |

- Inactive sites and gates: `GET /gates` lists active gates at active sites only; `GET /admin/sites` and `/me` sites list active sites only. An `x-gate-id` naming an inactive gate (or a gate of an inactive site) of the user's sites is accepted by JwtAuthGuard WITHOUT recording a location, so the device can still load `GET /gates` and check out; `POST /visits` then answers 409 GATE_INACTIVE. A gate outside the user's sites is still 403 GATE_NOT_ALLOWED.
- Site/gate writes run under a per-tenant advisory lock (`eg.org:<tenant>`), so "last active" checks cannot race. Audit `changes`: codes, names, time zone, isActive; the site address only as `"[changed]"`. Labels `Site <code>`, `Gate <site>/<code>`, `Role <code>`, `Employee import (<mode>)`.
- Role permissions are read from the database on every request (the JWT carries user, tenant, session and role code only), so a role change is enforced on the user's next API call; the web's `/me` copy refreshes on the next token refresh (≤ 15 min) or login.
- Import performance (ADR-027): validation + writes of 2000 rows take ~1–2 s; each PIN costs one argon2id hash at the login parameters (~34 ms CPU), hashed before the transaction with at most 2 in flight (so logins and check-ins keep CPU). At most 500 PIN rows per file: worst case ≈ 19 s on one unloaded vCPU (measured 22 s on a fully loaded 4-core laptop). nginx gives this route a 180 s read timeout.
- JSON request bodies are accepted up to 3 MB (`JSON_BODY_LIMIT`, app.setup.ts) for the import (the web accepts CSV files up to 2 MB).

Permission catalogue (MVP): `visit.checkin, visit.checkout, visit.override, visit.edit, visit.view, visit.view_all_sites, approval.decide, report.view, report.export, watchlist.manage, org.manage, user.manage, config.manage, audit.view, audit.export`. System roles: `SUPER_ADMIN, ADMIN, SECURITY_ADMIN, GUARD, HOST, AUDITOR`. Custom roles are allowed.

---

## 9. Screens

| Role | Screen | Notes |
|---|---|---|
| All | Login | Password, or employee code + PIN |
| Guard | **Check-in** | `FlowRunner` follows the configured steps; large touch targets |
| Guard | **Check-out** | Always-on QR scanner, manual search fallback |
| Guard | **Inside now** | Live; overstay highlighted; pending approvals with countdown + "Call host" |
| Guard | Today's log | Status filters |
| Host | **Ring screen** | Full-screen incoming visitor, Approve / Reject |
| Host | My visitors · Notification setup (install + allow + test) | |
| Admin | Dashboard | Today's counts, 7-day chart, host push-readiness |
| Admin | **Config Studio** | General settings (generated from the registry, with inheritance badges) · Visitor types · **Form Builder** (drag fields, rules, preview, draft/publish) · **Check-in Flow editor** · **Approval Policies** (rule builder + chain) · **Notification Rules** (ladder editor) · Channels · Templates · Lookup lists · Labels & languages · **Badge Designer** · Roles & permissions · Presets / import / export · History & rollback |
| Admin | Sites & gates · Users · Employees (CSV import) · Watchlist · Reports | |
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
| **Offline shell** | Workbox precaches the app shell; it opens instantly and shows an **offline banner** when there is no network |
| **Runtime caching** | Config snapshot, labels, lookups, host list: stale-while-revalidate. API data: network-first. **Visitor photos and ID images are never cached by the service worker** (privacy) |
| **Offline check-out queue** | If the network drops, QR check-outs go into an IndexedDB queue and sync automatically (Background Sync where supported, else retry on reconnect); the guard sees "3 pending sync". Offline *check-in* is Phase 3 |
| **Emergency list offline** | The "Inside now" list is kept in memory and IndexedDB so an evacuation list can be shown/printed even if the server is unreachable; cleared on logout |
| **Updates** | New version detected → "Update available: Reload" prompt (no forced reload mid check-in); guard tablets auto-apply when idle |
| **Push notifications** | Service worker handles `push` (title, body, visitor photo fetched with auth when the app opens), notification **actions** (Approve / Reject), `notificationclick` → focus or open the right screen |
| **App badge** | Badging API shows the pending-approval count on the host's app icon |
| **Device APIs** | Camera (`getUserMedia`), QR scanning, Vibration, Wake Lock, Screen Orientation, Web Share (share a visitor pass), Print |
| **Quality gates** | Lighthouse PWA installability + performance + accessibility checks in the test suite; tested on Android Chrome, iOS Safari (Home Screen), desktop Chrome/Edge |

---

## 10. Security & compliance

| Concern | Control |
|---|---|
| Authentication | argon2id for passwords and PINs; PIN lockout after 5 tries; JWT 15 min + rotating refresh cookie (httpOnly, Secure, SameSite=Strict); login rate-limit |
| Authorisation | Permission guard per route + site scoping + tenant scoping in the data layer; field visibility per role applied server-side |
| ID numbers | Never stored in full: masked + HMAC-SHA256 for watchlist matching |
| Photos | Outside the web root; authenticated streaming; EXIF stripped; retention purge |
| Push payloads | Encrypted end-to-end by the Web Push protocol; minimal data (name, type, gate, visit id); the photo is loaded from the authenticated API, not sent in the payload |
| Channel secrets | Encrypted at rest (AES-256-GCM, key in `.env`); never returned by the API |
| Config | Zod-validated; rules evaluated by json-logic (no code execution); every change versioned and audited |
| Consent (DPDP) | Configurable text; a hash of the exact text + timestamp stored per visit |
| QR / approval | Random 128-bit QR token, invalid after check-out; approvals only by an authenticated approver |
| Transport | HTTPS (also needed for camera + push); HSTS; strict CORS |
| Backups | Nightly `pg_dump` + uploads rsync; 14 days |
| Audit | Complete, tamper-evident audit trail: see section 11 |

---

## 11. Audit trail

**Goal:** for any visitor, visit, user or setting, we can answer **who did what, when, from where, on which gate/device, what exactly changed and why**. Nobody, not even an admin, can silently edit or delete that history.

### 11.1 What is audited

| Category | Events (examples) |
|---|---|
| `AUTH` | Login success/failure, PIN lockout, logout, token refresh, password/PIN reset by admin, session revoked |
| `VISIT` | Check-in submitted, each step completed (photo captured, ID captured, consent given), status change, badge printed / **re-printed**, check-out (scan or manual), auto check-out, overstay flagged, **guard override with reason**, visit edited after the fact |
| `APPROVAL` | Requested, notification sent per channel, viewed/opened by approver, approved/rejected (with device), escalated to next step, timed out |
| `WATCHLIST` | Hit (ALERT/BLOCK) at check-in, entry added/edited/removed |
| `DATA_ACCESS` | Viewing a visitor's photo or ID image, opening a visit's details, searching visitors, **every report export** (filters + row count) |
| `CONFIG` | Every config key change (scope + before/after), form/flow/policy draft saved, **published**, **rolled back**, preset applied, bundle imported/exported, channel enabled/credentials changed (secret values never logged) |
| `ADMIN` | Users, roles, permissions, sites, gates, employees (incl. CSV import summary), lookup lists, labels |
| `NOTIFY` | Push/SMS/etc. sent, delivered, failed (with error), device subscription added/removed |
| `SYSTEM` | Scheduled jobs: retention purge (counts), anonymisation, escalations fired, audit chain verification result, app start/version |
| `SECURITY` | Permission denied (403), cross-tenant/site access attempt, invalid QR/approval token, rate-limit hit |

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
- `AuditService.record(tx, event)` inside the caller's transaction; `recordOutcome(event)` in its own short transaction for refusals/failures whose business transaction rolls back (403, failed login, rate limit); `recordAccess(event)` queued and flushed every 2 s (or at 200 rows), one transaction per tenant; `verifyChain(tenantId)` + `latestCheckpoint()`.
- Append: `pg_advisory_xact_lock(hashtextextended('eg.audit:' || tenant_id, 0))`, then the chain head (last `seq`, `hash`) and the DB clock (`clock_timestamp()` truncated to ms) are read under the lock, so `at` never decreases along the chain.
- Hashed record: `tenantId, seq (decimal string), at (ISO-8601 ms UTC), requestId, actorType, actorUserId, actorName, actorRole, siteId, gateId, ip, userAgent, deviceId, category, action, entity, entityId, entityLabel, outcome, reason, changes, meta`, every field present (null when empty). Canonical JSON = sorted keys, no whitespace, Dates → ISO, bigints → strings (`packages/shared/src/audit/canonical-json.ts`, so the web app can recompute it). `hash = sha256_hex(prev_hash ‖ canonical_json)`, with an empty prefix at seq 1.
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

- Demo accounts: admin, guard, and 3 hosts (employee code + PIN). Credentials are in the README.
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
| 1 | Monorepo, Docker, Prisma schema, auth (password + PIN), roles/permissions, **audit core** (context, append-only table, hash chain, auto-diff), seed | Login as each role; logins visible in the audit log |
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
