#!/usr/bin/env bash
# Deploys Entry Gate from the LAPTOP to the server. Small servers (1-2 vCPU, no swap) can't build, so all
# compilation happens here; the server only installs production packages and runs the result.
#
#   build (laptop) -> package -> upload -> npm ci --omit=dev (server) -> lock the release (B14) ->
#   backup -> migrate (laptop, through an SSH tunnel) -> [demo seed] -> switch -> health check ->
#   rollback on failure
#
# Works with servers built by provision.sh in either mode (docs/SERVER_SECURITY.md): shared-edge
# (plain HTTP behind the provider's edge) and dedicated (nginx with TLS; the health check then
# goes to https://DOMAIN on 127.0.0.1).
#
# Run from the repo root in Git Bash:
#   DOMAIN=gate.example.com bash deploy/vps/deploy.sh
#
# Env:
#   DOMAIN=...          required: the site's domain (also the Host header for the health check)
#   HOST=cozy-staging   ssh alias of the server (root login; shared with cozyinvites)
#   SKIP_TESTS=0        1 = skip the unit tests before building
#   SEED=0              1 = load the DEMO data after migrating (resets demo visits; see README.md).
#                       Requires DEMO_PASSWORD: the published demo password is replaced at once.
#   DEMO_PASSWORD=...   with SEED=1: new password for every demo login (staff, hosts, director;
#                       email or mobile + password, ADR-041)
#   TUNNEL_PORT=15433   local port for the Postgres tunnel
#
# Safety: a failed build or install touches nothing on the server; migrations run only after a good
# install and a fresh backup; a failed health check switches back to the previous release.
# Rollback by hand: README.md.
set -euo pipefail

: "${DOMAIN:?Set DOMAIN, e.g. DOMAIN=gate.example.com bash deploy/vps/deploy.sh}"
HOST="${HOST:-cozy-staging}"
SKIP_TESTS="${SKIP_TESTS:-0}"
SEED="${SEED:-0}"
TUNNEL_PORT="${TUNNEL_PORT:-15433}"
BASE=/srv/entrygate
TS=$(date +%Y%m%d%H%M%S)
REL="$BASE/releases/$TS"
KEEP_RELEASES=3

cd "$(git rev-parse --show-toplevel)"
ROOT=$(pwd)

if [ "$SEED" = 1 ] && [ -z "${DEMO_PASSWORD:-}" ]; then
  echo "SEED=1 needs DEMO_PASSWORD (the demo password in the repo is public and must not stay live on the internet)"
  exit 1
fi

echo "==> Preflight"
ssh -o BatchMode=yes "$HOST" "test -f $BASE/shared/api.env && test -f $BASE/shared/migrate.env" \
  || { echo "Server not set up: run provision.sh --apply first (README.md)"; exit 1; }
# The server's Node must be the LTS major and at least the minimum (a security release): the value
# from the server's /etc/entrygate/server.env, else the default in lib/common.sh.
NODE_MIN=$(ssh "$HOST" "sed -nE 's/^EG_NODE_MIN_VERSION=\"?([0-9.]+)\"?.*/\1/p' /etc/entrygate/server.env 2>/dev/null | tail -n1" || true)
[ -n "$NODE_MIN" ] || NODE_MIN=$(sed -nE 's/.*EG_NODE_MIN_VERSION:=([0-9.]+).*/\1/p' deploy/vps/lib/common.sh)
SERVER_NODE=$(ssh "$HOST" "runuser -l entrygate -c 'node -p process.versions.node'" 2>/dev/null | tr -d '\r' | tail -n1 || true)
if ! [[ $SERVER_NODE =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || [ "${SERVER_NODE%%.*}" != "${NODE_MIN%%.*}" ] \
   || [ "$(printf '%s\n%s\n' "$NODE_MIN" "$SERVER_NODE" | sort -V | head -n1)" != "$NODE_MIN" ]; then
  echo "Server Node is ${SERVER_NODE:-unknown}; Entry Gate needs Node ${NODE_MIN%%.*}.x >= $NODE_MIN (security release)."
  echo "Upgrade it first: on the server 'bash provision.sh --only runtime --apply' (shared-edge: with --host-wide,"
  echo "agreed with the other app's owner), then 'entrygate-verify'. Nothing was deployed."
  exit 1
fi
echo "    server Node v$SERVER_NODE (>= $NODE_MIN)"
if [ -n "$(git status --porcelain 2>/dev/null)" ]; then
  echo "!!> Deploying UNCOMMITTED working-tree changes (git status is not clean)."
fi
GIT_REV=$(git rev-parse --short HEAD 2>/dev/null || echo "uncommitted")

echo "==> Build on the laptop"
[ "$SKIP_TESTS" = 1 ] || npm run test:unit
# SECURITY_PLAN A16 (ADR-047): show known advisories of the production dependencies. A warning,
# not a gate: the open ones (exceljs -> unzipper/uuid/glob, prisma CLI -> effect) cannot be reached
# with attacker input today and have no compatible fixed version. Never run `npm audit fix --force`
# (it downgrades exceljs to 3.x). A NEW critical advisory must be looked at before deploying.
npm audit --omit=dev --audit-level=critical >/dev/null 2>&1 \
  || echo "!!> npm audit reports a CRITICAL advisory in production dependencies: check 'npm audit --omit=dev' before going on"
npm audit --omit=dev 2>/dev/null | tail -n 1 || true
npm run build   # tsc -b (shared -> api into dist/) + web production build (mock forced off)
node apps/web/scripts/route-size.mjs || echo "!!> route-size budget warning (not blocking)"

echo "==> Package release $TS"
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"; [ -n "${TUNNEL_PID:-}" ] && kill "$TUNNEL_PID" 2>/dev/null || true' EXIT
mkdir -p "$STAGE/packages/shared" "$STAGE/apps/api" "$STAGE/apps/web" "$STAGE/deploy"
cp package.json package-lock.json .npmrc "$STAGE/"
cp -r packages/shared/package.json packages/shared/dist "$STAGE/packages/shared/"
cp -r apps/api/package.json apps/api/dist apps/api/prisma.config.ts "$STAGE/apps/api/"
# apps/api's postinstall runs `prisma generate` during `npm ci` on the server: it needs the schema
# (no database). The API itself runs the client already compiled into dist/generated.
mkdir -p "$STAGE/apps/api/prisma" && cp apps/api/prisma/schema.prisma "$STAGE/apps/api/prisma/"
cp apps/web/package.json "$STAGE/apps/web/"          # needed so the lockfile's workspaces resolve
cp -r apps/web/dist "$STAGE/web"                     # static PWA served by Nginx
cp -r deploy/vps "$STAGE/deploy/"
printf 'release=%s\ngit=%s\nbuilt=%s\n' "$TS" "$GIT_REV" "$(date -Iseconds)" > "$STAGE/RELEASE"

echo "==> Upload"
ssh "$HOST" "mkdir -p $REL && chown entrygate:entrygate $REL"
tar -C "$STAGE" -czf - . | ssh "$HOST" "runuser -u entrygate -- tar -xzf - -C $REL"

echo "==> Install production packages on the server"
# Only the API workspace (+ shared): no dev tools, no web build deps. Native modules (argon2, sharp)
# get their Linux prebuilt binaries here, which is why node_modules is not shipped from Windows.
if ! ssh "$HOST" "runuser -l entrygate -c 'set -e; cd $REL && npm ci --omit=dev --workspace @entrygate/api --no-audit --no-fund --loglevel=error'"; then
  echo "!!> npm ci failed on the server: removing the release, nothing else was changed"
  ssh "$HOST" "rm -rf $REL"
  exit 1
fi

echo "==> Lock the release (B14: root-owned, read-only for the API user; nginx reads only web/)"
# Same rules as eg_lock_release in lib/common.sh. npm ci ran as entrygate (install scripts never
# run as root); from here on a compromised API process cannot change its own code.
ssh "$HOST" "REL=$REL bash -s" <<'LOCK'
set -euo pipefail
chown -R root:entrygate "$REL"
chmod -R u=rwX,g=rX,o= "$REL"
chmod 0751 "$REL"
chown -R root:root "$REL/web"
chmod -R u=rwX,go=rX "$REL/web"
LOCK

echo "==> Backup (restore point before migrating)"
# --local-only: restore points don't use up the off-server daily slots (older installs ignore it).
if ssh "$HOST" "test -L $BASE/current"; then
  ssh "$HOST" "/usr/local/bin/entrygate-backup --local-only" \
    || { echo "!!> Backup failed: not migrating. The new release stays unused in $REL"; ssh "$HOST" "rm -rf $REL"; exit 1; }
else
  echo "    first deploy: nothing to back up"
fi

echo "==> Migrate through an SSH tunnel (Prisma CLI runs here, not on the server)"
MIG_URL=$(ssh "$HOST" "grep -m1 '^MIGRATION_DATABASE_URL=' $BASE/shared/migrate.env | cut -d= -f2-")
TUNNEL_URL=${MIG_URL/localhost:5432/127.0.0.1:$TUNNEL_PORT}
ssh -N -o ExitOnForwardFailure=yes -L "$TUNNEL_PORT:127.0.0.1:5432" "$HOST" &
TUNNEL_PID=$!
for _ in $(seq 1 20); do
  node -e "require('net').connect($TUNNEL_PORT,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))" && break
  sleep 0.5
done
# Real environment variables win over the root .env (process.loadEnvFile never overwrites), so this
# targets the SERVER database, never the local one.
# Retried: right after the tunnel opens, the first Postgres connection can fail (P1001) even though
# the local port already accepts; a second try a few seconds later succeeds. Migrations are idempotent.
migrate() { ( cd apps/api && MIGRATION_DATABASE_URL="$TUNNEL_URL" npx prisma migrate deploy ); }
migrate || { echo "    retrying in 5 s"; sleep 5; migrate; } || {
  echo "!!> Migration failed: release not switched. The pre-deploy backup is in /var/backups/entrygate"
  ssh "$HOST" "rm -rf $REL"; exit 1; }

if [ "$SEED" = 1 ]; then
  echo "==> Demo data (SEED=1)"
  # The seed runs here but must match the server: hash seeded ID numbers with the SERVER's
  # ID_HASH_KEY (else watchlist/ID matching differs from the live API), and write the generated
  # avatar photos to a temp folder that is then copied into the server's upload folder
  # (files rows store paths relative to UPLOAD_DIR).
  SERVER_ID_HASH_KEY=$(ssh "$HOST" "grep '^ID_HASH_KEY=' $BASE/shared/api.env | cut -d= -f2-")
  [ -n "$SERVER_ID_HASH_KEY" ] || { echo "!!> ID_HASH_KEY missing in the server's api.env"; exit 1; }
  SEED_UPLOADS=$(mktemp -d)
  ( cd apps/api && MIGRATION_DATABASE_URL="$TUNNEL_URL" ID_HASH_KEY="$SERVER_ID_HASH_KEY" \
      UPLOAD_DIR="$SEED_UPLOADS" npx prisma db seed )
  tar -C "$SEED_UPLOADS" -czf - . \
    | ssh "$HOST" "runuser -u entrygate -- tar --no-same-owner -xzf - -C /var/lib/entrygate/uploads"
  rm -rf "$SEED_UPLOADS"; unset SERVER_ID_HASH_KEY
  MIGRATION_DATABASE_URL="$TUNNEL_URL" DEMO_PASSWORD="$DEMO_PASSWORD" \
    node deploy/vps/set-demo-passwords.mjs
fi
kill "$TUNNEL_PID" 2>/dev/null || true; TUNNEL_PID=

echo "==> Switch to the new release and (re)start"
ssh "$HOST" "REL=$REL BASE=$BASE DOMAIN=$DOMAIN KEEP=$KEEP_RELEASES bash -s" <<'REMOTE'
set -euo pipefail
as_app() { runuser -l entrygate -c "$1"; }
PREV=""; [ -L "$BASE/current" ] && PREV=$(readlink -f "$BASE/current")
echo "$PREV" > $BASE/previous-release
ln -sfn "$REL" $BASE/current.tmp && mv -T $BASE/current.tmp $BASE/current
chown -h root:root $BASE/current   # B14: the API user can't repoint it
as_app "cd $BASE/current/deploy/vps && pm2 startOrReload ecosystem.config.cjs --update-env && pm2 save >/dev/null"

# Up to ~30 s for Nest to boot. The health check goes through Nginx and needs db "ok".
# shared-edge: plain HTTP with the Host header. dedicated: port 80 redirects, so use https on
# 127.0.0.1 (--resolve keeps the certificate check for DOMAIN).
hc() { # path [curl args...]
  local p=$1; shift
  if [ "$(curl -s -o /dev/null -w '%{http_code}' -H "Host: $DOMAIN" http://127.0.0.1/ || true)" = 301 ]; then
    curl -s --resolve "$DOMAIN:443:127.0.0.1" "$@" "https://$DOMAIN$p"
  else
    curl -s -H "Host: $DOMAIN" "$@" "http://127.0.0.1$p"
  fi
}
CODE=000
for _ in $(seq 1 15); do
  BODY=$(hc /api/v1/health || true)
  CODE=$(hc /api/v1/health -o /dev/null -w "%{http_code}" || true)
  [ "$CODE" = 200 ] && echo "$BODY" | grep -q '"db":"ok"' && break
  sleep 2
done
WEB=$(hc / -o /dev/null -w "%{http_code}" || true)
if [ "$CODE" != 200 ] || [ "$WEB" != 200 ]; then
  echo "!!> Health check failed (api HTTP $CODE, web HTTP $WEB)"
  as_app "pm2 logs entrygate-api --lines 40 --nostream" || true
  if [ -n "$PREV" ]; then
    echo "!!> Switching back to $PREV (the database keeps any new migration; restore the backup if needed)"
    ln -sfn "$PREV" $BASE/current.tmp && mv -T $BASE/current.tmp $BASE/current
    as_app "cd $BASE/current/deploy/vps && pm2 startOrReload ecosystem.config.cjs --update-env && pm2 save >/dev/null"
  fi
  exit 1
fi
echo "==> Health: api 200 (db ok), web 200"

ls -1dt $BASE/releases/* | tail -n +$((KEEP + 1)) | while read -r old; do
  [ "$old" = "$(readlink -f $BASE/current)" ] || [ "$old" = "$PREV" ] || rm -rf "$old"
done
REMOTE

echo "==> Done: https://$DOMAIN  (release $TS, git $GIT_REV)"
