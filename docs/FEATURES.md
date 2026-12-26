# Vedra Visit (Entry Gate): Feature catalogue

> **What this file is:** the single place to learn **what the product does today and where each feature lives** (screens, API, config keys, permissions, audit actions, files, status).
> **Keep it current:** when you add, change or remove a feature, update this file **in the same task** (plus SYSTEM_DESIGN, PROGRESS and an ADR as needed; see §10).
> **Verified against code on 2026-12-20 (commit 3a5bfb6).** Method: every row was checked against the committed code (`git show HEAD:<path>`; uncommitted work was not verified): web routes against `apps/web/src/app/routes.tsx` and the page files; API endpoints and their permission decorators against every controller under `apps/api/src/modules`; §7 regenerated from `CONFIG_REGISTRY` (41 keys, identical); §8 compared with `permissions.ts` at HEAD; audit action names against `enums.ts` and grepped in `apps/api/src` to confirm they are written; file paths checked to exist; numeric limits (rate limits, SSE caps, retention, import caps) spot-checked in the code. Each row ends with `Verified: ✔ code` (all claims found) or `⚠ partial` (what was corrected or not found is stated). Rows for work that is uncommitted or not yet built (H5, §5) are intentionally not verified. **Update 2026-12-20:** G15, H6, R5, §4 and the §7 row `visit.hostConfirmsMeeting` were written from the "Met host" code as built (ADR-050) and checked against it before commit. **Update 2026-12-20 (later):** H1, H5, §2, §5 and §8 updated for the committed ADR-049; G2, G11 and H5 for ADR-053 (server-side masking), checked against the code before commit.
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

**§2 Verified: ✔ code** for role codes, landing areas and permission lists at HEAD (`DEFAULT_ROLE_PERMISSIONS`, `routes.tsx`, `auth/roles.ts`); ADMIN/SUPER_ADMIN locked (`LOCKED_ROLE_CODES = ['ADMIN','SUPER_ADMIN']`; the doc's wording "locked system roles" = these two). Roles are rows in `roles` per tenant; permissions below are the **seeded defaults** (`DEFAULT_ROLE_PERMISSIONS`); admins can edit them and create custom roles (`/admin/roles`). Locked system roles cannot be edited (`LOCKED_ROLE_CODES`).

| Role | Lands on | Screens | Default permissions |
|---|---|---|---|
| `SUPER_ADMIN` | `/admin` | everything | all |
| `ADMIN` | `/admin` (an admin who is also a host defaults to `/host`, ADR-044) | all admin screens, gate group, host area | all |
| `SECURITY_ADMIN` | `/admin` | Dashboard, Watchlist, Reports, Audit, Gate group (Inside now, Today's log, Check-in), invites | `visit.checkin`, `visit.checkout`, `visit.override`, `visit.edit`, `visit.view`, `visit.view_all_sites`, `report.view`, `report.export`, `watchlist.manage`, `audit.view`, `invite.create`, `invite.manage`, `visitor.mobile_view` |
| `GUARD` | `/guard` | Home, Check-in, Check-out, Expected, Inside now, Today's log, visit pass | `visit.checkin`, `visit.checkout`, `visit.view` |
| `HOST` | `/host` | My visitors, Approvals, Invites, Settings | `approval.decide`, `invite.create`, `visitor.mobile_view` |
| `AUDITOR` | `/auditor` | Audit log, Visit timeline, Integrity, Jobs, User activity | `audit.view`, `audit.export`, `visitor.mobile_view` |

Area rules (`apps/web/src/auth/roles.ts`, `lastArea.ts`, `RememberArea.tsx`, `app/routes.tsx`): an area opens if the user has any of its permissions; every page is also wrapped in `<RequirePermission>`; the API checks again. The **last area used is remembered per user per device** (`eg.area.v1.<userId>` in localStorage, ADR-044) and the app reopens there.

---

## 3. Feature catalogue

Conventions in the tables: **Web** = route / main file under `apps/web/src`; **API** = `METHOD path` (module under `apps/api/src/modules`); paths are under `/api/v1`. "Audit" lists the audit actions written (catalogue in `packages/shared/src/enums.ts`).

### 3.1 Gate / guard

| # | Feature | What it does | Who | Web | API (module) | Config | Permission | Audit | Status | Verified |
|---|---|---|---|---|---|---|---|---|---|---|
| G1 | **Check-in flow** | Config-driven steps run by the FlowRunner (step ids `MOBILE`, `OTP`, `TYPE`, `PHOTO`, `FORM`, `ID_PROOF`, `HOST`, `CONSENT`, `REVIEW`; `MOBILE` and `REVIEW` are mandatory; **`OTP` and `ID_PROOF` can be added in the flow editor but are skipped at run time, the API has no support yet**: `flowPlan.ts`); creates the visit; auto-approves, requests approval, or blocks by watchlist. | Guard | `/guard/check-in`; `pages/guard/CheckInPage.tsx`, `pages/guard/checkin/*` (`FlowRunner.tsx`, `flowPlan.ts`, `steps.tsx`), `features/studio/flowModel.ts` | `POST /visits`; `GET /checkin-flow`; `GET /visitor-types`; `GET /gates` (visits, config-studio, visitor-types, org) | `visit.requiresApproval`, `visit.photoRequired`, `visit.consentCheckbox`, flows + forms (Config Studio) | `visit.checkin` | `VISIT.CHECKED_IN`, `VISIT.APPROVAL_REQUESTED`, `VISIT.BLOCKED`, `WATCHLIST.MATCHED` | Done | ⚠ partial: step ids corrected; OTP/ID_PROOF skipped at run time |
| G2 | **Repeat-visitor lookup + photo reuse** | Look a visitor up by the configured identifier (default mobile); fills the form, offers the previous photo. The stored number comes back masked to the guard (ADR-053): shown read-only with "Change number", and the check-in sends no `mobile` (the server keeps the stored one). If the number belongs to someone pre-invited for today, the step shows "Pre-invited by <host>" with **Use invite** (pre-filled invite arrival) or a walk-in link (ADR-056, `pages/guard/checkin/InviteMatch.tsx`). | Guard | check-in step "lookup" | `GET /visitors/lookup` (visitors) | `visitor.identifier` (MOBILE / EMAIL / ID_NUMBER / CUSTOM, ADR-024) | `visit.checkin` | `DATA_ACCESS.VISIT_VIEWED` (de-duplicated 10 min, ADR-043) | Done | ✔ code |
| G3 | **Photo capture and upload** | In-app camera; server re-encodes to JPEG (640 px, EXIF removed); only JPEG/PNG/WebP accepted (HEIC refused); decompression-bomb limits. | Guard | check-in photo step | `POST /files`, `GET /files/:id` (files) | `visit.photoRequired`, `retention.imageDays` | `visit.checkin` | `VISIT.PHOTO_UPLOADED`, `DATA_ACCESS.PHOTO_VIEWED`, `SECURITY.UPLOAD_BLOCKED` | Done | ✔ code (`GET /files/:id` needs `visit.view` or `approval.decide`) |
| G4 | **Privacy notice (consent)** | Shows the consent text as a "Privacy notice"; tick box is optional. The visit always stores the notice hash and time (DPDP record). With the tick off, continuing counts as accepting (ADR-048). | Guard | `pages/guard/checkin/steps.tsx` (`ConsentCard`), `checkinFlow.canProceed` | none new (contract still sends `consent: true`) | `visit.consentCheckbox` (default **false**, TENANT/SITE/GATE) | `visit.checkin` | (part of `VISIT.CHECKED_IN`) | Done. Limit: with the default, the record proves the notice was shown, not active agreement | ✔ code |
| G5 | **Visitor pass (badge)** | Printable pass, drawn from the badge template (A5, ADR-066). Standard: photo, name, host, **in time**, badge number, QR, optional two **signature lines** (visitor, employee). Print CSS: A6 width, scaled to fill the top half of an A4 sheet (`@page`). Badge number from a format. | Guard | `/guard/visit/:visitId`; `features/visit/BadgeCard.tsx`, `features/badge.css`; `pages/guard/VisitStatusPage.tsx` | `GET /visits/:id`, `GET /badge-template` (visits, config-studio) | `badge.signatureLines` (default on), `badge.numberFormat`, badge templates (Config Studio) | `visit.checkin` | (reads: `DATA_ACCESS.VISIT_VIEWED`) | Done. Limit: the printed pass is the fixed `BadgeCard`; the Config Studio badge designer edits the template record/preview, not yet every printed element | ✔ code |
| G5b | **Share the pass as PDF** | "Share PDF" beside "Print badge" while the visitor is inside (also after "Reprint pass"): makes a one-page A4 PDF that looks like the printed pass (photo left, on the top half of the sheet), then **Share** (device share sheet: WhatsApp, Telegram, e-mail…) or **Download**. Browsers that cannot share files offer Download only. Any language (drawn in the browser) | Guard | `features/visit/ShareBadge.tsx`, `badgePdf.ts`, `lib/imagePdf.ts` | `POST /visits/:id/badge/pdf` (visits) | `badge.shareEnabled` (default off) | `visit.checkin` | `VISIT.BADGE_PDF_CREATED` | Done. Limit: the layout is kept in step with `BadgeCard` by hand | ✔ code |
| G6 | **Reprint pass** | "Reprint pass" button on Inside now opens the visit's pass screen to print again. Only users with `visit.checkin` see it (the pass/QR is served only to them). | Guard | `pages/guard/InsideNowPage.tsx` (label `inside.reprint`) | `GET /visits/:id` | none | `visit.checkin` | none | Done | ✔ code |
| G7 | **Check-out** | Scan the badge QR or search by name/number; "both options first, camera starts on tap". Before anything is typed, the page lists **everyone inside** (photo, type, host, badge, a Check out button each; skeleton rows while loading; same live query as Inside now), and typing 2+ characters switches to the search. Also check out straight from the Inside list (tap twice). | Guard | `/guard/check-out`; `pages/guard/CheckOutPage.tsx` | `POST /visits/checkout` (visits) | `visit.checkoutUndoSeconds` | `visit.checkout` | `VISIT.CHECKED_OUT` | Done | ✔ code |
| G8 | **Undo check-out** | Take a check-out back within N seconds; reason required. | Guard | `features/visit/UndoCheckout.tsx` | `POST /visits/:id/checkout/undo` | `visit.checkoutUndoSeconds` (default 120; 0 = off) | `visit.checkout` | `VISIT.CHECKOUT_UNDONE` | Done | ✔ code |
| G9 | **Inside now (live list)** | Who is inside, host, time in, overstay flag; live by SSE (poll fallback); reprint; detail drawer. | Guard, security | `/guard/inside`; `pages/guard/InsideNowPage.tsx`, `features/visit/VisitDetailDrawer.tsx` | `GET /visits/inside`; `GET /events` + `POST /events/ticket` (visits, events) | `live.sseEnabled`, `live.pollSeconds`, `visit.maxDurationMinutes`, `visit.overstayGraceMinutes` | `visit.view` | `DATA_ACCESS.VISIT_VIEWED` | Done | ✔ code |
| G10 | **Today's log** | All visits of today with status; detail drawer. | Guard | `/guard/log`; `pages/guard/TodayLogPage.tsx` | `GET /visits` (visits) | none | `visit.view` | `DATA_ACCESS.VISIT_VIEWED` | Done | ✔ code |
| G11 | **Expected today (invites)** | List of pre-registered people expected today; check one in with data pre-filled; invite is used within an arrival window. The invitee's number reaches the guard only masked (ADR-053); the arrival is sent without it and the server uses the invite's number unless the guard taps "Change number". | Guard | `/guard/expected`; `pages/guard/ExpectedPage.tsx`, `ExpectedTile.tsx` | `GET /visits/expected` | `invite.arrivalEarlyMinutes`, `invite.arrivalLateMinutes` | `visit.checkin` | `INVITE.COMPLETED` | Done | ✔ code |
| G12 | **Pending approval screen + "Call host"** | Guard waits on the visit; after N seconds a "Call host" button (host phone) appears; shows watchlist ALERT. | Guard | `features/gate/CallHostPrompt.tsx`, `VisitStatusPage.tsx` | `GET /visits/pending`, `GET /visits/:id` | `approval.callHostAfterSeconds` (default 60) | `visit.view` | none | Done | ✔ code |
| G13 | **Override (admit without approval)** | Let a visitor in when approval is pending or timed out; reason required. `visit.override` is not granted to guards by default, but the route also lets `visit.checkin` through so a guard can admit after a `GUARD_OVERRIDE` final timeout; the service refuses (403) a gate user in every other case. | Security admin, admin; guard only after a policy `GUARD_OVERRIDE` timeout | VisitStatusPage action | `POST /visits/:id/override` | `approval.defaultTimeoutMinutes` | `visit.override` (or `visit.checkin` for the timeout case) | `VISIT.OVERRIDDEN` | Done | ⚠ partial: permission corrected (guard can admit after GUARD_OVERRIDE timeout) |
| G14 | **Offline handling** | Offline check-out queue (IndexedDB, retried on reconnect, keeps the real time within `visit.offlineCheckoutMaxHours`); offline "evacuation" list of people inside; clear messages for offline/timeouts. | Guard | `features/OfflineEvacuation.tsx`, `EmergencyList.tsx`, `api/client.ts`, `sw.ts` | `POST /visits/checkout` | `visit.offlineCheckoutMaxHours` (24) | `visit.checkout` | `VISIT.CHECKED_OUT` | Partial. Offline check-out and the evacuation list only; check-in needs the server (approval, badge numbers; ADR-028, ADR-031). Not verified in a real browser in this review | ⚠ partial: code present, behaviour not run in a browser |
| G15 | **Host confirms meeting ("Met host"), gate side** | Guard sees **"Met host · 11:42"** or **"Not met yet"** on every Inside now row, on check-out search results and in the visit drawer ("Met host" row); live via SSE `visit.updated` (poll fallback). Check-out of a visitor not marked met shows a **warning** ("Host has not confirmed the meeting" in the two-tap confirm state on Inside now; "Host had not confirmed the meeting." on the check-out done card, which is also where a QR-scanned visitor's warning shows). Never blocks; the offline queue is unchanged. Details §4. | Guard | `pages/guard/InsideNowPage.tsx`, `pages/guard/CheckOutPage.tsx`, `features/visit/VisitDetailDrawer.tsx`, `features/visit/HostMet.tsx` (`HostMetTag`), `features/visit/hostMetModel.ts` | `VisitSummary.hostMetAt` on `GET /visits/inside`, `GET /visits`, `GET /visits/:id`, `POST /visits/checkout` (visits) | `visit.hostConfirmsMeeting` (default **true**, TENANT/SITE; off = field absent, nothing shown) | `visit.view` | (reads only) | Done (ADR-050) | ✔ code (built 2026-12-20; `visits.int-spec.ts` "met host", `InsideNowPage.spec.tsx`, `CheckOutPage.spec.tsx`) |

### 3.2 Host

| # | Feature | What it does | Web | API (module) | Config | Permission | Audit | Status | Verified |
|---|---|---|---|---|---|---|---|---|---|
| H1 | **My visitors** | All of the host's own visitors (waiting, inside, done), newest first, older ones loading on scroll (ADR-062); each record shows day, date and time of check-in and check-out, with search (name or number) and filters (date, status), with the full visitor mobile (H5). Tapping the photo opens it full screen with zoom (also on Approvals, the ring screen, Inside now, Check-out and visit details). | `/host`; `pages/host/MyVisitorsPage.tsx` | `GET /visits/mine` (visits) | none | `approval.decide` | `DATA_ACCESS.VISIT_VIEWED` | Done | ✔ code (mobile: ADR-049, commit ceffee9) |
| H2 | **Approvals** | Approve or reject a waiting visitor from the app or from the push notification; multi-step chains and delegation by policy. | `/host/approvals`; `pages/host/ApprovalsPage.tsx`, `features/approvals/*`, `features/ring/*` | `GET /approvals/mine`, `GET /approvals/visit/:visitId`, `POST /approvals/:visitId/decision` (visits; `approval-chain.service.ts`) | `approval.*`, approval policies (§3.3) | `approval.decide` | `APPROVAL.APPROVED/REJECTED/STEP_APPROVED/AUTO_APPROVED/AUTO_REJECTED/TIMED_OUT/ESCALATED/CANCELLED` | Done | ✔ code |
| H3 | **Invites (pre-registration)** | Host pre-registers visitors (one or several people, date/time, or a date with "Any time that day", ADR-057) so the gate expects them; edit, cancel an invite or one person; auto-approve on arrival (optional). No public self-fill link (ADR-038). | `/host/invites`, `/host/invites/new`; `pages/host/MyInvitesPage.tsx`, `NewInvitePage.tsx`, `features/invites/*` | `POST /invites`, `GET /invites/mine`, `GET /invites/:id`, `PUT /invites/:id`, `POST /invites/:id/cancel`, `POST /invites/:id/visitors/:visitId/cancel` (invites) | `invite.enabled`, `invite.autoApprove`, `invite.maxDaysAhead`, `invite.maxVisitorsPerInvite`, `invite.arrivalEarlyMinutes`, `invite.arrivalLateMinutes` | `invite.create` | `INVITE.CREATED/UPDATED/CANCELLED/VISITOR_CANCELLED/COMPLETED/EXPIRED` | Done | ✔ code |
| H4 | **Push notifications + inbox** | Web Push (VAPID) subscription per device (max 10), in-app notification inbox, test push, readiness check for admins. | `pages/host/HostSettingsPage.tsx`, `features/push/*`, `features/notifications/*`, `sw.ts` | `GET /push/public-key`, `GET/POST/DELETE /push/subscriptions`, `POST /push/test`, `GET /notifications`, `POST /notifications/read-all`, `POST /notifications/:id/read`, `GET /admin/push/readiness` (notifications; needs `user.manage` or `config.manage`) | `notify.retentionDays`; env `VAPID_*` | any signed-in user (readiness: `user.manage` or `config.manage`) | `NOTIFY.DEVICE_SUBSCRIBED/UNSUBSCRIBED/TEST_REQUESTED/MARKED_READ/SENT/FAILED` | Done. Limit: iPhone needs the app installed to the Home Screen; push only works over HTTPS | ✔ code (readiness permission added) |
| H7 | **Share a day's invite list (PDF)** | On **My invites**, "Share day list": pick a day → **Create PDF** → **Share** (phone share sheet: WhatsApp, e-mail…) or **Download**. One minimal PDF of who is coming that day: a title "Visitors - <day> (<host>)" and one list of time window, name, mobile (full with `visitor.mobile_view`) and company, by time; removed people and cancelled invites left out. Made by the server; English only; Latin characters only (ADR-055). | `/host/invites`; `pages/host/MyInvitesPage.tsx`, `features/invites/ShareDayListModal.tsx`, `lib/shareFile.ts`; `apps/api/src/modules/invites/invite-day-pdf.ts` | `GET /invites/mine/day-pdf?date=` (invites) | `invite.shareDayList` (403 `INVITE_SHARE_DISABLED` when off); a day without visitors makes no file: "No visitors on this day. Nothing to share." (404 `INVITE_DAY_EMPTY`) | `invite.create` | `DATA_ACCESS.INVITE_LIST_EXPORTED` (counts + `fullMobiles` only) | Done (ADR-055) | ✔ code (built 2026-12-22; `invite-day-pdf.spec.ts`, `invites.int-spec.ts` "day PDF", `ShareDayListModal.spec.tsx`, `shareFile.spec.ts`) |
| H5 | **Host sees full visitor mobile** | Hosts, admins, security, auditors see complete visitor mobile numbers; guards do not. The API masks for anyone without the permission (visit lists/detail/writes, lookup, expected list, invites; ADR-053), never only the screen. | host/admin screens, reports | `apps/api/src/common/privacy/pii.ts` (`visits.service.ts`, `visitors.service.ts`, `invites.service.ts`, `reports.service.ts`) | none | `visitor.mobile_view` | `REPORT_EXPORTED` meta `fullMobiles` | Done (ADR-049, commit ceffee9; ADR-053) | ✔ code |
| H6 | **Host confirms meeting ("Mark as met")** | On **My visitors**, each of the host's visitors who is inside gets a big one-tap **"Mark as met"** (no note); afterwards "Met at 11:42". Only the visit's own host may mark it (admins and other hosts: 403 `NOT_YOUR_VISIT`), only while CHECKED_IN (409), once (a repeat is a 200 no-op). The time and the host's user are stored. No push-notification action (the worker holds no token, so it could only open the app; the arrival push already does). Details §4. | `/host`; `pages/host/MyVisitorsPage.tsx`, `features/ring/PendingCard.tsx`, `features/visit/HostMet.tsx` (`MarkMetButton`), `api/hostMet.ts` | `POST /visits/:id/met` (visits) | `visit.hostConfirmsMeeting` (403 `HOST_MEET_DISABLED` when off) | `approval.decide` + own visit | `VISIT.HOST_MET` (`meta.minutesAfterCheckIn`) | Done (ADR-050) | ✔ code (built 2026-12-20; `visits.int-spec.ts` "met host", `HostMet.spec.tsx`) |

### 3.3 Admin and Config Studio (`/admin`)

Config Studio is one page, `/admin/config` (`pages/admin/ConfigStudioPage.tsx`, `features/studio/*`, `features/admin7/*`), permission `config.manage`. Tabs: Settings, Visitor types (form builder), Flows, Badge, Lookups, Labels, History, Approval policies, Notifications, Presets.

| # | Feature | What it does | Web | API (module) | Config | Permission | Audit | Status | Verified |
|---|---|---|---|---|---|---|---|---|---|
| A1 | **Settings (config registry UI)** | Settings pages generated from the registry (label, help, widget); scope picker (tenant / site / gate / visitor type / role); reset to inherited. | `features/studio/SettingsTab.tsx`, `SettingInput.tsx`, `ScopePicker.tsx` | `GET /config/snapshot`; `GET /admin/config`, `GET /admin/config/history`, `PUT /admin/config/:key`, `POST /admin/config/:key/reset` (config) | all keys (§7) | `config.manage` | `CONFIG.SETTING_CHANGED`, `CONFIG.SETTING_RESET` | Done | ✔ code |
| A2 | **Config history and rollback** | Per-key history; roll a change back. | `features/studio/HistoryTab.tsx` | `POST /admin/config/rollback` (config-studio) | – | `config.manage` | `CONFIG.ROLLED_BACK` | Done | ✔ code |
| A3 | **Visitor types + form builder** | Create types (colour, approval, max stay with on/off switch, retention); build forms with field types and json-logic show/require rules; draft → publish with versions. | `features/studio/VisitorTypesTab.tsx`, `features/admin/FormBuilder.tsx`, `RuleBuilder.tsx` | `GET/POST/PUT /admin/visitor-types`, `PUT /admin/visitor-types/:id/form`; `GET/PUT/DELETE /admin/forms/:typeId[/draft]`, `POST /admin/forms/:typeId/publish`, `GET /admin/forms/:typeId/versions`; `POST /admin/rules/test` (visitor-types, config-studio, config) | `retention.*` per type | `config.manage` | `CONFIG.VISITOR_TYPE_CREATED/UPDATED`, `CONFIG.FORM_DRAFT_SAVED/DISCARDED`, `CONFIG.FORM_PUBLISHED` | Done | ✔ code |
| A4 | **Check-in flows** | Ordered steps per visitor type/site; draft → publish; activate/deactivate. | `features/studio/FlowsTab.tsx` | `/admin/checkin-flows` (list, create, `PUT :id/draft`, `DELETE :id/draft`, `POST :id/publish`, `POST :id/status`, `GET :id/versions`) | – | `config.manage` | `CONFIG.FLOW_*` | Done | ✔ code |
| A5 | **Badge templates** | Templates (blocks, order, sizes, colours, paper, copies), default and activate. The default template is what the gate prints and shares; the preview is the real pass (ADR-066). | `features/studio/BadgeTab.tsx`, `BadgePreview.tsx` | `/admin/badge-templates` (CRUD, `POST :id/default`, `POST :id/status`); `GET /badge-template` | `badge.*`, `branding.*` | `config.manage` | `CONFIG.BADGE_TEMPLATE_*` | Done | ✔ code |
| A6 | **Lookup lists** | Dropdown value lists used by forms (departments, purposes…). | `features/studio/LookupsTab.tsx` | `/admin/lookups` (+ `/:id`, `/:id/items`, `/:id/items/:itemId`) | – | `config.manage` | `CONFIG.LOOKUP_*` | Done | ✔ code |
| A7 | **Labels (en + hi)** | Override any UI text per language. | `features/studio/LabelsTab.tsx`, `i18n/*` | `GET/PUT /admin/labels`, `DELETE /admin/labels/:locale/:key` | `i18n.*` | `config.manage` | `CONFIG.LABEL_SET/LABEL_RESET` | Done | ✔ code |
| A8 | **Approval policies** | Rule-based, multi-step approval chains (approvers: host, manager, role, user), timeouts, auto approve/reject; link a policy to a visitor type; versions. | `features/admin7/ApprovalPoliciesTab.tsx`, `PolicyEditorDrawer.tsx` | `/admin/approval-policies` (list, create, `PUT :id`, `POST :id/status`, `GET :id/versions`); `PUT /admin/visitor-types/:id/approval-policy` | `approval.policyId`, `approval.fallbackApprover`, `approval.defaultTimeoutMinutes` | `config.manage` | `CONFIG.POLICY_*`, `CONFIG.VISITOR_TYPE_POLICY_LINKED` | Done | ✔ code |
| A9 | **Notification rules, templates, channels** | Per event (`VISITOR_ARRIVED`, `APPROVAL_REQUESTED`, `APPROVAL_DECIDED`, `VISITOR_CHECKED_OUT`, `OVERSTAY`, `WATCHLIST_HIT`, `APPROVAL_TIMEOUT`, `DAILY_SUMMARY`): who, which channel, escalation ladder, templates. Channels: push + in-app (no WhatsApp/email in MVP, ADR-004). | `features/admin7/NotificationsTab.tsx`, `NotificationRulesPanel.tsx`, `TemplatesPanel.tsx`, `ChannelsPanel.tsx` | `/admin/notification-rules`, `/admin/notification-templates`, `/admin/channels` (notifications) | `integrations.webhookSigningSecret` (Phase 3) | `config.manage` | `CONFIG.NOTIFICATION_RULE_*`, `CONFIG.NOTIFICATION_TEMPLATE_*`, `CONFIG.CHANNEL_UPDATED` | Done | ✔ code |
| A10 | **Presets and config bundles** | One-click presets (office, factory, hospital); export/import the whole configuration as JSON with a dry-run plan. | `features/admin7/PresetsTab.tsx`, `BundlePlanView.tsx` | `GET /admin/config/export`, `POST /admin/config/import`; `GET /admin/presets`, `POST /admin/presets/:code/apply` (bundles) | – | `config.manage` | `CONFIG.BUNDLE_EXPORTED/IMPORTED`, `CONFIG.PRESET_APPLIED` | Done | ✔ code (presets: office, factory, hospital) |
| A11 | **Visitor identifier setting** | Choose what identifies a returning visitor. | `features/admin/VisitorIdentifierSettings.tsx` | `GET /settings/visitor-identifier`, `PUT /admin/settings/visitor-identifier` (settings) | `visitor.identifier` | `config.manage` | `CONFIG.VISITOR_IDENTIFIER_CHANGED` | Done | ✔ code |
| A12 | **Users and hosts (one screen)** | Staff logins and employees (hosts): create, edit, roles, sites, password reset, activate/deactivate, unlock. Login by email or mobile + password; no PIN (ADR-041). | `/admin/users`; `pages/admin/UsersPage.tsx`, `features/admin/users/*` | `GET/POST /admin/users`, `PUT /admin/users/:id`, `POST …/:id/password|status|unlock`, `GET /admin/roles`, `GET /admin/sites`, `GET /employees` (admin-users, org; `/employees` needs `visit.checkin` or `invite.manage`) | `auth.password.minLength` | `user.manage` | `ADMIN.USER_*`, `ADMIN.EMPLOYEE_*` | Done. Limit: lists capped at 500, no cursor | ✔ code (500 cap confirmed) |
| A13 | **Employee CSV import** | Wizard: dry run (`dryRun: true` writes nothing), apply all-or-nothing (any invalid row → nothing written); ≤ 2000 rows (`EMPLOYEE_IMPORT_MAX_ROWS`; a "≤ 500 password rows" limit stated earlier was not found in code; 500 is the max length of one cell). | `features/admin/import/*` | `POST /admin/employees/import` (org-admin) | – | `user.manage` | `ADMIN.EMPLOYEES_IMPORTED` | Done | ⚠ partial: '500 password rows' not found; removed |
| A14 | **Roles and permissions** | Custom roles from the permission catalogue; locked system roles; no privilege escalation (cannot grant what you lack). | `/admin/roles`; `pages/admin/RolesPage.tsx`, `features/admin/roles/*` | `GET /admin/roles/all`, `GET /admin/permissions`, `POST /admin/roles`, `PUT/DELETE /admin/roles/:id` (org-admin) | – | `user.manage` | `ADMIN.ROLE_CREATED/UPDATED/DELETED`, `SECURITY.PERMISSION_DENIED` | Done. The API reads permissions from the database on every request, so a change is enforced at once; the web app's copy of the permission list refreshes on the next token refresh (≤ 15 min) or login (`roles-admin.service.ts`) | ⚠ partial: permission refresh wording corrected |
| A15 | **Sites and gates** | Site/gate tree with add, edit, deactivate/reactivate; inactive gates hidden and refused at check-in (409 `GATE_INACTIVE`). | `/admin/sites`; `pages/admin/SitesPage.tsx`, `features/admin/org/*` | `GET /admin/sites/tree`, `POST/PUT /admin/sites[/:id]`, `POST /admin/sites/:id/status`, `POST /admin/sites/:siteId/gates`, `PUT /admin/gates/:id`, `POST /admin/gates/:id/status` (org-admin) | – | `org.manage` | `ADMIN.SITE_*`, `ADMIN.GATE_*` | Done | ✔ code |
| A16 | **Invites admin list** | All invites of the organisation; create/edit/cancel for any host. | `/admin/invites`; `pages/admin/InvitesPage.tsx` | `GET /invites` + invite routes (invites) | `invite.*` | `invite.manage` | `INVITE.*` | Done | ✔ code |
| A17 | **Background jobs** | List scheduled tasks and run on demand: overstay scan, audit verify, retention purge, visit anonymise, audit archive, invite expiry. DB-backed scheduler (no Redis). | `/admin/jobs`, `/auditor/jobs`; `pages/admin/JobsPage.tsx`, `features/admin7/JobsView.tsx` | `GET /admin/jobs`, `POST /admin/jobs/:type/run` (scheduler); `GET /admin/audit-archives` (maintenance) | `maintenance.nightlyHour` | `config.manage` or `audit.view` | `SYSTEM.JOB_REQUESTED`, `SYSTEM.JOB_FAILED`, `SYSTEM.*` | Done | ✔ code |

### 3.4 Reports and dashboard

| # | Feature | What it does | Web | API (module) | Config | Permission | Audit | Status | Verified |
|---|---|---|---|---|---|---|---|---|---|
| R1 | **Dashboard (today)** | Today's counts: inside, checked in/out, pending, overstay, by type. | `/admin`; `pages/admin/DashboardPage.tsx` (index route: `AdminHomePage`; shown for `report.view`) | `GET /dashboard/today` (reports; API needs `visit.view`) | – | `report.view` (screen), `visit.view` (API) | none | Done | ⚠ partial: API permission is `visit.view` only |
| R2 | **Reports** | Summary for a date range (max 366 days): total visits, unique visitors, average duration, by type, by day, by hour, top hosts. Under the charts the **visitor register** page by page with the columns of the Excel; a row opens the visit. Search (name, mobile, badge no.) and filters (site, type, host, department, status) apply to totals, charts, list and Excel; type, day and host charts filter on click. | `/admin/reports`; `pages/admin/ReportsPage.tsx`, `features/reports/` | `GET /reports/summary`, `/register`, `/filter-options`, `/hosts` (reports) | – | `report.view` | `DATA_ACCESS.REPORT_VIEWED` (register) | Done | ✔ code |
| R3 | **Excel/CSV export** | Streamed visitor-register export (batches, one heavy job per tenant). Contains exactly the visits filtered on screen. Full mobile numbers only with `visitor.mobile_view` (H5). | Reports page Export | `GET /reports/export` | – | `report.export` | `DATA_ACCESS.REPORT_EXPORTED` | Done | ✔ code |
| R4 | **Saved reports** | Save and reuse report filters. | `features/admin7/SavedReportsBar.tsx` | `GET/POST /reports/saved`, `PUT/DELETE /reports/saved/:id` | – | `report.view` | `ADMIN.SAVED_REPORT_*` | Done | ✔ code |
| R5 | **Met-host column in reports** | The visitor-register export has a column **"Met host"** (before the last one, "Site"): the time the host confirmed (site time, `HH:mm`), blank = not confirmed. The column is always present (blank when the setting is off). Also in the on-screen register while the setting is on; not in the dashboard. | Reports page Export | `GET /reports/export` (reports) | – | `report.export` | (part of `DATA_ACCESS.REPORT_EXPORTED`) | Done (ADR-050) | ✔ code (built 2026-12-20; `visits.int-spec.ts` "puts the met time in the register export") |

### 3.5 Audit

| # | Feature | What it does | Web | API (module) | Config | Permission | Audit | Status | Verified |
|---|---|---|---|---|---|---|---|---|---|
| U1 | **Audit log viewer** | Search/filter the append-only trail; never shows personal data values. | `/admin/audit`, `/auditor`; `pages/admin/AuditPage.tsx`, `pages/auditor/AuditLogPage.tsx`, `features/audit/*` | `GET /audit/logs` (audit) | – | `audit.view` | `DATA_ACCESS.AUDIT_TRAIL_VIEWED` | Done | ✔ code |
| U2 | **Visit timeline / entity history** | Everything that happened to one visit or entity. | `/auditor/timeline`; `VisitTimelinePage.tsx`; history tabs | `GET /audit/entity/:entity/:id` | – | `audit.view` | `DATA_ACCESS.AUDIT_TRAIL_VIEWED` | Done | ✔ code |
| U3 | **Integrity check** | Verify the hash chain; nightly job; checkpoints. Append-only enforced by DB triggers and role grants. | `/admin/integrity`, `/auditor/integrity`; `pages/admin/IntegrityPage.tsx` | `GET /audit/integrity`, `POST /audit/integrity/verify` (3 runs/min per tenant) | `maintenance.nightlyHour` | `audit.view` | `SYSTEM.AUDIT_CHAIN_VERIFIED` | Done. Limit: no alert yet when a BROKEN chain is found (`TODO(step-5)` in audit.service) | ✔ code (TODO(step-5) present) |
| U4 | **Audit export** | CSV/XLSX of the trail (formula-injection safe; max 366 days). | export modal `features/audit/AuditExportModal.tsx` | `GET /audit/export` | – | `audit.export` | `DATA_ACCESS.AUDIT_EXPORTED` | Done | ✔ code (also 100 000-row cap) |
| U5 | **User activity** | What one user did. | `/admin/activity`, `/auditor/activity`; `UserActivityPage.tsx` | `GET /audit/logs` filtered | – | `audit.view` | – | Done | ✔ code |
| U6 | **Retention and archive** | Nightly: purge old photos, anonymise old visits, archive old audit records to a signed file. | – | scheduler jobs; `GET /admin/audit-archives` | `retention.imageDays`, `retention.visitAnonymiseDays`, `audit.retentionDays`, `notify.retentionDays` | – | `SYSTEM.RETENTION_PURGED`, `SYSTEM.VISITS_ANONYMISED`, `SYSTEM.AUDIT_ARCHIVED` | Done | ✔ code |

### 3.6 Watchlist and security supervision

| # | Feature | What it does | Web | API (module) | Permission | Audit | Status | Verified |
|---|---|---|---|---|---|---|---|---|
| W1 | **Watchlist** | Entries by mobile or ID number (stored as HMAC + masked): `ALERT` (guard is warned) or `BLOCK` (check-in refused); reason; one active entry per identifier. | `/admin/watchlist`; `pages/admin/WatchlistPage.tsx`, `features/security/*` | `GET/POST /watchlist`, `PUT /watchlist/:id`, `POST /watchlist/:id/status` (watchlist) | `watchlist.manage` | `WATCHLIST.ENTRY_*`, `WATCHLIST.MATCHED` | Done. Limit: `TODO(step-4)` re-check the watchlist when an edit changes the ID number | ✔ code (TODO(step-4) present) |
| W2 | **Edit visit (supervisor)** | Correct purpose/answers, extend stay +30 min/1 h/2 h; reason required; only changed fields. | `features/visit/VisitDetailDrawer.tsx` (Edit drawer) | `PATCH /visits/:id` (visits) | `visit.edit` | `VISIT.EDITED` | Done. Guard status page has no Edit button | ✔ code |
| W3 | **Overstay + no-show** | Scan flags visits past max duration (+grace), never those of a visitor type with the maximum stay switched off; invited people who never come become `NO_SHOW`. | Inside list badges | scheduler `OVERSTAY_SCAN`, `INVITE_EXPIRY` | – | `VISIT.OVERSTAY_FLAGGED`, `VISIT.MARKED_NO_SHOW` | Done | ✔ code |
| W3a | **Unanswered requests expire** | A visit still waiting for approval at the end of the site's day becomes `EXPIRED` (at least 60 minutes' wait); the guard checks the person in again if they are still there. | Visit status screen, Today's log, My visitors | scheduler `PENDING_EXPIRY`; config `visit.expirePendingAtDayEnd` | – | `VISIT.PENDING_EXPIRED` | Done (ADR-067) | ✔ code |

### 3.7 Auth and sessions

| # | Feature | What it does | API / key files | Config | Audit | Status | Verified |
|---|---|---|---|---|---|---|---|
| S1 | **Login** | One login: email **or** mobile + password (`tenantSlug` only if the email is ambiguous, ADR-015). argon2id; dummy hash keeps timing equal for unknown users. | `POST /auth/login` (auth); `pages/LoginPage.tsx`; `contracts/auth.ts` | `auth.password.minLength` | `AUTH.LOGGED_IN`, `AUTH.LOGIN_FAILED` (an admin password reset is audited as `ADMIN.USER_PASSWORD_RESET`; `AUTH.PASSWORD_RESET` is in the enum but never written) | Done | ⚠ partial: `AUTH.PASSWORD_RESET` is never written |
| S2 | **Growing login delay (no lock)** | After `maxAttempts` wrong passwords each further try waits 1 s, 2 s, 4 s … up to `maxDelayMinutes`; a device that has not failed still gets one try, so nobody can lock a guard out; admin unlock resets (ADR-047). Replaces the old fixed lock. | `AuthService`; 429 `LOGIN_DELAYED` | `auth.lockout.maxAttempts` (5), `auth.lockout.maxDelayMinutes` (5) | `AUTH.LOGIN_DELAYED` (once per episode), `ADMIN.USER_UNLOCKED` (`AUTH.ACCOUNT_LOCKED` stays in the enum but is no longer written) | Done | ⚠ partial: `AUTH.ACCOUNT_LOCKED` no longer written |
| S3 | **Sessions** | 15-min access JWT + rotating refresh cookie (httpOnly, Secure, SameSite=Strict, path `/api/v1/auth`) with reuse detection; a replayed token whose successor is unused gets that successor again, no time limit (ADR-017, 019, 058); sliding `auth.sessionDays`; **absolute maximum** `auth.sessionMaxDays` (30 days, new guard role 90). Cross-tab refresh single-flight. | `POST /auth/refresh`, `POST /auth/logout`; `api/refreshCoordinator.ts` | `auth.sessionDays` (7), `auth.sessionMaxDays` (30; guard 90 by migration/seed) | `AUTH.TOKEN_REFRESHED` is not audited (ADR-017); `AUTH.LOGGED_OUT`, `AUTH.SESSION_REVOKED`, `SECURITY.REFRESH_TOKEN_REUSED` | Done. (A claim that expired refresh tokens are cleaned only partly was not confirmed in code; see PROGRESS known issues) | ⚠ partial: token-cleanup limit not confirmed |
| S4 | **Permission guard** | Global JWT guard (`@Public()` opt-out) then `@RequirePermission`; permissions read from the DB per request; denied calls are audited; inactive gate/site/user are rejected. A refused saved gate (403 GATE_NOT_ALLOWED) is forgotten by the web app on any screen (ADR-059). Refused writes (4xx except 401) are logged as route pattern + code, no personal data (ADR-059). | `common/auth/*`; `x-gate-id` header | – | `SECURITY.PERMISSION_DENIED` (written by `permission.guard.ts`); `SECURITY.CROSS_TENANT_ATTEMPTED` is declared in `enums.ts` but **not written anywhere in `apps/api/src`** | Done (see note on the unused action) | ⚠ partial: `SECURITY.CROSS_TENANT_ATTEMPTED` never written |
| S5 | **Admin sessions** | Admin resets password, deactivates a user: sessions revoked in the same transaction. | `admin-users` | – | `AUTH.SESSION_REVOKED` | Done | ✔ code |

### 3.8 Branding, language, labels, PWA

| # | Feature | What it does | Where | Config | Status | Verified |
|---|---|---|---|---|---|---|
| B1 | **Branding** | App name, logo (same-site path, e.g. `/brand/logo.svg`, no external URLs), primary colour, short name, splash colour; PWA manifest per tenant. | `theme/branding.ts`, `components/BrandMark.tsx`, `GET /pwa/manifest.webmanifest` (pwa) | `branding.appName`, `branding.logoUrl`, `branding.primaryColor`, `branding.shortName`, `branding.backgroundColor` | Done. Limit: no logo upload yet; a tenant logo must be added under `apps/web/public/brand/` | ✔ code |
| B2 | **Themes** | Light, dark, high-contrast (Ant Design tokens). | `theme/*` | – | Done | ✔ code (`light`/`dark`/`contrast`) |
| B3 | **Languages en + hi** | Full English and Hindi dictionaries; per-device language switch; defaults and enabled list by config. Newer admin screens (sites, roles, import, watchlist, edit visit) are English with fallback. | `i18n/en.ts`, `hi.ts`, `enScreens.ts`, `admin7.ts` | `i18n.defaultLocale`, `i18n.enabledLocales` | Partial (Hindi gaps on some admin screens) | ✔ code |
| B4 | **Label overrides** | Tenant-level text overrides (A7). | see A7 | – | Done | ✔ code |
| B5 | **PWA** | Installable app ("Install app": login page, Host settings, the header of every signed-in area on a wide screen, and the avatar/account menu, which is where phones find it; `components/InstallButton.tsx`, `useInstallAction.tsx`), service worker (precache, push handler), idle auto-update (applies when backgrounded or idle, never mid-form, ADR-042), offline pages, icons. | `vite-plugin-pwa`, `sw.ts`, `npm run icons -w @entrygate/web` | `pwa.guardAutoUpdateIdleMinutes` (2) | Done | ✔ code |
| B6 | **Responsive UI** | All screens work at 390 px portrait: sider → drawer, tables → cards. Guard route budget 250 KB gz (currently ~245 KB). | `components/ResponsiveList`, `PageHeader` | – | Done | ✔ code |
| B7 | **Last-area memory and admin+host default** | App reopens on the last area used on this device; users who are admin and host land in Host. | `auth/lastArea.ts`, `RememberArea.tsx`, `roles.ts` (`homePathFor`, `areaFor`) | – | Done (ADR-044) | ✔ code |
| B8 | **UX helpers** | Command palette search (admin layout only, `components/CommandPalette.tsx`; other areas only when `canOpenArea`, ADR-061), first-run tours, shared empty/error states. | `features/tour/*`, `components/CommandPalette.tsx` | – | Done (ADR-033) | ⚠ partial: command palette is admin-only |

### 3.9 Live updates and platform services

| # | Feature | What it does | Where | Config | Status | Verified |
|---|---|---|---|---|---|---|
| P1 | **SSE live stream** | Server-sent events (`config.changed`, visit updates); single-use 30 s ticket (EventSource cannot send headers); max 5 per user, 500 total; heartbeat 25 s. | `POST /events/ticket`, `GET /events` (events); `live/liveClient.ts`, `live/LiveSync.tsx` in web | `live.sseEnabled`, `live.pollSeconds` | Done | ✔ code |
| P2 | **Config Core** | Typed registry, scoped resolver GATE → SITE → VISITOR_TYPE → ROLE → TENANT → default (ADR-032); sensitive keys encrypted; history; snapshot API. | `packages/shared/src/config/*`, `modules/config` | all keys | Done | ✔ code |
| P3 | **Rules engine** | json-logic with allow-listed operators, depth/size limits; used by forms, flows, policies. | `packages/shared/src/rules`, `POST /admin/rules/test` | – | Done | ✔ code |
| P4 | **Scheduler** | DB-backed task queue (approval timeout, notify ladder step, overstay scan, audit verify, retention purge, anonymise, audit archive, housekeeping, invite expiry). | `modules/scheduler` | `maintenance.nightlyHour` | Done | ✔ code |
| P5 | **Health** | `GET /health` (public; db status). | `modules/health` | – | Done | ✔ code |

### 3.10 Security hardening (SECURITY_PLAN.md, ADR-045/046/047)

Implemented 2026-12-19/20, committed locally, **not deployed**; server files exist but nothing was changed on the server.

| ID | Measure | Where | Status | Verified |
|---|---|---|---|---|
| A1 | Global per-IP (default 1200/min) and per-user (default 600/min) rate limit, 429 `RATE_LIMITED` + `Retry-After`, audited once per window (`SECURITY.RATE_LIMITED`); env `RATE_LIMIT_IP_PER_MIN`, `RATE_LIMIT_USER_PER_MIN`; `GET /health` exempt (`@SkipApiRateLimit`) | `modules/auth/auth.module.ts` (APP_GUARD order: IP limit, JWT, user limit, permission), `modules/auth/api-rate-limit.guard.ts`, `common/config/env.ts` | Done | ⚠ partial: guard location corrected |
| A2, A8 | Photo decompression-bomb limits, concurrent photo job cap; JPEG/PNG/WebP only | `files/image.ts` | Done | ✔ code |
| A3, A4 | Streamed Excel export; one heavy job per tenant+kind, two per process | `common/concurrency/heavy-job.gate.ts`, reports, audit-log, import | Done | ✔ code (path corrected) |
| A5 | Separate limits: login 10/min per IP and 10/min per account, refresh 120/min, logout 30/min | `modules/auth/auth.constants.ts` (`AUTH_LIMITS`), `auth-throttler.guard.ts` | Done | ✔ code (logout 30/min added) |
| A6, A13 | Growing login delay; absolute session lifetime (see S2, S3) | auth | Done | ✔ code |
| A7 | Cross-site refresh/logout refused (`FORBIDDEN_ORIGIN`) | auth controller | Done | ✔ code |
| A9 | Production env refuses weak settings | `common/config/env.ts` | Done | ✔ code |
| A10 | No personal data in 5xx logs | `common/errors/http-error.filter.ts` | Done | ✔ code (path corrected) |
| A11 | Route-inventory test: only approved routes may be public | `apps/api/test/route-audit-coverage.int-spec.ts` and public-route test | Done | ✔ code |
| A12 | Max 10 push devices per user | push service | Done | ✔ code |
| A14 | Node request/header timeouts | `app.setup.ts` (`applyServerTimeouts`, called from `main.ts`) | Done | ⚠ partial: location corrected (`app.setup.ts`) |
| A15 | Logo from same site only; CSP without `img-src https:` | registry `SameSiteImagePath` | Done | ✔ code |
| A16 | Dependency advisories tracked (exceljs/prisma transitive) | `deploy.sh` warning | Tracked | ✔ code |
| B1–B14 | nginx limits/headers/https redirect/timeouts/body sizes (`deploy/vps/nginx/entrygate-*.conf.tmpl`), `harden-server.sh` (ufw, sshd, fail2ban, unattended-upgrades; dry run first), DB role timeouts 120 s, backup encryption, log rotation, release ownership | `deploy/vps/` (`nginx/entrygate-site.conf.tmpl` and the other `nginx/*.conf.tmpl`, `harden-server.sh`, `setup-server.sh` sets the 120 s role timeouts; **backup encryption and log rotation were not found in `deploy/vps`**: consistent with B12–B14 being open) | **Partial**: files ready, B1/B5/B6/B9/B10/B11 only run on the owner's go; B12–B14 open; `nginx -t` and browser CSP smoke test not run | ⚠ partial: files present; backup encryption and log rotation not found in `deploy/vps` |

Open owner decisions: shared-server approval for ufw/sshd/fail2ban, provider proxy IP ranges, HSTS `includeSubDomains`, backup destination and key holder (SECURITY_PLAN §5).

### 3.11 Platform and operations

| # | Feature | What it does | Where | Status | Verified |
|---|---|---|---|---|---|
| O1 | **Audit core** | Append-only hash-chained `audit_logs` + checkpoints; write in the same transaction; redaction; dedupe of sensitive reads (10 min); DB triggers + `REVOKE` for the app role. | `modules/audit`, `packages/shared/src/audit` | Done | ✔ code |
| O2 | **Tenant scoping** | `TenantPrismaService` adds `tenant_id` to every query; site scoping through assigned sites. | `common/prisma/*` | Done | ✔ code |
| O3 | **Database and seed** | Prisma 7 + PostgreSQL; `db:setup` creates roles `entrygate_owner` / `entrygate_app`; seed gives the demo tenant, users, 4 visitor types, ~66 visits, watchlist, avatars. | `apps/api/prisma`, `scripts/` | Done | ✔ code |
| O4 | **Deploy** | `deploy/vps/` (setup-server, deploy, backup, nginx, PM2) onto the shared Linux VPS; built on the laptop. Live demo at visit.vedratech.com. **Only on the owner's explicit go.** | `deploy/vps/README.md`, ADR-021 | Done (release 2026-12-17; later work not deployed) | ✔ code |
| O5 | **Tests** | Unit (api, shared, web ~900), API integration against `entrygate_test` (~250), Playwright e2e against the real API. | `apps/*/test`, `apps/web/e2e` | Done. Last full e2e run predates the 2026-12-19/20 changes | ⚠ partial: test counts are approximate, not re-counted |
| O6 | **In-app mock API** | `npm run dev:mock -w @entrygate/web`: whole web app without server/DB. Mock handlers must follow API changes. | `apps/web/src/api/mock/*` | Done | ✔ code |

---

## 4. Built: "Host confirms meeting" (Met host), ADR-050

**Verified: ✔ code** (built 2026-12-20; see G15, H6, R5 for files and tests).

Client requirement: the visitor meets the host; the host marks it in the app; the guard can see it.

| Decision | As built |
|---|---|
| Who marks | Only the **visit's own host** (the employee linked to the caller's user), from **My visitors**, one tap, **no note**. Admins and other hosts get 403 `NOT_YOUR_VISIT`; guards have no `approval.decide` (403). `visits.host_met_at` + `visits.host_met_by` (user) are recorded. |
| When | Only while the visit is **CHECKED_IN** (409 `INVALID_STATE` before check-in or after check-out). Set once; a repeat answers 200 with the unchanged visit and writes nothing. No undo. |
| Where the guard sees it | **Met / Not met yet**, live, on **Inside now**, the **visit details** drawer, and **check-out** (search results and the done card). |
| Check-out when not met | A **warning**; check-out is **not blocked** (two-tap confirm on Inside now shows it; the check-out page shows it on the done card). Offline queued check-out unaffected. |
| Setting | `visit.hostConfirmsMeeting` (boolean, **default true**, TENANT / SITE). Off: the API leaves `hostMetAt` out of every visit summary (so no button, status or warning) and refuses `POST /visits/:id/met` with 403 `HOST_MEET_DISABLED`. |
| Audit | `VISIT.HOST_MET` on the visit timeline, same transaction, `meta.minutesAfterCheckIn` only (no personal data). SSE `visit.updated` after commit. |
| Reports | "Met host" column (time) in the visitor-register export; time also in the visit drawer. Dashboard: not added. |
| Not done | Push-notification "Mark as met" action (the service worker holds no token, so the button could only open the app); undo; a note. |

---

## 5. In progress (uncommitted work by other sessions)

Nothing listed. ADR-049 (full mobiles for `visitor.mobile_view`) was committed in ceffee9 and is in H5 and §8; ADR-053 (server-side masking for the guard everywhere, check-in without the number) is in G2, G11 and H5.

---

## 6. Where things live (map)

**Verified: ✔ code** (every path exists).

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

## 7. Config keys index (42 registry keys) — Verified: ✔ code (regenerated from `CONFIG_REGISTRY`, identical; `visit.hostConfirmsMeeting` added 2026-12-20)

Generated from `CONFIG_REGISTRY`. Scopes are where an override may be set; resolution order GATE → SITE → VISITOR_TYPE → ROLE → TENANT → default. `null` default = "not set / use the lower-level value". Never rename a key that may have overrides.

| Key | Category | Default | Scopes | What it does |
|---|---|---|---|---|
| `visit.requiresApproval` | Visits | `null` | TENANT, SITE, GATE | Force host approval on or off at this level. "Use visitor type setting" keeps each type’s own choice. |
| `visit.photoRequired` | Visits | `null` | TENANT, SITE, GATE | Force the photo step to be required or optional at this level. "Use visitor type setting" keeps each type’s own choice. |
| `visit.consentCheckbox` | Visits | `false` | TENANT, SITE, GATE | On: the guard must tick "The visitor agrees" below the privacy notice. Off: the notice is shown without a tick box and continuing counts as accepting it. Either way the visit records which notice was shown and when. |
| `visit.hostConfirmsMeeting` | Visits | `true` | TENANT, SITE | On: hosts get a "Mark as met" button for visitors who are inside, and guards see "Met host" or "Not met yet" on Inside now, the visit details and check-out (check-out still works, with a warning). Off: no button and no status. |
| `visit.maxDurationMinutes` | Visits | `null` | TENANT, SITE, GATE | After this the visit is flagged as overstay. Empty = use the visitor type’s own maximum. Visitor types with "Limit the length of stay" off have no limit, whatever is set here (ADR-065). |
| `visit.overstayGraceMinutes` | Visits | `0` | TENANT, SITE | Extra minutes after the expected check-out time before a visitor is shown as overstaying. |
| `visit.expirePendingAtDayEnd` | Visits | `true` | TENANT, SITE | A visitor still waiting for approval when the site's day ends (and for at least an hour) becomes "Expired" and leaves the waiting list. |
| `visit.checkoutUndoSeconds` | Visits | `120` | TENANT, SITE, GATE | How long after a check-out the guard can take it back (a reason is required and recorded). 0 = no undo. |
| `visit.offlineCheckoutMaxHours` | Visits | `24` | TENANT, SITE | A check-out saved on a guard device while offline keeps the time it really happened when it is sent within this many hours; older ones use the time the server receives them. |
| `invite.enabled` | Visits | `true` | TENANT, SITE | Hosts pre-register visitors (name, mobile, date and time) and the gate sees them on its "Expected" list. Off = no new invites at this level; existing ones stay. |
| `invite.autoApprove` | Visits | `true` | TENANT, SITE | An invited visitor is let in without waiting for the host, who is told the visitor has arrived. Not applied when the watchlist raises an alert. Off = the normal approval rules apply. |
| `invite.maxDaysAhead` | Visits | `30` | TENANT, SITE | How far ahead a visit can be booked. |
| `invite.maxVisitorsPerInvite` | Visits | `20` | TENANT, SITE | Most people one invite can name (at most 20). |
| `invite.shareDayList` | Visits | `true` | TENANT | Hosts can make one PDF of who is coming on a day (time, name, mobile, company) and share it (e.g. on WhatsApp). Full mobiles only for users allowed to see them; every PDF is audited. Off = button hidden, server refuses. |
| `invite.arrivalEarlyMinutes` | Visits | `120` | TENANT, SITE | The gate can use the invite this many minutes before the expected time. Earlier, the visitor is checked in as a walk-in. |
| `invite.arrivalLateMinutes` | Visits | `240` | TENANT, SITE | The invite stays usable this many minutes after the expected window ends; then the visitor is marked as not arrived. |
| `visitor.identifier` | Visitors | `{"type":"MOBILE","label":"Mobile number","uppercase":true}` | TENANT | What identifies a returning visitor: mobile number, email, an ID number or a custom code (ADR-024). |
| `approval.callHostAfterSeconds` | Approvals | `60` | TENANT, SITE, GATE | How long the guard waits for the host’s answer before the "Call host" button appears. |
| `approval.policyId` | Approvals | `null` | TENANT, SITE, GATE, VISITOR_TYPE | Use this approval policy here instead of the one linked to the visitor type. Empty = the visitor type’s policy, then the rule-based policies. |
| `approval.fallbackApprover` | Approvals | `null` | TENANT, SITE | Who decides when nobody in an approval step can (for example the host has no app login): ROLE:<CODE> or USER:<id>. Empty = skip to the next step. |
| `approval.defaultTimeoutMinutes` | Approvals | `null` | TENANT, SITE, GATE | For visitor types that need approval but have no policy: after this many minutes the gate is told the host did not answer. Empty = wait without a time limit. |
| `badge.numberFormat` | Badges | `"{SITE}-{YYMMDD}-{SEQ:4}"` | TENANT, SITE | Tokens: {SITE}, {YYMMDD} (or {YYYY}/{YY}, {MM}, {DD}) and {SEQ:4}. Site, full date and sequence are required. |
| `badge.signatureLines` | Badges | `true` | TENANT, SITE | Print two blank lines at the bottom of the visitor pass, one for the visitor and one for the employee they met, to sign by hand. |
| `badge.mobileDisplay` | Badges | `MASKED` | TENANT, SITE | The visitor's mobile number on the pass (screen, print, shared PDF): masked, full or hidden. |
| `badge.instructionsEnabled` | Badges | `false` | TENANT, SITE | Safety notice in print and PDF (header band, a sign per rule, ADR-074): lower half of the A4 sheet, second page on A6 paper and rolls. |
| `badge.instructions` | Badges | 10 usual factory/office rules | TENANT, SITE | The instructions, one per line (at most 10). |
| `badge.shareEnabled` | Badges | `false` | TENANT, SITE | Shows "Share PDF" beside "Print badge", to send the pass on WhatsApp, Telegram, e-mail… Every PDF made is audited. Off = button hidden. |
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
| `i18n.timeFormat` | Language | `"12h"` | TENANT | How times are shown on every screen, on the badge, in the Excel visitor register and in the invite PDF: 12-hour (02:35 pm) or 24-hour (14:35) (ADR-063). |
| `pwa.guardAutoUpdateIdleMinutes` | App | `2` | TENANT, SITE, GATE | On every screen, a waiting app update is applied when the app goes to the background or after this many minutes without input, never while a form is being filled in. 0 = off (users tap Reload). |
| `maintenance.nightlyHour` | App | `2` | TENANT | Local hour (0–23, time zone of the first site) at which the audit check, photo purge, anonymisation and audit archive run. |
| `integrations.webhookSigningSecret` | Integrations | (secret) | TENANT | Signs outgoing integration webhooks (Phase 3). Stored encrypted; it is never shown again after saving. |

---

## 8. Permissions index (18 codes)

Source: `packages/shared/src/config/permissions.ts` (`PERMISSIONS`) at commit 3a5bfb6, regenerated by script. Default roles: SA = SUPER_ADMIN, AD = ADMIN (both get all), SEC = SECURITY_ADMIN, GU = GUARD, HO = HOST, AU = AUDITOR. **Verified: ✔ code** (codes, groups, labels and default roles match `PERMISSIONS` / `DEFAULT_ROLE_PERMISSIONS`).

| Code | Group | Label | Default roles |
|---|---|---|---|
| `visit.checkin` | Visits | Check visitors in | SA AD SEC GU |
| `visit.checkout` | Visits | Check visitors out | SA AD SEC GU |
| `visit.override` | Visits | Admit without approval | SA AD SEC |
| `visit.edit` | Visits | Edit visits | SA AD SEC |
| `visit.view` | Visits | View visits | SA AD SEC GU |
| `visit.view_all_sites` | Visits | View visits at all sites | SA AD SEC |
| `invite.create` | Visits | Invite visitors | SA AD SEC HO |
| `invite.manage` | Visits | Manage all invites | SA AD SEC |
| `approval.decide` | Approvals | Approve visitors | SA AD HO |
| `report.view` | Reports | View reports | SA AD SEC |
| `report.export` | Reports | Export reports | SA AD SEC |
| `watchlist.manage` | Security | Manage the watchlist | SA AD SEC |
| `org.manage` | Administration | Manage sites, gates and employees | SA AD |
| `user.manage` | Administration | Manage users and roles | SA AD |
| `config.manage` | Administration | Configure the system | SA AD |
| `audit.view` | Audit | View the audit trail | SA AD SEC AU |
| `audit.export` | Audit | Export the audit trail | SA AD AU |
| `visitor.mobile_view` | Visits | See full mobile numbers | SA AD SEC HO AU (ADR-049; without it the API sends masked numbers only, ADR-053) |

`SECURITY_ADMIN` does not get `approval.decide`; `GUARD` does not get `visitor.mobile_view` (ADR-049).

---

## 9. Glossary

**Verified: ✔ code** for the status list (`VisitStatus` has exactly these 8 values), config scopes and `LOCKED_ROLE_CODES`; other terms are definitions, checked against the code paths cited in §3.

| Term | Meaning |
|---|---|
| **Tenant** | One client company. All data carries `tenant_id`. |
| **Site / Gate** | A building (own time zone) / an entrance of a site where a guard works. Users are assigned to sites; the guard device sends `x-gate-id`. |
| **Visit** | One person's stay, from check-in request to check-out. Statuses (`VisitStatus`): `INVITED`, `PENDING_APPROVAL`, `CHECKED_IN`, `CHECKED_OUT`, `REJECTED`, `BLOCKED`, `CANCELLED`, `NO_SHOW`, `EXPIRED` (state machine: SYSTEM_DESIGN §7.1). |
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
