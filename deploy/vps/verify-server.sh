#!/usr/bin/env bash
# Entry Gate server check: READ-ONLY, prints PASS / WARN / FAIL per item. Changes nothing.
# Installed as /usr/local/bin/entrygate-verify by provision.sh; runs at the end of every
# provision.sh --apply; run it after every server change, monthly, and after an incident
# (docs/SERVER_SECURITY.md checklists).
#
# Usage (root on the server; as non-root many checks are SKIPPED):
#   entrygate-verify                    all checks, incl. the public URL through DNS / the edge
#   entrygate-verify --no-public        skip the checks over the internet
#   entrygate-verify --burst            also fire ~25 login requests to prove nginx answers 429
#                                       (from this machine; loopback is never banned by fail2ban)
#   entrygate-verify --config FILE
# Exit: 0 = no FAIL, 1 = at least one FAIL.
# No pipefail: checks pipe into `grep -q`, which may exit before the writer finishes (SIGPIPE).
set -u

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
if [ -f "$HERE/lib/common.sh" ]; then . "$HERE/lib/common.sh"
elif [ -f /usr/local/lib/entrygate/common.sh ]; then . /usr/local/lib/entrygate/common.sh
else echo "entrygate-verify: lib/common.sh not found" >&2; exit 2; fi

CONFIG=""; PUBLIC=1; BURST=0
while [ $# -gt 0 ]; do
  case "$1" in
    --no-public) PUBLIC=0 ;;
    --burst) BURST=1 ;;
    --config) CONFIG=${2:?}; shift ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "unknown option $1"; exit 2 ;;
  esac
  shift
done
set -e
eg_init_config "$CONFIG" "$HERE"
set +e

PASS=0; FAILS=0; WARNS=0; SKIPS=0
pass() { printf '  PASS  %s\n' "$*"; PASS=$((PASS + 1)); }
fail() { printf '  FAIL  %s\n' "$*"; FAILS=$((FAILS + 1)); }
wrn()  { printf '  WARN  %s\n' "$*"; WARNS=$((WARNS + 1)); }
skip() { printf '  SKIP  %s\n' "$*"; SKIPS=$((SKIPS + 1)); }
section() { printf '\n[%s]\n' "$*"; }
ROOT=0; [ "$(id -u)" -eq 0 ] && ROOT=1
HOST_WIDE=0; eg_host_wide_enabled && HOST_WIDE=1
CURL=(curl -s --max-time 10)

echo "Entry Gate server check  $(date -u +%Y-%m-%dT%H:%MZ)  mode=$EG_MODE  domain=$EG_DOMAIN  config=$EG_CONFIG_FILE"
[ "$ROOT" = 1 ] || echo "  (not root: checks that need root are skipped)"

# ------------------------------------------------------------------------------------------------
section "software (SERVER_SECURITY.md 'Software requirements')"
if [ -r /etc/os-release ]; then
  os=$(sed -nE 's/^PRETTY_NAME="?([^"]*)"?$/\1/p' /etc/os-release)
  case "$os" in *"Ubuntu 24.04"*|*"Ubuntu 26.04"*) pass "OS: $os" ;; *) wrn "OS: $os (target: Ubuntu 24.04 LTS)" ;; esac
fi
# Both modes: Node major EG_NODE_MAJOR (LTS) and at least EG_NODE_MIN_VERSION (security fixes).
nv=$(eg_node_version)
if eg_node_ok; then pass "Node v$nv ($EG_NODE_MAJOR.x >= $EG_NODE_MIN_VERSION)"
elif [ "${nv%%.*}" != "$EG_NODE_MAJOR" ]; then fail "Node v$nv: expected major $EG_NODE_MAJOR (>= $EG_NODE_MIN_VERSION)"
else fail "Node v$nv is older than $EG_NODE_MIN_VERSION (security release): provision.sh --only runtime"; fi
if eg_have pm2; then
  pv=$(pm2 -v 2>/dev/null | tail -n1)
  if [ "$EG_MODE" = dedicated ] && [ "$pv" != "$EG_PM2_VERSION" ]; then wrn "PM2 $pv (expected $EG_PM2_VERSION)"; else pass "PM2 $pv"; fi
else fail "pm2 not installed"; fi
if [ "$ROOT" = 1 ]; then
  pm=$(eg_pg_major)
  if [ "$pm" = 0 ]; then fail "PostgreSQL not running"
  elif [ "$EG_MODE" = dedicated ] && [ "$pm" != "$EG_PG_MAJOR" ]; then wrn "PostgreSQL $pm (expected $EG_PG_MAJOR)"
  elif [ "$pm" -lt "$EG_PG_MIN_MAJOR" ]; then fail "PostgreSQL $pm (< $EG_PG_MIN_MAJOR)"
  else pass "PostgreSQL $pm"; fi
else skip "PostgreSQL version (root)"; fi
eg_have nginx && pass "nginx $(nginx -v 2>&1 | sed 's#.*/##')" || fail "nginx not installed"
for t in curl openssl jq; do eg_have "$t" && pass "$t present" || wrn "$t not installed (provision.sh packages step)"; done
# age must handle the configured recipient type: post-quantum (age1pq1...) needs >= 1.3 (ADR-052).
if eg_have age; then
  av=$(eg_age_version)
  if ! eg_age_pq_configured; then pass "age ${av:-(unknown version)} at $(command -v age) (classic recipients)"
  elif msg=$(eg_age_ready); then pass "age $av at $(command -v age) supports the post-quantum recipient(s)"
  else fail "$msg"; fi
elif [ -n "$EG_BACKUP_AGE_RECIPIENTS" ]; then fail "age not installed: backups cannot be encrypted (provision.sh --only packages)"
else wrn "age not installed (provision.sh packages step)"; fi
case "$EG_BACKUP_TARGET" in r2|rclone) eg_have rclone && pass "rclone $(rclone version 2>/dev/null | head -n1 | awk '{print $2}')" || fail "rclone not installed (backup target $EG_BACKUP_TARGET)" ;; esac
[ "$EG_MODE" = dedicated ] && { eg_have certbot && pass "certbot $(certbot --version 2>&1 | awk '{print $2}')" || fail "certbot not installed"; }

# ------------------------------------------------------------------------------------------------
section "listening ports (B5)"
if eg_have ss; then
  listeners=$(ss -Htln 2>/dev/null | awk '{print $4}' | sort -u)
  for port in 5432 "$EG_API_PORT"; do
    l=$(printf '%s\n' "$listeners" | grep -E ":$port\$" || true)
    if [ -z "$l" ]; then
      [ "$port" = 5432 ] && fail "nothing listens on 5432 (PostgreSQL down?)" || wrn "nothing listens on $port (API not running?)"
    elif printf '%s\n' "$l" | grep -vqE '^(127\.[0-9.]+|\[::1\]|::1):'; then
      fail "port $port listens on a public address: $(echo "$l" | tr '\n' ' ')"
    else pass "port $port: loopback only"; fi
  done
  expected=" $EG_SSH_PORT "
  if [ "$EG_MODE" = dedicated ]; then expected+="80 443 "; else expected+="$EG_EDGE_PORTS "; fi
  extra=""
  for a in $(printf '%s\n' "$listeners" | grep -vE '^(127\.[0-9.]+|\[::1\]|::1):'); do
    p=${a##*:}; [[ $expected == *" $p "* ]] || extra+="$a "
  done
  if [ -z "$extra" ]; then pass "public listeners: only SSH and the web ports"
  elif [ "$EG_MODE" = dedicated ]; then fail "unexpected public listeners: $extra"
  else wrn "other public listeners (other apps on this shared server?): $extra"; fi
else skip "ss not available"; fi

# ------------------------------------------------------------------------------------------------
section "nginx (B2-B4, B7, B8)"
if [ "$ROOT" = 1 ] && eg_have nginx; then
  nginx -t >/dev/null 2>&1 && pass "nginx -t" || fail "nginx -t fails"
  [ -f /etc/nginx/sites-enabled/entrygate ] && pass "site enabled" || fail "/etc/nginx/sites-enabled/entrygate missing"
  [ -f "$EG_NGINX_DENY" ] && pass "fail2ban deny list present" || fail "$EG_NGINX_DENY missing (nginx -t would fail)"
else skip "nginx checks (need root and nginx installed)"; fi

# Local probe through nginx with the right Host header (dedicated: https on 127.0.0.1).
SCHEME=http
code80=$("${CURL[@]}" -o /dev/null -w '%{http_code}' -H "Host: $EG_DOMAIN" "http://127.0.0.1/" || echo 000)
if [ "$EG_MODE" = dedicated ]; then
  SCHEME=https
  loc=$("${CURL[@]}" -o /dev/null -w '%{redirect_url}' -H "Host: $EG_DOMAIN" "http://127.0.0.1/x?y=1" || true)
  [ "$code80" = 301 ] && [ "$loc" = "https://$EG_DOMAIN/x?y=1" ] && pass "http -> https redirect (301)" || fail "port 80 does not redirect to https://$EG_DOMAIN (got $code80 $loc)"
  other=$("${CURL[@]}" -o /dev/null -w '%{http_code}' -H "Host: not-$EG_DOMAIN" "http://127.0.0.1/" || echo 000)
  [ "$other" = 000 ] && pass "unknown Host gets no answer (catch-all 444)" || wrn "unknown Host answered HTTP $other"
fi
lc() { # path -> curl to the local nginx
  if [ "$SCHEME" = https ]; then "${CURL[@]}" --resolve "$EG_DOMAIN:443:127.0.0.1" "$@"; else "${CURL[@]}" -H "Host: $EG_DOMAIN" "$@"; fi
}
base="$SCHEME://$EG_DOMAIN"; [ "$SCHEME" = http ] && base="http://127.0.0.1"
hdrs=$(lc -D - -o /dev/null "$base/" 2>/dev/null | tr -d '\r')
if [ -z "$hdrs" ]; then fail "no answer from the local nginx for $EG_DOMAIN"
else
  for h in content-security-policy x-frame-options x-content-type-options referrer-policy permissions-policy cross-origin-opener-policy strict-transport-security; do
    printf '%s\n' "$hdrs" | grep -qi "^$h:" && pass "header $h on /" || fail "header $h missing on /"
  done
  printf '%s\n' "$hdrs" | grep -i '^content-security-policy:' | grep -q "frame-ancestors 'none'" && pass "CSP frame-ancestors 'none'" || fail "CSP without frame-ancestors 'none'"
  printf '%s\n' "$hdrs" | grep -qi '^server: nginx/' && fail "nginx version disclosed (server_tokens)" || pass "server_tokens off"
  hsts=$(printf '%s\n' "$hdrs" | sed -n 's/^[Ss]trict-[Tt]ransport-[Ss]ecurity: //p')
  [ "$hsts" = "max-age=$EG_HSTS_MAX_AGE$([ "$EG_HSTS_INCLUDE_SUBDOMAINS" = yes ] && echo '; includeSubDomains')" ] \
    && pass "HSTS = server.env ($hsts)" || wrn "HSTS '$hsts' differs from server.env"
fi
api=$(lc "$base/api/v1/health" 2>/dev/null || true)
printf '%s' "$api" | grep -q '"db":"ok"' && pass "API health via nginx: db ok" || fail "API health via nginx: '${api:0:80}'"
big=$(head -c 2100000 /dev/zero | lc -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data-binary @- "$base/api/v1/visits" 2>/dev/null || echo 000)
[ "$big" = 413 ] && pass "2 MB body refused by nginx (413, B8)" || wrn "2 MB body answered $big (expected 413)"

if [ "$BURST" = 1 ]; then
  codes=""
  for _ in $(seq 1 25); do
    codes+=$(lc -o /dev/null -w '%{http_code} ' -X POST -H 'Content-Type: application/json' \
      -d '{"login":"ratelimit-probe@invalid.example","password":"x"}' "$base/api/v1/auth/login" 2>/dev/null)
  done
  [[ $codes == *429* ]] && pass "login burst ends in 429 (B2): $codes" || fail "no 429 after 25 logins: $codes"
fi

if [ "$PUBLIC" = 1 ]; then
  section "public URL https://$EG_DOMAIN (DNS, edge / TLS)"
  ph=$("${CURL[@]}" -D - -o /dev/null "https://$EG_DOMAIN/" 2>/dev/null | tr -d '\r')
  if [ -z "$ph" ]; then wrn "https://$EG_DOMAIN not reachable from this server (DNS not cut over yet, or hairpin NAT)"
  else
    printf '%s\n' "$ph" | head -n1 | grep -qE ' 200' && pass "https://$EG_DOMAIN/ answers 200" || fail "https://$EG_DOMAIN/: $(printf '%s\n' "$ph" | head -n1)"
    printf '%s\n' "$ph" | grep -qi '^strict-transport-security:' && pass "HSTS over the public URL" || fail "no HSTS over the public URL"
    printf '%s\n' "$ph" | grep -qi '^content-security-policy:' && pass "CSP over the public URL" || fail "no CSP over the public URL"
    pc=$("${CURL[@]}" -o /dev/null -w '%{http_code} %{redirect_url}' "http://$EG_DOMAIN/" 2>/dev/null || true)
    [[ $pc == 30[18]\ https://* ]] && pass "public http -> https ($pc)" || wrn "public http://$EG_DOMAIN/ answered '$pc' (no redirect: only HSTS protects returning visitors)"
  fi
fi

if [ "$EG_MODE" = dedicated ]; then
  section "TLS certificate"
  cert=/etc/letsencrypt/live/$EG_DOMAIN/fullchain.pem
  if [ "$ROOT" = 1 ] && [ -f "$cert" ]; then
    end=$(openssl x509 -enddate -noout -in "$cert" | cut -d= -f2)
    days=$(( ($(date -d "$end" +%s) - $(date +%s)) / 86400 ))
    if [ "$days" -lt 7 ]; then fail "certificate expires in $days days ($end)"
    elif [ "$days" -lt 20 ]; then wrn "certificate expires in $days days (renewal should have run)"
    else pass "certificate valid for $days more days"; fi
    systemctl is-active certbot.timer >/dev/null 2>&1 && pass "certbot.timer active" || fail "certbot.timer not active (no renewals)"
    [ -x /etc/letsencrypt/renewal-hooks/deploy/entrygate-nginx-reload ] && pass "renewal reload hook" || wrn "renewal hook missing: nginx keeps the old certificate until reloaded"
  else skip "certificate (root, or not issued yet)"; fi
fi

# ------------------------------------------------------------------------------------------------
section "host hardening (B5, B6, B10, B11)$([ "$HOST_WIDE" = 0 ] && echo ' - machine-wide, not managed in shared-edge mode')"
hw() { if [ "$HOST_WIDE" = 1 ]; then fail "$*"; else wrn "$*"; fi; }
if [ "$ROOT" = 1 ] && eg_have ufw; then
  st=$(ufw status verbose 2>/dev/null)
  printf '%s\n' "$st" | grep -q '^Status: active' && pass "ufw active" || hw "ufw not active"
  printf '%s\n' "$st" | grep -q 'deny (incoming)' && pass "ufw default deny incoming" || hw "ufw default is not deny incoming"
else hw "ufw not installed / not checked"; fi
if [ "$ROOT" = 1 ] && eg_have sshd; then
  t=$(sshd -T 2>/dev/null)
  printf '%s\n' "$t" | grep -qx 'passwordauthentication no' && pass "sshd: no password login" || hw "sshd allows password login"
  printf '%s\n' "$t" | grep -qx 'kbdinteractiveauthentication no' && pass "sshd: no keyboard-interactive" || hw "sshd allows keyboard-interactive"
  printf '%s\n' "$t" | grep -qxE 'permitrootlogin (prohibit-password|without-password|no)' && pass "sshd: root by key only" || hw "sshd: root may log in with a password"
  mat=$(printf '%s\n' "$t" | awk '/^maxauthtries /{print $2}')
  [ "${mat:-6}" -le 3 ] && pass "sshd: MaxAuthTries $mat" || hw "sshd: MaxAuthTries ${mat:-6} (> 3)"
else skip "sshd settings (root)"; fi
if [ "$ROOT" = 1 ] && eg_have fail2ban-client; then
  jails=$(fail2ban-client status 2>/dev/null | sed -n 's/.*Jail list:\s*//p')
  [[ $jails == *sshd* ]] && pass "fail2ban jail sshd" || hw "fail2ban jail sshd not active"
  if [[ $jails == *entrygate-nginx-limit-req* ]]; then pass "fail2ban jail entrygate-nginx-limit-req (B10)"
  elif [ "$EG_MODE" = shared-edge ] && [ -z "$EG_TRUSTED_PROXY_CIDRS" ]; then wrn "nginx jail off: needs EG_TRUSTED_PROXY_CIDRS behind an edge (B10)"
  else fail "fail2ban jail entrygate-nginx-limit-req not active (B10)"; fi
else hw "fail2ban not installed / not checked"; fi
if [ -f /etc/apt/apt.conf.d/20auto-upgrades ] && grep -q 'Unattended-Upgrade "1"' /etc/apt/apt.conf.d/20auto-upgrades; then
  pass "unattended security upgrades on"
else hw "unattended-upgrades not enabled (B11)"; fi
[ -f /var/run/reboot-required ] && wrn "a reboot is pending (kernel/library update): plan it"

# ------------------------------------------------------------------------------------------------
section "database (B5, B9)"
if [ "$ROOT" = 1 ] && [ "$(eg_pg_major)" != 0 ]; then
  la=$(eg_psql -At <<<"show listen_addresses" 2>/dev/null)
  [[ $la =~ ^(localhost|127\.0\.0\.1|::1)(,[[:space:]]*(localhost|127\.0\.0\.1|::1))*$ ]] && pass "listen_addresses = $la" || fail "listen_addresses = $la (not loopback)"
  pe=$(eg_psql -At <<<"show password_encryption" 2>/dev/null)
  [ "$pe" = scram-sha-256 ] && pass "password_encryption scram-sha-256" || wrn "password_encryption $pe"
  trust=$(eg_psql -At <<<"select count(*) from pg_hba_file_rules where type like 'host%' and auth_method = 'trust'" 2>/dev/null)
  [ "${trust:-0}" = 0 ] && pass "pg_hba: no 'trust' for network logins" || fail "pg_hba: $trust network rule(s) with 'trust'"
  to=$(eg_psql -At -d "$EG_DB_NAME" <<<"select array_to_string(setconfig, ' ') from pg_db_role_setting s join pg_roles r on r.oid = s.setrole join pg_database d on d.oid = s.setdatabase where r.rolname = '$EG_APP_ROLE' and d.datname = '$EG_DB_NAME'" 2>/dev/null)
  [[ $to == *statement_timeout* && $to == *idle_in_transaction_session_timeout* ]] && pass "B9 timeouts on $EG_APP_ROLE: $to" || fail "B9 timeouts missing for $EG_APP_ROLE in $EG_DB_NAME"
  pub=$(eg_psql -At <<<"select has_database_privilege('public', '$EG_DB_NAME', 'connect')" 2>/dev/null)
  [ "$pub" = f ] && pass "CONNECT on $EG_DB_NAME revoked from PUBLIC" || fail "everyone may CONNECT to $EG_DB_NAME"
else skip "database checks (root, PostgreSQL running)"; fi

# ------------------------------------------------------------------------------------------------
section "files and permissions (B14)"
perm() { # path expected-mode expected-owner:group label
  local p=$1 m o
  if [ ! -e "$p" ]; then fail "$4: $p missing"; return; fi
  m=$(stat -c %a "$p"); o=$(stat -c %U:%G "$p")
  [ "$m" = "$2" ] && [ "$o" = "$3" ] && pass "$4: $m $o" || fail "$4: $p is $m $o (expected $2 $3)"
}
if [ "$ROOT" = 1 ]; then
  perm "$EG_API_ENV" 640 "root:$EG_APP_USER" "api.env (secrets, app may only read)"
  perm "$EG_MIGRATE_ENV" 600 root:root "migrate.env (owner password, root only)"
  perm "$EG_SHARED" 750 "root:$EG_APP_USER" "shared/"
  perm "$EG_UPLOADS" 700 "$EG_APP_USER:$EG_APP_USER" "uploads (private photos)"
  perm "$EG_AUDIT_ARCHIVE" 700 "$EG_APP_USER:$EG_APP_USER" "audit archive"
  perm "$EG_BACKUP_DIR" 700 root:root "backups"
  perm "$EG_BASE/releases" 755 root:root "releases/"
  [ -f "$EG_SERVER_ENV" ] && perm "$EG_SERVER_ENV" 600 root:root "server.env" || wrn "$EG_SERVER_ENV missing (backup cron uses defaults)"
  [ -f "$EG_BACKUP_SECRETS" ] && perm "$EG_BACKUP_SECRETS" 600 root:root "backup.secrets"
  if [ -L "$EG_BASE/current" ]; then
    cur=$(readlink -f "$EG_BASE/current")
    [ "$(stat -c %U "$cur")" = root ] && pass "current release root-owned ($cur)" || fail "current release owned by $(stat -c %U "$cur") (B14: deploy.sh locks new releases)"
    if runuser -u "$EG_APP_USER" -- test -w "$cur/apps/api/dist" 2>/dev/null; then fail "the app user can change its own code ($cur/apps/api/dist)"
    else pass "the app user cannot write its code"; fi
    runuser -u "$EG_APP_USER" -- test -w "$EG_API_ENV" 2>/dev/null && fail "the app user can change api.env" || pass "the app user cannot change api.env"
  else wrn "no release deployed yet ($EG_BASE/current)"; fi
  if [ -f "$EG_API_ENV" ]; then
  ae=$(eg_env_get "$EG_API_ENV" NODE_ENV); [ "$ae" = production ] && pass "api.env NODE_ENV=production" || fail "api.env NODE_ENV=$ae"
  wo=$(eg_env_get "$EG_API_ENV" WEB_ORIGIN); [ "$wo" = "https://$EG_DOMAIN" ] && pass "api.env WEB_ORIGIN matches the domain" || fail "api.env WEB_ORIGIN=$wo (expected https://$EG_DOMAIN)"
  ah=$(eg_env_get "$EG_API_ENV" API_HOST); [ -z "$ah" ] || [[ $ah =~ ^(127\.0\.0\.1|localhost|::1)$ ]] && pass "API_HOST loopback" || fail "API_HOST=$ah"
  fi
else skip "permissions (root)"; fi

# ------------------------------------------------------------------------------------------------
section "processes and logs (B13)"
if [ "$ROOT" = 1 ]; then
  st=$(runuser -l "$EG_APP_USER" -c 'pm2 jlist' 2>/dev/null | jq -r '.[] | select(.name=="entrygate-api") | .pm2_env.status' 2>/dev/null)
  [ "$st" = online ] && pass "PM2 entrygate-api online" || fail "PM2 entrygate-api: ${st:-not found}"
  systemctl is-enabled "pm2-$EG_APP_USER" >/dev/null 2>&1 && pass "pm2-$EG_APP_USER starts at boot" || fail "pm2-$EG_APP_USER boot unit not enabled"
  [ -f /etc/logrotate.d/entrygate ] && pass "logrotate for PM2 + backup logs" || fail "/etc/logrotate.d/entrygate missing (B13)"
  grep -qs '/var/log/nginx/\*\.log' /etc/logrotate.d/nginx && pass "nginx logs rotated" || fail "nginx logs not rotated"
fi
use=$(df -P / | awk 'NR==2{gsub("%","",$5); print $5}')
[ "${use:-0}" -lt 80 ] && pass "disk / ${use}% used" || { [ "$use" -lt 90 ] && wrn "disk / ${use}% used" || fail "disk / ${use}% used"; }
avail=$(awk '/^MemAvailable/{print int($2/1024)}' /proc/meminfo)
[ "${avail:-0}" -gt 200 ] && pass "memory available ${avail} MB" || wrn "memory available only ${avail} MB"

# ------------------------------------------------------------------------------------------------
section "backups (B12)"
if [ "$ROOT" = 1 ]; then
  [ -f /etc/cron.d/entrygate-backup ] && pass "backup cron installed" || fail "backup cron missing"
  if [ -f "$EG_BACKUP_STATUS" ]; then
    last=$(eg_env_get "$EG_BACKUP_STATUS" last_success_epoch); age_h=$(( ($(date -u +%s) - ${last:-0}) / 3600 ))
    [ "$age_h" -le "$EG_BACKUP_MAX_AGE_HOURS" ] && pass "last local backup ${age_h} h ago ($(eg_env_get "$EG_BACKUP_STATUS" stamp))" || fail "last local backup ${age_h} h ago (> $EG_BACKUP_MAX_AGE_HOURS h)"
    [ "$(eg_env_get "$EG_BACKUP_STATUS" encrypted)" = yes ] && pass "backups encrypted (age)" || fail "backups NOT encrypted (EG_BACKUP_AGE_RECIPIENTS)"
  else
    newest=$(find "$EG_BACKUP_DIR" -maxdepth 1 -name 'db-*.sql.gz*' -printf '%T@ %f\n' 2>/dev/null | sort -n | tail -n1)
    if [ -n "$newest" ]; then wrn "old-style backups only (no status file); newest: ${newest#* }"; else fail "no backup found in $EG_BACKUP_DIR"; fi
  fi
  ago() { # status-key -> hours since, or empty
    local e; e=$(eg_env_get "$EG_BACKUP_STATUS" "$1"); [ -n "$e" ] && echo $(( ($(date -u +%s) - e) / 3600 ))
  }
  if [ "$EG_BACKUP_TARGET" = none ]; then
    fail "no off-server backup copy (EG_BACKUP_TARGET=none)"
  else
    for k in db files; do
      h=$(ago "last_${k}_offsite_epoch")
      if [ -z "$h" ]; then fail "no successful off-server $k upload recorded yet"
      elif [ "$h" -le "$EG_BACKUP_MAX_AGE_HOURS" ]; then pass "last off-server $k upload ${h} h ago (status file)"
      else fail "last off-server $k upload ${h} h ago (> $EG_BACKUP_MAX_AGE_HOURS h): an attack or outage must be noticed within the ${EG_BACKUP_LOCK_DAYS}-day bucket lock"; fi
    done
    pd=$(eg_env_get "$EG_BACKUP_STATUS" files_pending_delete)
    [ -n "$pd" ] && pass "files removed locally, waiting for off-server deletion: $pd"
  fi
  # Ask the target itself (R2 / rclone): newest DB set and the incremental file copy.
  if { [ "$EG_BACKUP_TARGET" = r2 ] || [ "$EG_BACKUP_TARGET" = rclone ]; } && eg_have rclone; then
    eg_remote_setup
    newest=$(rclone lsf --dirs-only "$EG_REMOTE_BASE/db/daily/" 2>/dev/null | sed 's#/$##' | grep -E '^[0-9]{8}-[0-9]{6}$' | sort | tail -n1)
    if [ -n "$newest" ]; then
      nh=$(( ($(date -u +%s) - $(date -u -d "${newest:0:8} ${newest:9:2}:${newest:11:2}:${newest:13:2}" +%s)) / 3600 ))
      [ "$nh" -le "$EG_BACKUP_MAX_AGE_HOURS" ] && pass "newest DB set on $EG_BACKUP_TARGET: db/daily/$newest (${nh} h old)" \
        || fail "newest DB set on $EG_BACKUP_TARGET is ${nh} h old (db/daily/$newest)"
    else fail "cannot list $EG_REMOTE_BASE/db/daily/ (key, bucket or network)"; fi
    for t in weekly monthly; do
      n=$(rclone lsf --dirs-only "$EG_REMOTE_BASE/db/$t/" 2>/dev/null | wc -l)
      [ "$n" -gt 0 ] && pass "db/$t sets on $EG_BACKUP_TARGET: $n" || wrn "no db/$t sets yet"
    done
    if [ -d "$EG_UPLOADS" ]; then
      local_n=$(find "$EG_UPLOADS" -type f | wc -l)
      remote_n=$(rclone size --json "$EG_REMOTE_BASE/files/uploads" 2>/dev/null | jq -r '.count' 2>/dev/null)
      if [ -z "$remote_n" ]; then wrn "could not count files/uploads on $EG_BACKUP_TARGET"
      elif [ "$remote_n" -ge "$local_n" ]; then pass "photos off-server: $remote_n objects for $local_n local files"
      else fail "photos off-server: only $remote_n objects for $local_n local files"; fi
    fi
  fi
else skip "backups (root)"; fi

section "alerts (server-notify, Telegram)"
if [ "${EG_NOTIFY:-none}" != telegram ]; then
  wrn "EG_NOTIFY=${EG_NOTIFY:-none}: nobody is told when a backup fails or the app is down"
elif [ "$(id -u)" -ne 0 ]; then skip "alerts (root)"
else
  command -v server-notify >/dev/null && pass "server-notify installed" || fail "server-notify missing: provision.sh --only alerts"
  [ -f /etc/cron.d/server-notify ] && pass "server-watch cron installed" || fail "/etc/cron.d/server-notify missing"
  grep -qs '^NOTIFY_TELEGRAM_TOKEN=.' /etc/server-notify/telegram.secrets && pass "bot token set" || fail "bot token missing (/etc/server-notify/telegram.secrets)"
  grep -qs '^NOTIFY_TELEGRAM_CHAT_ID=.' /etc/server-notify/notify.conf && pass "chat id set" || fail "chat id missing (/etc/server-notify/notify.conf)"
  [ -x /etc/server-notify/checks.d/entrygate ] && pass "Vedra Visit backup check installed" || fail "checks.d/entrygate missing"
  q=$(find /var/lib/server-notify/queue -name '*.msg' 2>/dev/null | wc -l)
  [ "$q" = 0 ] && pass "no undelivered alerts" || fail "$q alert(s) waiting: Telegram unreachable? (server-notify flush)"
fi

echo
echo "Result: $PASS pass, $WARNS warn, $FAILS fail, $SKIPS skipped"
[ "$FAILS" = 0 ]
