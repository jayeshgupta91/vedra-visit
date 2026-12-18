# Entry Gate: Development Roadmap & Agent Plan

How the whole product gets built: phases → steps → waves of agent work, with acceptance criteria.
Status per task is tracked in [PROGRESS.md](PROGRESS.md). Design details are in [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md).

---

## 1. Agent team

| Agent | Model | Effort | Why this choice | Owns |
|---|---|---|---|---|
| **Orchestrator** (main session) | Opus 5.5 | as set | Plans waves, defines contracts, integrates, resolves conflicts | Roadmap, contracts, integration |
| `backend-dev` | **Opus** | **high** | Config core, audit hash chain, auth and approvals are security- and correctness-critical | `apps/api/src`, `packages/shared` |
| `db-engineer` | **Opus** | medium | Schema, triggers and grants are hard to change later; tasks are well scoped | `apps/api/prisma`, `scripts/db-*` |
| `frontend-dev` | **Sonnet** | **high** | Large volume of UI code; Sonnet is fast and strong at React; high effort for UX quality | `apps/web` |
| `test-engineer` | **Sonnet** | medium | Test writing is volume work against clear criteria | `**/*.spec.ts`, `apps/api/test`, `apps/web/e2e` |
| `code-reviewer` | **Opus** | **high** | Finding subtle bugs (tenancy leaks, audit gaps, races) needs the strongest reasoning; read-only | Review reports |
| `docs-keeper` | **Haiku** | low | Mechanical doc syncing; cheapest | `docs/*.md`, README |

Models and effort are set in each agent's frontmatter (`.claude/agents/*.md`). Change them there.

### Rules for running agents in parallel

1. **One installer at a time:** only one agent per wave may run `npm install` / change dependencies, so `package-lock.json` never conflicts.
2. **Disjoint folders:** agents in the same wave work in different ownership areas (table above).
3. **Contracts first:** when frontend and backend work in parallel, the orchestrator writes the API contract first (in this file or in SYSTEM_DESIGN §8). Both sides code against it.
4. **Every step ends with:** test-engineer (verify) ‖ code-reviewer (review) → fixes → docs-keeper (PROGRESS/docs) → step marked done.
5. Agents never commit; the orchestrator commits only when the user asks.

---

## 2. Phases overview

| Phase | Steps | Outcome |
|---|---|---|
| **MVP** (client demo) | 1–7 | Working, configurable VMS: check-in/out, push approvals, config studio, reports, full audit, PWA |
| **Phase 2** (value adds) | 8–12 | Pre-registration, vehicles/materials, contractors, NDA/e-sign, analytics, paid channels |
| **Phase 3** (enterprise) | 13–17 | Kiosk, offline check-in, multi-site HQ, integrations (HRMS, access control, ANPR, face) |
| **Production** | P1–P3 | Deploy to server, hardening, client onboarding |

---

## 3. MVP steps in detail

### Step 1: Foundation

**Goal:** a monorepo that builds, a DB with org/access/audit tables, working login per role, an audit core recording logins, and a web shell with a PWA skeleton.

| Wave | Agent(s) | Tasks |
|---|---|---|
| 1 | `backend-dev` | Monorepo root tooling (TS config, ESLint, Prettier, Vitest, root scripts); `packages/shared` skeleton (enums, permission catalogue, audit action union); `apps/api` NestJS 12 skeleton (config/env validation, health endpoint, global Zod pipe, error filter); Prisma 7 + adapter-pg wiring (`db:migrate`, `db:seed`, `db:reset` scripts). Decide TS 7 vs 6 (ADR). **The only installer in this wave.** Also installs `apps/web` dependencies so later waves don't conflict |
| 2 | `db-engineer` ‖ `frontend-dev` | **db:** schema + first migration: tenants, sites, gates, roles, role_permissions, users, employees, refresh_tokens, audit_logs (append-only trigger, REVOKE, hash-chain columns, indexes), audit_checkpoints; seed (demo tenant, site HQ, 2 gates, system roles + permissions, admin/guard/security admin/auditor users, 5 employees with host logins). **web:** Vite 8 + React 19 + AntD 6 app shell, theme tokens (light/dark/high contrast), routing per role, auth context against the Step 1 contract (§3.1), login page (password + PIN tabs), PWA manifest + service worker skeleton + install prompt + update prompt |
| 3 | `backend-dev` | RequestContext (AsyncLocalStorage), AuditService (same transaction, per-tenant advisory lock, hash chain, redaction), auto-diff Prisma extension, auth module (password/PIN login, argon2id, JWT access + rotating refresh cookie, lockout, rate limit), permission guard + `@RequirePermission`, `/me`, audit of AUTH events |
| 4 | `test-engineer` ‖ `code-reviewer` | Tests: auth, guard, tenant isolation, audit append-only, same-transaction rollback, chain verification. Review against CONVENTIONS |
| 5 | owners of findings → `docs-keeper` | Fix findings; update PROGRESS, SETUP scripts table, design §8 |

**Done when:** `npm run typecheck`, `lint` and `test` pass; `db:reset && db:migrate && db:seed` works on a fresh DB; you can log in as admin/guard/host in the browser and see the role layout; the login is in `audit_logs` with a valid chain; the app is installable (manifest + SW).

#### 3.1 Step 1 API contract

(Historical. Since ADR-041 the login body is `{ login, password, tenantSlug? }` with an email or mobile number, and `/auth/pin-login` no longer exists. The current contract is SYSTEM_DESIGN §8.)

```
POST /api/v1/auth/login        { email, password }                      → 200 { accessToken, expiresIn, user }
POST /api/v1/auth/pin-login    { tenantSlug, employeeCode, pin }        → 200 { accessToken, expiresIn, user }
POST /api/v1/auth/refresh      (httpOnly cookie eg_refresh)             → 200 { accessToken, expiresIn, user }
POST /api/v1/auth/logout                                                → 204 (clears cookie)
GET  /api/v1/me                (Bearer)                                 → 200 user
GET  /api/v1/health                                                     → 200 { status: "ok", db: "ok" }

user = { id, name, role: { code, name }, permissions: string[], tenant: { id, name, slug },
         sites: [{ id, name, code }], employeeId?: string }
errors = { code, message, details? }   e.g. 401 INVALID_CREDENTIALS, 423 ACCOUNT_LOCKED, 429 RATE_LIMITED
```
The web app keeps the access token in memory only; the refresh cookie restores the session on reload. Vite dev proxies `/api` → `http://localhost:4100`.

### Step 2: Config Core
| Wave | Agent(s) | Tasks |
|---|---|---|
| 1 | `db-engineer` | config_entries, config_history, lookup_lists/items, label_overrides; tenant `config_version` |
| 2 | `backend-dev` ‖ `frontend-dev` | **be:** registry (`defineConfig`) in shared, resolver with scope inheritance + cache, config admin API, snapshot API + ETag, SSE hub + `config.changed`, encryption for sensitive keys, CONFIG audit. Move the auth lockout constants into the registry. **Org admin API:** users (incl. reset password/PIN), sites & gates, employees + CSV import, all audited. **fe:** `ConfigProvider`/`useConfig`/`useLabel`, Config Studio shell, settings pages generated from the registry with inheritance badges + override/reset, history + rollback UI. **Admin screens:** Users, Sites & Gates, Employees (CSV import) |
| 3–5 | test ‖ review → fix → docs | Resolver/inheritance tests, rollback, audit diffs |

**Done when:** changing a setting at site level overrides the tenant value; the guard screen updates through SSE within seconds; history shows before/after; rollback works.

### Step 3: Visitor types, forms, check-in flows
| Wave | Agent(s) | Tasks |
|---|---|---|
| 1 | `db-engineer` | visitor_types, forms, form_versions, checkin_flows, badge_templates |
| 2 | `backend-dev` ‖ `frontend-dev` | **be:** form definition schema + `buildValidator` (shared), rules wrapper (json-logic, whitelist), forms/flows CRUD with draft/publish/versioning, `/admin/rules/test`. **fe:** Form Builder (drag/drop, field types, validation, show-if rule builder, live preview, publish), Flow editor, `DynamicForm`, `FlowRunner`, visitor types + lookups admin |
| 3–5 | test ‖ review → fix → docs | Form→Zod parity tests (client = server), rule evaluation, version immutability |

**Done when:** the admin adds a field with a show-if rule, publishes it, and the guard check-in shows it; old versions remain unchanged.

### Step 4: Check-in / check-out
| Wave | Agent(s) | Tasks |
|---|---|---|
| 1 | `db-engineer` | visitors, visits, files, watchlist, counters (+ GIN index) |
| 2 | `backend-dev` ‖ `frontend-dev` | **be:** files (sharp, MIME sniff, auth streaming, access audit), visitor lookup/auto-fill, visit create (validate against the form version, watchlist, mask/HMAC IDs, badge numbering, QR token), state machine `transition()`, check-out, inside-now, SSE `visit.updated`. **fe:** guard Check-in (FlowRunner + camera + host typeahead + consent + review), badge print layout + QR, Check-out scanner with sound/vibration + undo, Inside now (live, overstay, emergency print), Today's log, Wake Lock, offline check-out queue |
| 3–5 | test ‖ review → fix → docs | State machine, watchlist block, masking, badge numbering under concurrency, upload limits |

**Done when:** the full gate loop works on a tablet browser: check-in with photo → print badge → scan out; a repeat visitor takes 3 taps.

### Step 5: Approvals & notifications
| Wave | Agent(s) | Tasks |
|---|---|---|
| 1 | `db-engineer` | approval_policies, approvals, notification_rules, templates, channel_configs, notifications, push_subscriptions, scheduled_tasks |
| 2 | `backend-dev` ‖ `frontend-dev` | **be:** policy matching + chains, scheduled-task runner (`SKIP LOCKED`), notification router + ladder, channels (PUSH via web-push/VAPID, IN_APP, CONSOLE; EMAIL/SMS/WHATSAPP/VOICE stubs), approval decision API, guard override with reason, overstay job. **fe:** host Ring screen, push subscription + test alert + install guide, SW push handler + notification actions + app badge, host approvals list, guard pending-approval countdown + "Call host", policy editor + ladder editor in Config Studio |
| 3–5 | test ‖ review → fix → docs | Chains with a fake clock, ladder, restart safety, push payload privacy |

**Done when:** the guard checks in a visitor → the host's phone/browser gets a push with Approve → the guard screen turns green; with no answer the escalation and "Call host" appear.

### Step 6: Reports, audit screens, retention
| Wave | Agent(s) | Tasks |
|---|---|---|
| 1 | `backend-dev` | reports summary/export (exceljs), dashboard stats, audit query APIs, integrity verify + nightly job, retention purge + anonymisation, audit archive (+ partitioning decision per ADR-007) |
| 1 | `frontend-dev` (parallel, against a contract) | Dashboard, Reports, Audit log, Visit timeline, Entity history tabs, User activity, Integrity page, Badge Designer, Labels & languages (Hindi) |
| 2–4 | test ‖ review → fix → docs | Export audited, retention correctness, chain tamper detection |

### Step 7: Demo readiness
| Wave | Agent(s) | Tasks |
|---|---|---|
| 1 | `backend-dev` ‖ `frontend-dev` | Presets (office, factory, hospital), config export/import, branding + per-tenant manifest, rich demo data (~50 past visits). **fe:** first-run tours, command palette, polish, empty states, Lighthouse fixes |
| 2 | `test-engineer` | Playwright E2E of the demo script, Lighthouse (PWA/perf/a11y ≥ 90) |
| 3 | `code-reviewer` | Full security review of the MVP |
| 4 | `docs-keeper` | README with the demo script + demo credentials, final PROGRESS |

**Done when:** the demo script in README runs end-to-end without errors on the laptop and on a phone over a tunnel.

---

## 4. Phase 2: value adds (after the client demo)

| Step | Feature | Main agents |
|---|---|---|
| 8 | Pre-registration / invites (host invites → visitor fills online → QR fast-track) | be, fe |
| 9 | Vehicle log, material/asset in-out, returnable gate pass | db, be, fe |
| 10 | Contractor/vendor long-term passes with validity + daily attendance | db, be, fe |
| 11 | Digital NDA / e-signature, safety induction video/checklist (new flow steps) | be, fe |
| 12 | Analytics dashboard; paid channels live (SMS/WhatsApp/email/voice providers) | be, fe |

## 5. Phase 3: enterprise

| Step | Feature |
|---|---|
| 13 | Self-service kiosk mode |
| 14 | Offline check-in (IndexedDB + conflict resolution) and a guard Android wrapper if needed |
| 15 | Multi-site HQ dashboard, central reporting |
| 16 | Integrations: HRMS/AD employee sync, access control (turnstile/boom barrier), ANPR |
| 17 | Face recognition for repeat visitors (consent-based) |

## 6. Production track (can start after Step 5)

| Step | Work |
|---|---|
| P1 | Server deploy: nginx + Let's Encrypt, PM2, DB + roles on the server, backups, swap, disk alerts |
| P2 | Hardening: rate limits, CSP/HSTS, dependency audit, load test (peak 30 check-ins / 15 min), restore drill |
| P3 | Client onboarding: preset + config, host push onboarding, guard training, UAT checklist |
