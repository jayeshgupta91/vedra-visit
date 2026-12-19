# Vedra Visit (Entry Gate): Feature catalogue

> **What this file is:** the single place to learn **what the product does today and where each feature lives** (screens, API, config keys, permissions, audit actions, files, status).
> **Keep it current:** when you add, change or remove a feature, update this file **in the same task** (plus SYSTEM_DESIGN, PROGRESS and an ADR as needed; see §10).
> Last generated from code and docs: 2026-12-20. Config-key and permission tables (§7, §8) come from `packages/shared/src/config/registry.ts` and `permissions.ts`; if they disagree with this file, the code wins: fix this file.

| Need | Read |
|---|---|
| How it is built (architecture, data model, API detail, screens) | [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md) |
| Why a choice was made | [DECISIONS.md](DECISIONS.md) (ADRs) |
| Status, what is next | [PROGRESS.md](PROGRESS.md) |
| Coding / comment / naming / API / DB / audit rules | [CONVENTIONS.md](CONVENTIONS.md) |
| Security plan and hardening status | [SECURITY_PLAN.md](SECURITY_PLAN.md) |
| Local environment and commands | [SETUP.md](SETUP.md) |
| Client demo script and accounts | [DEMO_SCRIPT.md](DEMO_SCRIPT.md) |
| Business plan, packaging | [../PLAN.md](../PLAN.md) |
| Rules for every AI working here | [../CLAUDE.md](../CLAUDE.md), [../AGENTS.md](../AGENTS.md) |

Status legend: **Done** = implemented and tested · **Partial** = works with a stated limit · **In progress** = being built right now · **Planned** = agreed, no code yet.

---

## 1. Product overview

Vedra Visit is a configurable Visitor Management System (VMS) for offices, schools and commercial buildings, by Vedra Tech. Code name Entry Gate (`entrygate`, `@entrygate/*`, `eg_*`); user-facing text says "Vedra Visit".

- **Guard** (gate tablet, `/guard`): checks visitors in and out, prints the visitor pass, sees who is inside.
- **Host** (employee phone PWA, `/host`): gets a push notification, approves or rejects, pre-invites visitors, sees their own visitors.
- **Admin** (desktop, `/admin`): configures everything without code (Config Studio), manages users, sites, gates, reports, audit. **Security admin** runs the gates (watchlist, edits, reports). **Auditor** (`/auditor`) reads the audit trail. **Super admin** is Vedra Tech (all permissions).
- **Visit lifecycle:** optional pre-invite → guard check-in (lookup repeat visitor, form, photo, privacy notice) → approval (host push / auto / policy chain / override) → pass printed (badge + QR) → inside (live list, overstay alerts) → check-out (scan or search, undo window).
- **Tenancy:** multi-tenant (company) → sites (building, own time zone) → gates. Every query is tenant-scoped; users are limited to assigned sites (`visit.view_all_sites` lifts that).
- **Everything is audited** in an append-only, hash-chained audit trail (same DB transaction as the action).
- Stack: NestJS 12 + Prisma 7 + PostgreSQL (`apps/api`), React 19 + Ant Design 6 PWA (`apps/web`), shared Zod contracts/registry/permissions (`packages/shared`). Live at https://visit.vedratech.com (deploy only on the owner's go).

---

## 2. Roles and areas

Roles are rows in `roles` per tenant; permissions below are the **seeded defaults** (`DEFAULT_ROLE_PERMISSIONS`); admins can edit them and create custom roles (`/admin/roles`). Locked system roles cannot be edited (`LOCKED_ROLE_CODES`).

| Role | Lands on | Screens | Default permissions |
|---|---|---|---|
| `SUPER_ADMIN` | `/admin` | everything | all |
| `ADMIN` | `/admin` (an admin who is also a host defaults to `/host`, ADR-044) | all admin screens, gate group, host area | all |
| `SECURITY_ADMIN` | `/admin` | Dashboard, Watchlist, Reports, Audit, Gate group (Inside now, Today's log, Check-in), invites | `visit.checkin`, `visit.checkout`, `visit.override`, `visit.edit`, `visit.view`, `visit.view_all_sites`, `report.view`, `report.export`, `watchlist.manage`, `audit.view`, `invite.create`, `invite.manage`, `visitor.mobile_view` |
| `GUARD` | `/guard` | Home, Check-in, Check-out, Expected, Inside now, Today's log, visit pass | `visit.checkin`, `visit.checkout`, `visit.view` (no full mobile numbers) |
| `HOST` | `/host` | My visitors, Approvals, Invites, Settings | `approval.decide`, `invite.create`, `visitor.mobile_view` |
| `AUDITOR` | `/auditor` | Audit log, Visit timeline, Integrity, Jobs, User activity | `audit.view`, `audit.export`, `visitor.mobile_view` |

Area rules (`apps/web/src/auth/roles.ts`, `lastArea.ts`, `RememberArea.tsx`, `app/routes.tsx`): an area opens if the user has any of its permissions; every page is also wrapped in `<RequirePermission>`; the API checks again. The **last area used is remembered per user per device** (`eg.area.v1.<userId>` in localStorage, ADR-044) and the app reopens there.

---

## 3. Feature catalogue

Conventions in the tables: **Web** = route / main file under `apps/web/src`; **API** = `METHOD path` (module under `apps/api/src/modules`); paths are under `/api/v1`. "Audit" lists the audit actions written (catalogue in `packages/shared/src/enums.ts`).

### 3.1 Gate / guard

| # | Feature | What it does | Who | Web | API (module) | Config | Permission | Audit | Status |
|---|---|---|---|---|---|---|---|---|---|
| G1 | **Check-in flow** | Config-driven steps (lookup, form, photo, notice, review) run by the FlowRunner; creates the visit; auto-approves, requests approval, or blocks by watchlist. | Guard | `/guard/check-in`; `pages/guard/CheckInPage.tsx`, `pages/guard/checkin/*`, `features/studio/flowModel.ts` | `POST /visits`; `GET /checkin-flow`; `GET /visitor-types`; `GET /gates` (visits, config-studio, visitor-types, org) | `visit.requiresApproval`, `visit.photoRequired`, `visit.consentCheckbox`, flows + forms (Config Studio) | `visit.checkin` | `VISIT.CHECKED_IN`, `VISIT.APPROVAL_REQUESTED`, `VISIT.BLOCKED`, `WATCHLIST.MATCHED` | Done |
| G2 | **Repeat-visitor lookup + photo reuse** | Look a visitor up by the configured identifier (default mobile); fills the form, offers the previous photo. | Guard | check-in step "lookup" | `GET /visitors/lookup` (visitors) | `visitor.identifier` (MOBILE / EMAIL / ID_NUMBER / CUSTOM, ADR-024) | `visit.checkin` | `DATA_ACCESS.VISIT_VIEWED` (de-duplicated 10 min, ADR-043) | Done |
| G3 | **Photo capture and upload** | In-app camera; server re-encodes to JPEG (640 px, EXIF removed); only JPEG/PNG/WebP accepted (HEIC refused); decompression-bomb limits. | Guard | check-in photo step | `POST /files`, `GET /files/:id` (files) | `visit.photoRequired`, `retention.imageDays` | `visit.checkin` | `VISIT.PHOTO_UPLOADED`, `DATA_ACCESS.PHOTO_VIEWED`, `SECURITY.UPLOAD_BLOCKED` | Done |
| G4 | **Privacy notice (consent)** | Shows the consent text as a "Privacy notice"; tick box is optional. The visit always stores the notice hash and time (DPDP record). With the tick off, continuing counts as accepting (ADR-048). | Guard | `pages/guard/checkin/steps.tsx` (`ConsentCard`), `checkinFlow.canProceed` | none new (contract still sends `consent: true`) | `visit.consentCheckbox` (default **false**, TENANT/SITE/GATE) | `visit.checkin` | (part of `VISIT.CHECKED_IN`) | Done. Limit: with the default, the record proves the notice was shown, not active agreement |
| G5 | **Visitor pass (badge)** | Printable pass: photo, name, host, **in time**, badge number, QR, optional two **signature lines** (visitor, employee). Print CSS: A6 width, scaled to fill the top half of an A4 sheet (`@page`). Badge number from a format. | Guard | `/guard/visit/:visitId`; `features/visit/BadgeCard.tsx`, `features/badge.css`; `pages/guard/VisitStatusPage.tsx` | `GET /visits/:id`, `GET /badge-template` (visits, config-studio) | `badge.signatureLines` (default on), `badge.numberFormat`, badge templates (Config Studio) | `visit.checkin` | (reads: `DATA_ACCESS.VISIT_VIEWED`) | Done. Limit: the printed pass is the fixed `BadgeCard`; the Config Studio badge designer edits the template record/preview, not yet every printed element |
| G6 | **Reprint pass** | "Reprint pass" button on Inside now opens the visit's pass screen to print again. Only users with `visit.checkin` see it (the pass/QR is served only to them). | Guard | `pages/guard/InsideNowPage.tsx` (label `inside.reprint`) | `GET /visits/:id` | none | `visit.checkin` | none | Done |
| G7 | **Check-out** | Scan the badge QR or search by name/number; "both options first, camera starts on tap"; also check out straight from the Inside list (tap twice). | Guard | `/guard/check-out`; `pages/guard/CheckOutPage.tsx` | `POST /visits/checkout` (visits) | `visit.checkoutUndoSeconds` | `visit.checkout` | `VISIT.CHECKED_OUT` | Done |
| G8 | **Undo check-out** | Take a check-out back within N seconds; reason required. | Guard | `features/visit/UndoCheckout.tsx` | `POST /visits/:id/checkout/undo` | `visit.checkoutUndoSeconds` (default 120; 0 = off) | `visit.checkout` | `VISIT.CHECKOUT_UNDONE` | Done |
| G9 | **Inside now (live list)** | Who is inside, host, time in, overstay flag; live by SSE (poll fallback); reprint; detail drawer. | Guard, security | `/guard/inside`; `pages/guard/InsideNowPage.tsx`, `features/visit/VisitDetailDrawer.tsx` | `GET /visits/inside`; `GET /events` + `POST /events/ticket` (visits, events) | `live.sseEnabled`, `live.pollSeconds`, `visit.maxDurationMinutes`, `visit.overstayGraceMinutes` | `visit.view` | `DATA_ACCESS.VISIT_VIEWED` | Done |
| G10 | **Today's log** | All visits of today with status; detail drawer. | Guard | `/guard/log`; `pages/guard/TodayLogPage.tsx` | `GET /visits` (visits) | none | `visit.view` | `DATA_ACCESS.VISIT_VIEWED` | Done |
| G11 | **Expected today (invites)** | List of pre-registered people expected today; check one in with data pre-filled; invite is used within an arrival window. | Guard | `/guard/expected`; `pages/guard/ExpectedPage.tsx`, `ExpectedTile.tsx` | `GET /visits/expected` | `invite.arrivalEarlyMinutes`, `invite.arrivalLateMinutes` | `visit.checkin` | `INVITE.COMPLETED` | Done |
| G12 | **Pending approval screen + "Call host"** | Guard waits on the visit; after N seconds a "Call host" button (host phone) appears; shows watchlist ALERT. | Guard | `features/gate/CallHostPrompt.tsx`, `VisitStatusPage.tsx` | `GET /visits/pending`, `GET /visits/:id` | `approval.callHostAfterSeconds` (default 60) | `visit.view` | none | Done |
| G13 | **Override (admit without approval)** | Let a visitor in when approval is pending or timed out; reason required. Not granted to guards by default. | Security admin, admin | VisitStatusPage action | `POST /visits/:id/override` | `approval.defaultTimeoutMinutes` | `visit.override` | `VISIT.OVERRIDDEN` | Done |
| G14 | **Offline handling** | Offline check-out queue (IndexedDB, retried on reconnect, keeps the real time within `visit.offlineCheckoutMaxHours`); offline "evacuation" list of people inside; clear messages for offline/timeouts. | Guard | `features/OfflineEvacuation.tsx`, `EmergencyList.tsx`, `api/client.ts`, `sw.ts` | `POST /visits/checkout` | `visit.offlineCheckoutMaxHours` (24) | `visit.checkout` | `VISIT.CHECKED_OUT` | Partial. Offline check-out and the evacuation list only; check-in needs the server (approval, badge numbers; ADR-028, ADR-031). Not verified in a real browser in this review |
| G15 | **Host confirms meeting ("Met host")** | See §4 (planned). | Host, guard | – | – | – | – | – | **Planned** |

### 3.2 Host

| # | Feature | What it does | Web | API (module) | Config | Permission | Audit | Status |
|---|---|---|---|---|---|---|---|---|
| H1 | **My visitors** | The host's own visitors (waiting, inside, done), with visitor mobile in full (`visitor.mobile_view`). | `/host`; `pages/host/MyVisitorsPage.tsx` | `GET /visits/mine` (visits) | none | `approval.decide` | `DATA_ACCESS.VISIT_VIEWED` | Done |
| H2 | **Approvals** | Approve or reject a waiting visitor from the app or from the push notification; multi-step chains and delegation by policy. | `/host/approvals`; `pages/host/ApprovalsPage.tsx`, `features/approvals/*`, `features/ring/*` | `GET /approvals/mine`, `GET /approvals/visit/:visitId`, `POST /approvals/:visitId/decision` (visits; `approval-chain.service.ts`) | `approval.*`, approval policies (§3.3) | `approval.decide` | `APPROVAL.APPROVED/REJECTED/STEP_APPROVED/AUTO_APPROVED/AUTO_REJECTED/TIMED_OUT/ESCALATED/CANCELLED` | Done |
| H3 | **Invites (pre-registration)** | Host pre-registers visitors (one or several people, date/time) so the gate expects them; edit, cancel an invite or one person; auto-approve on arrival (optional). No public self-fill link (ADR-038). | `/host/invites`, `/host/invites/new`; `pages/host/MyInvitesPage.tsx`, `NewInvitePage.tsx`, `features/invites/*` | `POST /invites`, `GET /invites/mine`, `GET /invites/:id`, `PUT /invites/:id`, `POST /invites/:id/cancel`, `POST /invites/:id/visitors/:visitId/cancel` (invites) | `invite.enabled`, `invite.autoApprove`, `invite.maxDaysAhead`, `invite.maxVisitorsPerInvite`, `invite.arrivalEarlyMinutes`, `invite.arrivalLateMinutes` | `invite.create` | `INVITE.CREATED/UPDATED/CANCELLED/VISITOR_CANCELLED/COMPLETED/EXPIRED` | Done |
| H4 | **Push notifications + inbox** | Web Push (VAPID) subscription per device (max 10), in-app notification inbox, test push, readiness check for admins. | `pages/host/HostSettingsPage.tsx`, `features/push/*`, `features/notifications/*`, `sw.ts` | `GET /push/public-key`, `GET/POST/DELETE /push/subscriptions`, `POST /push/test`, `GET /notifications`, `POST /notifications/read-all`, `POST /notifications/:id/read`, `GET /admin/push/readiness` (notifications) | `notify.retentionDays`; env `VAPID_*` | any signed-in user | `NOTIFY.DEVICE_SUBSCRIBED/UNSUBSCRIBED/TEST_REQUESTED/MARKED_READ/SENT/FAILED` | Done. Limit: iPhone needs the app installed to the Home Screen; push only works over HTTPS |
| H5 | **Host sees full visitor mobile** | Hosts, admins, security, auditors see complete visitor mobile numbers; guards do not. | host/admin screens, reports | `apps/api/src/common/privacy/pii.ts` (`visits.service.ts`, `reports.service.ts`) | none | `visitor.mobile_view` | none | **In progress** (ADR-049; code uncommitted in the working tree, ADR-049 text not yet in DECISIONS.md at the time of writing) |
| H6 | **Host confirms meeting** | See §4. | `/host` My visitors | – | – | – | – | **Planned** |

### 3.3 Admin and Config Studio (`/admin`)

Config Studio is one page, `/admin/config` (`pages/admin/ConfigStudioPage.tsx`, `features/studio/*`, `features/admin7/*`), permission `config.manage`. Tabs: Settings, Visitor types (form builder), Flows, Badge, Lookups, Labels, History, Approval policies, Notifications, Presets.

| # | Feature | What it does | Web | API (module) | Config | Permission | Audit | Status |
|---|---|---|---|---|---|---|---|---|
| A1 | **Settings (config registry UI)** | Settings pages generated from the registry (label, help, widget); scope picker (tenant / site / gate / visitor type / role); reset to inherited. | `features/studio/SettingsTab.tsx`, `SettingInput.tsx`, `ScopePicker.tsx` | `GET /config/snapshot`; `GET /admin/config`, `GET /admin/config/history`, `PUT /admin/config/:key`, `POST /admin/config/:key/reset` (config) | all keys (§7) | `config.manage` | `CONFIG.SETTING_CHANGED`, `CONFIG.SETTING_RESET` | Done |
| A2 | **Config history and rollback** | Per-key history; roll a change back. | `features/studio/HistoryTab.tsx` | `POST /admin/config/rollback` (config-studio) | – | `config.manage` | `CONFIG.ROLLED_BACK` | Done |
| A3 | **Visitor types + form builder** | Create types (colour, approval, max stay, retention); build forms with field types and json-logic show/require rules; draft → publish with versions. | `features/studio/VisitorTypesTab.tsx`, `features/admin/FormBuilder.tsx`, `RuleBuilder.tsx` | `GET/POST/PUT /admin/visitor-types`, `PUT /admin/visitor-types/:id/form`; `GET/PUT/DELETE /admin/forms/:typeId[/draft]`, `POST /admin/forms/:typeId/publish`, `GET /admin/forms/:typeId/versions`; `POST /admin/rules/test` (visitor-types, config-studio, config) | `retention.*` per type | `config.manage` | `CONFIG.VISITOR_TYPE_CREATED/UPDATED`, `CONFIG.FORM_DRAFT_SAVED/DISCARDED`, `CONFIG.FORM_PUBLISHED` | Done |
| A4 | **Check-in flows** | Ordered steps per visitor type/site; draft → publish; activate/deactivate. | `features/studio/FlowsTab.tsx` | `/admin/checkin-flows` (list, create, `PUT :id/draft`, `DELETE :id/draft`, `POST :id/publish`, `POST :id/status`, `GET :id/versions`) | – | `config.manage` | `CONFIG.FLOW_*` | Done |
| A5 | **Badge templates** | Templates (logo, colours, fields, QR), default and activate. | `features/studio/BadgeTab.tsx`, `BadgePreview.tsx` | `/admin/badge-templates` (CRUD, `POST :id/default`, `POST :id/status`); `GET /badge-template` | `badge.*`, `branding.*` | `config.manage` | `CONFIG.BADGE_TEMPLATE_*` | Partial (see G5) |
| A6 | **Lookup lists** | Dropdown value lists used by forms (departments, purposes…). | `features/studio/LookupsTab.tsx` | `/admin/lookups` (+ `/:id`, `/:id/items`, `/:id/items/:itemId`) | – | `config.manage` | `CONFIG.LOOKUP_*` | Done |
| A7 | **Labels (en + hi)** | Override any UI text per language. | `features/studio/LabelsTab.tsx`, `i18n/*` | `GET/PUT /admin/labels`, `DELETE /admin/labels/:locale/:key` | `i18n.*` | `config.manage` | `CONFIG.LABEL_SET/LABEL_RESET` | Done |
| A8 | **Approval policies** | Rule-based, multi-step approval chains (approvers: host, manager, role, user), timeouts, auto approve/reject; link a policy to a visitor type; versions. | `features/admin7/ApprovalPoliciesTab.tsx`, `PolicyEditorDrawer.tsx` | `/admin/approval-policies` (list, create, `PUT :id`, `POST :id/status`, `GET :id/versions`); `PUT /admin/visitor-types/:id/approval-policy` | `approval.policyId`, `approval.fallbackApprover`, `approval.defaultTimeoutMinutes` | `config.manage` | `CONFIG.POLICY_*`, `CONFIG.VISITOR_TYPE_POLICY_LINKED` | Done |
| A9 | **Notification rules, templates, channels** | Per event (`VISITOR_ARRIVED`, `APPROVAL_REQUESTED`, `APPROVAL_DECIDED`, `VISITOR_CHECKED_OUT`, `OVERSTAY`, `WATCHLIST_HIT`, `APPROVAL_TIMEOUT`, `DAILY_SUMMARY`): who, which channel, escalation ladder, templates. Channels: push + in-app (no WhatsApp/email in MVP, ADR-004). | `features/admin7/NotificationsTab.tsx`, `NotificationRulesPanel.tsx`, `TemplatesPanel.tsx`, `ChannelsPanel.tsx` | `/admin/notification-rules`, `/admin/notification-templates`, `/admin/channels` (notifications) | `integrations.webhookSigningSecret` (Phase 3) | `config.manage` | `CONFIG.NOTIFICATION_RULE_*`, `CONFIG.NOTIFICATION_TEMPLATE_*`, `CONFIG.CHANNEL_UPDATED` | Done |
| A10 | **Presets and config bundles** | One-click presets (office, factory, hospital); export/import the whole configuration as JSON with a dry-run plan. | `features/admin7/PresetsTab.tsx`, `BundlePlanView.tsx` | `GET /admin/config/export`, `POST /admin/config/import`; `GET /admin/presets`, `POST /admin/presets/:code/apply` (bundles) | – | `config.manage` | `CONFIG.BUNDLE_EXPORTED/IMPORTED`, `CONFIG.PRESET_APPLIED` | Done |
| A11 | **Visitor identifier setting** | Choose what identifies a returning visitor. | `features/admin/VisitorIdentifierSettings.tsx` | `GET /settings/visitor-identifier`, `PUT /admin/settings/visitor-identifier` (settings) | `visitor.identifier` | `config.manage` | `CONFIG.VISITOR_IDENTIFIER_CHANGED` | Done |
| A12 | **Users and hosts (one screen)** | Staff logins and employees (hosts): create, edit, roles, sites, password reset, activate/deactivate, unlock. Login by email or mobile + password; no PIN (ADR-041). | `/admin/users`; `pages/admin/UsersPage.tsx`, `features/admin/users/*` | `GET/POST /admin/users`, `PUT /admin/users/:id`, `POST …/:id/password|status|unlock`, `GET /admin/roles`, `GET /admin/sites`, `GET /employees` (admin-users, org) | `auth.password.minLength` | `user.manage` | `ADMIN.USER_*`, `ADMIN.EMPLOYEE_*` | Done. Limit: lists capped at 500, no cursor |
| A13 | **Employee CSV import** | Wizard: dry run, errors-only filter, apply all-or-nothing; ≤ 2000 rows, ≤ 500 password rows. | `features/admin/import/*` | `POST /admin/employees/import` (org-admin) | – | `user.manage` | `ADMIN.EMPLOYEES_IMPORTED` | Done |
| A14 | **Roles and permissions** | Custom roles from the permission catalogue; locked system roles; no privilege escalation (cannot grant what you lack). | `/admin/roles`; `pages/admin/RolesPage.tsx`, `features/admin/roles/*` | `GET /admin/roles/all`, `GET /admin/permissions`, `POST /admin/roles`, `PUT/DELETE /admin/roles/:id` (org-admin) | – | `user.manage` | `ADMIN.ROLE_CREATED/UPDATED/DELETED`, `SECURITY.PERMISSION_DENIED` | Done. Changes apply within 15 min or at next login |
| A15 | **Sites and gates** | Site/gate tree with add, edit, deactivate/reactivate; inactive gates hidden and refused at check-in (409 `GATE_INACTIVE`). | `/admin/sites`; `pages/admin/SitesPage.tsx`, `features/admin/org/*` | `GET /admin/sites/tree`, `POST/PUT /admin/sites[/:id]`, `POST /admin/sites/:id/status`, `POST /admin/sites/:siteId/gates`, `PUT /admin/gates/:id`, `POST /admin/gates/:id/status` (org-admin) | – | `org.manage` | `ADMIN.SITE_*`, `ADMIN.GATE_*` | Done |
| A16 | **Invites admin list** | All invites of the organisation; create/edit/cancel for any host. | `/admin/invites`; `pages/admin/InvitesPage.tsx` | `GET /invites` + invite routes (invites) | `invite.*` | `invite.manage` | `INVITE.*` | Done |
| A17 | **Background jobs** | List scheduled tasks and run on demand: overstay scan, audit verify, retention purge, visit anonymise, audit archive, invite expiry. DB-backed scheduler (no Redis). | `/admin/jobs`, `/auditor/jobs`; `pages/admin/JobsPage.tsx`, `features/admin7/JobsView.tsx` | `GET /admin/jobs`, `POST /admin/jobs/:type/run` (scheduler); `GET /admin/audit-archives` (maintenance) | `maintenance.nightlyHour` | `config.manage` or `audit.view` | `SYSTEM.JOB_REQUESTED`, `SYSTEM.JOB_FAILED`, `SYSTEM.*` | Done |

### 3.4 Reports and dashboard

| # | Feature | What it does | Web | API (module) | Config | Permission | Audit | Status |
|---|---|---|---|---|---|---|---|---|
| R1 | **Dashboard (today)** | Today's counts: inside, checked in/out, pending, overstay, by type. | `/admin`; `pages/admin/DashboardPage.tsx` | `GET /dashboard/today` (reports) | – | `visit.view` / `report.view` | none | Done |
| R2 | **Reports** | Summary for a date range (max 366 days): total visits, unique visitors, average duration, by type, by day, by hour, top hosts; visitor register table. | `/admin/reports`; `pages/admin/ReportsPage.tsx` | `GET /reports/summary` (reports) | – | `report.view` | none | Done |
| R3 | **Excel/CSV export** | Streamed visitor-register export (batches, one heavy job per tenant). Mobile numbers full only with `visitor.mobile_view` (in progress, H5). | Reports page Export | `GET /reports/export` | – | `report.export` | `DATA_ACCESS.REPORT_EXPORTED` | Done |
| R4 | **Saved reports** | Save and reuse report filters. | `features/admin7/SavedReportsBar.tsx` | `GET/POST /reports/saved`, `PUT/DELETE /reports/saved/:id` | – | `report.view` | `ADMIN.SAVED_REPORT_*` | Done |
| R5 | **Met-host column in reports** | See §4. | – | – | – | – | – | Planned |

### 3.5 Audit

| # | Feature | What it does | Web | API (module) | Config | Permission | Audit | Status |
|---|---|---|---|---|---|---|---|---|
| U1 | **Audit log viewer** | Search/filter the append-only trail; never shows personal data values. | `/admin/audit`, `/auditor`; `pages/admin/AuditPage.tsx`, `pages/auditor/AuditLogPage.tsx`, `features/audit/*` | `GET /audit/logs` (audit) | – | `audit.view` | `DATA_ACCESS.AUDIT_TRAIL_VIEWED` | Done |
| U2 | **Visit timeline / entity history** | Everything that happened to one visit or entity. | `/auditor/timeline`; `VisitTimelinePage.tsx`; history tabs | `GET /audit/entity/:entity/:id` | – | `audit.view` | `DATA_ACCESS.AUDIT_TRAIL_VIEWED` | Done |
| U3 | **Integrity check** | Verify the hash chain; nightly job; checkpoints. Append-only enforced by DB triggers and role grants. | `/admin/integrity`, `/auditor/integrity`; `pages/admin/IntegrityPage.tsx` | `GET /audit/integrity`, `POST /audit/integrity/verify` (3 runs/min per tenant) | `maintenance.nightlyHour` | `audit.view` | `SYSTEM.AUDIT_CHAIN_VERIFIED` | Done. Limit: no alert yet when a BROKEN chain is found (`TODO(step-5)` in audit.service) |
| U4 | **Audit export** | CSV/XLSX of the trail (formula-injection safe; max 366 days). | export modal `features/audit/AuditExportModal.tsx` | `GET /audit/export` | – | `audit.export` | `DATA_ACCESS.AUDIT_EXPORTED` | Done |
| U5 | **User activity** | What one user did. | `/admin/activity`, `/auditor/activity`; `UserActivityPage.tsx` | `GET /audit/logs` filtered | – | `audit.view` | – | Done |
| U6 | **Retention and archive** | Nightly: purge old photos, anonymise old visits, archive old audit records to a signed file. | – | scheduler jobs; `GET /admin/audit-archives` | `retention.imageDays`, `retention.visitAnonymiseDays`, `audit.retentionDays`, `notify.retentionDays` | – | `SYSTEM.RETENTION_PURGED`, `SYSTEM.VISITS_ANONYMISED`, `SYSTEM.AUDIT_ARCHIVED` | Done |

### 3.6 Watchlist and security supervision

| # | Feature | What it does | Web | API (module) | Permission | Audit | Status |
|---|---|---|---|---|---|---|---|
| W1 | **Watchlist** | Entries by mobile or ID number (stored as HMAC + masked): `ALERT` (guard is warned) or `BLOCK` (check-in refused); reason; one active entry per identifier. | `/admin/watchlist`; `pages/admin/WatchlistPage.tsx`, `features/security/*` | `GET/POST /watchlist`, `PUT /watchlist/:id`, `POST /watchlist/:id/status` (watchlist) | `watchlist.manage` | `WATCHLIST.ENTRY_*`, `WATCHLIST.MATCHED` | Done. Limit: `TODO(step-4)` re-check the watchlist when an edit changes the ID number |
| W2 | **Edit visit (supervisor)** | Correct purpose/answers, extend stay +30 min/1 h/2 h; reason required; only changed fields. | `features/visit/VisitDetailDrawer.tsx` (Edit drawer) | `PATCH /visits/:id` (visits) | `visit.edit` | `VISIT.EDITED` | Done. Guard status page has no Edit button |
| W3 | **Overstay + no-show** | Scan flags visits past max duration (+grace); invited people who never come become `NO_SHOW`. | Inside list badges | scheduler `OVERSTAY_SCAN`, `INVITE_EXPIRY` | – | `VISIT.OVERSTAY_FLAGGED`, `VISIT.MARKED_NO_SHOW` | Done |

### 3.7 Auth and sessions

| # | Feature | What it does | API / key files | Config | Audit | Status |
|---|---|---|---|---|---|---|
| S1 | **Login** | One login: email **or** mobile + password (`tenantSlug` only if the email is ambiguous, ADR-015). argon2id; dummy hash keeps timing equal for unknown users. | `POST /auth/login` (auth); `pages/LoginPage.tsx`; `contracts/auth.ts` | `auth.password.minLength` | `AUTH.LOGGED_IN`, `AUTH.LOGIN_FAILED`, `AUTH.PASSWORD_RESET` | Done |
| S2 | **Growing login delay (no lock)** | After `maxAttempts` wrong passwords each further try waits 1 s, 2 s, 4 s … up to `maxDelayMinutes`; a device that has not failed still gets one try, so nobody can lock a guard out; admin unlock resets (ADR-047). Replaces the old 15-minute lock. | `AuthService`; 429 `LOGIN_DELAYED` | `auth.lockout.maxAttempts` (5), `auth.lockout.maxDelayMinutes` (5) | `AUTH.LOGIN_DELAYED`, `AUTH.ACCOUNT_LOCKED`, `ADMIN.USER_UNLOCKED` | Done. Docs elsewhere (SETUP troubleshooting row, older notes) may still say "locked 15 min": outdated |
| S3 | **Sessions** | 15-min access JWT + rotating refresh cookie (httpOnly, Secure, SameSite=Strict, path `/api/v1/auth`) with reuse detection and a grace window (ADR-017, 019); sliding `auth.sessionDays`; **absolute maximum** `auth.sessionMaxDays` (30 days, new guard role 90). Cross-tab refresh single-flight. | `POST /auth/refresh`, `POST /auth/logout`; `api/refreshCoordinator.ts` | `auth.sessionDays` (7), `auth.sessionMaxDays` (30; guard 90 by migration/seed) | `AUTH.TOKEN_REFRESHED` is not audited (ADR-017); `AUTH.LOGGED_OUT`, `AUTH.SESSION_REVOKED`, `SECURITY.REFRESH_TOKEN_REUSED` | Done. Limit: expired refresh tokens are cleaned by a job only partly (see PROGRESS known issues) |
| S4 | **Permission guard** | Global JWT guard (`@Public()` opt-out) then `@RequirePermission`; permissions read from the DB per request; denied calls are audited; inactive gate/site/user are rejected. | `common/auth/*`; `x-gate-id` header | – | `SECURITY.PERMISSION_DENIED`, `SECURITY.CROSS_TENANT_ATTEMPTED` | Done |
| S5 | **Admin sessions** | Admin resets password, deactivates a user: sessions revoked in the same transaction. | `admin-users` | – | `AUTH.SESSION_REVOKED` | Done |

### 3.8 Branding, language, labels, PWA

| # | Feature | What it does | Where | Config | Status |
|---|---|---|---|---|---|
| B1 | **Branding** | App name, logo (same-site path, e.g. `/brand/logo.svg`, no external URLs), primary colour, short name, splash colour; PWA manifest per tenant. | `theme/branding.ts`, `components/BrandMark.tsx`, `GET /pwa/manifest.webmanifest` (pwa) | `branding.appName`, `branding.logoUrl`, `branding.primaryColor`, `branding.shortName`, `branding.backgroundColor` | Done. Limit: no logo upload yet; a tenant logo must be added under `apps/web/public/brand/` |
| B2 | **Themes** | Light, dark, high-contrast (Ant Design tokens). | `theme/*` | – | Done |
| B3 | **Languages en + hi** | Full English and Hindi dictionaries; per-device language switch; defaults and enabled list by config. Newer admin screens (sites, roles, import, watchlist, edit visit) are English with fallback. | `i18n/en.ts`, `hi.ts`, `enScreens.ts`, `admin7.ts` | `i18n.defaultLocale`, `i18n.enabledLocales` | Partial (Hindi gaps on some admin screens) |
| B4 | **Label overrides** | Tenant-level text overrides (A7). | see A7 | – | Done |
| B5 | **PWA** | Installable app, service worker (precache, push handler), idle auto-update (applies when backgrounded or idle, never mid-form, ADR-042), offline pages, icons. | `vite-plugin-pwa`, `sw.ts`, `npm run icons -w @entrygate/web` | `pwa.guardAutoUpdateIdleMinutes` (2) | Done |
| B6 | **Responsive UI** | All screens work at 390 px portrait: sider → drawer, tables → cards. Guard route budget 250 KB gz (currently ~245 KB). | `components/ResponsiveList`, `PageHeader` | – | Done |
| B7 | **Last-area memory and admin+host default** | App reopens on the last area used on this device; users who are admin and host land in Host. | `auth/lastArea.ts`, `RememberArea.tsx`, `roles.ts` (`homePathFor`, `areaFor`) | – | Done (ADR-044) |
| B8 | **UX helpers** | Command palette search, first-run tours, shared empty/error states. | `features/tour/*`, command palette | – | Done (ADR-033) |

### 3.9 Live updates and platform services

| # | Feature | What it does | Where | Config | Status |
|---|---|---|---|---|---|
| P1 | **SSE live stream** | Server-sent events (`config.changed`, visit updates); single-use 30 s ticket (EventSource cannot send headers); max 5 per user, 500 total; heartbeat 25 s. | `POST /events/ticket`, `GET /events` (events); `api/liveStream` in web | `live.sseEnabled`, `live.pollSeconds` | Done |
| P2 | **Config Core** | Typed registry, scoped resolver GATE → SITE → VISITOR_TYPE → ROLE → TENANT → default (ADR-032); sensitive keys encrypted; history; snapshot API. | `packages/shared/src/config/*`, `modules/config` | all keys | Done |
| P3 | **Rules engine** | json-logic with allow-listed operators, depth/size limits; used by forms, flows, policies. | `packages/shared/src/rules`, `POST /admin/rules/test` | – | Done |
| P4 | **Scheduler** | DB-backed task queue (approval timeout, notify ladder step, overstay scan, audit verify, retention purge, anonymise, audit archive, housekeeping, invite expiry). | `modules/scheduler` | `maintenance.nightlyHour` | Done |
| P5 | **Health** | `GET /health` (public; db status). | `modules/health` | – | Done |

### 3.10 Security hardening (SECURITY_PLAN.md, ADR-045/046/047)

Implemented 2026-12-19/20, committed locally, **not deployed**; server files exist but nothing was changed on the server.

| ID | Measure | Where | Status |
|---|---|---|---|
| A1 | Global per-IP (1200/min) and per-user (600/min) rate limit, 429 `RATE_LIMITED` + `Retry-After`, audited once per window (`SECURITY.RATE_LIMITED`); env `RATE_LIMIT_IP_PER_MIN`, `RATE_LIMIT_USER_PER_MIN` | `app.module.ts` guards | Done |
| A2, A8 | Photo decompression-bomb limits, concurrent photo job cap; JPEG/PNG/WebP only | `files/image.ts` | Done |
| A3, A4 | Streamed Excel export; one heavy job per tenant+kind, two per process | `HeavyJobGate`, reports, audit-log, import | Done |
| A5 | Separate limits: login 10/min per IP and per account, refresh 120/min, logout | auth throttler guards | Done |
| A6, A13 | Growing login delay; absolute session lifetime (see S2, S3) | auth | Done |
| A7 | Cross-site refresh/logout refused (`FORBIDDEN_ORIGIN`) | auth controller | Done |
| A9 | Production env refuses weak settings | `common/config/env.ts` | Done |
| A10 | No personal data in 5xx logs | `http-error.filter.ts` | Done |
| A11 | Route-inventory test: only approved routes may be public | `test/route-audit-coverage.int-spec.ts` and public-route test | Done |
| A12 | Max 10 push devices per user | push service | Done |
| A14 | Node request/header timeouts | `main.ts` | Done |
| A15 | Logo from same site only; CSP without `img-src https:` | registry `SameSiteImagePath` | Done |
| A16 | Dependency advisories tracked (exceljs/prisma transitive) | `deploy.sh` warning | Tracked |
| B1–B14 | nginx limits/headers/https redirect/timeouts/body sizes (`nginx-entrygate-*.conf`), `harden-server.sh` (ufw, sshd, fail2ban, unattended-upgrades; dry run first), DB role timeouts 120 s, backup encryption, log rotation, release ownership | `deploy/vps/` | **Partial**: files ready, B1/B5/B6/B9/B10/B11 only run on the owner's go; B12–B14 open; `nginx -t` and browser CSP smoke test not run |

Open owner decisions: shared-server approval for ufw/sshd/fail2ban, provider proxy IP ranges, HSTS `includeSubDomains`, backup destination and key holder (SECURITY_PLAN §5).

### 3.11 Platform and operations

| # | Feature | What it does | Where | Status |
|---|---|---|---|---|
| O1 | **Audit core** | Append-only hash-chained `audit_logs` + checkpoints; write in the same transaction; redaction; dedupe of sensitive reads (10 min); DB triggers + `REVOKE` for the app role. | `modules/audit`, `packages/shared/src/audit` | Done |
| O2 | **Tenant scoping** | `TenantPrismaService` adds `tenant_id` to every query; site scoping through assigned sites. | `common/prisma/*` | Done |
| O3 | **Database and seed** | Prisma 7 + PostgreSQL; `db:setup` creates roles `entrygate_owner` / `entrygate_app`; seed gives the demo tenant, users, 4 visitor types, ~66 visits, watchlist, avatars. | `apps/api/prisma`, `scripts/` | Done |
| O4 | **Deploy** | `deploy/vps/` (setup-server, deploy, backup, nginx, PM2) onto the shared Linux VPS; built on the laptop. Live demo at visit.vedratech.com. **Only on the owner's explicit go.** | `deploy/vps/README.md`, ADR-021 | Done (release 2026-12-17; later work not deployed) |
| O5 | **Tests** | Unit (api, shared, web ~900), API integration against `entrygate_test` (~250), Playwright e2e against the real API. | `apps/*/test`, `apps/web/e2e` | Done. Last full e2e run predates the 2026-12-19/20 changes |
| O6 | **In-app mock API** | `npm run dev:mock -w @entrygate/web`: whole web app without server/DB. Mock handlers must follow API changes. | `apps/web/src/api/mock/*` | Done |

---

## 4. Planned: "Host confirms meeting" (Met host)

Client requirement: the visitor meets the host; the host marks it in the app; the guard can see it. **Status: Planned (owner decisions recorded, no code yet).**

| Decision | Answer |
|---|---|
| Who marks | The **host only** (the visit's host), from **My visitors**, one tap, **no note**. The time (and who) is recorded. |
| Where the guard sees it | **Met / Not met**, live, on **Inside now**, the **visit details** drawer and the **check-out** screen. |
| Check-out when not met | A **warning** is shown; check-out is **not blocked**. |
| Setting | Config key (to add via `add-config-key`), **on by default**, per tenant / site (name proposal: `visit.hostMeetingConfirm`). When off the button and the indicators are hidden. |
| Audit | A new audited action on the visit timeline (name proposal `VISIT.HOST_MET`), same transaction. |
| Reports | Show met / not met (and time) in the visitor register and exports. |
| Open design points | New nullable columns on `visits` (e.g. `host_met_at`, `host_met_by`) → `db-change` skill; permission reuse (`approval.decide` or a new one); live update through SSE; Hindi labels. |

---

## 5. In progress (uncommitted work by other sessions)

| Item | Detail |
|---|---|
| **Full mobile for non-guard roles (ADR-049)** | Permission `visitor.mobile_view` (note the underscore: the code is two-part because `role_permissions` has a CHECK for `area.action`). Default roles: all except GUARD. Touches `common/privacy/pii.ts`, `visits.service.ts`, `reports.service.ts`, `contracts/visits.ts`, web mocks, migration `20261219190808_visitor_mobile_view` (adds the permission to existing roles). Guards keep masked numbers on lists, details and badges. Until committed, treat the code as unfinished. |

---

## 6. Where things live (map)

| Area | Path |
|---|---|
| Shared contracts (Zod) | `packages/shared/src/contracts/*` |
| Config registry / resolver / codes / permissions | `packages/shared/src/config/{registry,codes,permissions}.ts` |
| Enums, audit action lists | `packages/shared/src/enums.ts` |
| Presets, rules | `packages/shared/src/presets`, `packages/shared/src/rules` |
| API modules | `apps/api/src/modules/<name>/` (controller, service, pure `*-rules.ts` + spec) |
| API common (context, auth, prisma scope, privacy, errors, config) | `apps/api/src/common/*` |
| Prisma schema, migrations, seed | `apps/api/prisma/` |
| API integration tests | `apps/api/test/*.int-spec.ts` |
| Web routes | `apps/web/src/app/routes.tsx` |
| Web pages by area | `apps/web/src/pages/{guard,host,admin,auditor}` |
| Web features | `apps/web/src/features/*` |
| Web API hooks, mock API | `apps/web/src/api/*`, `apps/web/src/api/mock/*` |
| Labels | `apps/web/src/i18n/*` |
| e2e | `apps/web/e2e/*` |
| Deploy | `deploy/vps/*` |

---

## 7. Config keys index (41 registry keys)

Generated from `CONFIG_REGISTRY`. Scopes are where an override may be set; resolution order GATE → SITE → VISITOR_TYPE → ROLE → TENANT → default. `null` default = "not set / use the lower-level value". Never rename a key that may have overrides.

| Key | Category | Default | Scopes | What it does |
|---|---|---|---|---|
| `visit.requiresApproval` | Visits | `null` | TENANT, SITE, GATE | Force host approval on or off at this level. "Use visitor type setting" keeps each type’s own choice. |
| `visit.photoRequired` | Visits | `null` | TENANT, SITE, GATE | Force the photo step to be required or optional at this level. "Use visitor type setting" keeps each type’s own choice. |
| `visit.consentCheckbox` | Visits | `false` | TENANT, SITE, GATE | On: the guard must tick "The visitor agrees" below the privacy notice. Off: the notice is shown without a tick box and continuing counts as accepting it. Either way the visit records which notice was shown and when. |
| `visit.maxDurationMinutes` | Visits | `null` | TENANT, SITE, GATE | After this the visit is flagged as overstay. Empty = use the visitor type’s own maximum. |
| `visit.overstayGraceMinutes` | Visits | `0` | TENANT, SITE | Extra minutes after the expected check-out time before a visitor is shown as overstaying. |
| `visit.checkoutUndoSeconds` | Visits | `120` | TENANT, SITE, GATE | How long after a check-out the guard can take it back (a reason is required and recorded). 0 = no undo. |
| `visit.offlineCheckoutMaxHours` | Visits | `24` | TENANT, SITE | A check-out saved on a guard device while offline keeps the time it really happened when it is sent within this many hours; older ones use the time the server receives them. |
| `invite.enabled` | Visits | `true` | TENANT, SITE | Hosts pre-register visitors (name, mobile, date and time) and the gate sees them on its "Expected" list. Off = no new invites at this level; existing ones stay. |
| `invite.autoApprove` | Visits | `true` | TENANT, SITE | An invited visitor is let in without waiting for the host, who is told the visitor has arrived. Not applied when the watchlist raises an alert. Off = the normal approval rules apply. |
| `invite.maxDaysAhead` | Visits | `30` | TENANT, SITE | How far ahead a visit can be booked. |
| `invite.maxVisitorsPerInvite` | Visits | `20` | TENANT, SITE | Most people one invite can name (at most 20). |
| `invite.arrivalEarlyMinutes` | Visits | `120` | TENANT, SITE | The gate can use the invite this many minutes before the expected time. Earlier, the visitor is checked in as a walk-in. |
| `invite.arrivalLateMinutes` | Visits | `240` | TENANT, SITE | The invite stays usable this many minutes after the expected window ends; then the visitor is marked as not arrived. |
| `visitor.identifier` | Visitors | `{"type":"MOBILE","label":"Mobile number","uppercase":true}` | TENANT | What identifies a returning visitor: mobile number, email, an ID number or a custom code (ADR-024). |
| `approval.callHostAfterSeconds` | Approvals | `60` | TENANT, SITE, GATE | How long the guard waits for the host’s answer before the "Call host" button appears. |
| `approval.policyId` | Approvals | `null` | TENANT, SITE, GATE, VISITOR_TYPE | Use this approval policy here instead of the one linked to the visitor type. Empty = the visitor type’s policy, then the rule-based policies. |
| `approval.fallbackApprover` | Approvals | `null` | TENANT, SITE | Who decides when nobody in an approval step can (for example the host has no app login): ROLE:<CODE> or USER:<id>. Empty = skip to the next step. |
| `approval.defaultTimeoutMinutes` | Approvals | `null` | TENANT, SITE, GATE | For visitor types that need approval but have no policy: after this many minutes the gate is told the host did not answer. Empty = wait without a time limit. |
| `badge.numberFormat` | Badges | `"{SITE}-{YYMMDD}-{SEQ:4}"` | TENANT, SITE | Tokens: {SITE}, {YYMMDD} (or {YYYY}/{YY}, {MM}, {DD}) and {SEQ:4}. Site, full date and sequence are required. |
| `badge.signatureLines` | Badges | `true` | TENANT, SITE | Print two blank lines at the bottom of the visitor pass, one for the visitor and one for the employee they met, to sign by hand. |
| `live.sseEnabled` | Live updates | `true` | TENANT, SITE, GATE | Push changes to open screens at once (server-sent events). When off, screens refresh on a timer only. |
| `live.pollSeconds` | Live updates | `5` | TENANT, SITE, GATE | How often guard and host screens re-check for changes when instant updates are off or unavailable. |
| `auth.lockout.maxAttempts` | Authentication | `5` | TENANT | After this many wrong passwords in a row, each further try on the account must wait longer (1 s, 2 s, 4 s … up to the longest wait). The account is never locked: a device that has not entered a wrong password for it can still try, so nobody can lock a guard out by typing wrong passwords. A correct password or an admin unlock resets it. |
| `auth.lockout.maxDelayMinutes` | Authentication | `5` | TENANT | The wait after repeated wrong passwords doubles with each one and stops growing at this value. Replaces the former lock duration (auth.lockout.minutes). |
| `auth.sessionDays` | Authentication | `7` | TENANT, ROLE | A device used at least this often stays signed in. Can differ per role (e.g. longer for guards' shared gate devices); the user's role value wins over the organisation value. Applies from the next sign-in or session refresh. |
| `auth.sessionMaxDays` | Authentication | `30` | TENANT, ROLE | However often a device is used, its sign-in ends this many days after the password was entered, so a stolen session cannot live forever. Can differ per role (new organisations give guards' shared gate devices 90 days); the user's role value wins over the organisation value. Applies from the next session refresh. |
| `auth.password.minLength` | Authentication | `10` | TENANT | For new passwords set by an admin. At least 10; passwords also need a letter and a digit. |
| `retention.imageDays` | Data retention | `90` | TENANT, VISITOR_TYPE | Photos older than this are deleted by the nightly retention job. |
| `retention.visitAnonymiseDays` | Data retention | `365` | TENANT, VISITOR_TYPE | Visit answers and visitor details are removed after this; the audit trail keeps the facts. |
| `audit.retentionDays` | Data retention | `1095` | TENANT | Older audit records are exported to a signed archive file (SYSTEM_DESIGN §11.4). |
| `notify.retentionDays` | Data retention | `90` | TENANT | Older notifications are removed from the in-app inbox by the nightly job. The audit trail keeps the record that they were sent. |
| `branding.appName` | Branding | `"Vedra Visit"` | TENANT | Shown in headers and on badges. |
| `branding.logoUrl` | Branding | `"/brand/vedra-mark.svg"` | TENANT | Path of the logo image on this site (installed with the app, e.g. /brand/logo.svg). Addresses of other websites are not allowed. Empty = the product logo. |
| `branding.primaryColor` | Branding | `"#1d4ed8"` | TENANT, SITE | Main colour of buttons, links and highlights. |
| `branding.shortName` | Branding | `"Vedra Visit"` | TENANT | Name under the app icon on phones and tablets (at most 12 characters). |
| `branding.backgroundColor` | Branding | `"#ffffff"` | TENANT | Background of the splash screen shown while the installed app opens. |
| `i18n.defaultLocale` | Language | `"en"` | TENANT, SITE, GATE | Language of a device that has not chosen one. |
| `i18n.enabledLocales` | Language | `["en","hi"]` | TENANT, SITE | Languages users can switch to. |
| `pwa.guardAutoUpdateIdleMinutes` | App | `2` | TENANT, SITE, GATE | On every screen, a waiting app update is applied when the app goes to the background or after this many minutes without input, never while a form is being filled in. 0 = off (users tap Reload). |
| `maintenance.nightlyHour` | App | `2` | TENANT | Local hour (0–23, time zone of the first site) at which the audit check, photo purge, anonymisation and audit archive run. |
| `integrations.webhookSigningSecret` | Integrations | `(secret)` | TENANT | Signs outgoing integration webhooks (Phase 3). Stored encrypted; it is never shown again after saving. (sensitive) |

---

## 8. Permissions index (18 codes)

Source: `packages/shared/src/config/permissions.ts` (`PERMISSIONS`). Default roles: SA = SUPER_ADMIN, AD = ADMIN (both get all), SEC = SECURITY_ADMIN, GU = GUARD, HO = HOST, AU = AUDITOR.

| Code | Group | Label | Default roles |
|---|---|---|---|
| `visit.checkin` | Visits | Check visitors in | SA AD SEC GU |
| `visit.checkout` | Visits | Check visitors out | SA AD SEC GU |
| `visit.override` | Visits | Admit without approval (reason required) | SA AD SEC |
| `visit.edit` | Visits | Edit visits (reason required) | SA AD SEC |
| `visit.view` | Visits | View visits, inside now, timelines (assigned sites) | SA AD SEC GU |
| `visit.view_all_sites` | Visits | View visits at all sites | SA AD SEC |
| `visitor.mobile_view` | Visits | See full mobile numbers (in progress, ADR-049) | SA AD SEC HO AU |
| `invite.create` | Visits | Invite visitors (own) | SA AD SEC HO |
| `invite.manage` | Visits | Manage all invites | SA AD SEC |
| `approval.decide` | Approvals | Approve or reject visitors | SA AD HO |
| `report.view` | Reports | Dashboard and reports | SA AD SEC |
| `report.export` | Reports | Export reports (audited) | SA AD SEC |
| `watchlist.manage` | Security | Manage the watchlist | SA AD SEC |
| `org.manage` | Administration | Sites, gates, employees, CSV import | SA AD |
| `user.manage` | Administration | Users and roles | SA AD |
| `config.manage` | Administration | Config Studio | SA AD |
| `audit.view` | Audit | View the audit trail, timelines, integrity | SA AD SEC AU |
| `audit.export` | Audit | Export the audit trail | SA AD AU |

`SECURITY_ADMIN` does not get `approval.decide`; `GUARD` does not get `visitor.mobile_view`.

---

## 9. Glossary

| Term | Meaning |
|---|---|
| **Tenant** | One client company. All data carries `tenant_id`. |
| **Site / Gate** | A building (own time zone) / an entrance of a site where a guard works. Users are assigned to sites; the guard device sends `x-gate-id`. |
| **Visit** | One person's stay, from check-in request to check-out. Statuses (`VisitStatus`): `INVITED`, `PENDING_APPROVAL`, `CHECKED_IN`, `CHECKED_OUT`, `REJECTED`, `BLOCKED`, `CANCELLED`, `NO_SHOW` (state machine: SYSTEM_DESIGN §7.1). |
| **Visitor type** | Guest, Vendor, Contractor… Each has its own form, approval, max stay, retention, colour. |
| **Flow / steps** | The ordered check-in screens (lookup, form, photo, notice, review) for a type/site; draft → publish with versions. |
| **Form** | Field list per visitor type (versioned) with json-logic show/require rules. |
| **Badge / pass** | The printed visitor pass with QR; badge **template** = its layout record; badge **number** from `badge.numberFormat`. |
| **Host** | The employee being visited (an `employee` record, optionally linked to a user login). |
| **Approval policy** | Ordered approver steps with timeouts and escalation; chosen by `approval.policyId`, visitor type, or rule. |
| **Expected visit / invite** | A pre-registered visit (`INVITED`) a host created; usable within an arrival window; unused ones become `NO_SHOW`. |
| **Watchlist ALERT / BLOCK** | ALERT warns the guard but allows check-in; BLOCK refuses it. Matched on mobile or ID (HMAC). |
| **Overstay** | A visit still inside after max duration (+ grace); flagged by the scan job; notifies per rules. |
| **Override** | Admitting a visitor without approval, with a mandatory reason (`visit.override`). |
| **Undo check-out** | Reverting a check-out within `visit.checkoutUndoSeconds`, with a reason. |
| **Config scopes** | `TENANT`, `SITE`, `GATE`, `VISITOR_TYPE`, `ROLE`; the most specific override wins. |
| **Config Core / registry** | The typed list of every setting with default and scopes; the only place to declare one. |
| **Audit chain** | Each audit record stores a hash of the previous; verify detects any change; DB forbids UPDATE/DELETE. |
| **Mock API** | In-browser fake backend for `dev:mock`. |
| **ADR** | Architecture decision record, in DECISIONS.md. |

---

## 10. How to add a feature (checklist for any AI)

1. **Read first:** [PROGRESS.md](PROGRESS.md) (current step, next task), the relevant [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md) section, and skim [DECISIONS.md](DECISIONS.md). Read [CLAUDE.md](../CLAUDE.md) rules (they apply to every AI) and [CONVENTIONS.md](CONVENTIONS.md).
2. **Config, not code:** anything an admin could reasonably want to change is a registry key (`packages/shared/src/config/registry.ts`), read through the Config Core resolver. Use the `add-config-key` skill. Add the key to §7 here.
3. **Audit in the same transaction** for every state-changing endpoint and sensitive read (`add-audit-event` skill; add the action to `enums.ts`; no personal data in `changes`, logs or push payloads; ID numbers never stored in full). Add the route to `route-audit-coverage.int-spec.ts`.
4. **Tenant and site scoping:** only through the scoped Prisma helper; never raw tables without `tenant_id`.
5. **Validate on the server with Zod** (contract in `packages/shared/src/contracts`), even if the client validates.
6. **Permissions:** add to `PERMISSIONS` and `DEFAULT_ROLE_PERMISSIONS` (code must be `area.action`; a DB CHECK enforces two parts), add a migration that grants it to existing roles, gate the route (`@RequirePermission`) and the page (`<RequirePermission>`).
7. **Schema change:** use the `db-change` skill (migration, grants for `entrygate_app`, seed, docs).
8. **Web:** use the `new-web-page` skill; labels in **English and Hindi** (`i18n/en*.ts`, `hi.ts`), mobile layout at 390 px, keep the guard route under the 250 KB gz budget, update the mock API in `apps/web/src/api/mock/`.
9. **Comments:** file header on every file, JSDoc on every export, *why* comments on non-obvious logic.
10. **Tests:** unit next to the code, integration in `apps/api/test/*.int-spec.ts`, e2e in `apps/web/e2e`. Commands (SETUP §4): `npm run typecheck`, `npm run lint`, `npm run test:unit`, `npm run test:int`, `npm run test:e2e`, `npm run build`.
11. **Docs in the same task:** update **this file**, SYSTEM_DESIGN (API/schema/config), SETUP (commands), **PROGRESS** (`progress-update` skill) and add an **ADR** when you chose between alternatives.
12. **Git:** commit locally only when asked (the owner may ask for regular local commits); stage only your own files, never `git add -A` when other sessions work in the tree. **Never push or deploy without the owner's explicit go.**
