#!/usr/bin/env bash
# One-time setup of Entry Gate on the shared VPS (same Nginx + Postgres as cozyinvites, everything else
# separate). Idempotent: safe to re-run; never overwrites an existing api.env or database password.
# Run ON THE SERVER as root from an uploaded copy of deploy/vps (see README.md):
#   DOMAIN=gate.example.com bash /root/entrygate-setup/deploy/vps/setup-server.sh
#
# Creates:
#   - Linux user `entrygate` (own PM2 daemon + systemd unit pm2-entrygate)
#   - Postgres roles `entrygate_owner` (schema owner, migrations) and `entrygate_app` (runtime, DML only),
#     database `vedravisit` (UTC; CONNECT revoked from everyone else, so cozy roles can't reach it and
#     entrygate roles can't reach cozy's databases)
#   - /srv/entrygate/{releases,shared}, /var/lib/entrygate/uploads (private, not web-served),
#     /var/lib/entrygate/audit-archive (signed audit archive files; outside the release folders,
#     which deploys delete), /var/backups/entrygate
#   - /srv/entrygate/shared/api.env (runtime secrets, 600 entrygate)
#   - /srv/entrygate/shared/migrate.env (owner password, 600 ROOT: the API user can't read it)
#   - backup cron (04:00, root) and the Nginx site with its security files (SECURITY_PLAN B2-B4,
#     B7, B8): /etc/nginx/conf.d/entrygate-limits.conf (eg_* rate/connection zones) and
#     /etc/nginx/snippets/entrygate-{headers,proxy}.conf
# Host hardening (firewall, sshd, fail2ban, updates) is NOT done here: harden-server.sh, opt-in.
# It does NOT install the app: that is deploy.sh (run on the laptop).
set -euo pipefail

: "${DOMAIN:?Set DOMAIN, e.g. DOMAIN=gate.example.com}"
HERE="$(cd "$(dirname "$0")" && pwd)"
APP_USER=entrygate
BASE=/srv/entrygate
UPLOADS=/var/lib/entrygate/uploads
AUDIT_ARCHIVE=/var/lib/entrygate/audit-archive
# Database name on the server is `vedravisit` (user's choice, 2026-12-17). The roles keep their
# `entrygate_*` names because the migrations reference `entrygate_app` (append-only audit grants).
DB=vedravisit
OWNER=entrygate_owner
APP=entrygate_app
ENV_FILE=$BASE/shared/api.env
MIGRATE_ENV=$BASE/shared/migrate.env
hex() { openssl rand -hex "$1"; }

echo "==> Checks"
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
# The API uses process.loadEnvFile / --env-file and ES2023 output: Node 22+ is required.
[ "$NODE_MAJOR" -ge 22 ] || { echo "Node $(node -v 2>/dev/null || echo missing) found; Entry Gate needs Node >= 22"; exit 1; }
command -v pm2 >/dev/null || { echo "pm2 not found (cozyinvites installs it globally)"; exit 1; }
[ -f /etc/nginx/conf.d/cozy-common.conf ] || echo "!!> /etc/nginx/conf.d/cozy-common.conf missing: \$cozy_proto and real-IP handling come from it"
# SECURITY_PLAN B1: every per-IP limit and the audit IP trust cozy-common.conf's real_ip settings.
# Trusting every address would let any client pick its own IP with one header. Only warn: the
# file belongs to cozyinvites and the provider's proxy ranges must come from the provider.
if grep -qE '^\s*set_real_ip_from\s+(0\.0\.0\.0/0|::/0|all)\s*;' /etc/nginx/conf.d/cozy-common.conf 2>/dev/null; then
  echo "!!> cozy-common.conf trusts EVERY address for the real client IP (set_real_ip_from 0.0.0.0/0 or ::/0)."
  echo "    Clients can spoof their IP and bypass the per-IP rate limits. See README.md 'Trusted proxy check'."
fi

echo "==> User and folders"
id "$APP_USER" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$APP_USER"
install -d -o "$APP_USER" -g "$APP_USER" -m 755 "$BASE" "$BASE/releases"
install -d -o "$APP_USER" -g "$APP_USER" -m 711 "$BASE/shared"
# Photos are private: only the API (user entrygate) reads them; Nginx never serves this folder.
install -d -o "$APP_USER" -g "$APP_USER" -m 700 /var/lib/entrygate "$UPLOADS"
# Audit archive files (nightly AUDIT_ARCHIVE job): must survive deploys, so never under a release.
install -d -o "$APP_USER" -g "$APP_USER" -m 700 "$AUDIT_ARCHIVE"
install -d -o root -g root -m 700 /var/backups/entrygate

echo "==> Postgres roles and database"
# SQL goes through stdin, not -c, so passwords never appear in the process list.
psql_root() { sudo -u postgres psql -q -v ON_ERROR_STOP=1 "$@"; }
role_exists() { sudo -u postgres psql -Atc "select 1 from pg_roles where rolname='$1'" | grep -q 1; }
upsert_role() { # role password
  if role_exists "$1"; then psql_root <<< "alter role $1 with login nosuperuser nocreatedb nocreaterole password '$2';"
  else psql_root <<< "create role $1 with login nosuperuser nocreatedb nocreaterole password '$2';"; fi
}
if [ ! -f "$ENV_FILE" ]; then
  # No api.env yet, so nothing uses the passwords: (re)set both. Also recovers a half-finished run.
  OWNER_PW=$(hex 24); APP_PW=$(hex 24)
  upsert_role "$OWNER" "$OWNER_PW"
  upsert_role "$APP" "$APP_PW"
fi
sudo -u postgres psql -Atc "select 1 from pg_database where datname='$DB'" | grep -q 1 \
  || sudo -u postgres createdb -O "$OWNER" -E UTF8 -T template0 "$DB"
psql_root <<SQL
revoke all on database $DB from public;
grant connect, temporary on database $DB to $APP;
-- UTC sessions by default (ADR-018): the Prisma 7 pg adapter drops timestamptz offsets.
alter database $DB set timezone to 'UTC';
-- B9 (ADR-047): a runaway query or a forgotten open transaction of the API cannot hold the small
-- pool. Only the runtime role, only in this database; the owner (migrations) is not limited, and
-- no other database or role on this shared server is touched. New connections pick it up.
alter role $APP in database $DB set statement_timeout = '120s';
alter role $APP in database $DB set idle_in_transaction_session_timeout = '120s';
SQL
psql_root -d "$DB" <<SQL
alter schema public owner to $OWNER;
revoke create on schema public from public;
grant usage on schema public to $APP;
-- Tables the owner creates (migrations) are DML-accessible to the app role (ADR-009). The append-only
-- audit tables revoke UPDATE/DELETE/TRUNCATE again in their own migration.
alter default privileges for role $OWNER in schema public grant select, insert, update, delete on tables to $APP;
alter default privileges for role $OWNER in schema public grant usage, select on sequences to $APP;
alter default privileges for role $OWNER in schema public grant execute on functions to $APP;
SQL

echo "==> Secrets"
if [ ! -f "$ENV_FILE" ]; then
  cat > "$ENV_FILE" <<EOF
# Entry Gate runtime environment (generated by setup-server.sh). 600, owner entrygate.
NODE_ENV=production
API_PORT=4100
WEB_ORIGIN=https://$DOMAIN
PUBLIC_WEB_URL=https://$DOMAIN
DATABASE_URL=postgresql://$APP:$APP_PW@localhost:5432/$DB
DB_POOL_MAX=5
JWT_ACCESS_SECRET=$(hex 32)
JWT_REFRESH_SECRET=$(hex 32)
# HMAC for ID numbers: NEVER change after go-live (breaks watchlist matching).
ID_HASH_KEY=$(hex 32)
CONFIG_ENCRYPTION_KEY=$(hex 32)
UPLOAD_DIR=$UPLOADS
AUDIT_ARCHIVE_DIR=$AUDIT_ARCHIVE
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=
EOF
  chown "$APP_USER:$APP_USER" "$ENV_FILE"; chmod 600 "$ENV_FILE"
  # Owner credentials: root-only. deploy.sh reads them over ssh to migrate through a tunnel.
  ( umask 077; echo "MIGRATION_DATABASE_URL=postgresql://$OWNER:$OWNER_PW@localhost:5432/$DB" > "$MIGRATE_ENV" )
  chown root:root "$MIGRATE_ENV"; chmod 600 "$MIGRATE_ENV"
fi
# Older api.env files predate the archive job: add the setting once, keep everything else as is.
# Without it the API's default ./var/audit-archive would land inside the release folder.
grep -q '^AUDIT_ARCHIVE_DIR=' "$ENV_FILE" || echo "AUDIT_ARCHIVE_DIR=$AUDIT_ARCHIVE" >> "$ENV_FILE"

echo "==> PM2 boot service for $APP_USER"
PM2_BIN=$(command -v pm2)
[ -f /etc/systemd/system/pm2-$APP_USER.service ] \
  || env PATH="$PATH:$(dirname "$(command -v node)")" "$PM2_BIN" startup systemd -u "$APP_USER" --hp "/home/$APP_USER" >/dev/null

echo "==> Backup cron (04:00 as root, after cozy's 03:00 / 03:30)"
install -m 755 "$HERE/backup.sh" /usr/local/bin/entrygate-backup
echo "0 4 * * * root /usr/local/bin/entrygate-backup >/dev/null" > /etc/cron.d/entrygate-backup

echo "==> Nginx site"
BK=/root/nginx-backup-entrygate-$(date +%Y%m%d-%H%M%S); mkdir -p "$BK"
cp -a /etc/nginx/sites-available /etc/nginx/sites-enabled "$BK/"
for f in /etc/nginx/conf.d/entrygate-limits.conf /etc/nginx/snippets/entrygate-headers.conf /etc/nginx/snippets/entrygate-proxy.conf; do
  if [ -f "$f" ]; then cp -a "$f" "$BK/"; fi
done
# Security files (SECURITY_PLAN B2-B4): the eg_* limit zones at http level, and the header and
# proxy snippets every entrygate location includes. They affect only the entrygate site.
install -d -m 755 /etc/nginx/snippets
install -m 644 "$HERE/nginx-entrygate-limits.conf" /etc/nginx/conf.d/entrygate-limits.conf
install -m 644 "$HERE/nginx-entrygate-headers.conf" /etc/nginx/snippets/entrygate-headers.conf
install -m 644 "$HERE/nginx-entrygate-proxy.conf" /etc/nginx/snippets/entrygate-proxy.conf
sed "s/__DOMAIN__/$DOMAIN/g" "$HERE/nginx-entrygate.conf" > /etc/nginx/sites-available/entrygate
ln -sfn /etc/nginx/sites-available/entrygate /etc/nginx/sites-enabled/entrygate
if nginx -t 2>/dev/null; then
  systemctl reload nginx
else
  nginx -t || true
  echo "Nginx test failed: removing the entrygate site and its security files (backup in $BK)"
  rm -f /etc/nginx/sites-enabled/entrygate /etc/nginx/sites-available/entrygate \
    /etc/nginx/conf.d/entrygate-limits.conf /etc/nginx/snippets/entrygate-headers.conf \
    /etc/nginx/snippets/entrygate-proxy.conf
  systemctl reload nginx; exit 1
fi

echo "==> Done. Next, on the laptop: DOMAIN=$DOMAIN bash deploy/vps/deploy.sh"
echo "    Until the first deploy, https://$DOMAIN shows Nginx 404 for the web root (no release yet)."
