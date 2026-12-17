# Architecture Decision Log

Append-only. Newest at the bottom. Format: ID · date · decision · context · alternatives · consequences.
Never edit an accepted entry. To reverse one, add a new entry that supersedes it.

---

### ADR-001 · 2026-12-17 · Build a custom product instead of adopting open source
- **Context:** The client needs visitor tracking; Vedra Tech wants a reusable, sellable product. Options reviewed: Frappe Visitor Management (MIT), Odoo gate-pass modules (AGPL/paid), EasyVisit (unclear licence), Visitas (Apache, too simple).
- **Decision:** Build our own.
- **Consequences:** Full ownership and branding; more build time. The configuration engine is our main differentiator.

### ADR-002 · 2026-12-17 · Modular monolith (NestJS) on a shared 2 GB server
- **Context:** The production server is shared with 2 other backends and has 2 GB RAM. Load is a few hundred visits per day.
- **Decision:** One NestJS process; no Redis or MinIO in the MVP.
- **Consequences:** ~150 MB RAM. Jobs use DB-backed scheduled tasks; files go on local disk behind a storage adapter.

### ADR-003 · 2026-12-17 · Configuration engine is the core
- **Decision:** A typed config registry (Zod) with scope inheritance (system → tenant → site → gate → visitor type), json-logic rules, versioned forms/flows/policies, config bundles and presets.
- **Alternatives:** An ad-hoc settings table; a custom DSL; JS snippets (unsafe).
- **Consequences:** More upfront work in steps 2–3; new clients are onboarded through config only.

### ADR-004 · 2026-12-17 · Approvals by Web Push + in-app ring + guard call (no WhatsApp/email yet)
- **Context:** The client has no WhatsApp Business or email provider at present.
- **Decision:** Web Push (VAPID) with notification action buttons, a full-screen ring when the app is open, and a "Call host" `tel:` fallback for the guard. Email, SMS, WhatsApp and voice are adapters, off by default.
- **Consequences:** Free. iPhone hosts must install the PWA to the Home Screen. Push needs HTTPS (a tunnel for phone testing locally).

### ADR-005 · 2026-12-17 · Tamper-evident audit trail in the same transaction
- **Decision:** An append-only `audit_logs` table (trigger + grants), a per-tenant SHA-256 hash chain, nightly verification, and the audit row written in the same transaction as the change.
- **Consequences:** No change without a record. Slight write overhead; a per-tenant advisory lock serialises audit inserts (fine at this volume).

### ADR-006 · 2026-12-17 · Use the locally installed PostgreSQL 18 for development
- **Context:** The developer machine already runs PostgreSQL 18 as a Windows service (it also hosts other projects' DBs).
- **Decision:** Use it instead of Docker Postgres. A dedicated `entrygate` DB with `entrygate_owner` (migrations) and `entrygate_app` (runtime) roles, created by an idempotent setup script. Integration tests use a separate `entrygate_test` DB.
- **Consequences:** Docker Compose for Postgres is dropped from local dev (still usable for CI later). Never touch other databases.

### ADR-007 · 2026-12-17 · Audit log partitioning deferred
- **Context:** The design (§11.8) calls for monthly partitions. The volume is ~0.7 GB/year, and partitioning complicates Prisma (composite PK) and migrations.
- **Decision:** Start with a single `audit_logs` table and the right indexes. Introduce partitioning together with the archive job in step 6, if still warranted.
- **Consequences:** Simpler step 1. Migrating to partitions later needs a one-time table swap.

### ADR-008 · 2026-12-17 · Latest frontend stack, ease of use and full PWA as requirements
- **Context:** The client demo must feel modern and be very easy for guards and hosts. Hosts approve from their phones (ADR-004).
- **Decision:** React 19.x, Vite 8, Ant Design 6 (design tokens for per-tenant branding, dark/high-contrast), React Router 8, TanStack Query 5, vite-plugin-pwa 2 (Workbox, `injectManifest`). UX rules in SYSTEM_DESIGN §9.1 and PWA capabilities in §9.2 are acceptance criteria, not polish.
- **Consequences:** Per-tenant manifest endpoint; offline check-out queue; photos/ID images never cached by the service worker; Lighthouse checks in the test suite.

### ADR-009 · 2026-12-17 · Database roles and default privileges
- **Decision:** `scripts/db-setup.mjs` (idempotent) creates `entrygate_owner` (schema owner, runs migrations, CREATEDB for Prisma's shadow DB in dev only) and `entrygate_app` (runtime, DML only). It uses `ALTER DEFAULT PRIVILEGES`, so ordinary tables need no per-migration grants. Append-only tables explicitly revoke UPDATE/DELETE/TRUNCATE.
- **Consequences:** A compromised API can't alter the schema or rewrite audit history. Migrations must always run as the owner (`MIGRATION_DATABASE_URL`).

### ADR-010 · 2026-12-17 · Project memory lives in the repo
- **Decision:** `CLAUDE.md` (entry point), `docs/PROGRESS.md` (status/handoff), `docs/DECISIONS.md` (ADRs), `docs/CONVENTIONS.md`, `docs/SETUP.md`, plus project agents (`.claude/agents/`) and skills (`.claude/skills/`). Every session ends with the `progress-update` skill.
- **Consequences:** Any Claude session or developer can continue with no chat history.

### ADR-011 · 2026-12-17 · TypeScript 6.0.3, not 7.0 (for now)
- **Context:** TS 7.0.2 (native compiler) is the npm `latest`. We tested it on 2026-12-17 in a scratch project with NestJS 12.7.2, Prisma 7.10.1, typescript-eslint 8.76.0, ESLint 10.17.0 and Vitest 5.1.2.
- **Evidence:**
  - Works: `tsc` 7.0.2 compiled Nest classes with `experimentalDecorators` + `emitDecoratorMetadata` (`design:paramtypes` emitted, and `NestFactory.createApplicationContext` resolved a 2-level DI graph). It also type-checked a generated Prisma 7 client (`prisma-client` generator, ESM). TS 7 enforces the TS 6 `rootDir` rule (error TS5011 without it).
  - Breaks: **typescript-eslint 8.76.0** declares the peer `typescript >=4.8.4 <6.1.0` (`npm install` fails with ERESOLVE). Forced in, ESLint aborts with "typescript-eslint does not support TS 7.0", because TS 7's package exposes no compiler API (`require('typescript')` only has `version`, `versionMajorMinor`). `@nestjs/cli` 12.0.15 pins `typescript ~6.0.2`.
  - Not affected: Vite/Vitest transpile with Oxc, not tsc.
- **Decision:** Pin `typescript@6.0.3` (latest 6.x) for every workspace. Type-aware linting is a CONVENTIONS requirement, and running TS 6 and TS 7 side by side doubles the toolchain for little gain at our size.
- **Consequences:** One compiler everywhere. Re-evaluate when typescript-eslint supports TS ≥ 7.1 (typescript-eslint issue #10940). TS 6 defaults `types` to `[]`, so each tsconfig lists its ambient types (`node`, later `vite/client`).

### ADR-012 · 2026-12-17 · Monorepo build: ESM, `tsc -b` for Node, shared consumed as source by Vite/Vitest
- **Context:** `@entrygate/shared` is used by the API (Node, compiled by tsc) and the web app (Vite). NestJS 12 and the Prisma 7 client are ESM. Node can't run `.ts` files from `node_modules`, and Vite gives the best HMR when it reads source.
- **Decision:**
  - All workspaces are ESM (`"type": "module"`, `module: nodenext`, `.js` import specifiers).
  - `@entrygate/shared` builds to `dist/` with `tsc -b`. Its `exports` add a custom condition `"@entrygate/source": "./src/index.ts"` before `types`/`default`.
  - The API's runtime and build use `dist/` (`apps/api/tsconfig.build.json` references `packages/shared/tsconfig.build.json`, so `tsc -b` builds shared first). The API's `tsconfig.json` (typecheck/lint, `noEmit`), its Vitest config, and later the web app's Vite/tsconfig resolve `@entrygate/source`, so **typecheck, tests and `vite dev` never need a prior build**.
  - API dev loop: `tsc -b -w` + `node --watch dist/main.js`. tsx/esbuild aren't used for the API because esbuild can't emit decorator metadata (Nest DI needs it). Vitest 5's Oxc transform does emit it (proven by `health.controller.spec.ts`, which builds a real Nest testing module), so `unplugin-swc` isn't needed.
- **Alternatives:** Source-only shared package (Nest would need a bundler or a TS loader at runtime); dist-only shared package (the web app would need a shared watcher during dev); the Nest CLI (heavy, pins its own TS).
- **Consequences:** `npm run build` = `tsc -b` + web build. The Prisma client is generated into `apps/api/src/generated/prisma` (gitignored) on `npm install` (api `postinstall`) and on `build`.

### ADR-013 · 2026-12-17 · Env via `process.loadEnvFile` + Zod; own `db:reset`; npm `allowScripts`
- **Env:** The API validates the root `.env` with a Zod schema at startup (`apps/api/src/common/config/env.ts`) and exposes it as `APP_ENV`. We don't use `@nestjs/config`: Node's built-in loader plus one schema is smaller and fails fast with variable names only (never values). Real environment variables win over the file (production uses PM2 env).
- **db:reset:** `prisma migrate reset` drops and re-creates the `public` schema. That loses the default privileges that let `entrygate_app` use owner-created tables (ADR-009), and it re-applies migrations before they could be restored. `scripts/db-reset.mjs` instead runs as `entrygate_owner`, refuses any DB other than `entrygate` (checked in the URL and on the live connection) and refuses under `NODE_ENV=production`. It re-creates the schema with the same grants as `db-setup.mjs`. Rebuild with `db:migrate && db:seed`.
- **npm 11 install scripts:** npm 11.19 blocks dependency install scripts unless listed in `allowScripts`. The root `package.json` allows exactly `argon2`, `prisma`, `@prisma/engines` and `esbuild` (version-pinned). A dependency upgrade must update these entries, or its native build silently won't run.

### ADR-014 · 2026-12-17 · First schema: text + CHECK for code lists, DB-level append-only for both audit tables, app-generated UUID v7
- **Context:** Step 1 wave 2 created the first migration (`init_org_access_audit`). Several shape choices will be copied by every later table.
- **Decision:**
  - **Code-list columns** (`tenants.status`, `audit_logs.actor_type`/`outcome`, `audit_checkpoints.status`) are `text` + named CHECK constraints in the migration SQL, not Postgres/Prisma enums. The values live in `packages/shared/src/enums.ts` (single source of truth for API, web and Zod); a CHECK is easy to replace in a later migration, while enum values can't be removed or renamed.
  - **Both** `audit_logs` and `audit_checkpoints` are append-only: one trigger function `eg_block_append_only_change()` blocks UPDATE/DELETE (row) and TRUNCATE (statement) for every role, and `entrygate_app` has UPDATE/DELETE/TRUNCATE revoked. Extra CHECKs: `action LIKE category || '.%'`, SHA-256 hex hashes, `prev_hash` NULL only at `seq = 1`.
  - `audit_logs` has **no foreign keys except `tenant_id`**: it keeps actor name/role and ids as they were, so the record outlives deleted users/sites.
  - UUID v7 ids are generated by the app (`uuid` package), no DB default, so every id is known before insert (needed for audit `entity_id` in the same transaction).
  - `users.email` is unique per tenant and stored lowercase (CHECK). Because `POST /auth/login` has no tenant, there is also a plain `INDEX(email)`; the auth service must reject an email that matches active users in more than one tenant.
  - The seed creates the 5 tenant-level system roles but **not SUPER_ADMIN**, which is a platform role (managing tenants); seeding it per tenant would let a tenant admin with `user.manage` assign it.
  - Single-column FKs (not composite `(tenant_id, id)` FKs): cross-tenant references are prevented by the tenant-scoped Prisma helper, not by the DB. Revisit if a tenancy bug ever slips through review.
- **Consequences:** Adding a code (e.g. a new actor type) needs a migration that replaces the CHECK and an update to `enums.ts`. The step-6 archive/partition job can't delete audit rows at runtime; it needs a reviewed migration (partition swap, ADR-007). On dev, only `db:reset` (drop schema) clears audit rows; the test DB harness must do the same.


### ADR-015 · 2026-12-17 · Email login across tenants: refuse ambiguous emails, optional `tenantSlug`
- **Context:** `users.email` is unique per tenant only (ADR-014), but `POST /auth/login` (ROADMAP §3.1) sends only `{ email, password }`. One person can have accounts in two client organisations (e.g. a Vedra Tech consultant).
- **Decision:** The auth service looks the email up across all ACTIVE tenants (active users only, at most 5 candidates).
  - 0 matches: argon2 verify against a dummy hash, 401 `INVALID_CREDENTIALS`; nothing is audited (there is no tenant chain to write to, ADR-016), only a log line without the email.
  - 1 match: normal login.
  - Several matches: the password is verified against each. If none matches, it is an ordinary failure, counted (lockout) and audited in every matching tenant, 401. If at least one matches, **409 `ACCOUNT_AMBIGUOUS`** ("enter your organisation code"), audited as `AUTH.LOGIN_FAILED` / DENIED / `reason: ACCOUNT_AMBIGUOUS` in each matching tenant. The API never picks a tenant on a guess.
  - `LoginRequestSchema` gets an optional `tenantSlug` (backwards compatible) that restricts the lookup to one tenant; the web app sends it after a 409.
- **Alternatives:** Log in to the first match (wrong tenant, silent data exposure); always require the organisation code (worse UX for the 99 % case); make email globally unique (blocks legitimate multi-tenant users).
- **Consequences:** 409 is only returned to a caller who knows a valid password, so it doesn't help account enumeration. The web login page needs an "organisation code" field shown on 409 (frontend TODO).

### ADR-016 · 2026-12-17 · Audit events without a tenant
- **Context:** The audit trail is a hash chain per tenant (`audit_logs.tenant_id` NOT NULL). Some events happen before or outside any tenant: process start, a login with an unknown email, a rate-limit hit with no identifiable target.
- **Decision:**
  - **No tenant-less chain.** Process-level events are copied into every ACTIVE tenant's chain: `SYSTEM.APP_STARTED` (meta: version, NODE_ENV) is recorded once per active tenant from `main.ts` after the server listens (not in a lifecycle hook, so integration tests don't write it).
  - Pre-authentication events are recorded in the tenant they target when that is known: PIN login (slug), email login with exactly one matching tenant, refresh/logout (token's tenant). Rate-limit hits use the same rules (slug, single-tenant email, refresh cookie) and are recorded at most once per IP + route + window.
  - When no tenant can be determined (unknown email or slug, rate limit without a target), the event is only written to the server log, without personal data.
- **Alternatives:** A platform pseudo-tenant chain (needs a tenants row that isn't a client, and every tenant-scoped query/report would have to exclude it); skipping the boot event (the design lists "app start/version" under SYSTEM).
- **Consequences:** Restarts add one row per active tenant (`node --watch` in dev adds one per rebuild). Probing unknown accounts leaves no audit trace, only logs; the rate limit still applies to it.

### ADR-017 · 2026-12-17 · Access-token claims, per-request permissions, refresh tokens
- **Decision:**
  - JWT (HS256, 15 min, `iss=entrygate`, `aud=entrygate-api`) carries only `sub` (user), `tid` (tenant), `rol` (role code, informational) and `sid` (session = refresh-token family id). **No permissions in the token.**
  - The global JWT guard loads the user, role permissions and session on every request through the tenant-scoped client (two indexed queries). A role change or deactivation applies immediately, and logout or reuse detection also invalidates live access tokens (the session must have an unrevoked token).
  - Refresh tokens are 256-bit random values; only HMAC-SHA256(JWT_REFRESH_SECRET, token) is stored. Cookie `eg_refresh`: httpOnly, SameSite=Strict, Path=/api/v1/auth, Secure unless plain-http development, 7-day sliding expiry. Rotation is a conditional update (`revoked_at IS NULL`); presenting a rotated token, or losing a concurrent rotation race, revokes the whole family and records `SECURITY.REFRESH_TOKEN_REUSED`.
  - Token rotation is **not audited** (`AUTH.TOKEN_REFRESHED` stays reserved): every open tab refreshes every 15 minutes, which would outnumber business events. Login, logout, lockout, reuse and revocation are audited. This is a deliberate exception to "every state change is audited"; revisit with an `audit.logTokenRefresh` setting in step 2.
  - The login lockout (5 tries, 15 min) and rate limit (20/min per IP per auth route) are constants with `TODO(step-2)` to move them to the config registry.
- **Alternatives:** Permissions or a permission version in the token (saves a query but keeps stale rights for up to 15 min, and still needs a lookup to compare versions); opaque access tokens (a DB lookup anyway, no gain).
- **Consequences:** Two DB queries per authenticated request (fine at this scale). Strict reuse detection means two browser tabs refreshing with the same cookie at the same moment log the user out; the web client single-flights refresh per tab, cross-tab coordination is a frontend TODO.

### ADR-018 · 2026-12-17 · Database sessions run in UTC
- **Context:** The Prisma 7 pg adapter parses `timestamptz` text without its offset. The local server's default zone is `Asia/Calcutta`, so every Date read through Prisma was 5 h 30 min late (found by the audit chain test: hashes computed with the DB clock didn't match the read-back `at`).
- **Decision:** PrismaService opens every connection with `options: '-c TimeZone=UTC'`. AuditService reads the DB clock as epoch milliseconds, independent of the zone.
- **Consequences:** All app reads/writes of timestamps are UTC (CONVENTIONS §2). Other clients that use Prisma (the seed, scripts) should set the same option; a DB-level `ALTER DATABASE … SET timezone = 'UTC'` in `db-setup.mjs` would make it the default for every client (db-engineer follow-up).

### ADR-019 · 2026-12-17 · Refresh-token grace window with a deterministic successor
- **Context:** Strict reuse detection (ADR-017) logged guards out in two normal situations: a refresh response lost on flaky Wi-Fi (the retry presents the already rotated token) and two tabs refreshing with the same cookie at the same moment (review #4, #9; the E2E `two-tabs.spec.ts` lost the session in 4 of 6 rounds).
- **Decision:**
  - The successor of a refresh token is **derived, not random**: `successor = HMAC(HMAC(JWT_REFRESH_SECRET, "eg.refresh.successor"), presentedToken)`. Login still issues a random token. Only the server can compute a successor (secret + raw predecessor; the raw token is never stored).
  - A rotated token presented again within **30 s** (`REFRESH_REUSE_GRACE_SECONDS`) of its rotation, while its successor is still unrevoked (nobody has refreshed with it yet), gets **that same successor** back plus a new access token. No database write, so nothing to audit. The losing request of a concurrent rotation race takes the same path.
  - Outside the window, or once the successor was used, it is reuse as before: the family is revoked and `SECURITY.REFRESH_TOKEN_REUSED` is recorded.
  - `POST /auth/refresh` clears the cookie only on a 401; a 5xx keeps it (review #3).
- **Alternatives:** Re-rotate to a new sibling and revoke the unused successor (the reviewer's sketch): with two tabs the cookie jar can end up holding the revoked sibling, which is then reuse at the next refresh 15 minutes later; a deterministic successor gives every concurrent response the identical cookie. Client-only single-flight: needed too (frontend, Web Locks), but doesn't cover lost responses.
- **Consequences:** For up to 30 s after each rotation, a stolen copy of the just-rotated token gets a working session without being detected immediately; it is detected at the next rotation, when one side presents a used token outside the window. The window is a constant for now (`TODO(step-2)`: config registry with the other auth settings). Tokens rotated before this change have random successors, so replaying them is reuse (transitional only).

### ADR-020 · 2026-12-17 · Locked accounts in the ambiguous-email login
- **Context:** Review #1 (blocker): with an email shared by two tenants, a correct password on a **locked** account still answered 409 `ACCOUNT_AMBIGUOUS` while wrong ones answered 401, and failures on locked accounts were not counted, so the lockout never stopped password guessing (ADR-015).
- **Decision:** Every candidate is still verified with argon2 (timing). Locked candidates never count as a match: each attempt on them is audited as `AUTH.LOGIN_FAILED` / DENIED / `ACCOUNT_LOCKED`, whatever the password. Only unlocked candidates can produce 409; with no unlocked match the attempt is counted on every unlocked candidate (lockout) and answered 401, or 423 (earliest unlock time) once every candidate is locked.
- **Consequences:** A correct password for a locked account is indistinguishable from a wrong one. Known open items (deferred until after the client demo): the lockout TOCTOU under a parallel burst (review #2) and the timing difference of N argon2 checks for shared emails (review n1).

### ADR-021 · 2026-12-17 · Deploy on the shared cozyinvites VPS: build on the laptop, isolated runtime
- **Context:** The user deploys to the VPS that runs cozyinvites (1 vCPU, 2 GB RAM, no swap). cozyinvites builds on the server; with one core, the user wants Entry Gate built locally and pushed, and kept isolated from cozyinvites.
- **Decision:** `deploy/vps/` follows cozy's pattern (releases + `current` symlink, own Linux user `entrygate` + PM2 daemon, backup before migrate, health check + automatic rollback). Differences:
  - The laptop builds `dist/` + the web bundle; the server only runs `npm ci --omit=dev -w @entrygate/api`. Native modules get Linux binaries, so node_modules is never shipped.
  - Migrations and the demo seed run from the laptop through an SSH tunnel as `entrygate_owner`, so the server needs no Prisma CLI or tsx.
  - The owner password is root-only (`migrate.env`); backups run as root via the `postgres` peer login. A compromised API process can't obtain schema-owner rights to rewrite the audit trail.
  - Visitor photos live in `/var/lib/entrygate/uploads` and are never served by Nginx.
  - The Nginx site is picked by Host, on ports 80/3000 like cozy prod. It reuses cozy's `cozy-common.conf` (real IP, `$cozy_proto`) and sends `X-Forwarded-For $remote_addr` to the API.
  - `SEED=1` deploys must replace the public demo credentials (`set-demo-passwords.mjs`).
- **Consequences:** Deploys work from Git Bash with the `cozy-staging` ssh alias. The server's Node must be ≥ 22. Not yet run against the real server.

### ADR-022 · 2026-12-17 · Product name "Vedra Visit"
- **Decision (user):** the product is marketed as **Vedra Visit** by Vedra Tech, tagline "Smart visits. Seamless check-ins.", at `visit.vedratech.com`. Targets: corporate offices, schools, commercial buildings.
- **Consequences:** user-facing text (web app, manifest, badge, docs) says "Vedra Visit". Internal code names (`entrygate` packages, DB, roles, `eg_` cookies/keys) are unchanged to avoid churn. The tenant's own name and logo still frame the app inside (configurable branding). Schools need Phase-2 features (guardian pickup, authorised-pickup lists); present them as upcoming.

### ADR-023 · 2026-12-17 · Demo-track visit API: lifecycle choices
- **Context:** wave D2 (DEMO_PLAN) implements the visit journey against the shared contract in one evening; several behaviours were not fixed by the contract.
- **Decision:**
  - Approvals live in the visits module (`ApprovalsController` → `VisitsService.decide`): single-step host approval is one move of the visit state machine. Every status change goes through `VisitsService.transition()` (state table in `visit-state.ts`, optimistic `WHERE status = <from>`, audit rows in the same tx). Approve/override also write `VISIT.CHECKED_IN` (`meta.via`) so "check-ins" are countable with one action filter.
  - Check-out clears `qr_token`, so a used badge answers 404 (contract: "unknown/used token").
  - A pending visit records the submitting gate/guard as `check_in_gate_id`/`check_in_by`; `check_in_at` is set on admission. An override leaves the host's approval row PENDING (the approvals CHECK allows only PENDING/APPROVED/REJECTED); `/approvals/mine` filters on the visit status, so the host no longer sees it.
  - A watchlist BLOCK stores the attempt as a BLOCKED visit (audited `WATCHLIST.MATCHED` + `VISIT.BLOCKED`, outcome DENIED) and then answers 409; the visitor row is created/kept but its visit count and profile are not updated.
  - `@RequireAnyPermission` was added for routes two roles share (`GET /files/:id`: guards with `visit.view`, hosts with `approval.decide` for visits they host only).
  - The Excel export writes `DATA_ACCESS.REPORT_EXPORTED` with `recordOutcome` (own transaction) BEFORE streaming, so no export leaves unrecorded; other sensitive reads use batched `recordAccess`.
  - `GET /gates` was added (not in the shared contract yet) because the web gate selector already calls it.
- **Consequences:** step 4 (approval engine) replaces `decide()` with the policy-driven chain and must close or supersede the pending approval row on override.

### ADR-024 · 2026-12-17 · Configurable visitor identifier
- **Context:** the demo identified returning visitors by mobile only. Clients differ: offices use mobile, schools a student/parent ID, plants an employee or vendor-pass code, some a government ID. The user approved making it configurable before the demo, keeping MOBILE as the default.
- **Decision:**
  - A per-tenant setting `VisitorIdentifierConfig` (`MOBILE | EMAIL | ID_NUMBER | CUSTOM` + label, help text, CUSTOM regex and uppercase), contract `packages/shared/src/contracts/visitor-identifier.ts`. Client and server normalise with the same `normalizeVisitorIdentifier`; the API always re-runs it.
  - Stored in `tenants.settings.visitorIdentifier` (new jsonb column) until Config Core (step 2) turns it into a registry key. `GET /settings/visitor-identifier` (any signed-in user), `PUT /admin/settings/visitor-identifier` (`config.manage`, audited `CONFIG.VISITOR_IDENTIFIER_CHANGED`, bumps `config_version`).
  - `visitors` gets `identifier_type / identifier_value / identifier_display`; uniqueness moves to `(tenant_id, identifier_type, identifier_value)`; `mobile` stays as the contact number (plain index). Existing rows are backfilled as MOBILE.
  - ID_NUMBER: `identifier_value` = HMAC-SHA256(ID_HASH_KEY, normalised number), the same scheme as `visits.id_number_hash`; `identifier_display` = masked last 4. The number is never stored. It also becomes the visit's `id_number_hash` when the form captured no ID.
  - The watchlist always checks the contact mobile plus every ID hash available (form field and identifier), which is a superset of "mobile for MOBILE, hash for ID_NUMBER".
  - Switching the type does NOT migrate visitors: visitors created under the old type are simply not matched under the new one (their history stays). Switching back finds them again.
- **Consequences:** the web check-in first screen reads the setting; `CreateVisit.identifier` is required unless MOBILE. `prisma/seed.ts` resets `tenants.settings` to `{}` so a re-seed restores MOBILE for the demo.

### ADR-025 · 2026-12-17 · Admin people management (staff users and employees)
- **Context:** the demo needs admin screens for staff logins and employees (hosts). The contract (`packages/shared/src/contracts/admin-users.ts`) fixed the routes, shapes and main error codes; several behaviours were left to the API.
- **Decision:**
  - One module `modules/admin-users` (two services: `StaffUsersService`, `EmployeesAdminService`; pure rules in `people-rules.ts`) instead of splitting the employee routes into `modules/org`: both sides create logins, check codes and revoke sessions, so they share helpers. `modules/org` keeps the read-only host picker and gate list.
  - Staff screen = users whose role is neither HOST nor SUPER_ADMIN. Those two are hidden from the list and answer 404 USER_NOT_FOUND on the staff routes: hosts are managed through their employee, the Vedra Tech operator is not a tenant admin's business.
  - Employee codes are **one namespace across `users.employee_code` and `employees.code`** (409 EMPLOYEE_CODE_TAKEN), except for the employee's own linked login. PIN login finds the account by code, and a host login reuses its employee's code, so a clash would make a later "give this employee a login" fail.
  - PUT is full replacement. Removing the email (or employee code) also clears the password (or PIN) hash, so re-adding the email later can't silently revive an old password; an update that leaves no usable method → 400 LOGIN_METHOD_REQUIRED. A create without a method is refused by the shared schema (400 VALIDATION_FAILED).
  - A password/PIN reset also clears the lockout (the admin just gave a known secret). Resets, deactivation and removing a login method revoke every session of the user via the new `AuthService.revokeUserSessions(tx, …)` in the same transaction (`AUTH.SESSION_REVOKED`); an admin acting on their own account keeps the session they are using.
  - HOST logins created for employees get no email/phone (login is code + PIN; the contact data stays on the employee), so a host never collides with a staff login email. A site change of the employee replaces the login's sites (HOST) or swaps the old site for the new one (other roles); a name change is copied.
  - Employee PIN on an inactive employee → 409 EMPLOYEE_INACTIVE; a PIN for an employee whose code an unlinked login holds → 409 EMPLOYEE_CODE_TAKEN. Manager loops (not only self) → 400 MANAGER_CYCLE.
  - Additive error codes beyond the contract, exported as `AdminPeopleErrorCode`: PASSWORD_NEEDS_EMAIL, MANAGER_CYCLE, EMPLOYEE_INACTIVE, USER_NOT_FOUND, EMPLOYEE_NOT_FOUND.
  - Audit snapshots record field names plus non-personal values (role code, site count, active flag, login-method flags, codes, ids); names, emails, phones, departments and the site id list as `"[changed]"`, secrets as `"[redacted]"`. Unchanged PUT/status calls write nothing.
- **Consequences:** No schema change. Lists are capped at 500 without a cursor (fine for the demo tenants; add cursor pagination with CSV import in step 2). The password policy (≥ 10, letter + digit) is still a schema constant: `TODO(step-2)` registry key. `GET /admin/employees` shows full phones without a `DATA_ACCESS` record; revisit when the employee directory grows.

### ADR-026 · 2026-12-17 · Watchlist management, supervisor visit edit, audit export
- **Context:** the user asked to complete the SECURITY_ADMIN (security supervisor) and AUDITOR roles before the demo. Their permissions existed (`watchlist.manage`, `visit.edit`, `audit.export`) but no endpoint used them. The orchestrator fixed the contract in `packages/shared/src/contracts/security.ts` (routes, shapes, error codes) and the audit actions in `enums.ts`; several behaviours were left to the API.
- **Decision:**
  - **Watchlist** (`modules/watchlist`, routes `/watchlist`): tenant-wide, not site-scoped. The gate check stays in `VisitorsService.watchlistMatch`, which reads the same rows, so no cache or sync is needed. ID numbers are stored as HMAC (the visits' scheme, so a check-in carrying the ID matches) plus a new `watchlist.id_number_masked` column (migration `watchlist_management`) for display. Matching identifiers are immutable after creation (deactivate + add), so the trail shows who was listed when. At most one ACTIVE entry per mobile/ID hash (409 WATCHLIST_DUPLICATE with `details.entryId`), enforced in the API under a per-tenant `pg_advisory_xact_lock('eg.watchlist:<tenant>')` on create and reactivation, rather than a partial unique index, because an entry may match on mobile, ID or both and existing rows were never checked. "No identifier" gets the contract's 400 WATCHLIST_IDENTIFIER_REQUIRED from a dedicated pipe (details keep the `[{ path, message }]` shape).
  - Watchlist audit `changes` = field names plus `action`/`isActive` values; name, mobile, ID (represented as `idNumber: "set"`, never the hash) and the entry's free-text reason are `"[changed]"`. Label `Watchlist entry (<action>)`. The status change's reason is the record's `reason`. Unchanged saves write nothing.
  - **Visit edit** (`PATCH /visits/:id`, pure planner `visits/visit-edit.ts`): `customData` is a PARTIAL update merged over the stored answers and validated as a whole against the visit's own form version. Stored sensitive IDs are masked, so an incoming value equal to the stored masked one means "unchanged"; a new value is masked and, for the first ID field, re-hashed into `visits.id_number_hash` (a new ID with the same last 4 still counts as a change). `expectedOutAt` only for CHECKED_IN and after `check_in_at`. Optimistic `WHERE status = <read status>`; `VISIT.EDITED` with entity `Visit` (on the timeline), `changes` = `purpose`/`customData.<key>` as `"[changed]"`, `expectedOutAt` with values. The response is built without an extra `VISIT_VIEWED` record. The host cannot be changed (approval routing).
  - **Audit export** (`GET /audit/export`, in `AuditLogService`, sharing the viewer's WHERE builder): method-level `@RequirePermission('audit.export')` overrides the controller's `audit.view`, so the export needs only the contract's permission. The row set is frozen at the chain head read before counting, so `rowCount` in `DATA_ACCESS.AUDIT_EXPORTED` is exact and the export's own record is never in the file. The record is written (own transaction) before the first byte. Rows are streamed in batches of 2 000 (CSV with back-pressure; xlsx through ExcelJS's streaming `WorkbookWriter`), so 100 000 rows don't sit in memory on the 2 GB server. Columns = every hashed field (+ `time_local`), `changes`/`meta` as canonical JSON, so an auditor can recompute the chain. CSV cells starting with `= + - @ TAB CR` are prefixed with `'` (CSV injection); that alters those cells, so xlsx is the byte-exact format for re-verification.
- **Consequences:** frontend screens use the same contract. Editing a visit's ID number does not re-run the watchlist check (`TODO(step-4)`: re-check and alert on a new BLOCK match). The seed adds two deterministic demo entries (ALERT 9000000001, BLOCK 9000000002), matching the web mock. 413 EXPORT_TOO_LARGE is not covered by an integration test (needs > 100 000 rows).

### ADR-027 · 2026-12-17 · Sites & gates editor, custom roles, employee CSV import
- **Context:** the user asked for the remaining organisation set-up screens before the demo: a sites & gates editor, a roles & permissions screen with custom roles, and an employee CSV import. The orchestrator fixed the contract in `packages/shared/src/contracts/org-admin.ts` and the `ADMIN.*` audit actions in `enums.ts`; several behaviours were left to the API.
- **Decision:**
  - One module `modules/org-admin` (services `SitesAdminService`, `RolesAdminService`, `EmployeeImportService`; pure rules in `org-admin-rules.ts` and `employee-import-rules.ts`). The error codes are exported additively as `OrgAdminErrorCode`, plus `LOCKED_ROLE_CODES`.
  - **Inactive sites/gates:** pickers (`GET /gates`, `GET /admin/sites`, `/me`) show only active gates at active sites. JwtAuthGuard no longer answers 403 for an inactive gate of the user's own sites: it accepts the header without recording a location, so a tablet whose gate was closed can still load the gate picker and check visitors out; `POST /visits` then refuses with 409 GATE_INACTIVE instead of silently falling back to another site. A gate outside the user's sites stays 403 GATE_NOT_ALLOWED. Site and gate codes are fixed after creation (badge numbers). Status changes run under a per-tenant advisory lock (`eg.org:<tenant>`) so two admins cannot deactivate the "last" site or gate at the same moment. Time zones: IANA names checked with `Intl.DateTimeFormat`; ECMAScript offset zones (`+05:30`) are refused by pattern.
  - **Roles:** permissions are read from `role_permissions` on every request (JwtAuthGuard → `UsersService.findActiveWithAccess`; the JWT carries no permission list), so a change is enforced on the user's next API call; the web's `/me` copy updates on the next refresh (≤ 15 min) or login. No escalation: only permissions ADDED by a change must be held by the actor (keeping or removing never escalates), refused with 403 CANNOT_GRANT_PERMISSION and a denied `SECURITY.PERMISSION_DENIED` record. ADMIN/SUPER_ADMIN permissions are locked (409 ROLE_LOCKED) but their name/description may change. System role codes are reserved for custom roles (409 ROLE_CODE_TAKEN): a custom `HOST` would be taken for the real one by host-login code and the web's landing logic. Deleting needs zero users, inactive ones included (FK `ON DELETE RESTRICT`). Custom roles are already assignable on the staff form (`GET /admin/roles` excludes only SUPER_ADMIN and HOST); the web's `areaFor()` places custom roles by permission (a `visit.checkin`-only role lands on the guard screens), and the API checks permissions, never role codes.
  - **Employee import:** the browser parses the CSV and sends JSON; the API re-validates every row (`EmployeeImportRowSchema`) and runs cross-row checks (duplicate code, active site, create vs existing, code held by another login (the admin-users one-namespace rule), manager in DB or file, no manager loop across DB and file). dryRun writes and hashes nothing. Apply: plan → hash PINs outside the transaction (bounded concurrency ≤ 4 = libuv pool size, so other argon2/fs work waits at most one hash) → transaction with the org lock → re-plan on fresh data (a concurrent change becomes row errors, nothing written) → insert managers first, update, PIN logins → commit. **Upsert keeps stored values for empty optional cells** (department, phone, email, manager), because the CSV cannot tell "column missing" from "clear this", and a short file must not wipe contact data; clearing is done on the edit screen. Upsert re-activates the employee and its login.
  - **One audit record per applied import** (`ADMIN.EMPLOYEES_IMPORTED`, `meta` = mode, rows, created, updated, reactivated, loginsCreated, pinsReset, sessionsRevoked), not one per row: 2000 rows would add thousands of chain entries under the audit lock, and per-row records would carry nothing but codes. Sessions of reset PINs are revoked with one `updateMany` and counted in that record (the importing admin's own session is kept).
  - JSON body limit raised globally to 3 MB (2000 rows ≈ 0.5 MB; the web accepts CSV files up to 2 MB and JSON repeats column names; express' default is 100 KB). A route-scoped parser would need `express` as a direct dependency; the global raise is small.
  - Seed: Rahul Sharma and the three "inside now" visitors get a stored avatar photo (initials on a coloured square, SVG → sharp → 640 px JPEG q70, no EXIF), stored exactly like an upload (files row + `UPLOAD_DIR/<tenant>/<yyyy>/<mm>/<id>.jpg`), id = UUID v5, idempotent; a real runtime photo is kept.
- **Consequences:**
  - **Import speed is bounded by argon2id, by design; PIN rows are capped (coordinator decision).** One PIN = one argon2id hash at the login parameters (~34 ms of CPU per core, unloaded). Measured on the dev laptop (i5-1145G7) while other agents kept the CPU at 77–100 %, first version (≤ 4 hashes in flight, no cap): 2000 rows without PINs 0.7 s (all cores) / 1.5 s (pinned to one core); 2000 rows all with PINs 32 s (all cores) / 90 s (one core). So 2000 PINs could not finish "well under a minute" on one vCPU (≈ 68 s even unloaded), and on the shared 2-vCPU server a long hash burst would also slow logins and check-ins.
    Decision: keep argon2id at the login parameters for PINs (no weaker hashing); cap rows carrying a PIN at `EMPLOYEE_IMPORT_MAX_PIN_ROWS = 500` per import (400 IMPORT_TOO_MANY_PINS, `details { max: 500, found }`, checked before anything else, dry run included); hash at most 2 at a time, leaving CPU and two of libuv's four pool threads for logins, photo uploads and file reads. Larger PIN sets are imported in several files, or PINs are set later per employee.
    Measured after the change (same loaded laptop): 2000 rows of which 500 with a PIN: 22 s (all cores, CPU at 100 %), 64 s pinned to one core while that core benchmarked at 60 ms/hash (1.8× slower than unloaded); 2000 rows without PINs 1.8 s / 7.2 s in the same runs. Estimate for one unloaded vCPU: 500 × 34 ms ≈ 17 s + ~1.5 s of DB work ≈ 19 s. nginx keeps a 180 s `proxy_read_timeout` for this one route as headroom.
  - The web should map 409 GATE_INACTIVE on check-in (re-open the gate picker). A tablet set to a closed gate no longer gets 403 GATE_NOT_ALLOWED on every request.
  - No schema change, no migration.
