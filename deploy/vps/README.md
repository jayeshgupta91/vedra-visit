# Vedra Visit (Entry Gate): server operator guide

Quick guide to building, deploying and checking a server. **All server security notes, the
software requirements, the secrets table, backups (Cloudflare R2), the server-move runbook and
the checklists are in [docs/SERVER_SECURITY.md](../../docs/SERVER_SECURITY.md).** Read it before
changing a server.

Rules: never change, deploy to or SSH-script a production server without the owner's go; never
run `provision.sh --apply` on a laptop; secrets never go into git (`server.env` holds none; the
R2 key lives in `/etc/entrygate/backup.secrets` on the server).

## Files

| File | Runs where | Purpose |
|---|---|---|
| `server.env.example` → `server.env` (gitignored) | laptop → server | **The one config file of a server**: mode (`dedicated` / `shared-edge`), domain, ports, allow-lists, trusted proxies, versions, limits, backups |
| `provision.sh` | server, root | Builds and hardens the server from `server.env`, step by step. **Dry run by default**; `--apply` (+ typed `yes`) changes things. Idempotent |
| `verify-server.sh` | server (`entrygate-verify`) | Read-only PASS / WARN / FAIL report: versions, ports, nginx, headers, TLS, sshd, fail2ban, ufw, DB, permissions, backups |
| `backup.sh` | server (`entrygate-backup`, cron 04:00) | Full encrypted DB dump nightly + incremental encrypted photos → Cloudflare R2 |
| `restore.sh` | server (`entrygate-restore`) | Restore test into a scratch DB with audit-chain check; live restore; rebuild photos from R2 |
| `verify-audit-chain.mjs` | server (used by restore) | Read-only audit hash-chain check with the app's own verifier |
| `deploy.sh` | laptop (Git Bash) | Build → upload → `npm ci` → lock release (root-owned) → backup → migrate (SSH tunnel) → [seed] → switch → health → rollback |
| `ecosystem.config.cjs` | server (PM2) | API process definition (1 process, 256 MB heap, restart at 300 MB) |
| `set-demo-passwords.mjs` | laptop (via deploy.sh) | Replaces the public demo passwords after seeding |
| `nginx/*.tmpl` | rendered by provision.sh | Site, limits, security headers, proxy settings |
| `lib/common.sh` | sourced | Config loader/validator, templates, shared helpers |
| `setup-server.sh`, `harden-server.sh` | server | **Old entry points**, now thin wrappers around `provision.sh` (kept so old commands still work) |
| `test/run-container-tests.sh` | laptop with Docker | Tests everything above in throw-away containers |

## Software (summary; full table in SERVER_SECURITY.md §2)

Ubuntu 24.04 LTS · 2 vCPU / 2 GB RAM / 20 GB+ · Node 26 LTS (>= 26.15.1) · PostgreSQL 18 (min 16) ·
nginx · PM2 7.1.4 · certbot (dedicated) · ufw · fail2ban · unattended-upgrades · logrotate ·
age (1.4.0 official release, checksum-verified, when the backup key is post-quantum) · rclone · curl/openssl/jq/python3. Nothing is compiled on the server. Open ports: SSH +
80/443 (dedicated) or the edge ports (shared-edge, today 80 and 3000).

## Build a server (summary; full steps in SERVER_SECURITY.md §5)

```bash
cp deploy/vps/server.env.example deploy/vps/server.env      # laptop: fill it in
tar -c deploy/vps deploy/server-notify | ssh <host> "rm -rf /root/entrygate-setup && mkdir -p /root/entrygate-setup && tar --no-same-owner -x -C /root/entrygate-setup"
ssh <host> "bash /root/entrygate-setup/deploy/vps/provision.sh"                  # dry run: read every !!> line
ssh -t <host> "bash /root/entrygate-setup/deploy/vps/provision.sh --apply"       # keep the session open
DOMAIN=<domain> HOST=<host> bash deploy/vps/deploy.sh                            # laptop
ssh <host> entrygate-verify --burst
```
Useful flags: `--only nginx,backups`, `--skip firewall`, `--host-wide` (shared-edge: include the
machine-wide steps), `--render-nginx /tmp/x` (just show the nginx files), `--list`.

## The current server (shared with cozyinvites)

`EG_MODE=shared-edge`, ssh alias `cozy-staging` (1 vCPU, 2 GB, no swap), domain
`visit.vedratech.com` (`CNAME visit -> r1m6y.aiccloud.online.` at Namecheap; the provider ends
TLS and forwards plain HTTP to ports 80/3000, keeping the `Host` header). Fully isolated from
cozyinvites:

| | cozyinvites | **Entry Gate** |
|---|---|---|
| Linux user / PM2 | `cozyprod` / `cozy` | **`entrygate`** / `entrygate-api` (boot unit `pm2-entrygate`) |
| Port | 4001 / 4000 | **4100** (loopback only) |
| Code | `/srv/cozyprod/current` | **`/srv/entrygate/current`** (root-owned, B14) |
| Secrets | `/srv/cozyprod/shared/api.env` | **`/srv/entrygate/shared/api.env`** (root:entrygate 640), `migrate.env` (root 600) |
| Database | `cozyinvites_prod` | **`vedravisit`** (PostgreSQL 16 on that server), roles `entrygate_owner` / `entrygate_app`, CONNECT revoked from everyone else |
| Files | `/var/www/cozyprod-uploads` (public) | **`/var/lib/entrygate/{uploads,audit-archive}`** (700, never served by nginx) |
| Backups | `/var/backups/cozyprod` | **`/var/backups/entrygate`** + Cloudflare R2 |
| nginx | `cozy-prod`, `cozy-staging` (default_server) | **`entrygate`** site + `entrygate-*` snippets/zones |

Shared: nginx, PostgreSQL server, CPU/RAM, and cozy's `/etc/nginx/conf.d/cozy-common.conf` (real
visitor IP, unless `EG_TRUSTED_PROXY_CIDRS` is set). In shared-edge mode provision.sh never
installs or upgrades Node/PostgreSQL/nginx, never touches other sites, and runs the machine-wide
steps (firewall, sshd, fail2ban sshd jail, upgrades, Postgres server settings) only with
`--host-wide`, which needs the cozyinvites owner's agreement.

**State (2026-12-20):** the app runs there (deployed with the older `setup-server.sh`). The new
nginx security files, B14 permissions, B10 jail, R2 backups and host hardening are **ready but
not applied**. To roll them out (owner's go): create `server.env` (shared-edge), dry run, then
`provision.sh --apply` (app steps only), set up R2 (SERVER_SECURITY.md §8.2), deploy once, verify.
The `database` step also applies the B9 session limits to `entrygate_app` in `vedravisit` (120 s
statement and idle-in-transaction timeouts; replaces the old one-off psql command), then
`pm2 restart entrygate-api` picks them up. Entry Gate stays capped at about 300 MB (PM2
`max_memory_restart`, 256 MB heap, DB pool 5).

## Deploy (every release)

```bash
DOMAIN=visit.vedratech.com bash deploy/vps/deploy.sh           # code only; data untouched
SKIP_TESTS=1 DOMAIN=… bash deploy/vps/deploy.sh                # skip the unit tests
HOST=<ssh-alias> DOMAIN=… bash deploy/vps/deploy.sh            # another server (default HOST=cozy-staging)
```
Order: tests + build (laptop) → upload → `npm ci --omit=dev` as `entrygate` → **lock the release**
(root-owned, read-only for the app; B14) → local backup (restore point) → `prisma migrate deploy`
through an SSH tunnel as `entrygate_owner` → switch `current` → PM2 reload → health check
(`/api/v1/health` db ok + web 200; https on 127.0.0.1 in dedicated mode) → switch back on failure.

**Demo data reset:** `SEED=1 DEMO_PASSWORD='…' DOMAIN=… bash deploy/vps/deploy.sh` (private
password for every demo login; seeded visits are recreated relative to now; audit rows never deleted).

## Rollback

```bash
ssh <host>
ln -sfn "$(cat /srv/entrygate/previous-release)" /srv/entrygate/current
runuser -l entrygate -c 'cd /srv/entrygate/current/deploy/vps && pm2 startOrReload ecosystem.config.cjs --update-env'
```
Migrations are forward-only; rolling back across one may need a DB restore (`entrygate-restore`).

## Logs, backup, restore, checks

```bash
runuser -l entrygate -c 'pm2 status; pm2 logs entrygate-api --lines 100'
entrygate-verify                        # read-only server check (--burst: also proves the 429 limit)
entrygate-backup                        # backup now (cron runs it nightly)
entrygate-restore --help                # restore test / live restore / rebuild photos (SERVER_SECURITY.md §8.5)
fail2ban-client status entrygate-nginx-limit-req
```

## Tests (no server needed)

```bash
bash deploy/vps/test/run-container-tests.sh            # lint, provision dry runs, nginx -t + live checks, fail2ban
bash deploy/vps/test/run-container-tests.sh versions   # age key validation + pinned age install, Node minimum (needs internet)
bash deploy/vps/test/run-container-tests.sh deploycheck  # deploy.sh refuses an old server Node (no Docker)
EG_TEST_DUMP=/path/dump.sql bash deploy/vps/test/run-container-tests.sh backup   # backup/restore round trip (post-quantum + classic key)
```
