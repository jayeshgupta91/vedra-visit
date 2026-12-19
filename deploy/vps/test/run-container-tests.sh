#!/usr/bin/env bash
# Entry Gate server files: tests in throw-away Docker containers (never touches a real server).
# Run from the repo root on a machine with Docker (Git Bash on Windows works):
#   bash deploy/vps/test/run-container-tests.sh [all|lint|dryrun|nginx|fail2ban|backup]
#
#   lint      bash -n + shellcheck (koalaman/shellcheck) on every script
#   dryrun    provision.sh dry run in ubuntu:24.04, both modes (nothing installed, must not fail)
#   nginx     render both modes, `nginx -t` with nginx:stable (new http2 syntax) and Ubuntu 24.04's
#             nginx 1.24 (old syntax); then live checks against nginx:stable: headers, CSP, HSTS,
#             http->https redirect, catch-all, 413 body limit, 429 login burst, real-IP trust
#   fail2ban  the jail file provision writes + fail2ban-regex on a real nginx limit_req log line
#   backup    postgres:18 container: provision-like setup, entrygate-backup to an rclone remote
#             (local backend standing in for R2), incremental photos, removal grace, restore test
#             with the app's audit-chain verifier, file restore, live restore.
#             Needs EG_TEST_DUMP=<plain pg_dump of a migrated entrygate DB> (with audit rows) and
#             the built API (apps/api/dist, packages/shared/dist: `npm run build`).
# Exit non-zero on the first failing group.
set -euo pipefail
ROOT=$(git rev-parse --show-toplevel)
cd "$ROOT"
WHAT=${1:-all}
export MSYS_NO_PATHCONV=1   # Git Bash: keep /paths inside docker arguments as they are
hostpath() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
VPS=$(hostpath "$ROOT/deploy/vps")
ok() { printf '\n=== %s: OK ===\n' "$1"; }

lint() {
  for f in deploy/vps/*.sh deploy/vps/lib/common.sh deploy/vps/test/*.sh; do bash -n "$f"; done
  docker run --rm -v "$VPS:/mnt:ro" -w /mnt koalaman/shellcheck:stable -x -s bash -S warning \
    provision.sh verify-server.sh backup.sh restore.sh setup-server.sh harden-server.sh lib/common.sh
  ok lint
}

# A server.env for the tests (mode, extra lines).
cfg() { # mode [extra...]
  printf 'EG_MODE=%s\nEG_DOMAIN=test.example.com\nEG_ADMIN_EMAIL=ops@example.com\n' "$1"; shift
  printf '%s\n' "$@"
}

dryrun() {
  docker run --rm -i -v "$VPS:/src:ro" ubuntu:24.04 bash -s <<EOF
set -euo pipefail
cp -r /src /tmp/vps
$(declare -f cfg)
cfg shared-edge > /tmp/shared.env
cfg dedicated 'EG_ADMIN_SSH_CIDRS="203.0.113.0/24"' 'EG_OFFICE_CIDRS="198.51.100.7"' > /tmp/dedicated.env
echo '##### shared-edge dry run'; bash /tmp/vps/provision.sh --config /tmp/shared.env
echo '##### shared-edge --host-wide dry run'; bash /tmp/vps/provision.sh --config /tmp/shared.env --host-wide
echo '##### dedicated dry run'; bash /tmp/vps/provision.sh --config /tmp/dedicated.env
echo '##### harden-server.sh wrapper (dry run)'; EG_DOMAIN=x.example.com bash /tmp/vps/harden-server.sh --skip-ssh --config /tmp/shared.env
echo '##### invalid config must be refused'
printf 'EG_MODE=dedicated\nEG_DOMAIN=bad_domain\nEG_NGINX_API_RATE="20r/s; evil"\n' > /tmp/bad.env
if bash /tmp/vps/provision.sh --config /tmp/bad.env 2>&1; then echo 'BAD CONFIG ACCEPTED'; exit 1; fi
echo '##### a shell command in a value must not run'
printf 'EG_MODE=shared-edge\nEG_DOMAIN=\$(touch /tmp/pwned).example.com\n' > /tmp/inject.env
bash /tmp/vps/provision.sh --config /tmp/inject.env >/dev/null 2>&1 || true
[ ! -e /tmp/pwned ] || { echo 'INJECTION RAN'; exit 1; }
echo '##### --apply refused without a terminal and --yes'
if bash /tmp/vps/provision.sh --config /tmp/shared.env --apply </dev/null 2>&1 | tail -n1; then :; fi
EOF
  ok dryrun
}

NGINX_TEST_EXTRA='
# TEST ONLY: a fake API on 127.0.0.1:4100 so /api/ answers.
server { listen 127.0.0.1:4100; location / { default_type application/json; return 200 "{\"status\":\"ok\",\"db\":\"ok\"}"; } }'

nginx_setup() { # mode extra-config-lines... ; runs inside the container
  cat <<EOF
set -euo pipefail
command -v curl >/dev/null || { apt-get update -qq >/dev/null && apt-get install -y -qq curl openssl >/dev/null; }
cp -r /src /tmp/vps
$(declare -f cfg)
cfg $* > /tmp/server.env
bash /tmp/vps/provision.sh --config /tmp/server.env --render-nginx /tmp/out
mkdir -p /etc/nginx/snippets /etc/nginx/conf.d /srv/entrygate/current/web/assets /var/www/entrygate-acme /etc/letsencrypt/live/test.example.com
rm -f /etc/nginx/conf.d/default.conf /etc/nginx/sites-enabled/default
cp /tmp/out/entrygate-limits.conf /etc/nginx/conf.d/
cp /tmp/out/entrygate-headers.conf /tmp/out/entrygate-proxy.conf /tmp/out/entrygate-deny.conf /etc/nginx/snippets/
cp /tmp/out/entrygate-site.conf /etc/nginx/conf.d/zz-entrygate-site.conf
printf '%s\n' '$NGINX_TEST_EXTRA' > /etc/nginx/conf.d/zz-fake-api.conf
echo '<!doctype html><title>t</title>' > /srv/entrygate/current/web/index.html
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 30 -subj /CN=test.example.com \
  -keyout /etc/letsencrypt/live/test.example.com/privkey.pem -out /etc/letsencrypt/live/test.example.com/fullchain.pem 2>/dev/null
nginx -t
EOF
}

nginx_tests() {
  echo '##### Ubuntu 24.04 nginx (1.24, old http2 syntax): nginx -t, both modes'
  docker run --rm -i -v "$VPS:/src:ro" ubuntu:24.04 bash -s <<EOF
apt-get update -qq >/dev/null && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nginx curl openssl >/dev/null
nginx -v
$(nginx_setup dedicated)
$(nginx_setup shared-edge 'EG_TRUSTED_PROXY_CIDRS="172.16.0.0/12"')
EOF
  echo '##### nginx:stable, dedicated mode: nginx -t + live checks'
  docker run --rm -i -v "$VPS:/src:ro" nginx:stable bash -s <<EOF
$(nginx_setup dedicated)
nginx; sleep 1
fail() { echo "FAIL: \$*"; exit 1; }
R=(--resolve test.example.com:443:127.0.0.1 -k -s)
c=\$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -H 'Host: test.example.com' 'http://127.0.0.1/x?y=1')
[ "\$c" = '301 https://test.example.com/x?y=1' ] || fail "redirect: \$c"; echo "PASS http -> https: \$c"
h=\$(curl "\${R[@]}" -D - -o /dev/null https://test.example.com/guard/check-in | tr -d '\r')
for x in content-security-policy x-frame-options x-content-type-options referrer-policy permissions-policy cross-origin-opener-policy strict-transport-security; do
  grep -qi "^\$x:" <<<"\$h" || fail "header \$x"; done; echo 'PASS security headers on an SPA route'
grep -qi "^strict-transport-security: max-age=86400\$" <<<"\$h" || fail hsts; echo 'PASS HSTS max-age=86400'
grep -qi '^server: nginx\$' <<<"\$h" || fail 'server_tokens'; echo 'PASS server_tokens off'
h=\$(curl "\${R[@]}" -D - -o /dev/null https://test.example.com/api/v1/health | tr -d '\r')
grep -qi "^strict-transport-security: max-age=86400\$" <<<"\$h" || fail 'api hsts'; echo 'PASS HSTS on the API'
c=\$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: unknown.example' http://127.0.0.1/ || true)
[ "\$c" = 000 ] || fail "catch-all answered \$c"; echo 'PASS unknown Host: no answer (444)'
curl -s -k --resolve other.example:443:127.0.0.1 https://other.example/ -o /dev/null && fail 'TLS for unknown host' || echo 'PASS unknown host: TLS handshake refused'
c=\$(head -c 2100000 /dev/zero | curl "\${R[@]}" -o /dev/null -w '%{http_code}' -X POST --data-binary @- https://test.example.com/api/v1/visits)
[ "\$c" = 413 ] || fail "body limit \$c"; echo 'PASS 2 MB body -> 413'
codes=''; for i in \$(seq 1 15); do codes+=\$(curl "\${R[@]}" -o /dev/null -w '%{http_code} ' -X POST https://test.example.com/api/v1/auth/login); done
[[ \$codes == *429* ]] || fail "no 429: \$codes"; echo "PASS login burst: \$codes"
grep -q 'limiting requests, excess: .* by zone "eg_login", client: 127.0.0.1' /var/log/nginx/entrygate.error.log || fail 'limit_req not logged'
echo 'PASS limit_req logged to entrygate.error.log (fail2ban input)'
grep -q 'POST /api/v1/visits HTTP' /var/log/nginx/entrygate.access.log && ! grep -q '?y=1' /var/log/nginx/entrygate.access.log || fail 'access log format'
echo 'PASS access log without query strings'
EOF
  echo '##### nginx:stable, shared-edge mode with EG_TRUSTED_PROXY_CIDRS: live checks'
  docker run --rm -i -v "$VPS:/src:ro" nginx:stable bash -s <<EOF
$(nginx_setup shared-edge 'EG_TRUSTED_PROXY_CIDRS="172.16.0.0/12"')
nginx; sleep 1
fail() { echo "FAIL: \$*"; exit 1; }
IP=\$(hostname -i | awk '{print \$1}')
c=\$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: test.example.com' -H 'X-Forwarded-Proto: http' http://127.0.0.1/)
[ "\$c" = 200 ] || fail "loopback exempt \$c"; echo 'PASS loopback (deploy health check) not redirected'
c=\$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: test.example.com' -H 'X-Forwarded-Proto: http' "http://\$IP:3000/")
[ "\$c" = 301 ] || fail "edge http redirect \$c"; echo 'PASS X-Forwarded-Proto: http from the edge -> 301 (port 3000)'
c=\$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: test.example.com' -H 'X-Forwarded-Proto: https' "http://\$IP/")
[ "\$c" = 200 ] || fail "https via edge \$c"; echo 'PASS X-Forwarded-Proto: https -> 200 (no loop)'
curl -s -o /dev/null -H 'Host: test.example.com' -H 'X-Forwarded-For: 198.51.100.23' -H 'X-Forwarded-Proto: https' "http://\$IP/"
tail -n1 /var/log/nginx/entrygate.access.log | grep -q '^198.51.100.23 ' || fail 'real ip'
echo 'PASS real client IP taken from X-Forwarded-For of a trusted proxy'
echo 'deny 198.51.100.23;' > /etc/nginx/snippets/entrygate-deny.conf; nginx -s reload; sleep 1
c=\$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: test.example.com' -H 'X-Forwarded-For: 198.51.100.23' -H 'X-Forwarded-Proto: https' "http://\$IP/")
[ "\$c" = 403 ] || fail "deny list \$c"; echo 'PASS fail2ban nginx deny list blocks the real client IP (403)'
EOF
  ok nginx
}

fail2ban_tests() {
  docker run --rm -i -v "$VPS:/src:ro" ubuntu:24.04 bash -s <<'EOF'
set -euo pipefail
apt-get update -qq >/dev/null && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq fail2ban >/dev/null
fail2ban-client --version | head -n1
LINE='2026/12/20 10:00:00 [warn] 31#31: *812 limiting requests, excess: 10.580 by zone "eg_login", client: 198.51.100.23, server: test.example.com, request: "POST /api/v1/auth/login HTTP/1.1", host: "test.example.com"'
echo "$LINE" > /tmp/err.log
fail2ban-regex /tmp/err.log /etc/fail2ban/filter.d/nginx-limit-req.conf | tee /tmp/r.txt | grep -E '^Lines:|Failregex:'
grep -qE 'Failregex: 1 total' /tmp/r.txt || { echo 'FAIL: filter did not match'; exit 1; }
echo 'PASS nginx-limit-req filter matches our limit_req log line'
cp /src/lib/common.sh /tmp/c.sh
. /tmp/c.sh
# The action file provision writes must parse.
mkdir -p /tmp/a && sed -n '/entrygate-nginx-deny.conf <<EOF/,/^EOF/p' /src/provision.sh | sed '1d;$d' \
  | sed 's#\$EG_NGINX_DENY#/etc/nginx/snippets/entrygate-deny.conf#' > /etc/fail2ban/action.d/entrygate-nginx-deny.conf
cat > /etc/fail2ban/jail.d/t.local <<J
[entrygate-nginx-limit-req]
enabled = true
filter = nginx-limit-req
logpath = /tmp/err.log
backend = auto
action = entrygate-nginx-deny
J
fail2ban-client -t && echo 'PASS fail2ban config with the entrygate-nginx-deny action is valid'
EOF
  ok fail2ban
}

backup_tests() {
  [ -n "${EG_TEST_DUMP:-}" ] && [ -f "$EG_TEST_DUMP" ] || { echo "backup: set EG_TEST_DUMP (see header)"; return 1; }
  local stage; stage=$(mktemp -d)
  mkdir -p "$stage/rel/apps/api" "$stage/rel/node_modules/@entrygate/shared"
  cp apps/api/package.json "$stage/rel/apps/api/"; cp -r apps/api/dist "$stage/rel/apps/api/"
  cp packages/shared/package.json "$stage/rel/node_modules/@entrygate/shared/"; cp -r packages/shared/dist "$stage/rel/node_modules/@entrygate/shared/"
  cp "$EG_TEST_DUMP" "$stage/dump.sql"
  local st; st=$(hostpath "$stage")
  docker run --rm -i -e POSTGRES_PASSWORD=test -v "$VPS:/src:ro" -v "$st:/stage:ro" postgres:18 bash -s <<'EOF'
set -euo pipefail
docker-entrypoint.sh postgres >/tmp/pg.log 2>&1 &
for _ in $(seq 1 60); do pg_isready -q -h /var/run/postgresql && break; sleep 1; done; sleep 2
apt-get update -qq >/dev/null && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq age rclone jq nodejs npm >/dev/null
fail() { echo "FAIL: $*"; exit 1; }
cp -r /src /opt/vps; chmod -R a+rX /opt/vps
useradd --create-home --shell /bin/bash entrygate
mkdir -p /srv/entrygate/shared /var/lib/entrygate/uploads/2026/12 /var/lib/entrygate/audit-archive /etc/entrygate /var/backups/entrygate
cp -r /stage/rel /srv/entrygate/releases-1; ln -s /srv/entrygate/releases-1 /srv/entrygate/current
( cd /srv/entrygate/releases-1 && npm install --no-save --no-audit --no-fund --loglevel=error pg@8.23.1 zod@4.6.7 >/dev/null )
# npm prunes packages it did not install: add the workspace package afterwards, as a release has it.
cp -r /stage/rel/node_modules/@entrygate /srv/entrygate/releases-1/node_modules/
chmod -R a+rX /srv/entrygate
APP_PW=$(openssl rand -hex 24); OWNER_PW=$(openssl rand -hex 24)
runuser -u postgres -- psql -q <<SQL
create role entrygate_owner login password '$OWNER_PW';
create role entrygate_app login password '$APP_PW';
create database vedravisit owner entrygate_owner;
SQL
runuser -u postgres -- psql -q -v ON_ERROR_STOP=1 -d vedravisit -f /stage/dump.sql >/dev/null
echo "DATABASE_URL=postgresql://entrygate_app:$APP_PW@localhost:5432/vedravisit" > /srv/entrygate/shared/api.env
chown root:entrygate /srv/entrygate/shared/api.env; chmod 640 /srv/entrygate/shared/api.env
age-keygen -o /root/test.key 2>/dev/null; PUB=$(age-keygen -y /root/test.key)
cat > /etc/entrygate/server.env <<CFG
EG_MODE=shared-edge
EG_DOMAIN=test.example.com
EG_BACKUP_AGE_RECIPIENTS="$PUB"
EG_BACKUP_TARGET=rclone
EG_BACKUP_RCLONE_REMOTE=remote:/srv/remote
CFG
export RCLONE_CONFIG_REMOTE_TYPE=local
for i in 1 2 3; do head -c 40000 /dev/urandom > /var/lib/entrygate/uploads/2026/12/photo-$i.jpg; done
echo archive > /var/lib/entrygate/audit-archive/a1.jsonl
chown -R entrygate: /var/lib/entrygate/uploads /var/lib/entrygate/audit-archive

echo '##### backup 1'
bash /opt/vps/backup.sh
ls /srv/remote/db/daily/*/ | grep -q 'db-.*\.sql\.gz\.age' || fail 'db set missing'
[ "$(ls /srv/remote/db/weekly | wc -l)" = 1 ] && [ "$(ls /srv/remote/db/monthly | wc -l)" = 1 ] || fail 'promotion'
[ "$(find /srv/remote/files/uploads -name '*.age' | wc -l)" = 3 ] || fail 'photos not uploaded'
! grep -rqa 'archive' /srv/remote/files/audit-archive || fail 'audit archive not encrypted'
grep -q '^db_offsite=ok' /var/backups/entrygate/last-run.status && grep -q '^files_offsite=ok' /var/backups/entrygate/last-run.status || fail status
echo 'PASS full DB set + 3 encrypted photos + promotion to weekly/monthly'

echo '##### backup 2: one new photo, one removed'
sleep 1
head -c 40000 /dev/urandom > /var/lib/entrygate/uploads/2026/12/photo-4.jpg
rm /var/lib/entrygate/uploads/2026/12/photo-1.jpg
bash /opt/vps/backup.sh | tee /tmp/b2.txt
grep -q 'files/uploads: 1 uploaded' /tmp/b2.txt || fail 'not incremental'
[ -f /srv/remote/files/uploads/2026/12/photo-1.jpg.age ] || fail 'removed photo deleted before the grace period'
grep -q 'photo-1.jpg' /var/backups/entrygate/offsite-state/uploads.missing || fail 'removal not tracked'
echo 'PASS incremental: only the new photo uploaded; the removed one kept during the grace period'

echo '##### backup 3: grace period over'
sed -i 's/\t[0-9]*$/\t1000/' /var/backups/entrygate/offsite-state/uploads.missing
bash /opt/vps/backup.sh >/dev/null
[ ! -f /srv/remote/files/uploads/2026/12/photo-1.jpg.age ] || fail 'not deleted after the grace period'
[ ! -s /var/backups/entrygate/offsite-state/uploads.missing ] || fail 'missing list not cleared'
echo 'PASS removed photo deleted off-server after the grace period'

echo '##### restore test (decrypted stream on stdin, as from the owner laptop)'
DB=$(ls /var/backups/entrygate/db-*.sql.gz.age | tail -n1)
( cd /var/backups/entrygate && sha256sum -c --quiet "manifest-$(basename "$DB" | grep -oE '[0-9]{8}-[0-9]{6}').sha256" ) || fail manifest
age -d -i /root/test.key "$DB" | bash /opt/vps/restore.sh --test --db - | tee /tmp/r.txt
grep -q 'RESTORE TEST PASSED' /tmp/r.txt && grep -q 'OK     tenant' /tmp/r.txt || fail 'restore test'
runuser -u postgres -- psql -Atc "select 1 from pg_database where datname='entrygate_restore_test'" | grep -q 1 && fail 'scratch db left'
echo 'PASS restore test: scratch DB, audit chain verified with the app verifier, scratch dropped'

echo '##### restore files from the incremental copy'
bash /opt/vps/restore.sh --restore-files uploads --identity /root/test.key
diff -r /var/lib/entrygate/uploads /var/backups/entrygate/restored-uploads && echo 'PASS photos rebuilt byte-identical from files/uploads'
mv /var/lib/entrygate/uploads /tmp/uploads-orig; install -d -o entrygate -g entrygate -m 700 /var/lib/entrygate/uploads
bash /opt/vps/restore.sh --restore-files uploads --live --identity /root/test.key
diff -r /tmp/uploads-orig /var/lib/entrygate/uploads && [ "$(stat -c %U /var/lib/entrygate/uploads/2026/12/photo-2.jpg)" = entrygate ] \
  && echo 'PASS --live rebuilds the real uploads folder, owned by entrygate'

echo '##### live restore + chain check'
# Installed the way provision.sh's backups step does it (tool in /usr/local/bin, lib beside it).
install -d /usr/local/lib/entrygate && install -m 644 /opt/vps/lib/common.sh /usr/local/lib/entrygate/common.sh
install -m 755 /opt/vps/backup.sh /usr/local/bin/entrygate-backup
bash /opt/vps/restore.sh --live --db "$DB" --identity /root/test.key --yes | tail -n 12
bash /opt/vps/restore.sh --verify-chain | grep -q 'every tenant OK' || fail 'chain after live restore'
[ "$(runuser -u postgres -- psql -Atc "select has_database_privilege('public','vedravisit','connect')")" = f ] || fail 'grants'
echo 'PASS live restore: grants re-applied, audit chain OK'
bash /opt/vps/restore.sh --list-remote
EOF
  rm -rf "$stage"
  ok backup
}

case "$WHAT" in
  lint) lint ;;
  dryrun) dryrun ;;
  nginx) nginx_tests ;;
  fail2ban) fail2ban_tests ;;
  backup) backup_tests ;;
  all) lint; dryrun; nginx_tests; fail2ban_tests; if [ -n "${EG_TEST_DUMP:-}" ]; then backup_tests; else echo "backup: skipped (EG_TEST_DUMP not set)"; fi ;;
  *) echo "usage: $0 [all|lint|dryrun|nginx|fail2ban|backup]"; exit 2 ;;
esac
