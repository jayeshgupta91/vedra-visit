# Entry Gate: Local Setup

Windows 11 developer machine. Kept current by whoever changes commands, env vars or setup steps.

## 1. Prerequisites (developer machine software)

| Tool | Version on dev machine | Notes |
|---|---|---|
| Node.js | **26.15.1 LTS** ("Lithium"), pinned in `.nvmrc` | Uses the built-in `process.loadEnvFile`. 26.15.0 was a security release: stay on >= 26.15.1 (`nvm install` / `nvm use` read `.nvmrc`). Servers enforce the same minimum (`EG_NODE_MIN_VERSION`, docs/SERVER_SECURITY.md) |
| npm | 11.x | Workspaces |
| PostgreSQL | 18 (Windows service `postgresql-x64-18`) | `localhost:5432`, superuser `postgres` |
| Git (with Git Bash) | 2.5x | Repo on branch `main`; Git Bash runs `deploy/vps/deploy.sh` |
| OpenSSH client | Windows built-in | Only for deploying (`deploy.sh`) |
| Docker | optional | Not needed for local dev (ADR-006); used by `deploy/vps/test/run-container-tests.sh` |
| VS Code extensions | none configured | There is no `.vscode/extensions.json` |

psql isn't on PATH: `"C:\Program Files\PostgreSQL\18\bin\psql.exe" -h localhost -U postgres`.

Server software, server setup, hardening, backups and moving to a new server: [SERVER_SECURITY.md](SERVER_SECURITY.md).

## 2. Environment file

1. Copy `.env.example` to `.env` (already done on the main dev machine; `.env` is gitignored).
2. Set `PG_SUPERUSER_PASSWORD` to the local postgres password.
3. Generate random values for the role passwords and secrets:
   `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
4. Put the role passwords into the four `*DATABASE_URL` values.

| Variable | Used by | Purpose |
|---|---|---|
| `PG_*` | `scripts/db-setup.mjs` only | Superuser access to create DBs/roles |
| `ENTRYGATE_OWNER_PASSWORD` / `ENTRYGATE_APP_PASSWORD` | db-setup | Role passwords (re-applied on every run) |
| `DATABASE_URL` | API runtime | `entrygate_app`: least privilege |
| `MIGRATION_DATABASE_URL` | Prisma migrate | `entrygate_owner`: schema owner |
| `TEST_DATABASE_URL` / `TEST_MIGRATION_DATABASE_URL` | Integration tests | `entrygate_test` DB |
| `NODE_ENV` | API | `development` (default) / `test` / `production` |
| `API_PORT`, `WEB_ORIGIN`, `PUBLIC_WEB_URL` | API | Port 4100, CORS origin (the only allowed origin), links in notifications |
| `API_HOST` | API | Listen address, default `127.0.0.1` (loopback: only the Vite proxy / nginx on the same machine reach the API; ADR-030). Set `0.0.0.0` only to call the API directly from another device |
| `DB_POOL_MAX` | API | pg pool size (default 10; keep small on the shared server) |
| `API_HOST_PUBLIC_OK` | API | `false` (default). With `NODE_ENV=production` the API refuses to start on a non-loopback `API_HOST` unless this is `true`; production also refuses reused secrets and http origins (ADR-045) |
| `RATE_LIMIT_IP_PER_MIN`, `RATE_LIMIT_USER_PER_MIN` | API | General rate limit over all routes, per client IP (default 1200) and per signed-in user (default 600) per minute; 429 `RATE_LIMITED` + `Retry-After`. `GET /health` is exempt. The auth limits (login 10/min per IP and per account, refresh 120, logout 30) are fixed in code (ADR-045) |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Auth | Token signing |
| `ID_HASH_KEY` | Visits/watchlist | HMAC for ID numbers. **Never change after go-live** (breaks matching) |
| `CONFIG_ENCRYPTION_KEY` | Config core | AES-256-GCM for sensitive config values (registry keys marked `sensitive`, e.g. `integrations.webhookSigningSecret`; later channel secrets). Rotating it makes stored secrets unreadable: re-enter them (ADR-032) |
| `UPLOAD_DIR` | Files | Photos (outside the web root) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web Push (Step 5, ADR-034) | Generate once per installation (see below). Empty = push off: PUSH notifications are SKIPPED and `POST /push/test` answers 409 PUSH_NOT_CONFIGURED; in-app inbox and ring still work. `VAPID_SUBJECT` is a `mailto:` or `https:` contact for the push services |
| `SCHEDULER_ENABLED` | Scheduler (ADR-034) | `true` (default): this process polls `scheduled_tasks` (approval timeouts, notification ladders, overstay scan, nightly jobs). Set `false` on any extra API instance; one poller is enough, though several are safe (`SKIP LOCKED`) |
| `SCHEDULER_POLL_SECONDS` | Scheduler | Poll interval, 2–300, default 15. Timers fire up to one interval late |
| `AUDIT_ARCHIVE_DIR` | Audit archive job | Where `audit-<from>-<to>.jsonl.gz` files go (default `./var/audit-archive`, gitignored; relative to the API working directory). Back this folder up with the DB |
| `AUDIT_ARCHIVE_KEY` | Audit archive job | Optional 64 hex chars for the archive HMAC signature; empty = derived from `CONFIG_ENCRYPTION_KEY` (HKDF). **Keep it stable**: old manifests are verified with it |

**Generating the VAPID keys** (once per installation; never commit them, never reuse the demo machine's keys on the server):

```
npx web-push generate-vapid-keys
```

Copy "Public Key" into `VAPID_PUBLIC_KEY` and "Private Key" into `VAPID_PRIVATE_KEY` in `.env`, set `VAPID_SUBJECT=mailto:<an admin mailbox>`, restart the API. Changing the keys later invalidates every registered device: users must register their device for push again (old subscriptions fail at the push service; ones answered with 404/410 are removed automatically). The public key is served to the app by `GET /api/v1/push/public-key`.

## 3. Database

```
npm install
npm run db:setup        # idempotent: roles entrygate_owner/entrygate_app, DBs entrygate/entrygate_test, privileges
```

What `db:setup` guarantees (verified 2026-12-17):
- `entrygate_owner` owns the `public` schema of both DBs and has CREATEDB, which Prisma's shadow DB needs in dev.
- `entrygate_app` can read and write any table the owner creates (default privileges) but can't create or alter tables.
- `PUBLIC` can't connect to the entrygate DBs.
- `entrygate_app` has `statement_timeout` and `idle_in_transaction_session_timeout` of 120 s in both DBs (`ALTER ROLE … IN DATABASE`, ADR-047, SECURITY_PLAN B9); the owner role (migrations) and other roles/DBs are not affected. Applies to connections opened after `db:setup`; on an existing machine re-run `npm run db:setup` once and restart the API. Check: `SHOW statement_timeout` as `entrygate_app` → `2min`.
- Both DBs default every session to UTC (`ALTER DATABASE … SET timezone TO 'UTC'`, ADR-018), so psql, Prisma Studio and scripts see UTC too, not the server's `Asia/Calcutta`. Applies to sessions opened after `db:setup`; on an existing machine re-run `npm run db:setup` once. Check: `SHOW timezone` in either DB as either role → `UTC`. The server-wide default and other projects' DBs are not changed.
- Nothing outside `entrygate*` is touched. **This Postgres also hosts other projects' DBs.**

## 4. Scripts

Status verified 2026-12-17 (step 1, wave 1). Run from the repo root.

| Command | Status | What it does |
|---|---|---|
| `npm install` | ✅ | Installs all workspaces; the api `postinstall` runs `prisma generate`. Install scripts are allowed only for the packages in root `allowScripts` (ADR-013) |
| `npm run db:setup` | ✅ | Create/repair DBs and roles (superuser, idempotent); sets both DBs' default time zone to UTC and the app role's 120 s statement / idle-in-transaction timeouts |
| `npm run db:migrate` | ✅ | `prisma migrate dev` + `prisma generate` as `entrygate_owner` (`MIGRATION_DATABASE_URL`, shadow DB via CREATEDB). Applies pending migrations and regenerates the client (Prisma 7's `migrate dev` no longer generates). The root script does **not** forward arguments: to create a new migration run `npx prisma migrate dev --name <name> --create-only` inside `apps/api`, edit the SQL, then `npm run db:migrate` |
| `npm run db:migrate:deploy` | ✅ | `prisma migrate deploy`: applies pending migrations, never creates new ones (CI/production) |
| `npm run db:seed` | ✅ | `prisma db seed` → `tsx --conditions=@entrygate/source prisma/seed.ts` as owner. Idempotent: demo tenant, site, gates, roles, users (see Demo accounts below). Writes no audit rows |
| `npm run db:reset` | ✅ | Empties the **`entrygate` dev DB only** and restores the app-role grants. Refuses unless `MIGRATION_DATABASE_URL` points at a local host (`localhost`, `127.0.0.1`, `::1`, also checked in a `?host=` parameter), the DB is `entrygate` and the user `entrygate_owner`; also refuses `NODE_ENV=production`. No confirmation prompt, so it runs unattended. Then run `db:migrate && db:seed` |
| `npm run db:studio` | wired, not run | Prisma Studio as owner |
| `npm run dev` | ✅ api / ✅ web | API: `tsc -b -w` + `node --watch dist/main.js` on :4100. Web: Vite dev server on :5173 (also on the LAN, `host: true`), `/api` proxied to :4100. Log in with the demo accounts below (real auth API since wave 3); `dev:mock` below needs no server |
| `npm run dev:mock -w @entrygate/web` | ✅ | Web only, with the in-app **mock API** (no server, no DB): log in with the demo accounts below (everybody by email or mobile with `Demo@1234`, e.g. `asha@demo.local` or `+91 98200 11001`; `shared@demo.local` shows the "which organisation?" step). Extras: `locked@demo.local` shows the locked message, `ratelimit@demo.local` the rate-limit message, 5 wrong tries lock a login until page reload. Dev server only: `vite build` forces the mock off and the demo credentials are not in `dist` |
| `npm run preview -w @entrygate/web` | ✅ | Serves the production build on :4173 (after `npm run build -w @entrygate/web`); the service worker only runs here and in real deployments, not in `dev` |
| `node apps/web/scripts/route-size.mjs [area]` | ✅ | Gzipped JS per route area from `apps/web/dist`; fails when the guard route exceeds 250 KB (CONVENTIONS §7). `VERBOSE=1` lists the biggest chunks |
| `npm run icons -w @entrygate/web` | ✅ | Regenerates the placeholder PWA icons in `apps/web/public/icons` (uses `sharp`) |
| `npm run build` | ✅ | `tsc -b` (shared → api into `dist/`) + web build when present |
| `npm start -w @entrygate/api` | ✅ | Run the built API (`node dist/main.js`) |
| `npm run test` | ✅ | Vitest across all workspace projects, **including the API integration tests** (`api-int`, needs the local Postgres with `entrygate_test`) |
| `npm run test:unit` | ✅ | Unit tests only (projects `api`, `shared`, `web`) |
| `npm run test:int` | ✅ | API integration tests (`apps/api/test/*.int-spec.ts`) against `entrygate_test` as `entrygate_app` (`TEST_DATABASE_URL`). Global setup runs `prisma migrate deploy` with `TEST_MIGRATION_DATABASE_URL`; refuses any DB not named `*_test`. Re-runnable without a reset: each file creates fresh tenants (unique slugs/emails) and suspends them afterwards, because audit rows can never be deleted. Same as `npm run test:int -w @entrygate/api` |
| `npm run test:e2e` | ✅ | Playwright E2E (`apps/web/e2e/`) against the **real API and the dev DB `entrygate`** (nothing mocked). Playwright starts the API (`dist/`, so run `npm run build` first) on :4100, the Vite dev server on :5173 and the production build + `vite preview` on :4173 (PWA tests); these ports must be free. Prerequisites: `db:reset && db:migrate && db:seed` once, and `npx playwright install chromium` once. Re-runnable: `global-setup.ts` clears all demo failed-login counters/locks and creates `e2e-lock@demo.local` (a GUARD used by the lockout test). Each test sends its own `X-Forwarded-For` so the auth rate limits per IP (login 10/min) don't trip; note the login limit of 10/min per ACCOUNT applies across IPs (ADR-045). The last project reads `audit_logs` and verifies the chain. Reports in `apps/web/playwright-report` (gitignored) |
| `npm run typecheck` | ✅ | `tsc --noEmit` per workspace; shared resolved from source (ADR-012) |
| `npm run lint` / `lint:fix` | ✅ | ESLint 10 flat config, type-aware (typescript-eslint) |
| `npm run format` / `format:check` | ✅ | Prettier (2 spaces, single quotes, trailing commas, width 100) |

Health check: `curl http://localhost:4100/api/v1/health` → `{"status":"ok","db":"ok"}` (503 + `error` if the DB is down).

### Demo accounts (local only)

Created by `npm run db:seed` in tenant **`demo`** ("Demo Corp"), site **HQ** (Asia/Kolkata), gates G1 "Main Gate" and G2 "Back Gate".
**Development and demo databases only.** These credentials are public; never seed a production database (the seed refuses `NODE_ENV=production`). Re-running the seed resets these passwords and clears lockouts. Everybody signs in with **email or mobile + password** (ADR-041; PIN login was removed).

| Login | Method | Secret | Role | Sites |
|---|---|---|---|---|
| `admin@demo.local` | email + password | `Demo@1234` | ADMIN | HQ |
| `security@demo.local` | email + password | `Demo@1234` | SECURITY_ADMIN | HQ |
| `guard@demo.local` | email + password | `Demo@1234` | GUARD | HQ |
| `auditor@demo.local` | email + password | `Demo@1234` | AUDITOR | HQ |
| `asha@`, `vikram@`, `priya@`, `rahul@`, `neha@demo.local` or mobiles `9820011001` … `005` | email or mobile + password | `Demo@1234` | HOST | HQ |
| `director@demo.local` or `9820011006` | email or mobile + password | `Demo@1234` | ADMIN + receives visitors | HQ |

Hosts (employee codes): E001 Asha Rao (manager of E002–E005), E002 Vikram Singh, E003 Priya Nair, E004 Rahul Mehta, E005 Neha Kapoor; D001 Demo Director. The guard also signs in with `9820011010`.

## 5. Testing on a phone or tablet

Camera access, push notifications and PWA install need **HTTPS**:
- On the laptop itself, `http://localhost` counts as secure.
- From a phone: `cloudflared tunnel --url http://localhost:5173` (or deploy to the server), then set `PUBLIC_WEB_URL` to the tunnel URL.
- Or serve the dev server over HTTPS on the LAN: `VITE_HTTPS=true npm run dev -w @entrygate/web` (self-signed certificate from `@vitejs/plugin-basic-ssl`; accept the browser warning once) and open `https://<laptop-ip>:5173` on the phone. Combine with `dev:mock` when the API is not running (`$env:VITE_HTTPS="true"; npm run dev:mock -w @entrygate/web`).

## 6. Troubleshooting

| Symptom | Fix |
|---|---|
| Login answers 423 `ACCOUNT_LOCKED` for a demo account | 5 wrong passwords lock it for 15 min. Wait, or re-run `npm run db:seed` (resets demo credentials and lockouts) |
| Login answers 409 `TENANT_REQUIRED` | The email or mobile (with that password) exists in more than one tenant; the login page then asks for the organisation and sends `tenantSlug` (ADR-015, ADR-041) |
| Logged out in every tab at once after reloading two tabs | Strict refresh-token reuse detection: two tabs refreshed with the same cookie simultaneously (ADR-017). Confirmed by E2E in about 2 of 3 simultaneous reloads |
| Timestamps read through Prisma are hours off | The connection isn't in UTC (ADR-018). PrismaService and the seed set `-c TimeZone=UTC`; `db:setup` also makes UTC the DB default. Re-run `npm run db:setup`, and give any new script with its own Prisma client the same option |
| `db:reset failed: Refusing to reset: host "…" is not local` | By design: `db:reset` only wipes a DB on this machine. Fix `MIGRATION_DATABASE_URL` in `.env` (or the shell's env var, which overrides `.env`) |
| `password authentication failed for user "entrygate_app"` | `.env` changed: re-run `npm run db:setup` |
| `permission denied for schema public` (app role) | Expected for DDL; run migrations with `MIGRATION_DATABASE_URL` |
| `permission denied for table X` | The table was created by a role other than `entrygate_owner`; recreate it via a migration |
| Postgres not reachable | `Get-Service postgresql-x64-18`; `Start-Service postgresql-x64-18` (admin shell) |
| Seed fails with `Cannot read properties of undefined (reading 'upsert')` | The Prisma client is stale: `npm run generate -w @entrygate/api` (or use `npm run db:migrate`, which regenerates) |
| `Entry Gate: table "audit_logs" is append-only` | By design (SYSTEM_DESIGN §11.3). Audit rows can't be changed or deleted, not even by the owner. On the dev DB, `npm run db:reset` is the only way to start over |
| 429 `RATE_LIMITED` while developing or testing | A rate limit tripped (ADR-045): login 10/min per IP or per account, refresh 120/min, or the general 1200/min per IP / 600/min per user. Wait for `Retry-After` seconds, or raise `RATE_LIMIT_IP_PER_MIN` / `RATE_LIMIT_USER_PER_MIN` in `.env` (the auth limits are constants in `auth.constants.ts`). The Vite proxy appends the real client to `X-Forwarded-For`, so a test can choose its bucket by sending its own |
| 429 `LOGIN_DELAYED` on login | Too many wrong passwords in a row on that sign-in (ADR-047): the wait doubles from 1 s up to `auth.lockout.maxDelayMinutes` (5 min). Wait `retryAfterSeconds`, use another device/IP (a client that has not failed gets one try), or unlock the user in Users & hosts. In SQL (dev only): `UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE …` |
| 400 `UNSUPPORTED_IMAGE_FORMAT` on photo upload | Only JPEG, PNG and WebP are accepted (ADR-047); HEIC from an iPhone gallery is refused. Use the in-app camera (JPEG) |
| Refresh 401 after weeks of daily use | The absolute session lifetime `auth.sessionMaxDays` (30 days; guards 90) has passed since the password was entered (ADR-047): sign in again |
| 503 `SERVICE_BUSY` on photo upload / 429 `BUSY_TRY_LATER` on export or import | Capacity limits (ADR-045): at most 2 photos decoded at once, one export/import/verify per tenant per kind and 2 heavy jobs per process. Retry after a few seconds |
| Port 4100/5173 busy | `Get-NetTCPConnection -LocalPort 4100 -State Listen` → check the owning process |
