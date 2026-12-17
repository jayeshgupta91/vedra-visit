# Entry Gate: Progress & Handoff

> **New session? Read this first.** The phase/wave plan is in [ROADMAP.md](ROADMAP.md). Then read the design section for the next task.
> Update this file at the end of every task (`progress-update` skill). Facts only; mark anything untested as untested.

## Current status

| | |
|---|---|
| **Build step** | Step 1 of 7: foundation (in progress) |
| **State** | Step 1 waves 1–3 done. Wave 3 (backend-dev, 2026-12-17): RequestContext, AuditService (hash chain, verify), auth (password/PIN, JWT + rotating refresh cookie, lockout, rate limit), global JWT + permission guards, `/me`, audit integrity endpoints; 85 unit + 28 integration tests green. Next: wave 4 review/verification |
| **Last updated** | 2026-12-17 |
| **Goal** | Working MVP demo for the client (SYSTEM_DESIGN §16, step 7) |

## 🎯 CLIENT DEMO: 2026-12-18 at 13:00. The DEMO TRACK has priority

Follow **[DEMO_PLAN.md](DEMO_PLAN.md)** (demo story, waves D0–D4, API contract, simplifications). Shared contracts for the demo are in `packages/shared/src/contracts/forms.ts` + `visits.ts`. Demo-ready cut-off: 10:00 on 2026-12-18 (user rehearsal). ROADMAP Step 2+ resumes after the demo.

**Demo track status (2026-12-17 evening):** D0 done (review fixes: #1, #3, #4, #7b, #9 + frontend items; rest deferred). **D1 done**: migration `visits_core` (8 tables) + demo seed (4 types, 66 visits, 3 inside incl. 1 overstay, repeat visitor 9876543210). **D2 done**: all demo APIs (unit 189, int 61, curl smoke of the full story) and all 10 demo screens with Vedra Visit branding (web tests 77; guard route 258.5 KB, over budget). **D2b done**: identifier + photo reuse + `/visits/mine` + `hostPhone`; guard route 234.6 KB; full checks green (unit+web 286, int 68, build). **D2c** (user-approved): admin people management (`/admin/users`: staff logins + employees/hosts; contract `packages/shared/src/contracts/admin-users.ts`, ADR-025). **Backend done** (module `apps/api/src/modules/admin-users`, 14 routes, SYSTEM_DESIGN §8.2 "People administration"; api+shared unit 136, int 93 incl. `admin-users.int-spec.ts` 25; API rebuilt and running on :4100). **Frontend done** (`/admin/users` "Users & hosts": Staff logins + Employees tabs, mock + real-API click-tested; web tests 135). **D2c done**: web 135 tests, int 93, API unit green. **D2d backend done** (user-approved: security supervisor + auditor roles, ADR-026, contract `packages/shared/src/contracts/security.ts`): `/watchlist` CRUD (`watchlist.manage`, migration `watchlist_management` adds `watchlist.id_number_masked`, 2 demo entries ALERT 9000000001 / BLOCK 9000000002 seeded), `PATCH /visits/:id` (`visit.edit`, audited `VISIT.EDITED` on the visit timeline), `GET /audit/export` csv/xlsx (`audit.export`, audited `DATA_ACCESS.AUDIT_EXPORTED`); unit 350 (api+shared+web), int 114 incl. `security-features.int-spec.ts` 21; dev DB migrated + re-seeded, API rebuilt and running on :4100. Frontend screens: frontend-dev (in progress in parallel). **D3 done**: `apps/web/e2e/demo-story.spec.ts` + `hardening.spec.ts` (strict two-tab, n15): full e2e 33/33 three runs in a row (`E2E_SKIP_PREVIEW=1` skips the :4173 preview). Publish-toast bug it found is fixed (toast owned by ConfigStudioPage, FormBuilder `onPublished`). **D4 done**: `docs/DEMO_SCRIPT.md` updated with the e2e findings. Dev DB reset + migrated + seeded clean on 2026-12-17 night; API restarted on :4100. **D2d running** (user-approved 2026-12-17 night): complete SECURITY_ADMIN + AUDITOR roles: watchlist management, supervisor visit edit (`PATCH /visits/:id`, extend stay), audit export (csv/xlsx); contract `packages/shared/src/contracts/security.ts`, ADR-026; backend-dev ‖ frontend-dev. After it: full checks, rerun e2e, reset DB, update DEMO_SCRIPT (watchlist scene). **Committed locally** 2026-12-17 (`616dfb7`, branch main, not pushed). **Since then:** on-screen keypads removed (PinKeypad, NumberPad): PIN and mobile use the device keyboard (`inputMode` tel/numeric). **D2e running** (user-approved): sites & gates editor, custom roles & permissions, employee CSV import (contract `packages/shared/src/contracts/org-admin.ts` incl. shared `parseCsv`, ADR-027) by backend-dev ‖ frontend-dev (new screens) ‖ frontend-dev (mobile compliance of ALL existing screens + `e2e/mobile.spec.ts`); seed gives Rahul + inside-now visitors generated avatar photos (fixes e2e scene 5 on a fresh DB). After D2e: full checks, full e2e, DB reset, DEMO_SCRIPT update (watchlist, sites, roles, import, PIN field), commit. **D2e backend done** (backend-dev, ADR-027, SYSTEM_DESIGN §8.2 "Organisation set-up"): module `apps/api/src/modules/org-admin` (13 routes: `/admin/sites/tree`, sites + gates CRUD/status, `/admin/roles/all`, `/admin/permissions`, roles CRUD, `/admin/employees/import`), additive `OrgAdminErrorCode` + `LOCKED_ROLE_CODES` in the contract; inactive gates/sites hidden from `GET /gates` and refused at check-in with 409 GATE_INACTIVE (JwtAuthGuard no longer 403s a closed gate of the user's own sites); JSON body limit 3 MB; nginx 180 s timeout for the import route; seed avatar photos (`prisma/seed-photos.ts`, 4 visitors, idempotent). No migration. api+shared unit 191, int 141 (+2 opt-in timing), API on :4100 (PID 5300). Import: argon2id kept; at most 500 PIN rows per file (400 IMPORT_TOO_MANY_PINS, `EMPLOYEE_IMPORT_MAX_PIN_ROWS`), ≤ 2 hashes in flight; 2000 rows / 500 PINs measured 22 s on the loaded laptop, ≈ 19 s estimated on one unloaded vCPU (ADR-027). **Next:** the user rehearses; deploy to visit.vedratech.com only on the user's go (DNS verified: resolves, Let's Encrypt cert issued, currently falls through to cozy's default site until our Nginx site exists). D2b scope: configurable visitor identifier (MOBILE default / EMAIL / ID_NUMBER / CUSTOM; contract in `packages/shared/src/contracts/visitor-identifier.ts`, ADR-024), repeat-visitor card with photo reuse, admin setting card, `GET /visits/mine`, `hostPhone`, guard bundle back under 250 KB. Then: full checks → D3 E2E → D4 DEMO_SCRIPT. Open: npm install fails locally ("Cannot read properties of null"); web added qrcode 1.5.4 / @types/qrcode 1.5.6 to package.json by hand; verify the lock. Domain `visit.vedratech.com` DNS is at Namecheap (CNAME visit → r1m6y.aiccloud.online + provider custom domain); **deploy only when the user says so**.
**Deployment prepared, NOT run:** `deploy/vps/` (README, setup-server.sh, deploy.sh, ADR-021). Shared cozyinvites VPS (`cozy-staging`), built on the laptop, isolated user/DB/port 4100. **Deploy only when the user says so**; their domain is needed.

## ⚠ INTERRUPTED, then RESUMED (2026-12-17): read before continuing

Step 1 **wave 5 (review fixes) was stopped mid-way** because the usage limit was reached.
- **db-engineer: DONE.** n12 and n13 fixed and verified (see `docs/reviews/step-1-review.md`).
- **backend-dev: STOPPED, partial.** It was fixing items #1 (BLOCKER), #2, #3, #4, #6, #7, #9-server and n1–n7/n11 in `apps/api/src` + `packages/shared`, and was starting to write tests. Its edits are **unverified and may be incomplete or not compile**.
- **frontend-dev: STOPPED, partial.** It was fixing #5 (vite `xfwd`), #8 (409 org-code field), #9 (cross-tab refresh), n9, n10 in `apps/web`; it was editing `LoginPage.tsx` when stopped. **Unverified.**
- Nothing is committed to git, so there is no baseline to diff against. Inspect the changed files directly.

**Resume check (2026-12-17):** typecheck OK, tests 163/163, lint 1 error (`apps/web/src/api/refreshCoordinator.ts:119`). The stopped backend agent had changed **no** files, so all backend items are still open. The frontend had done #5, #8, n9 and n10; #9 (`refreshCoordinator.ts`) was written but untested. Wave 5 was relaunched: backend-dev (all backend items) and frontend-dev (finish #9 + tests + strict two-tab E2E).

**Next task when resuming:**
1. Run `npm run typecheck`, `npm run lint` and `npm run test` to see the state of the partial edits.
2. For each open item in `docs/reviews/step-1-review.md`, check whether the code already fixes it; finish the rest (backend-dev for the api items, frontend-dev for the web items), with tests.
3. Run `npm run build && npm run test:e2e`; make `two-tabs.spec.ts` assert no logout.
4. Update the review file statuses, then this file; mark Step 1 done; start Step 2 (ROADMAP §3).

## Next task

**Step 1, wave 4: `test-engineer` ‖ `code-reviewer`** (ROADMAP §3 Step 1).
- **test-engineer:** run `npm run test:unit` and `npm run test:int` (needs local Postgres; integration tests use fresh tenants in `entrygate_test`, re-runnable). Add what's missing: cross-tenant attempts through more routes, expired access token (clock mocking), refresh of an expired token, deactivated user mid-session, recordAccess re-queue on DB failure. Then log in through the real web app (`npm run dev`, demo accounts SETUP §4) as admin/guard/host and check the role layouts, reload (refresh cookie) and logout.
- **code-reviewer:** review wave 3 against CONVENTIONS: `apps/api/src/common/{context,auth,prisma}`, `apps/api/src/modules/{audit,auth,users}`, `packages/shared/src/audit`, `apps/api/test`. Focus: tenant scoping (base `PrismaService` uses are commented as deliberate), audit completeness, secrets/personal data in audit/logs, ADR-015…018.
- Open follow-ups for other agents: **frontend-dev**: show an "organisation code" field on 409 `ACCOUNT_AMBIGUOUS` and resend with `tenantSlug`; coordinate refresh across tabs (BroadcastChannel/lock), because two tabs refreshing with one cookie trigger reuse detection (ADR-017). **db-engineer**: `ALTER DATABASE … SET timezone = 'UTC'` in `db-setup.mjs` and `-c TimeZone=UTC` for the seed's Prisma client (ADR-018).

## Build checklist

### Setup
- [x] Business plan: `PLAN.md`
- [x] System design v2.1: `docs/SYSTEM_DESIGN.md` (config core, push approvals, audit trail, UX + PWA)
- [x] Project memory: `CLAUDE.md`, `docs/CONVENTIONS.md`, `docs/DECISIONS.md` (ADR-001…010), `docs/SETUP.md`, this file
- [x] Agents: backend-dev, frontend-dev, db-engineer, test-engineer, code-reviewer, docs-keeper
- [x] Skills: progress-update, new-api-module, add-config-key, add-audit-event, db-change, new-web-page, dev-env
- [x] Git repo initialised (branch `main`, nothing committed yet), `.gitignore`
- [x] `.env` (gitignored, generated secrets) + `.env.example`
- [x] `scripts/db-setup.mjs`: DBs `entrygate` + `entrygate_test`, roles `entrygate_owner` / `entrygate_app`. Verified: app role can do DML on owner tables, DDL is blocked

### Step 1: Foundation
- [x] Monorepo scaffold + tooling (lint, format, typecheck, test): wave 1, verified 2026-12-17
- [x] Prisma schema: org & access tables + refresh_tokens + audit_logs/audit_checkpoints; first migration `init_org_access_audit` (append-only triggers + REVOKE verified on entrygate_test)
- [~] Audit core: append-only (DB, wave 2); RequestContext, AuditService (same tx, advisory lock, hash chain, recordOutcome, batched recordAccess, verifyChain + checkpoints), `diff()`/redaction: done and tested (wave 3). The automatic Prisma diff extension is `TODO(step-2)` (no admin CRUD yet)
- [x] Auth: password + PIN login, JWT + rotating refresh cookie with reuse detection, lockout, rate limit, audit of logins: verified by integration tests and curl against the dev DB (2026-12-17). Not yet clicked through in the real web app
- [x] Roles & permission guard: global JWT guard (`@Public()` opt-out), `@RequirePermission` guard with audited 403, permission catalogue in shared; `x-gate-id` validation
- [x] Seed: demo tenant, site, gates, roles, admin/security/guard/auditor + 5 PIN hosts (idempotent, verified twice)
- [x] Web: app shell (AntD 6 theme light/dark/high-contrast, PWA manifest + SW skeleton), login, role layouts: verified 2026-12-17 against the in-app mock API (typecheck/lint/35 tests/build; click-through in headless Edge). **Not yet tested against the real API** (wave 3)
- [~] Tests: auth, permission guard, audit (append-only, same-tx rollback, chain, tamper detection), tenant scoping written by backend-dev (85 unit + 28 integration); wave-4 test-engineer verification pending

### Step 2: Config Core
- [ ] Registry, scoped resolver, config_entries/history, snapshot API + SSE `config.changed`, generated settings UI

### Step 3: Visitor types, forms, flows
- [ ] Lookups, visitor types, Form Builder (rules, draft/publish), Flow editor, DynamicForm, FlowRunner

### Step 4: Check-in / check-out
- [ ] Auto-fill, camera, upload + sharp, watchlist, visit create, badge + QR, check-out, Inside now (SSE), offline check-out queue

### Step 5: Approvals & notifications
- [ ] Approval policies, notification router + ladder, scheduled tasks, Web Push, ring screen, "Call host"

### Step 6: Reports, audit screens, retention
- [ ] Reports + Excel, dashboard, audit log/timeline/history/integrity, retention + archive jobs, labels/i18n, badge designer

### Step 7: Demo readiness
- [ ] Presets, config import/export, branding, demo data, README, Playwright E2E, Lighthouse checks

## Blockers / open questions (for the client)
1. Badge printer type and model (thermal 58/80 mm vs A4/A6)
2. Which visitor types need approval; who approves when the host doesn't answer
3. Hosts on Android or iPhone (iPhone needs Home Screen install for push)
4. Retention period; whether ID card images must be stored
5. Working hours / holidays per site

## Known issues / tech debt
- Audit log partitioning deferred (ADR-007).
- `entrygate_owner` has CREATEDB for Prisma's shadow DB (dev only; don't grant in production).
- TypeScript stays on 6.0.3 until typescript-eslint supports TS 7 (ADR-011).
- `TODO(step-2)`: lockout (5/15 min), session length (7 days) and auth rate limit (20/min) are constants in `apps/api/src/modules/auth/auth.constants.ts`; move to the config registry. Automatic Prisma diff extension (`apps/api/src/modules/audit/audit-diff.ts` header).
- `TODO(step-5)`: alert admins when `verifyChain` finds a BROKEN chain (`audit.service.ts`). No nightly verification job yet (needs the scheduler).
- Token rotation is not audited (ADR-017); unknown-email logins and untargeted rate-limit hits are only logged (ADR-016).
- **Confirmed by E2E (wave 4):** two tabs of one browser reloading at the same instant log the user out in 4 of 6 rounds (2 stay in, 1 tab out, 3 both out; identical on 3 runs). Both send the same refresh cookie, the second is treated as reuse (ADR-017), the session is revoked and the cookie cleared. Needs frontend cross-tab single-flight (Web Locks / BroadcastChannel) or a short reuse grace window on the API. Characterised by `apps/web/e2e/two-tabs.spec.ts`.
- Refresh sessions slide forever (7 days per rotation); no absolute session cap yet.
- Throttler storage is in memory (single API process); a cluster would need shared storage.
- Expired refresh tokens are never deleted yet (cleanup job, step 5 scheduler).
- People admin (ADR-025): lists capped at 500 without a cursor; password policy is a schema constant (`NewPasswordSchema`, TODO(step-2) registry); `GET /admin/employees` shows full phones without a `DATA_ACCESS` record; no CSV import yet.
- `TODO(step-2)`: `employees.department` is free text; replace with `department_item_id` → lookup_items (`schema.prisma`).
- `entrygate_test` keeps every test run's tenants (suspended afterwards) and audit rows; they can't be deleted (by design). The harness doesn't reset the DB, it uses fresh tenants. Reset manually only if it grows too large (drop/re-create the schema like `db:reset`, then the tests re-apply migrations).
- Root `npm run db:migrate` does not forward `--name`; create migrations inside `apps/api` (SETUP §4, db-change skill).
- `push_subscriptions` (§7) not created yet: step 5.
- `npm install` warns about deprecated transitive packages (inflight, glob 7, rimraf 2, fstream, uuid 8), mostly via exceljs. Harmless for now; review in P2 hardening.
- When upgrading a dependency that has an install script, update root `allowScripts`, or its native build won't run (ADR-013).

## Session log (newest first)

- **2026-12-17 night: D2e-B mobile compliance (frontend-dev).** All existing screens now work at 390 px portrait: admin sider -> hamburger Drawer (compact header, name + Log out in the drawer), guard/auditor/host headers compact, tables -> tappable cards (`components/ResponsiveList`, audit log + today's log + users + watchlist), filter bars stack (`eg-toolbar`/`eg-filters`), `ChoiceFilter` (Segmented -> Select), Config Studio type Select, form builder Edit/Preview tabs, scrollable charts, full-width drawers/modals via `styles.css`, 44 px action buttons, sticky check-in bar with solid background (it covered the consent checkbox on a phone: real bug found by the test), vertical Field layout in reset dialogs, ring overlay/badge/status screens scaled. New: `lib/useMediaQuery.ts`, `test/viewport.ts`, `e2e/mobile.spec.ts` + `mobile` Playwright project (12 tests, all roles, drawers, guard+host story, 390x844 touch, overflow assert against the device width because Chrome widens innerWidth). Web unit 248, lint 0 errors, build ok; eslint now ignores playwright-report/test-results. Not covered: real-device iOS Safari (safe-area only checked by CSS), landscape phone.

### 2026-12-17 night: Demo D2e backend (backend-dev): sites & gates, custom roles, employee CSV import
- New module `apps/api/src/modules/org-admin`: `sites-admin.service.ts` (tree, site/gate create/update/status, 409 rules under advisory lock `eg.org:<tenant>`), `roles-admin.service.ts` (list, catalogue, create/update/delete, ROLE_LOCKED, reserved codes, no escalation → 403 CANNOT_GRANT_PERMISSION + denied audit), `employee-import.service.ts` (dryRun/apply, all-or-nothing, PIN hashing before the tx with ≤ 4 in flight, one `ADMIN.EMPLOYEES_IMPORTED` with counts), pure `org-admin-rules.ts`, `employee-import-rules.ts` + specs. Contract additions (additive): `OrgAdminErrorCode`, `LOCKED_ROLE_CODES`.
- Changed: `org.service.ts` (`GET /gates` = active gates at active sites), `jwt-auth.guard.ts` (inactive gate of own sites accepted without location), `visits.service.ts` (`resolveSite` → 409 GATE_INACTIVE), `app.setup.ts` (JSON limit 3 MB), `people-rules.ts` (`linkedUserSiteIds`, shared with `employees-admin.service.ts`), `route-audit-coverage.int-spec.ts`, `deploy/vps/nginx-entrygate.conf` (import route 180 s).
- Seed: `prisma/seed-photos.ts` gives Rahul Sharma + the 3 inside-now visitors an avatar JPEG stored like an upload; dev DB re-seeded twice (4 photos, no duplicates).
- Verified: typecheck (api, shared, web) OK; eslint apps/api + packages/shared clean; prettier on changed files; api+shared unit 191/191; `npm run test:int` 141 passed + 2 skipped (the `IMPORT_PERF=1` timing tests), incl. `org-admin.int-spec.ts` 28; `npm run build -w @entrygate/api` OK; dev DB re-seeded (no migration); API restarted on :4100 (PID 5300), health ok; curl smoke of tree/roles/permissions/dry-run import and Rahul's photo (200 image/jpeg). Web unit failures seen in the same run (UsersScreens.spec 8, LoginPage.spec 1) are in apps/web (other agents' area).
- Coordinator decision applied: PIN rows capped at 500 per import (400 IMPORT_TOO_MANY_PINS), hashing ≤ 2 at a time, argon2id unchanged; int test for the cap. The web should show IMPORT_TOO_MANY_PINS (new code) in the import wizard.

### 2026-12-17 night: Demo D2e web (frontend-dev): sites & gates, roles & permissions, employee CSV import
- New screens (mobile-first, 360 to 1280 px), contract `packages/shared/src/contracts/org-admin.ts`, ADR-027:
  - `/admin/sites` (`org.manage`): `pages/admin/SitesPage.tsx` (replaced the placeholder), `features/admin/org/` (`SiteCard`, `SiteDrawers` = site and gate add/edit drawers, `OrgDrawer` shell with a sticky Save row, `siteModel.ts`, `orgForm.ts`). Cards in a responsive grid; codes are read-only on edit; Deactivate/Reactivate behind a Popconfirm with Undo in the toast; 409s (`SITE_HAS_ACTIVE_VISITS`, `LAST_ACTIVE_SITE`, `LAST_ACTIVE_GATE`, `*_CODE_TAKEN`, `INVALID_TIMEZONE`) in plain language; changes invalidate `['admin','sites']` and `['gates']`.
  - `/admin/roles` (`user.manage`, nav "Roles & permissions" after Users & hosts): `pages/admin/RolesPage.tsx`, `features/admin/roles/` (`RoleDrawer`, `PermissionChecklist`, `roleModel.ts`). Vertical grouped checklist (no matrix); locked roles read-only; permissions the admin lacks are disabled with a tooltip AND a visible line (phones have no hover); "Changes apply within 15 minutes or at next login."; delete custom role (disabled with reason while in use). Changes invalidate `['admin','roles']` (the staff role select) and the staff list.
  - Employee CSV import: "Import CSV" button on the Employees tab (the only edit to `EmployeesTab.tsx`), wizard `features/admin/import/` (`EmployeeImportModal`, `ImportPreview`, `importModel.ts`), a lazy chunk. Shared `parseCsv`; rejects empty, missing required columns (code, name, siteCode), more than 2000 rows, files over 2 MB; dry run, errors-only filter, Import enabled only with 0 errors; the file is not uploaded, PINs are never shown or copied into the preview, the mutation uses `gcTime: 0`.
- Hooks `api/orgAdmin.ts`; error codes added to `api/errors.ts`; labels in `i18n/enScreens.ts` (blocks "Organisation set-up", prefixes `sites.`, `roles.`, `import.`, `org.err.`); routes + nav entry (`app/routes.tsx`, `layouts/navConfig.tsx`).
- Mock (`api/mock/mockOrgStore.ts` shared state of sites/gates/roles, `mockOrgAdmin.ts` handlers incl. audit records and the import; `mockAdminUsers.ts` now reads roles and sites from the store; `GET /gates` is answered from the site tree, so a gate added or switched off shows at the gate). The mock site HQ has gates G1 Main Gate and G2 Gate 2 (Goods) (ids as in the visits mock).
- Verified: web typecheck, eslint (my files clean) and prettier; new tests `siteModel.spec.ts`, `roleModel.spec.ts`, `importModel.spec.ts`, `OrgScreens.spec.tsx` (sites, roles, import against the mock). Build OK; guard route 237.9 KB gz (budget 250), login 296.9, host 334.0, admin 357.9, auditor 483.3 (not enforced). Headless Playwright click-test on the mock at 390 px and 1280 px: add gate G3 then deactivate, add site (timezone search), create role with suggested code and delete it, locked role read-only, import with a bad row then fixed and applied; no horizontal overflow; screenshots checked.
- Backend-driven follow-ups: PIN-row cap checked before the dry run (`EMPLOYEE_IMPORT_MAX_PIN_ROWS`, 500) and `IMPORT_TOO_MANY_PINS` mapped using its details; "this can take up to a minute" notice while applying (no client timeout exists, so slow imports just wait); upsert note "empty cells keep the current values"; reserved role codes (`LOCKED_ROLE_CODES`) refused client-side; roles note reworded (server immediate, menus within 15 min); gate selector falls back to the first active gate with a notice when the remembered gate is closed (`api/gate.ts` `useGateNotice`, `GateSelector`), and a `GATE_INACTIVE` mutation error refetches `['gates']` (`queryClient.ts`). Real-API click-test on :5173 passed at 1280 px (add gate then deactivate, create and delete a custom role, import dry run with a bad row, fix, apply, deactivate the test employees) and 390 px (read-only views).
- Not done: Hindi labels for the new screens (English only; falls back); UsersScreens.spec cards no longer render `.ant-card` after the mobile agent's `listParts.tsx` change (their area).

### 2026-12-17 night: Demo D2d web (frontend-dev): security supervisor + auditor screens
- New: `/admin/watchlist` (`pages/admin/WatchlistPage.tsx`, `features/security/*`, `api/security.ts`); "Edit visit" drawer opened from `VisitDetailDrawer` (purpose, custom answers, Extend stay +30 min / +1 h / +2 h, mandatory reason, only changed fields; `customData` sends changed keys only); audit **Export** modal on both audit pages (`features/audit/AuditExportModal.tsx`, filename from Content-Disposition via `apiRequest` `onHeaders`, `lib/download.ts`). Errors mapped (WATCHLIST_*, INVALID_EXPECTED_OUT, EXPORT_TOO_LARGE; duplicate offers "View existing entry" from `details.entryId`).
- Nav: ADMIN_NAV gained Watchlist and a "Gate" group (Inside now, Today's log, Check-in); guard header shows "Admin area" for anyone who can open /admin (no dead ends). SECURITY_ADMIN lands on /admin: Dashboard, Watchlist, Reports, Audit, Gate group. AUDITOR lands on /auditor: Audit log, Visit timeline; Integrity check + Export are buttons (Export only with audit.export; hidden for security).
- Mock: `api/mock/mockWatchlistStore.ts` is the single source of truth for the mock gate lookup/check-in AND the Watchlist screen (9000000001 ALERT, 9000000002 BLOCK); `mockSecurity.ts` = watchlist, PATCH visit, audit export.
- Verified: web typecheck/eslint/prettier clean, web tests 188 passed (new: watchlistModel, editVisitModel, auditExportModel, download, SecurityScreens, AuditExportModal), build OK, guard route 236.2 KB gz (budget 250). Headless Playwright click-test on the mock AND on the real API via :5173 (add BLOCK -> guard refused -> deactivate; duplicate + view existing; extend Imran Shaikh then restored; auditor CSV + Excel download; integrity check; admin has Export, security does not). Test watchlist entry "Zed Testperson" left INACTIVE (entries cannot be deleted); seeded entries untouched; Imran's expected-out restored (seconds truncated).
- Not done: Hindi labels for the new screens (English only; falls back); guard visit-status page has no Edit button (edit is in the detail drawer of Inside now / Today's log); customData edit was unit/mock tested but not click-tested on the real API.

### 2026-12-17: Demo D2d backend (backend-dev): security supervisor + auditor features
- Contract `packages/shared/src/contracts/security.ts` (orchestrator), ADR-026. New module `apps/api/src/modules/watchlist` (controller, service, pure `watchlist-rules.ts` + spec): `GET/POST /watchlist`, `PUT /watchlist/:id`, `POST /watchlist/:id/status`. ID stored as HMAC (visits' scheme) + masked; 409 WATCHLIST_DUPLICATE for a second ACTIVE entry per mobile/ID (advisory lock); 400 WATCHLIST_IDENTIFIER_REQUIRED via a dedicated pipe.
- Migration `20261217200000_watchlist_management` (`watchlist.id_number_masked` + length CHECK); applied to `entrygate` and `entrygate_test`; app-role grants verified (default privileges). Seed: `prisma/seed-watchlist.ts` (deterministic ids, idempotent, verified twice).
- `PATCH /visits/:id` (`visits/visit-edit.ts` pure planner + spec; `VisitsService.edit`); `detail()` split into `loadDetail()` so the edit response doesn't add a VISIT_VIEWED record.
- `GET /audit/export` (`audit/audit-export.ts` pure CSV/row mapping + spec; `AuditLogService.export`, streamed in batches, frozen at the chain head; method-level `audit.export`).
- Tests: `test/security-features.int-spec.ts` (21), route-audit-coverage updated (4 routes), `test/helpers.ts` `addRoleUser()`. Ran: `npm run typecheck` OK, `eslint apps/api packages/shared` 0 problems, prettier clean, `npm run test:unit` 350 passed, `npm run test:int` 114 passed, `npm run build -w @entrygate/api` OK, curl smoke (security list, guard 403, auditor CSV export) OK.
- Open: `TODO(step-4)` re-run the watchlist check when an edit changes a visit's ID number; 413 EXPORT_TOO_LARGE has no integration test (needs > 100 000 rows).

### 2026-12-17: Demo D2c backend (backend-dev): admin people management
- New module `apps/api/src/modules/admin-users` (controller, `StaffUsersService`, `EmployeesAdminService`, pure `people-rules.ts`, DB `people-checks.ts`): `/admin/users` (+ password, pin, status, unlock), `/admin/roles`, `/admin/sites`, `/admin/employees` (+ pin, status). ADR-025; SYSTEM_DESIGN §8.2 "People administration".
- Auth: `AuthService.revokeUserSessions(tx, …)` (same-tx revocation + `AUTH.SESSION_REVOKED`); AuthModule now exports `AuthService` + `PasswordHasher`. `TenantTx` type exported from `tenant-prisma.service.ts`.
- Shared contract (additive): `AdminPeopleErrorCode` incl. new PASSWORD_NEEDS_EMAIL, MANAGER_CYCLE, EMPLOYEE_INACTIVE, USER_NOT_FOUND, EMPLOYEE_NOT_FOUND.
- Verified: typecheck (all workspaces) OK; eslint + prettier on api/shared OK; `vitest --project api --project shared` 136 passed (15 new in `people-rules.spec.ts`); `npm run test:int` 93 passed (new `admin-users.int-spec.ts` 25; route-audit-coverage updated); build OK; API restarted (old PID 16088 stopped, new PID 19932), health 200, read-only smoke of the 4 GET routes on the dev DB.
- `npm run test:unit` overall: 4 failures in `apps/web/src/features/admin/users/UsersScreens.spec.tsx`, which frontend-dev is writing in parallel (not backend).
- No schema change. Known: a pg `DeprecationWarning` (concurrent `client.query`) comes from Prisma loading several `include` relations inside an interactive transaction; harmless.

### 2026-12-17: Step 1 wave 4 (test-engineer): real web + real API E2E and gap tests
- Installed `@playwright/test` 1.66.0 (exact, `apps/web` devDependency; `npm install -D --save-exact -w @entrygate/web @playwright/test` failed with an npm internal error, `npm install -D --save-exact @playwright/test@1.66.0 -w @entrygate/web` worked) + `npx playwright install chromium`. Root script `test:e2e`. Files in `apps/web/e2e/`: `playwright.config.ts` (starts API :4100, Vite dev :5173, build+preview :4173; projects app / pwa / audit; 1 worker), `support.ts`, `global-setup.ts`, `auth.spec.ts`, `two-tabs.spec.ts`, `pwa.spec.ts`, `zz-audit.spec.ts`, `tsconfig.json`.
- API gap tests (`apps/api/test/`): `route-audit-coverage.int-spec.ts` (enumerates the real Nest routes; every non-GET route must be listed with its audit action(s) or a documented reason, no stale entries, only auth + health are public) and `prisma-utc.int-spec.ts` (ADR-018: session TimeZone is UTC; 4 timestamps round-trip to the millisecond, also as DB text; a SQL +05:30 value reads back correctly).
- Commands: `npm run db:reset && npm run db:migrate && npm run db:seed` (dev DB), `npm run build`, `npm run test:e2e` run 6 times; the last 3 consecutive runs 18/18 passed. Earlier failures were two test bugs of mine, fixed: service-worker "activating" race, and the failed-PIN counter of E003 accumulating across runs (now reset in global-setup). `npm run test`: 21 files / 160 tests passed (148 + 12 new). `npm run lint`, `npm run typecheck`, `npm run format:check` clean.
- Findings: (1) **Two tabs reloading at the same time log the user out** (confirmed, see Known issues). (2) The rest of the Step 1 "Done when" list works in a real browser: staff roles land in /admin, /admin, /guard, /auditor; reload keeps the session via the proxy; logout kills it; PIN E002 lands in /host; wrong password/PIN messages; 5 wrong shows the locked message (correct password refused while locked); a guard on /admin* sees "You do not have access". (3) PWA in the production build: valid manifest with 192/512 icons, `/sw.js` registers and activates, no `/api` response is cached. (4) After the suite: AUTH LOGGED_IN/LOGGED_OUT/LOGIN_FAILED/ACCOUNT_LOCKED rows present, no password/PIN text in changes/meta/label/reason, `POST /audit/integrity/verify` returns OK.
- The dev DB `entrygate` now contains E2E audit rows (append-only; `db:reset` clears them) and the extra user `e2e-lock@demo.local`.


### 2026-12-17: Step 1 wave 3 (backend-dev): RequestContext, audit core, auth, guards
- `common/context` (AsyncLocalStorage store + middleware; registered as Nest module middleware because body-parser drops ALS), `common/prisma/tenant-scope.ts` + `TenantPrismaService`, `common/auth/auth.decorators.ts`; `modules/audit` (AuditService, chain, diff/redaction, `GET/POST /audit/integrity[/verify]`), `modules/auth` (controller, service, lockout, credentials, JWT/permission/throttler guards), `modules/users` (`GET /me`). Shared: canonical JSON + hash input, SYSTEM/DATA_ACCESS actions, `SECURITY.REFRESH_TOKEN_REUSED` (replaces `AUTH.REFRESH_REUSE_DETECTED`), `ACCOUNT_AMBIGUOUS`/`GATE_NOT_ALLOWED`, optional `tenantSlug` on login, `contracts/audit.ts`. `SYSTEM.APP_STARTED` per active tenant in `main.ts`.
- Tests: `apps/api/vitest.integration.config.ts` + `apps/api/test/` (global setup migrates entrygate_test; fresh tenants per file). Scripts `test:unit`, `test:int`; root `npm run test` includes `api-int`.
- Verified: `npx vitest run --project api --project shared` 12 files / 85 passed; `npm run test:int` 3 files / 28 passed, run 3× (re-runnable); `tsc --noEmit` api + shared OK; `eslint apps/api packages/shared scripts vitest.config.ts` 0 problems. apps/web not checked (frontend-dev's area).
- Manual (dev DB, `node dist/main.js`): admin login 200 + cookie (HttpOnly, SameSite=Strict, Path=/api/v1/auth) → /me 200 → refresh 200 → logout 204 (cookie cleared; old access token and cookie then 401); PIN demo/E001/1234 200; auditor wrong password ×5 → 401×4 then 423 (right password also 423); guard → /audit/integrity 403; admin verify → OK up to seq 14. audit_logs rows 1–15 as expected. API stopped afterwards. `auditor@demo.local` was locked until 13:05 UTC (expires by itself, or re-seed).
- Problem found: Prisma 7 adapter-pg parses `timestamptz` without the offset; with the server zone Asia/Calcutta all Dates were +05:30 off (broke the chain check). Fixed with UTC sessions (ADR-018).
- Docs: ADR-015 (ambiguous email), 016 (events without tenant), 017 (token claims, per-request permissions, no rotation audit), 018 (UTC); SYSTEM_DESIGN §7, §8.1 (new), §11.6; CONVENTIONS §3; SETUP scripts + troubleshooting; new-api-module skill.
- Deviation: login success action stays `AUTH.LOGGED_IN` (existing enum, past-tense rule) instead of `AUTH.LOGIN_SUCCEEDED`.

### 2026-12-17: Step 1 wave 2 (db-engineer): first schema, audit protection, seed
- `apps/api/prisma/schema.prisma`: Tenant, Site, Gate, Role, RolePermission, User, Employee, RefreshToken, AuditLog, AuditCheckpoint (`///` docs). Migration `20261217121424_init_org_access_audit`: generated DDL + hand-written CHECKs, trigger fn `eg_block_append_only_change()` (row UPDATE/DELETE + statement TRUNCATE on both audit tables), `REVOKE UPDATE, DELETE, TRUNCATE … FROM entrygate_app`.
- `seed.ts`: idempotent upserts, argon2id, roles from `DEFAULT_ROLE_PERMISSIONS` (SUPER_ADMIN not seeded per tenant, ADR-014); no audit rows (chain belongs to AuditService). `prisma.config.ts` seed runs tsx with `--conditions=@entrygate/source`. api `db:migrate` now also runs `prisma generate`.
- Docs: SYSTEM_DESIGN §7 + §11.3, ADR-014, SETUP (scripts, "Demo accounts (local only)", troubleshooting), db-change skill step 2.
- Verified: `db:reset && db:migrate && db:seed` on `entrygate` → 5 roles / 31 permissions / 9 users / 5 employees; seed re-run gives the same counts. On `entrygate_test` (migrate deploy) as `entrygate_app`: INSERT audit_logs/checkpoints OK; UPDATE/DELETE/TRUNCATE → 42501 permission denied; as owner → 42501 trigger "append-only"; CHECK + UNIQUE(tenant_id, seq) reject bad rows; SELECT on all 9 other tables OK; `audit_logs_id_seq` USAGE = true; DDL denied. Throwaway script deleted.
- `typecheck` + `test` for api/shared pass (16 + 13 tests); `eslint` on api/packages/scripts clean. Full `npm run typecheck`/`lint` currently fail only in `apps/web` (frontend-dev work in progress, not touched).
- Problem: root `npm run db:migrate -- --name x` doesn't forward args, so Prisma hung on its name prompt; ran inside `apps/api` instead. Prisma 7 `migrate dev` doesn't regenerate the client (seed failed with `undefined.upsert`); fixed in the script.

### 2026-12-17: Step 1 wave 1 (backend-dev): monorepo + API foundation
- Root: `tsconfig.base.json` (strict, ESM nodenext), solution `tsconfig.json` (`tsc -b`), `eslint.config.mjs` (type-aware; React rules ready for apps/web), Prettier, root `vitest.config.ts` (projects), `.npmrc` (save-exact), scripts (SETUP §4), `scripts/db-reset.mjs`.
- `packages/shared`: enums (VisitStatus, RoleCode, AuditCategory, AUTH/SECURITY actions, ActorType, Outcome), permission catalogue + default role permissions, contracts (auth §3.1, errors, health). Builds to dist; Vite/Vitest/typecheck read src through the `@entrygate/source` export condition (ADR-012).
- `apps/api`: NestJS 12.7.2 skeleton: Zod env validation, `/api/v1` prefix, global Zod pipe + `createZodDto`, error filter, helmet, cookie-parser, CORS = WEB_ORIGIN, PrismaService (Prisma 7.10.1 + adapter-pg), `GET /health`, `prisma.config.ts` (owner URL), schema with generator/datasource only, seed stub. All later API deps installed.
- `apps/web`: package.json + deps only, plus a README for frontend-dev.
- TS: tested 7.0.2. Nest decorators and the Prisma client worked; typescript-eslint and the Nest CLI don't support it. Chose 6.0.3 (ADR-011). Also ADR-012 (build layout) and ADR-013 (env, db:reset, allowScripts).
- Verified: `npm install`, `npm run typecheck` and `npm run build` OK; `npm run lint` 0 problems; `npm run test` 6 files / 29 tests passed; `prettier --check` clean. `node dist/main.js` + curl `/api/v1/health` → 200 `{"status":"ok","db":"ok"}`. 404 and bad JSON return the error shape; CORS only returns WEB_ORIGIN. `npm run dev` serves health. `db:reset` (refuses `entrygate_test`), `db:migrate`, `db:migrate:deploy` and `db:seed` ran OK.
- Fixed: npm 11 blocks install scripts, so argon2/prisma/@prisma/engines/esbuild went into `allowScripts`. Root `dev` used `concurrently -k`, which killed the API when the empty web script exited; now `--kill-others-on-fail`. Lint error in `scripts/db-setup.mjs` (useless regex escape, no behaviour change).
- Not done: `db:studio` not run.

### 2026-12-17: Planning and project setup
- Wrote PLAN.md and SYSTEM_DESIGN.md (v1 → v2.1). Requirements added by the user along the way: highly configurable; no WhatsApp/email (push approvals instead); full audit trail; latest, easy-to-use frontend with full PWA.
- Found the local PostgreSQL 18 service on :5432 (it also hosts other projects' DBs: never touch them). Created the entrygate DBs and roles via `npm run db:setup`; verified the privilege split.
- Latest library versions checked on npm: React 19.3.1, Vite 8.4.4, antd 6.7.4, vite-plugin-pwa 2.0.0, React Router 8.5.5, TanStack Query 5.108.7, NestJS 12.7.2, Prisma 7.10.1 (8 is RC: don't use yet), Zod 4.6.7, TypeScript 7.0.2, Vitest 5.1.2, Playwright 1.66.0.
- Created CLAUDE.md, conventions, ADRs, setup docs, 6 agents and 7 skills.
- Not done: any application code. Nothing committed to git yet (the user hasn't asked).
