# Server security and server moves (Vedra Visit / Entry Gate)

The single place for everything about the production server: what software it needs, how it is
built and hardened, which secrets exist, how backups work, and how to move to a new server.
Application-level security lives in [SECURITY_PLAN.md](SECURITY_PLAN.md) (A-items); this document
covers the server (B-items) and summarises the A-items.

Quick links: [Software requirements](#2-software-requirements) ·
[Build a server](#5-build-a-new-server) · [Move to a new server](#6-move-to-a-new-server) ·
[Secrets](#7-secrets) · [Backups and R2](#8-backups) · [Operations](#9-routine-operations) ·
[Incident](#10-incident-response) · [Checklists](#11-checklists) · [Open decisions](#12-open-decisions)

Tools (all in `deploy/vps/`, operator guide in [deploy/vps/README.md](../deploy/vps/README.md)):

| Tool | What it does |
|---|---|
| `server.env.example` → `server.env` | The one configuration file of a server (mode, domain, ports, allow-lists, versions, limits, backups). No secrets. |
| `provision.sh` | Builds and hardens a server from `server.env`. **Dry run by default**; `--apply` asks for `yes`. Idempotent. |
| `verify-server.sh` (`entrygate-verify`) | Read-only PASS/WARN/FAIL report of everything below. |
| `backup.sh` (`entrygate-backup`) | Nightly encrypted backup, off-server copy to Cloudflare R2. |
| `restore.sh` (`entrygate-restore`) | Restore test into a scratch DB with audit-chain check; live restore; rebuild photos. |
| `deploy.sh` | Release from the laptop (build, upload, lock, backup, migrate, switch, health check, rollback). |
| `test/run-container-tests.sh` | Tests all of the above in throw-away Docker containers. |

Never run `provision.sh --apply` on a developer machine, and never change a server without the owner's go.

---

## 1. Architecture and trust boundaries

```
 Internet ── visitors' browsers, guard tablets, host phones (PWA)
    │  HTTPS
    ▼
 [ TLS end ]  dedicated: nginx on this server (Let's Encrypt)
              shared-edge: the provider's edge proxy, then plain HTTP to ports 80/3000
    │
    ▼
 nginx (www-data)  rate/connection limits, body limits, timeouts, CSP + security headers,
    │              http→https, real client IP (trusted proxies only), fail2ban deny list,
    │              serves the static PWA (releases/<ts>/web) read-only
    │  HTTP 127.0.0.1:4100 (loopback only)
    ▼
 Node API (user entrygate, own PM2 daemon, 1 process, 256 MB heap / 300 MB restart)
    │  helmet, CORS, JWT + DB session check, permissions, rate limits, Zod, audit trail
    │  postgres://localhost:5432 (scram)            │ files
    ▼                                               ▼
 PostgreSQL (listen localhost)               /var/lib/entrygate/uploads        (700 entrygate, never served by nginx)
   entrygate_app: DML only, audit append-only /var/lib/entrygate/audit-archive  (700 entrygate)
   entrygate_owner: schema owner, migrations only (password root-only)
    │
    ▼  nightly, as root
 entrygate-backup ── age-encrypted (public key) ──► Cloudflare R2 (bucket lock 15 days)
```

Trust boundaries and who may cross them:

| Boundary | Crossed by | Protection |
|---|---|---|
| Internet → server | 22 (SSH), 80/443 (dedicated) or the edge ports (shared-edge) | ufw default deny (B5), sshd keys only (B6), fail2ban (B6, B10) |
| Edge → nginx (shared-edge) | the provider's proxy | `EG_TRUSTED_PROXY_CIDRS` decides whose `X-Forwarded-For` is believed (B1); `EG_EDGE_ONLY_FIREWALL` lets only the edge reach nginx |
| nginx → API | loopback only | API binds 127.0.0.1 and refuses a public `API_HOST` in production (A9); trusts forwarded headers from loopback only |
| API → database | `entrygate_app` | DML only; audit tables append-only (ADR-009); statement + idle-in-transaction timeouts 120 s (B9) |
| Deploy (laptop) → server | root over SSH key | releases root-owned and read-only for the app (B14); migrations as `entrygate_owner` through an SSH tunnel |
| Server → backup store | root, R2 API token | everything age-encrypted before upload; bucket lock against deletion by a stolen token |

### Layout on the server

| Path | Owner, mode | Content |
|---|---|---|
| `/etc/entrygate/server.env` | root 600 | copy of `server.env` (provision installs it) |
| `/etc/entrygate/backup.secrets` | root 600 | R2 API key (created by hand) |
| `/srv/entrygate/` , `releases/` | root 755 | B14: the app user can't swap releases or the `current` link |
| `/srv/entrygate/releases/<ts>/` | root:entrygate 751, files 640/750 | code, read-only for the app; `web/` world-readable for nginx |
| `/srv/entrygate/shared/` | root:entrygate 750 | |
| `/srv/entrygate/shared/api.env` | root:entrygate 640 | runtime secrets: the API reads, cannot change (no `NODE_OPTIONS` injection) |
| `/srv/entrygate/shared/migrate.env` | root 600 | schema-owner password (deploy.sh reads it over SSH) |
| `/var/lib/entrygate/uploads`, `audit-archive` | entrygate 700 | the only places the API writes |
| `/var/backups/entrygate/` | root 700 | local DB dumps, `last-run.status`, `offsite-state/` |
| `/usr/local/bin/entrygate-{backup,restore,verify}`, `/usr/local/lib/entrygate/` | root 755/644 | installed tools |
| `/etc/nginx/conf.d/entrygate-limits.conf`, `snippets/entrygate-*.conf`, `sites-available/entrygate` | root 644 | rendered from `deploy/vps/nginx/*.tmpl` |
| `/var/log/nginx/entrygate.{access,error}.log` | nginx | access log without query strings; error log feeds fail2ban |

---

## 2. Software requirements

This table is the single source of truth for the production server. The developer machine is in
[SETUP.md §1](SETUP.md#1-prerequisites).

### Machine

| Item | Requirement |
|---|---|
| OS | **Ubuntu 24.04 LTS** (tested). Ubuntu 26.04 LTS should work (untested). Debian/Ubuntu only (apt, systemd). |
| CPU / RAM | 2 vCPU / **2 GB RAM** minimum. Budget: API ≤ 300 MB, PostgreSQL ~400 MB (256 MB shared buffers), nginx ~30 MB (+30 MB limit zones), OS ~300 MB. A 1 GB swap file is a cheap safety net. No Redis. |
| Disk | 20 GB minimum. Photos ~50 KB each, kept `retention.imageDays` (default 90) days; local DB dumps 14 days; logs rotated. Example: 300 visitors/day → ~1.4 GB of photos at steady state. Alert at 80 % (verify-server). |
| Build | Nothing is built on the server: `deploy.sh` builds on the laptop; the server only runs `npm ci --omit=dev`. |

### Network

| Direction | What | Why |
|---|---|---|
| Inbound | SSH (`EG_SSH_PORT`, 22) | admin + deploy (keys only; optional `EG_ADMIN_SSH_CIDRS`) |
| Inbound | 80 + 443 (dedicated) | 80: Let's Encrypt challenge + redirect; 443: the site |
| Inbound | `EG_EDGE_PORTS` (shared-edge, e.g. 80 3000) | the provider's edge forwards plain HTTP here |
| Outbound 443 | `archive.ubuntu.com`, `security.ubuntu.com`, `deb.nodesource.com`, `apt.postgresql.org` | packages and security updates |
| Outbound 443 | `registry.npmjs.org` | `npm ci` during deploy, PM2 install |
| Outbound 443/80 | `acme-v02.api.letsencrypt.org` (dedicated) | certificates and renewals |
| Outbound 443 | `<account>.r2.cloudflarestorage.com` | off-server backups |
| Outbound 443 | `fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`, `*.push.apple.com` | Web Push (allow-list in `push-payload.ts`) |
| DNS | `A`/`AAAA` record to the server (dedicated) or `CNAME` to the provider edge (shared-edge) | the provider must keep the `Host` header |

### Software

| Software | Version expected | Why | How `provision.sh` installs it | Check |
|---|---|---|---|---|
| Node.js | **26 LTS "Lithium", ≥ 26.15.1** (`EG_NODE_MAJOR`, `EG_NODE_MIN_VERSION`) | runs the API. 26.15.0 (2026-12-07) was a security release fixing several High/Medium CVEs; 26.15.1 (2026-12-17) is the newest 26 LTS. Raise the minimum after every Node security release | dedicated: NodeSource apt repo `node_26.x` (signed, pinned priority 600), upgraded in place when older than the minimum; shared-edge: the machine's Node, upgraded (same major only) with `--host-wide`, otherwise a warning and `--apply` stops. `verify-server.sh` FAILs and `deploy.sh` refuses to deploy below the minimum or on another major | `node -v` |
| npm | comes with Node (11.x with Node 26) | `npm ci` during deploy | with Node | `npm -v` |
| PM2 | **7.1.4** exact (`EG_PM2_VERSION`) | keeps the API running, boot unit `pm2-entrygate` | dedicated: `npm install -g pm2@7.1.4`; shared-edge: the machine's | `pm2 -v` |
| PostgreSQL | **18** (`EG_PG_MAJOR`); minimum 16 (today's shared server runs 16.16, tested) | database | dedicated: PGDG apt repo `apt.postgresql.org` (`<codename>-pgdg`); shared-edge: the machine's, checks ≥ 16 | `psql -V`; `sudo -u postgres psql -Atc 'show server_version'` |
| nginx | Ubuntu package (1.24 on 24.04; templates also tested with 1.30) | TLS, limits, headers, static PWA | apt `nginx` (dedicated); shared-edge: the machine's | `nginx -v` |
| certbot | Ubuntu package | Let's Encrypt (dedicated only), renewals by `certbot.timer` | apt `certbot` (webroot mode, no nginx plugin) | `certbot --version` |
| ufw | Ubuntu package | host firewall (B5) | apt `ufw` (machine-wide step) | `ufw status verbose` |
| fail2ban | Ubuntu package (1.0.2 on 24.04) | SSH and nginx-429 bans (B6, B10) | apt `fail2ban` (machine-wide step) | `fail2ban-client status` |
| unattended-upgrades | Ubuntu package | security updates (B11) | apt (machine-wide step) | `cat /etc/apt/apt.conf.d/20auto-upgrades` |
| logrotate | Ubuntu package | PM2/backup log rotation (B13); nginx logs by the nginx package | apt `logrotate` | `cat /etc/logrotate.d/entrygate` |
| age | **1.4.0** official release (`EG_AGE_VERSION`) when a post-quantum key is set; otherwise the Ubuntu package (1.1.1) is enough | backup encryption to a public key. Post-quantum recipients (`age1pq1…`) need age ≥ 1.3, which Ubuntu 24.04 does not ship (ADR-052) | post-quantum key: download of `age-v1.4.0-linux-<amd64/arm64>.tar.gz` from github.com/FiloSottile/age, **SHA-256 checked** against the value built into `lib/common.sh` (or `EG_AGE_SHA256`), `age` + `age-keygen` into `/usr/local/bin` (ahead of `/usr/bin` on root's and the backup cron's PATH; an apt copy is left alone); refused on a mismatch or without a checksum. Classic key: apt `age` | `age --version`; `command -v age` |
| rclone | Ubuntu package (1.60 on 24.04; S3 provider `Cloudflare` needs ≥ 1.59) | off-server copy to R2 | apt `rclone` when `EG_BACKUP_TARGET` is `r2`/`rclone` | `rclone version` |
| rsync | Ubuntu package | alternative off-server target | apt `rsync` | `rsync --version` |
| curl, openssl, jq, python3, gnupg, ca-certificates, iproute2, cron | Ubuntu packages | repos, checks (verify-server), CIDR maths, cron | apt (packages step) | `command -v curl jq python3` |
| git, build tools | **not needed** on the server | native modules (argon2, sharp) install prebuilt Linux binaries during `npm ci`; the allow-listed install scripts (ADR-013: argon2, prisma, @prisma/engines, esbuild) run there as the app user | – | – |

`verify-server.sh` checks the versions in its "software" section. To change a version: edit
`server.env` (`EG_NODE_MAJOR`, `EG_NODE_MIN_VERSION`, `EG_PG_MAJOR`, `EG_PM2_VERSION`,
`EG_AGE_VERSION`), dry-run, apply.

**age release checksum.** The SHA-256 of the age 1.4.0 linux-amd64 and linux-arm64 tarballs is
built into `lib/common.sh` (`eg_age_known_sha256`): taken on 2026-12-20 by downloading the files
from the release page and hashing them; the result equals the digest GitHub publishes for each
asset. To pin another version: open github.com/FiloSottile/age/releases, download
`age-v<ver>-linux-<arch>.tar.gz` for the server's CPU (`uname -m`: x86_64 = amd64, aarch64 =
arm64), run `sha256sum` on it and compare with the digest shown next to the asset; then set
`EG_AGE_VERSION=<ver>` and `EG_AGE_SHA256=<hash>` in `server.env`. Without a checksum provision
installs nothing. (Each release also has a `.proof` file: a Sigsum transparency-log proof that can
be checked with the Sigsum tools for extra assurance.) A PostgreSQL
major upgrade of existing data is a dump/restore (section 6 does exactly that on a new server).

---

## 3. Configuration: `server.env`

Copy `deploy/vps/server.env.example` to `deploy/vps/server.env` (gitignored) and fill it in. Every
value is checked for format before anything runs (it ends up in nginx, cron and commands), and the
file is never executed as shell. The groups:

| Group | Keys | Notes |
|---|---|---|
| Site | `EG_MODE` (`dedicated` / `shared-edge`), `EG_DOMAIN`, `EG_ADMIN_EMAIL` | email required in dedicated mode (Let's Encrypt) |
| Network | `EG_API_PORT`, `EG_EDGE_PORTS`, `EG_LISTEN_IPV6`, `EG_SSH_PORT`, `EG_ADMIN_SSH_CIDRS`, `EG_OFFICE_CIDRS`, `EG_TRUSTED_PROXY_CIDRS`, `EG_REAL_IP_HEADER`, `EG_EDGE_ONLY_FIREWALL`, `EG_FIREWALL_EXTRA_PORTS`, `EG_SHARED_EDGE_INCLUDE`, `EG_HOST_WIDE` | see section 4 for what each protects |
| Software | `EG_NODE_MAJOR`, `EG_NODE_MIN_VERSION`, `EG_PG_MAJOR`, `EG_PG_MIN_MAJOR`, `EG_PM2_VERSION`, `EG_AGE_VERSION`, `EG_AGE_SHA256` | section 2 (`EG_NODE_MIN_MAJOR` is retired: ignored if still present) |
| Database | `EG_DB_NAME` (`vedravisit`), `EG_DB_POOL_MAX`, `EG_DB_STATEMENT_TIMEOUT`, `EG_PG_*` memory (dedicated) | roles are fixed (`entrygate_owner`, `entrygate_app`): the migrations use these names |
| nginx | `EG_NGINX_API_RATE/BURST`, `EG_NGINX_LOGIN_RATE/BURST`, `EG_NGINX_CONN_LIMIT`, `EG_HSTS_MAX_AGE`, `EG_HSTS_INCLUDE_SUBDOMAINS` | B2, B4 |
| fail2ban | `EG_F2B_BANTIME`, `EG_F2B_FINDTIME`, `EG_F2B_SSH_MAXRETRY`, `EG_F2B_NGINX_MAXRETRY` | B6, B10 |
| Updates | `EG_AUTO_REBOOT`, `EG_AUTO_REBOOT_TIME` | automatic reboot only on dedicated servers |
| Backups | `EG_BACKUP_*`, `EG_R2_ACCOUNT_ID`, `EG_R2_BUCKET` | section 8; the R2 key goes in `/etc/entrygate/backup.secrets` |

**Modes.** `dedicated`: the machine is ours; nginx terminates TLS with Let's Encrypt, a catch-all
answers unknown host names with nothing, and every machine-wide step runs. `shared-edge`: another
app shares the machine and TLS ends at the provider's edge; machine-wide steps (firewall, sshd,
fail2ban's sshd jail, OS upgrades, PostgreSQL server settings) run only with `--host-wide`, after
the other app's owner agrees. Node, PM2, PostgreSQL and nginx are used as found and never
installed or upgraded, and other nginx sites are never touched.

---

## 4. Security layers

### Application (A-items, all done; details in [SECURITY_PLAN.md §2](SECURITY_PLAN.md))

argon2id passwords with a growing delay instead of a lock (A6) · 15-min JWT + DB session check,
rotating httpOnly refresh cookie, absolute session lifetime 30 days / guards 90 (A13) · global rate
limits per IP and user with bounded in-memory stores (A1, A5) · origin check on refresh/logout
(A7) · image bombs and formats (A2, A8) · streaming exports and heavy-job gate (A3, A4) · strict
production env (A9) · no personal data in logs (A10) · route inventory test (A11) · push device cap
(A12) · Node timeouts (A14) · same-site logos only (A15) · dependency advisories tracked (A16).
Security events are audited without personal data and de-duplicated: `SECURITY.RATE_LIMITED`,
`SECURITY.UPLOAD_BLOCKED`, `SECURITY.PERMISSION_DENIED`, `AUTH.LOGIN_FAILED`,
`AUTH.LOGIN_DELAYED`, `AUTH.SESSION_REVOKED`.

### Server (B-items)

| ID | Threat | Control | Where configured |
|---|---|---|---|
| B1 | spoofed client IP bypasses per-IP limits and fakes audit IPs | real IP only from `EG_TRUSTED_PROXY_CIDRS` (server-level `set_real_ip_from`, this site only); shared-edge without it relies on the other app's include, which provision checks for `0.0.0.0/0` | `server.env`; site template |
| B2 | floods, login spraying | `eg_api` 20 r/s burst 100, `eg_login` 10/min burst 10, 100 connections per address; 429 | `server.env` `EG_NGINX_*`; limits template |
| B3 | XSS impact, clickjacking of "Approve" | CSP (`frame-ancestors 'none'`, no inline scripts, `img-src 'self' data: blob:`), X-Frame-Options, COOP, nosniff, Referrer-/Permissions-Policy on every web location | headers template |
| B4 | downgrade to HTTP | dedicated: port 80 → 301 https; shared-edge: 301 when the edge says `X-Forwarded-Proto: http`; HSTS (1 day → 1 year) | `EG_HSTS_*` |
| B5 | exposed DB/API/other services | ufw default deny; only SSH + web ports; Postgres and API on loopback (checked); Docker-published ports warned | `firewall` step |
| B6 | SSH brute force, password root login | keys only, `PermitRootLogin prohibit-password`, `MaxAuthTries 3`, `LoginGraceTime 20`, no X11; dedicated also `AllowTcpForwarding local`; fail2ban sshd jail; refused if root has no key | `ssh`, `fail2ban` steps |
| B7 | slowloris, SSE exhaustion | header 10 s, body 15 s, send 30 s, keep-alive 15 s; SSE location 1 h | site template |
| B8 | big bodies | 1 MB default; photo 6 MB; import 4 MB | site template |
| B9 | runaway queries hold the pool | `statement_timeout` + `idle_in_transaction_session_timeout` 120 s for `entrygate_app` in the app DB; `listen_addresses = localhost`, scram (dedicated sets them; shared-edge checks) | `EG_DB_STATEMENT_TIMEOUT`; `postgres`, `database` steps |
| B10 | repeat attackers | fail2ban jail `entrygate-nginx-limit-req` on `entrygate.error.log` (10 × 429 in 10 min → 1 h ban). Firewall ban for direct clients; behind an edge an nginx `deny` list for this site only (a firewall ban would hit the proxy). Off behind an edge whose addresses are unknown. Office/admin/proxy CIDRs never banned | `fail2ban` step |
| B11 | unpatched OS | unattended security upgrades; automatic reboot only if `EG_AUTO_REBOOT=yes` on a dedicated server | `upgrades` step |
| B12 | data loss, backup theft | nightly full DB dump + incremental photos, all age-encrypted to a public key, off-server to R2 with a 15-day bucket lock; monthly restore test with audit-chain check | section 8 |
| B13 | logs fill the disk | logrotate for PM2 logs (daily, 10 MB, 14 kept) and backup/provision logs; nginx logs by the distro rule | `logrotate` step |
| B14 | compromised API persists by changing its code | releases root-owned, read-only for `entrygate`; `api.env` root:entrygate 640; `current` link root-owned. `npm ci` still runs as `entrygate` (install scripts never as root), then deploy.sh locks the release. Residual: the app user's own PM2 daemon and home directory stay writable (it could start another process until the next deploy/reboot) | `users` step; `deploy.sh` |

Also: the access log omits query strings (visitor names and mobiles are search terms); the API
log redacts personal data (A10); `server_tokens off`; dotfiles denied; photos never served by nginx.

---

## 5. Build a new server

1. **Machine:** Ubuntu 24.04 LTS, 2 vCPU / 2 GB / 20 GB+, your SSH public key in `/root/.ssh/authorized_keys`.
   Point DNS at it (dedicated: `A`/`AAAA` record; shared-edge: the provider's instructions).
2. **Configure** (laptop, repo root): `cp deploy/vps/server.env.example deploy/vps/server.env`, then set
   `EG_MODE`, `EG_DOMAIN`, `EG_ADMIN_EMAIL`, allow-lists, `EG_BACKUP_AGE_RECIPIENTS`, `EG_R2_ACCOUNT_ID`.
3. **Upload** the files (they include `server.env`):
   ```bash
   tar -c deploy/vps deploy/server-notify | ssh <host> "rm -rf /root/entrygate-setup && mkdir -p /root/entrygate-setup && tar --no-same-owner -x -C /root/entrygate-setup"
   ```
4. **R2 key** on the server only: `ssh <host>`, then create `/etc/entrygate/backup.secrets` (section 8.2 step 5).
5. **Dry run**, read every `!!>` line: `ssh <host> bash /root/entrygate-setup/deploy/vps/provision.sh`
6. **Apply** (keep this SSH session open): `ssh -t <host> bash /root/entrygate-setup/deploy/vps/provision.sh --apply`
   Then open a **new** SSH session to prove you can still log in.
7. **Deploy** (laptop): `DOMAIN=<domain> HOST=<host> bash deploy/vps/deploy.sh`
8. **Verify** on the server: `entrygate-verify --burst`, then run one backup by hand (`entrygate-backup`)
   and a restore test (section 8.5). Fill in the pre-go-live checklist (section 11).

---

## 6. Move to a new server

Goal: same data, same secrets, new machine, short downtime (~15–30 min), a way back.

**Prerequisites:** the new machine (section 5 step 1); SSH access to both servers; the age
private key at hand (only needed if you restore from R2 rather than straight from the old server);
a quiet time (no visitors at the gates); lower the DNS TTL to 300 s a day before.

1. **Config.** Copy the old server's `/etc/entrygate/server.env`, change what differs (mode,
   addresses, CIDRs). Keep `EG_DB_NAME` unless you also change `DATABASE_URL`.
2. **Carry the secrets over FIRST** (section 7 says why). From the laptop, server to server
   through the laptop, never via e-mail or chat:
   ```bash
   ssh old "tar -C / -cf - srv/entrygate/shared/api.env srv/entrygate/shared/migrate.env etc/entrygate/backup.secrets" \
     | ssh new "tar -C / -xpf -"
   ```
   If the domain changes, edit `WEB_ORIGIN` and `PUBLIC_WEB_URL` in the new `api.env`.
3. **Provision** the new server: upload `deploy/vps`, dry run, `--apply` (section 5 steps 3–6). The
   database step reads the role passwords from the carried-over files, so the new roles match them.
   The new server is ready but empty.
4. **First deploy** to the new server (creates the schema, starts the API): `HOST=new DOMAIN=<domain> bash deploy/vps/deploy.sh`.
5. **Freeze the old server:** `ssh old "runuser -l entrygate -c 'pm2 stop entrygate-api'"` (gates
   now see an error; tell the guards). Take a final backup: `ssh old entrygate-backup --local-only`.
6. **Move the data** (encrypted in transit by SSH; nothing stays on the laptop):
   ```bash
   # database (plain gzip stream from the old server straight into the new one)
   ssh old "runuser -u postgres -- pg_dump vedravisit | gzip -c" | ssh new "entrygate-restore --live --db - --yes"
   # photos and audit archive files
   ssh old "tar -C /var/lib/entrygate -cf - uploads audit-archive" | ssh new "tar -C /var/lib/entrygate -xpf - && chown -R entrygate: /var/lib/entrygate/uploads /var/lib/entrygate/audit-archive"
   ```
   `entrygate-restore --live` takes a restore point, replaces the DB, re-applies grants and limits,
   restarts the API and **verifies every tenant's audit hash chain**. Alternatively restore from
   R2 (section 8.5, disaster recovery) if the old server is gone.
   **Then deploy once more** (`HOST=new DOMAIN=<domain> bash deploy/vps/deploy.sh`): the restored
   database has the old server's schema, and the deploy applies any newer migration (safe to re-run).
7. **Check before DNS:** on the new server `entrygate-verify --no-public`; from the laptop
   `curl --resolve <domain>:443:<new-ip> https://<domain>/api/v1/health` (dedicated) and sign in
   through the same `--resolve` trick or a hosts-file entry.
8. **DNS cut-over:** change the record to the new server (dedicated: run `provision.sh --apply
   --only nginx` again once DNS points there, so certbot can issue). Watch `entrygate.access.log`
   on the new server fill and the old one go quiet.
9. **Verify:** `entrygate-verify --burst` (public checks included), sign in as admin, guard and
   host, check today's visits, a photo, push, the audit log integrity check in the app.
10. **Backups on the new server:** run `entrygate-backup` once by hand; `entrygate-verify` must
    show the off-server upload. The incremental photo state starts fresh: already-uploaded photos
    are skipped (`--ignore-existing`), new ones uploaded.

**Rollback** (any time before step 10 is finished): point DNS back, `ssh old "runuser -l entrygate
-c 'pm2 start entrygate-api'"`. Data written on the new server after the cut-over is not on the
old one: if rollback happens after real use, dump the new DB first and decide with the owner.

**Decommission the old server** (after 2 weeks of normal operation and one good restore test on
the new one): stop and disable `pm2-entrygate`; drop the database and roles; delete
`/srv/entrygate`, `/var/lib/entrygate`, `/var/backups/entrygate`, `/etc/entrygate`,
`/root/entrygate-setup`; `shred -u` the env files first; remove the old server's SSH key from the
backup target if rsync was used; revoke any R2 token that was only used there; ask the provider to
wipe the disk (or `blkdiscard`/re-image). On a shared server remove only the Entry Gate parts:
`/etc/nginx/sites-*/entrygate`, `conf.d/entrygate-limits.conf`, `snippets/entrygate-*`,
`/etc/cron.d/entrygate-backup`, `/etc/logrotate.d/entrygate`, `/etc/fail2ban/*/entrygate*`.

---

## 7. Secrets

| Secret | Where | Rotate? | What breaks if it changes / is lost |
|---|---|---|---|
| `JWT_ACCESS_SECRET` | api.env | yes, any time | nothing visible: 15-min access tokens fail once and the app refreshes |
| `JWT_REFRESH_SECRET` | api.env | yes (incident) | it keys the stored refresh-token hashes: **everyone signs in again** |
| `ID_HASH_KEY` | api.env | **never** | HMAC of ID numbers: watchlist and repeat-visitor matching stop matching old records. **Must be carried over** on a move. Lost = matching history lost |
| `CONFIG_ENCRYPTION_KEY` | api.env | only with a re-encryption plan (none exists yet) | stored channel secrets and sensitive config become unreadable; the audit-archive signing key is derived from it when `AUDIT_ARCHIVE_KEY` is empty, so old archive manifests no longer verify. **Must be carried over** |
| `AUDIT_ARCHIVE_KEY` (optional) | api.env | no | same as above for archive signatures |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | api.env | avoid | every browser push subscription stops working until each device subscribes again. **Carry over**. Empty = push off |
| `DATABASE_URL` password (`entrygate_app`) | api.env | yes: `ALTER ROLE` + edit api.env + restart | API can't connect until both match. provision.sh re-applies the file's password to the role |
| `MIGRATION_DATABASE_URL` password (`entrygate_owner`) | migrate.env (root) | yes: `ALTER ROLE` + edit migrate.env | deploy can't migrate |
| R2 Access Key ID / Secret | `/etc/entrygate/backup.secrets` | yes: new token in Cloudflare, edit the file, delete the old token | off-server backups fail (verify-server FAILs within a day) |
| age private key | owner's password manager + offline copy; **never on a server** | only with a new pair (old backups stay readable only with the old key: keep it until they expire) | lost = **every backup is unreadable** |
| SSH keys | laptop; `/root/.ssh/authorized_keys` | yes | lost = no access (provider console) |
| `DEMO_PASSWORD` | deploy-time only | n/a | demo tenant only |

Rotating an app secret: edit `api.env` as root, then `runuser -l entrygate -c 'pm2 restart entrygate-api --update-env'`.
Generate values with `openssl rand -hex 32`. The API refuses to start in production if two secrets are equal (A9).

---

## 8. Backups

**Decided 2026-12-20:** off-server destination **Cloudflare R2**; the age private key is held by **the owner**.

### 8.1 Design

| Data | How | Where | Kept |
|---|---|---|---|
| Database (incl. the audit trail and its hash chain) | **full** `pg_dump` every night, gzip, age | local `/var/backups/entrygate` + R2 `db/daily/<stamp>/` | local 14 days; R2 14 daily, 8 weekly (`db/weekly/`), 12 monthly (`db/monthly/`) |
| Photos (`uploads`) | **incremental**: each file encrypted and uploaded **once** | R2 `files/uploads/<path>.age` | as long as the app keeps the photo; deleted from R2 30 days (`EG_BACKUP_DELETE_GRACE_DAYS`) after the app removed it |
| Audit archive files | incremental, like photos | R2 `files/audit-archive/<path>.age` | same |

- Encryption: `age` to the **public** key(s) in `EG_BACKUP_AGE_RECIPIENTS`. The server can write
  backups but cannot read them; a stolen bucket or server disk reveals nothing.
- Nothing is copied off the server unencrypted (no key = no off-server copy, loud warning).
- The local state `offsite-state/*.state` (path, size, mtime) decides what is new; a new bucket or
  server starts a fresh state, and objects already in R2 are not uploaded again.
- `last-run.status` records the last local and off-server success; `entrygate-verify` FAILs when
  either is older than 26 h and also lists the newest set in R2 directly.
- deploy.sh takes a `--local-only` DB backup before every migration (restore point).

### 8.2 Cloudflare R2 setup (step by step)

1. **Account security.** Log in to the Cloudflare dashboard as the owner. Turn on **two-factor
   authentication** (My Profile → Authentication) and store the recovery codes in the password
   manager. R2 needs a payment method on the account even within the free tier.
2. **Create the bucket.** R2 Object Storage → Create bucket → name `vedravisit-backups` →
   Location: **Automatic with location hint "Asia-Pacific (APAC)"** → default storage class
   **Standard** (never Infrequent Access: not in the free tier, minimum 30-day billing, and every
   restore costs retrieval fees). Leave public access **off** (no r2.dev URL, no custom domain).
3. **Bucket lock (deletion protection).** Bucket → Settings → **Bucket lock rules** → Add rule:
   name `protect-15-days`, prefix empty (whole bucket), retention **15 days**. Objects cannot then
   be deleted for 15 days, not even with the server's key, so an attacker who takes the server
   cannot wipe recent backups. *Verify in the dashboard that the rule shows as active, and whether
   it also blocks overwrites* (the feature is in the current R2 docs; menus may move). The script
   never overwrites a photo object (`--ignore-existing`), and each DB set has its own name. Consequence: **an attack
   must be noticed within 15 days**; `entrygate-verify` (daily backup-age check) and the monthly
   restore test cover that. The script deletes old sets and removed photos only after the lock
   has expired (it retries quietly while an object is still locked).
4. **Safety-net lifecycle rules** (optional, in case the script's pruning stops): Bucket →
   Settings → Object lifecycle rules: prefix `db/daily/` delete after 30 days; `db/weekly/` after
   70 days; `db/monthly/` after 400 days. **Never** add an age rule on `files/`: photos are
   uploaded once and must stay as long as the app keeps them.
5. **API token, bucket-scoped.** R2 → Manage R2 API Tokens → Create API token → permission
   **Object Read & Write**, **Apply to specific buckets only: `vedravisit-backups`**, TTL forever
   (or a date you will rotate by). Copy the **Access Key ID** and **Secret Access Key** (shown once)
   and the **account id** (R2 overview, also in the endpoint
   `https://<account_id>.r2.cloudflarestorage.com`). On the server, as root:
   ```bash
   install -m 600 /dev/null /etc/entrygate/backup.secrets
   nano /etc/entrygate/backup.secrets
   #   EG_R2_ACCESS_KEY_ID=<32 hex>
   #   EG_R2_SECRET_ACCESS_KEY=<64 hex>
   ```
   Put `EG_R2_ACCOUNT_ID=<account id>` and `EG_BACKUP_TARGET=r2` in `server.env`. Never put the
   key in the repo, chat or e-mail. (A token with write access can also delete: the bucket lock
   is what protects the last 15 days.)
6. **age key pair, on the owner's own computer** (not the server, not a shared machine), with
   age **≥ 1.3** (1.4+ makes post-quantum keys by default; Windows: the `.zip` from the release
   page, macOS: `brew install age`):
   ```bash
   age-keygen -o entrygate-backup.key        # prints "Public key: age1pq1..." (post-quantum)
   age-keygen -pq=false -o classic.key       # (age 1.4+) a classic X25519 pair, if ever needed
   ```
   Both kinds are accepted in `EG_BACKUP_AGE_RECIPIENTS` (ADR-052):
   - **post-quantum hybrid** `age1pq1…` (ML-KEM-768 + X25519): **recommended**, because monthly
     sets are kept for a year and an attacker could store the ciphertext today and break X25519
     later with a quantum computer. The public key is **1959 characters**: paste it on ONE line,
     in quotes. The private key (`AGE-SECRET-KEY-PQ-1…`) is short (77 characters). Needs age ≥ 1.3
     on the server (provision installs `EG_AGE_VERSION`) **and on every computer that decrypts**:
     an older age cannot read these backups.
   - **classic X25519** `age1…` (62 characters): works with any age version.

   Store `entrygate-backup.key` in the password manager **and** an offline copy (USB stick in a
   safe / printed). Put only the public key in `EG_BACKUP_AGE_RECIPIENTS`; a value containing
   `AGE-SECRET-KEY` is refused with a loud error (if that happens, the private key was exposed:
   make a new pair). Optionally add a second recipient (a second holder) separated by a space; the
   two kinds can be mixed.
7. **Apply and test:** upload `server.env`, `provision.sh --apply --only packages,backups` (installs
   age (the pinned release for a post-quantum key)/rclone, checks the bucket is reachable), run
   `entrygate-backup` by hand, then
   `entrygate-verify`: the backup section must be all PASS. Do the restore test (8.5).

### 8.3 Storage estimate and R2 limits

R2 bill ≈ **photo folder size + DB dumps**. Photos are stored once (~50 KB each, as long as
`retention.imageDays`, default 90 days, plus the 30-day grace). DB dumps: 14 + 8 + 12 = 34 sets
of one compressed dump each.

| Example | Photos | DB dumps (34 × ~10–30 MB) | Total |
|---|---|---|---|
| 1 site, 100 visitors/day | 120 days × 100 × 50 KB ≈ 0.6 GB | ≈ 0.3–1 GB | **≈ 1–2 GB** |
| 5 sites, 300 visitors/day each | ≈ 9 GB | ≈ 1–2 GB | ≈ 10–11 GB |

Free tier (Standard class, per month, as published on the R2 pricing page; check it when you
set up): **10 GB-month storage, 1 million Class A operations (uploads, listings), 10 million
Class B (reads)**, no egress fees. One photo = one upload; a nightly run is a few hundred
operations. Beyond 10 GB the price is about USD 0.015 per GB-month.

Cons and limits to know: a card is required on the account; Infrequent Access must not be used;
there is **no India-only jurisdiction** (the only R2 jurisdictions are EU and FedRAMP; the APAC
location hint is a preference, not a guarantee); a token with write access can delete (hence the
bucket lock); restore speed depends on the server's bandwidth.

**Data location / DPDP.** Data is encrypted with age **before** it leaves the server; Cloudflare
only ever holds ciphertext and no key. India's DPDP Act 2023 allows transfer outside India except
to countries the government restricts by notification: check the current notification before
go-live, and mention the backup processor in the privacy notice if required.
Backups keep data longer than the app: a visitor anonymised or a photo removed by retention stays
in DB dumps for up to 12 months (monthly sets) and photos for 30 days. Shorten
`EG_BACKUP_KEEP_MONTHLY` if the retention policy requires it (open decision).

### 8.4 Alternatives (same scripts)

`EG_BACKUP_TARGET=rclone` with any rclone remote (Backblaze B2, S3, …; configure
`/root/.config/rclone/rclone.conf`), same layout and retention. `EG_BACKUP_TARGET=rsync` to an SSH
host: use a key restricted on the target with `rrsync -wo /srv/backups/entrygate` (write-only);
retention and removed photos are then the target's job.

### 8.5 Restore

**Monthly restore test** (owner, ~10 minutes; the private key never touches the server). The
owner's computer needs age ≥ 1.3 for a post-quantum key (`age --version`); with an older one
`age -d` fails with a plugin error (`age-plugin-pq` not found).

```bash
# 1. pick last night's DB set on the server
ssh <host> "ls -t /var/backups/entrygate/db-*.sql.gz.age | head -1"
# 2. decrypt on YOUR computer, restore into a scratch DB on the server, verify the audit chain
ssh <host> "cat /var/backups/entrygate/db-<stamp>.sql.gz.age" | age -d -i entrygate-backup.key \
  | ssh <host> "entrygate-restore --test --db -"
#    expect: row counts, "OK tenant ..." for every tenant, "RESTORE TEST PASSED"
# 3. one photo from R2 decrypts
ssh <host> "entrygate-restore --list-files 1"
ssh <host> "entrygate-restore --cat-remote uploads/<path>.age" | age -d -i entrygate-backup.key > test.jpg
# 4. note it in the restore log below
```
Also once per quarter: `entrygate-restore --list-remote` and `--fetch <stamp>` a monthly set from R2
(proves the off-server copy, not only the local one).

**Disaster recovery** (server lost): build a new server (section 5, with the same `api.env`
secrets from the password manager / the last carried copy: see section 7), deploy, then:
```bash
ssh new "entrygate-restore --list-remote"                       # pick a stamp
ssh new "entrygate-restore --fetch <stamp>"                     # DB set from R2 -> /var/backups/entrygate/fetched-<stamp>/
ssh new "cat /var/backups/entrygate/fetched-<stamp>/db-<stamp>.sql.gz.age" | age -d -i entrygate-backup.key \
  | ssh new "entrygate-restore --live --db - --yes"
# photos + audit archive: needs the key on the server for the decryption, then shred it
scp entrygate-backup.key new:/root/k && ssh -t new "entrygate-restore --restore-files all --live --identity /root/k; shred -u /root/k"
# the restored schema may be older than the code: deploy again (applies newer migrations)
HOST=new DOMAIN=<domain> bash deploy/vps/deploy.sh
```
**Keep `api.env` secrets safe outside the server** (password manager entry "Vedra Visit server
secrets"): without `ID_HASH_KEY` and `CONFIG_ENCRYPTION_KEY` a restored database loses watchlist
matching and stored channel secrets.

Restore log (append one line per test):

| Date | Who | Set | Result | Notes |
|---|---|---|---|---|
| | | | | first test after the R2 setup |

### Alerts and the daily backup report (Telegram)

Alerts come from **server-notify**, a standalone tool in `deploy/server-notify/` that any project can reuse (its [README](../deploy/server-notify/README.md)).
Vedra Visit only adds its own pieces. It is set up by `EG_NOTIFY=telegram` in `server.env` and the `alerts` step of `provision.sh`
(copy both `deploy/vps` and `deploy/server-notify` to the server).

| What | When a message is sent |
|---|---|
| Nightly backup | After every run: a daily report (database size, photo count, disk) with `EG_NOTIFY_BACKUP_DAILY=yes`. Always on failure: the run itself failed, or the R2 upload failed |
| `server-watch` (cron every 5 min) | When something **changes**: disk 85 / 95 %, memory below 150 MB, PostgreSQL not answering, the API health URL failing, `entrygate-api` down or crash-looping, no successful backup or R2 upload for 26 h. A problem must be seen on 2 runs in a row. "Resolved" is sent when it clears; a reminder every 6 h while it lasts |
| Whole server down | Only an outside service can tell. Optional: a healthchecks.io ping in `WATCH_HEARTBEAT_URL` (`/etc/server-notify/watch.conf`) |

| File (server) | Holds |
|---|---|
| `/etc/server-notify/telegram.secrets` (root 600) | `NOTIFY_TELEGRAM_TOKEN`: the bot token. A secret: set on the server by the owner, never in git or chat |
| `/etc/server-notify/notify.conf` | `NOTIFY_TELEGRAM_CHAT_ID` (find it with `server-notify chats`) and the server name |
| `/etc/server-notify/watch.conf` | server-wide thresholds and the heartbeat URL |
| `/etc/server-notify/watch.d/entrygate.conf`, `checks.d/entrygate` | Vedra Visit's URL, PM2 app and backup check (written by `provision.sh`) |

Commands:

- `server-notify test`: send a test message.
- `server-watch --dry-run`: show the check results without sending anything.
- `server-notify flush`: send messages queued while Telegram was unreachable.

`entrygate-verify` has an "alerts" section that checks this setup.
Messages carry status and counts only, never personal data.

**On a new server:** copy both folders, run `provision.sh --only alerts`, put the token back in `telegram.secrets` and the chat id in `notify.conf`, then run `server-notify test`.
The same bot and group keep working.

---

## 9. Routine operations

| Task | How |
|---|---|
| Deploy | laptop: `DOMAIN=<domain> HOST=<host> bash deploy/vps/deploy.sh` (README) |
| Change a setting | edit `deploy/vps/server.env`, upload, dry run, `provision.sh --apply --only <step>` |
| Check the server | `entrygate-verify` (add `--burst` after nginx changes) |
| TLS (dedicated) | automatic (`certbot.timer`, reload hook). Check: `certbot certificates`; test: `certbot renew --dry-run` |
| Raise HSTS | after a week of working HTTPS: `EG_HSTS_MAX_AGE=31536000`, apply `--only nginx` |
| OS updates | automatic (security). Monthly: `apt list --upgradable`; reboot when `/var/run/reboot-required` exists (planned) |
| Restore test | monthly (section 8.5) |
| fail2ban | `fail2ban-client status`, `fail2ban-client status entrygate-nginx-limit-req`, unban: `fail2ban-client set <jail> unbanip <ip>` |
| nginx limits | `grep 'limiting requests' /var/log/nginx/entrygate.error.log | tail` |
| API security events | in the app: Audit log, category SECURITY / AUTH, outcome DENIED/FAILED; or the audit export |
| Logs | `runuser -l entrygate -c 'pm2 logs entrygate-api --lines 200'`, `/var/log/entrygate-backup.log`, `/var/log/entrygate-provision.log` |

---

## 10. Incident response

Suspected break-in or leaked secret. Work in this order; write down times and actions.

1. **Contain:** if the API is suspected, `runuser -l entrygate -c 'pm2 stop entrygate-api'`
   (gates fall back to paper). If SSH is suspected, restrict `EG_ADMIN_SSH_CIDRS` / ufw to your IP.
2. **Preserve:** copy logs off the server (`/var/log/nginx/entrygate.*`, PM2 logs, `auth.log`,
   `journalctl`), take `entrygate-backup --local-only`. Don't wipe anything yet.
3. **Audit trail integrity:** in the app run "Verify integrity" (Audit log), or read-only on the
   server: `entrygate-restore --verify-chain`. A BROKEN chain means rows were changed outside the
   app: compare with the latest R2 dump (restore it into a scratch DB with `--test --keep`).
4. **Revoke sessions:** rotate `JWT_REFRESH_SECRET` (and `JWT_ACCESS_SECRET`), restart: everyone
   signs in again. Reset passwords of affected admins (admin reset also revokes their sessions).
5. **Rotate secrets** that may have leaked (section 7): DB role passwords, R2 token, SSH keys.
   `ID_HASH_KEY` / `CONFIG_ENCRYPTION_KEY` are not rotated casually (see the table); if they leaked,
   decide with the owner.
6. **Rebuild if in doubt:** a compromised machine is rebuilt, not cleaned: follow section 6 onto a
   fresh server from the last good backup.
7. **After:** the after-incident checklist below; tell affected clients as the contract and DPDP
   require.

---

## 11. Checklists

**Pre-go-live** (new server or move):
- [ ] `provision.sh` dry run read, `--apply` done, new SSH session works
- [ ] `entrygate-verify --burst`: no FAIL
- [ ] browser smoke test with the console open (login, camera photo, QR scan, badge print, push, live update): no CSP errors
- [ ] HSTS starts at 86400 (raise after a week)
- [ ] R2: 2FA on, bucket lock 15 days active, bucket-scoped token, lifecycle safety net
- [ ] age private key in the password manager **and** offline; public key in `server.env`
- [ ] `api.env` secrets copied to the password manager entry
- [ ] first `entrygate-backup` by hand; restore test passed and logged
- [ ] demo seed not run on production (or demo passwords replaced)

**Monthly:**
- [ ] `entrygate-verify`: no FAIL; disk < 80 %
- [ ] restore test (8.5) and restore log line
- [ ] `fail2ban-client status` and the SECURITY/AUTH audit events: anything unusual?
- [ ] pending reboot / upgradable packages; `npm audit --omit=dev` note from the last deploy
- [ ] certificate > 20 days (dedicated)

**After an incident:**
- [ ] chain verified OK (or the break explained)
- [ ] every possibly leaked secret rotated; old R2 token deleted
- [ ] `entrygate-verify` clean; restore test from R2 passed
- [ ] cause fixed; ADR / this document updated

---

## 12. Open decisions

| Decision | Options | Status |
|---|---|---|
| Backup destination | Cloudflare R2 | **decided 2026-12-20** |
| Backup key holder | the owner (password manager + offline copy) | **decided 2026-12-20**; a second holder is optional (second recipient) |
| Next server | dedicated (own TLS) vs shared again | open: both modes are supported |
| HSTS `includeSubDomains` | only once every subdomain of the domain is HTTPS | open |
| Office IP allow-list | `EG_OFFICE_CIDRS` (never banned), `EG_ADMIN_SSH_CIDRS` (SSH) | open: needs the office's fixed IPs |
| Shared server hardening | `--host-wide` on today's shared server | open: needs the cozyinvites owner |
| Provider proxy ranges (B1) | `EG_TRUSTED_PROXY_CIDRS` | open: ask the provider; without them the nginx fail2ban jail stays off on the shared server |
| Backup retention vs. data retention | monthly sets keep deleted/anonymised data up to 12 months | open: shorten `EG_BACKUP_KEEP_MONTHLY` if the retention policy needs it |
| Alerts by e-mail | needs an MTA or a webhook; today: verify-server + monthly check | open |
