# Vedra Visit (Entry Gate): deployment (shared VPS with cozyinvites)

Entry Gate runs on the same VPS as cozyinvites (ssh alias `cozy-staging`: 1 vCPU, 2 GB RAM, no swap), **fully isolated** from it.
Because of the single core, **everything is built on the laptop**; the server only installs production packages and runs the result.
The pattern follows `C:\D_drive\Wedding\deploy\vps` (releases + `current` symlink, own Linux user + PM2 daemon, backup before migrate, automatic rollback).

## What is shared and what is separate

| | cozyinvites (prod / staging) | **Entry Gate** |
|---|---|---|
| Linux user / PM2 daemon | `cozyprod` / `cozy` | **`entrygate`** / `entrygate-api` (boot unit `pm2-entrygate`) |
| Port | 4001 / 4000 | **4100** (loopback via Nginx only) |
| Code | `/srv/cozyprod/current` … | **`/srv/entrygate/current`** (`apps/api` + `web/`) |
| Runtime secrets | `/srv/cozyprod/shared/api.env` | **`/srv/entrygate/shared/api.env`** (600 entrygate) |
| Migration secret | (same file) | **`/srv/entrygate/shared/migrate.env`** (600 **root**: the API user can't read the schema-owner password) |
| Database | `cozyinvites_prod` … | **`vedravisit`** (PostgreSQL 16 on the server; checked 2026-12-17 with migrations, seed and all integration tests on 16.16): roles `entrygate_owner` (migrations) + `entrygate_app` (runtime, can't alter schema or audit history); CONNECT revoked from everyone else |
| Uploads (visitor photos) | `/var/www/cozyprod-uploads` (public) | **`/var/lib/entrygate/uploads`** (700, **never** served by Nginx; streamed by the API after an auth check, audited) |
| Audit archive files | (none) | **`/var/lib/entrygate/audit-archive`** (700, `AUDIT_ARCHIVE_DIR` in api.env, added by setup-server.sh when missing; outside the releases so deploys never delete it; in the daily backup) |
| Backups | `/var/backups/cozyprod` | **`/var/backups/entrygate`** (root, 14 days, DB + photos + audit archive, 04:00) |
| Nginx site | `cozy-prod`, `cozy-staging` (default_server) | **`entrygate`** (`server_name <DOMAIN>`) |

**Shared:** Nginx, the Postgres server, CPU and RAM, and cozy's `/etc/nginx/conf.d/cozy-common.conf` (real visitor IP + `$cozy_proto`).
Restarting Postgres or Nginx affects both products. Entry Gate is capped at ~300 MB (PM2 `max_memory_restart`, 256 MB heap, DB pool 5).

## Files

| File | Runs where | Purpose |
|---|---|---|
| `setup-server.sh` | server, root, once | User, folders, DB + roles, secrets, PM2 boot unit, backup cron, Nginx site |
| `deploy.sh` | laptop (Git Bash) | Build → upload → install → backup → migrate (tunnel) → [seed] → switch → health → rollback |
| `set-demo-passwords.mjs` | laptop (via deploy.sh) | Replaces the public demo credentials after seeding |
| `ecosystem.config.cjs` | server (PM2) | Process definition |
| `nginx-entrygate.conf` | server | Site template (`__DOMAIN__`) |
| `backup.sh` | server (cron + deploy) | `/usr/local/bin/entrygate-backup` |

## One-time setup

1. **Domain:** in the provider panel, add the custom domain (e.g. `visit.vedratech.com`) to the VPS, the same way as `api.cozyinvites.com` (the provider issues TLS).
   DNS: `CNAME visit -> r1m6y.aiccloud.online`. The provider must keep the `Host` header, because Nginx picks the site by it.
   `vedratech.com` is at **Namecheap**: Domain List → Manage → **Advanced DNS** → Add New Record → `CNAME Record`, Host `visit`, Value `r1m6y.aiccloud.online.`, TTL Automatic.
   Leave any existing `@` / `www` records unchanged. Check with `nslookup visit.vedratech.com` (usually live within 5–30 min).
   HTTPS is **required**: the camera (visitor photo, QR scan), PWA install and push only work on HTTPS.
2. **Server setup** (laptop, Git Bash, repo root):
   ```bash
   tar -c deploy/vps | ssh cozy-staging "rm -rf /root/entrygate-setup && mkdir -p /root/entrygate-setup && tar --no-same-owner -x -C /root/entrygate-setup"
   ssh cozy-staging "DOMAIN=visit.vedratech.com bash /root/entrygate-setup/deploy/vps/setup-server.sh"
   ```
3. **First deploy, with demo data and private demo credentials:**
   ```bash
   DOMAIN=visit.vedratech.com SEED=1 DEMO_PASSWORD='<long private password>' bash deploy/vps/deploy.sh
   ```
4. Check: `curl -s https://visit.vedratech.com/api/v1/health` → `{"status":"ok","db":"ok"}`; then open the site and log in.

## Deploy (every release)

```bash
DOMAIN=visit.vedratech.com bash deploy/vps/deploy.sh             # code only; data untouched
SKIP_TESTS=1 DOMAIN=… bash deploy/vps/deploy.sh                # skip the unit tests (faster)
```

Order: unit tests + build (laptop; a failure touches nothing) → upload → `npm ci --omit=dev` (server; failure removes the release) → backup → `prisma migrate deploy` (laptop through an SSH tunnel to the server's Postgres, as `entrygate_owner`) → switch `current` → PM2 reload → health check (`/api/v1/health` 200 with db ok + web 200, via Nginx and Host header) → on failure, switch back to the previous release.

**Reset the demo data** (e.g. on the demo morning, so "today" has fresh visits and a live overstay):
`SEED=1 DEMO_PASSWORD='…' DOMAIN=… bash deploy/vps/deploy.sh`. The private password applies to every demo
login, hosts and director included (they sign in with email or mobile, ADR-041).
The seed recreates the seeded visits relative to now and resets visitor types/forms to the seeded versions; visits created in the app are kept. Audit rows are never deleted.

## Rollback

```bash
ssh cozy-staging
ln -sfn "$(cat /srv/entrygate/previous-release)" /srv/entrygate/current
runuser -l entrygate -c 'cd /srv/entrygate/current/deploy/vps && pm2 startOrReload ecosystem.config.cjs --update-env'
```
Migrations are forward-only; rolling back across one may need a DB restore.

## Logs, backup, restore

```bash
runuser -l entrygate -c 'pm2 status; pm2 logs entrygate-api --lines 100'
/usr/local/bin/entrygate-backup                                   # backup now (root)
# restore (root)
runuser -l entrygate -c 'pm2 stop entrygate-api'
sudo -u postgres dropdb vedravisit && sudo -u postgres createdb -O entrygate_owner -E UTF8 -T template0 vedravisit
gunzip -c /var/backups/entrygate/db-<stamp>.sql.gz | sudo -u postgres psql -q -v ON_ERROR_STOP=1 vedravisit
DOMAIN=<domain> bash /srv/entrygate/current/deploy/vps/setup-server.sh   # re-applies CONNECT/default privileges + UTC (idempotent)
tar -xzf /var/backups/entrygate/uploads-<stamp>.tar.gz -C /var/lib/entrygate/uploads && chown -R entrygate: /var/lib/entrygate/uploads
runuser -l entrygate -c 'pm2 start entrygate-api'
```

## Open items

- **Not yet deployed or tested on the server.** First run: watch the setup output (Node ≥ 22 check, Postgres version, `cozy-common.conf` present).
- **Off-server backup copy:** not configured (same gap as cozyinvites). Losing the box loses data and backups together.
- **Disk:** 20 GB shared with cozyinvites. Photos are ~50 KB each; watch `df -h /`.
- **Firewall:** the API listens on `127.0.0.1:4100` only (`API_HOST`, default loopback since review nit n7 / ADR-030), so it is reachable through nginx only. Keep it that way: don't set `API_HOST=0.0.0.0` in api.env.
- **Web Push:** VAPID keys are empty (the demo track uses an in-app ring). Generate them with `npx web-push generate-vapid-keys` and fill in api.env for Step 5.
