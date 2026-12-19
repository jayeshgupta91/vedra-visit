#!/usr/bin/env bash
# Entry Gate (Vedra Visit): ONE entry point that builds and hardens a server from server.env.
#
# DRY RUN BY DEFAULT: without --apply it only READS the machine and prints what it would change.
# Idempotent: every step can be re-run; secrets and existing data are never overwritten.
# Never run with --apply on a developer machine. Full guide: docs/SERVER_SECURITY.md.
#
# Usage (on the server, as root, from an uploaded copy of deploy/vps; see README.md):
#   bash provision.sh                          # dry run of every step
#   bash provision.sh --apply                  # apply (asks you to type 'yes')
#   bash provision.sh --apply --yes            # apply without the prompt (automation)
#   bash provision.sh --only nginx,backups     # run some steps only (--skip a,b leaves some out)
#   bash provision.sh --host-wide              # shared-edge: include the machine-wide steps
#   bash provision.sh --config /path/server.env
#   bash provision.sh --render-nginx DIR [--nginx-version 1.24.0]   # only render nginx files into DIR
#   bash provision.sh --list                   # list the steps
#
# Steps, in order (SECURITY_PLAN item in brackets; [host] = machine-wide, see EG_HOST_WIDE):
#   preflight  root, OS, RAM/disk, mode safeguards (shared-edge: other sites, edge real-IP file)
#   packages   base tools (curl, jq, age, rsync, rclone, logrotate, python3...); [host] apt upgrade;
#              post-quantum backup key: age EG_AGE_VERSION from the official release (SHA-256 checked)
#   runtime    dedicated: Node (NodeSource, >= EG_NODE_MIN_VERSION), PostgreSQL (PGDG), nginx,
#              certbot, PM2 (exact version); shared-edge: check the versions found, install nothing
#              ([host] only: upgrade an old Node within its major)
#   users      user `entrygate`, folders, permissions [B14: releases root-owned, read-only for the app]
#   postgres   [host] server settings: listen on localhost, scram, memory; pg_hba checks [B5, B9]
#   database   roles, database, grants, statement timeouts [B9], api.env + migrate.env secrets
#   pm2        PM2 boot unit for `entrygate`
#   logrotate  PM2 + backup logs, nginx log rotation check [B13]
#   nginx      render templates: limits, headers, real IP; dedicated: Let's Encrypt TLS [B1-B4, B7, B8]
#   firewall   [host] ufw: deny incoming except SSH (rate-limited) and the web ports [B5]
#   ssh        [host] keys only, root by key only, MaxAuthTries 3 [B6]
#   fail2ban   [host] sshd jail [B6]; nginx limit-req jail [B10]
#   upgrades   [host] unattended security upgrades [B11]
#   backups    install entrygate-backup/-restore/-verify, server.env, cron [B12]
#   verify     run verify-server.sh (read-only PASS/FAIL report)
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib/common.sh
. "$HERE/lib/common.sh"

ALL_STEPS="preflight packages runtime users postgres database pm2 logrotate nginx firewall ssh fail2ban upgrades backups alerts verify"
HOST_STEPS=" firewall ssh upgrades "
CONFIG=""; ONLY=""; SKIP=""; ASSUME_YES=0; FORCE_HOST_WIDE=0; RENDER_DIR=""; NGINX_VERSION_ARG=""
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) EG_APPLY=1 ;;
    --yes) ASSUME_YES=1 ;;
    --config) CONFIG=${2:?--config needs a file}; shift ;;
    --only) ONLY=${2:?--only needs a list}; shift ;;
    --skip) SKIP=${2:?--skip needs a list}; shift ;;
    --host-wide) FORCE_HOST_WIDE=1 ;;
    --render-nginx) RENDER_DIR=${2:?--render-nginx needs a folder}; shift ;;
    --nginx-version) NGINX_VERSION_ARG=${2:?--nginx-version needs a version}; shift ;;
    --list) echo "$ALL_STEPS" | tr ' ' '\n'; exit 0 ;;
    -h|--help) sed -n '2,36p' "$0"; exit 0 ;;
    *) die "unknown option $1 (see --help)" ;;
  esac
  shift
done
export EG_APPLY

for s in ${ONLY//,/ } ${SKIP//,/ }; do
  [[ " $ALL_STEPS " == *" $s "* ]] || die "unknown step '$s' (see --list)"
done

eg_init_config "$CONFIG" "$HERE"
[ "$FORCE_HOST_WIDE" = 1 ] && EG_HOST_WIDE=yes
HOST_WIDE=0; if eg_host_wide_enabled; then HOST_WIDE=1; fi

wanted() { # step
  if [ -n "$ONLY" ] && [[ ",$ONLY," != *",$1,"* ]]; then return 1; fi
  if [[ ",$SKIP," == *",$1,"* ]]; then return 1; fi
  return 0
}
run_sh() { run bash -c "$1"; }
ver_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" = "$2" ]; }

APT_UPDATED=0
apt_update_once() {
  if [ "$APT_UPDATED" = 0 ]; then run env DEBIAN_FRONTEND=noninteractive apt-get update -q; APT_UPDATED=1; fi
}
# Installs the packages that are not installed yet (never upgrades what is there).
install_missing() {
  local missing=() p
  for p in "$@"; do dpkg -s "$p" >/dev/null 2>&1 || missing+=("$p"); done
  if [ ${#missing[@]} -eq 0 ]; then info "installed: $*"; return 0; fi
  apt_update_once
  run env DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends "${missing[@]}"
}

# ===================================================================================== nginx render
nginx_version() {
  if [ -n "$NGINX_VERSION_ARG" ]; then echo "$NGINX_VERSION_ARG"; return; fi
  if eg_have nginx; then nginx -v 2>&1 | sed -nE 's#.*nginx/([0-9.]+).*#\1#p'; else echo 1.24.0; fi
}

# Writes the nginx files into DIR: entrygate-{limits,headers,proxy,site,deny}.conf.
# has_cert=0 in dedicated mode renders the ACME bootstrap site (port 80 only) instead of the site.
render_nginx() { # dir has_cert
  local dir=$1 has_cert=$2 ver v6 listen="" tls="" realip="" redirect="" extra="" proto hsts p c http2_old=""
  ver=$(nginx_version); v6=$EG_LISTEN_IPV6
  hsts="max-age=$EG_HSTS_MAX_AGE"; [ "$EG_HSTS_INCLUDE_SUBDOMAINS" = yes ] && hsts="$hsts; includeSubDomains"

  if [ -n "$EG_TRUSTED_PROXY_CIDRS" ]; then
    realip="    # --- B1: real client IP. Trust ONLY these proxy addresses (server.env EG_TRUSTED_PROXY_CIDRS);
    # set here, they replace any http-level real_ip settings for this site only."
    for c in $EG_TRUSTED_PROXY_CIDRS; do realip+=$'\n'"    set_real_ip_from $c;"; done
    realip+=$'\n'"    real_ip_header $EG_REAL_IP_HEADER;"$'\n'"    real_ip_recursive on;"
  elif [ "$EG_MODE" = shared-edge ]; then
    realip="    # B1: the real client IP comes from the shared http-level include ($EG_SHARED_EDGE_INCLUDE),
    # which provision.sh checks. Set EG_TRUSTED_PROXY_CIDRS to make this site independent of it."
  fi

  if [ "$EG_MODE" = dedicated ]; then
    proto='$scheme'
    if [ "$has_cert" = 1 ]; then
      if ver_ge "$ver" 1.25.1; then
        listen="    listen 443 ssl;"; [ "$v6" = yes ] && listen+=$'\n'"    listen [::]:443 ssl;"
        listen+=$'\n'"    http2 on;"
      else
        http2_old=" http2"
        listen="    listen 443 ssl http2;"; [ "$v6" = yes ] && listen+=$'\n'"    listen [::]:443 ssl http2;"
      fi
      tls="
    # --- TLS (dedicated mode): Let's Encrypt certificate, renewed by certbot's timer; the deploy
    # hook /etc/letsencrypt/renewal-hooks/deploy/entrygate-nginx-reload reloads nginx.
    ssl_certificate     /etc/letsencrypt/live/$EG_DOMAIN/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/$EG_DOMAIN/privkey.pem;
    # Mozilla 'intermediate': TLS 1.2 + 1.3, forward-secret AEAD ciphers only.
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305;
    ssl_prefer_server_ciphers off;
    ssl_session_timeout 1d;
    ssl_session_cache shared:eg_ssl:10m;
    ssl_session_tickets off;"
      local l80="    listen 80;" l80d="    listen 80 default_server;" l443d="    listen 443 ssl${http2_old} default_server;"
      if [ "$v6" = yes ]; then
        l80+=$'\n'"    listen [::]:80;"; l80d+=$'\n'"    listen [::]:80 default_server;"
        l443d+=$'\n'"    listen [::]:443 ssl${http2_old} default_server;"
      fi
      extra="
# Port 80 of this site: ACME challenges for certbot renewals, everything else -> https (B4).
server {
$l80
    server_name $EG_DOMAIN;
    server_tokens off;
    access_log $EG_NGINX_ACCESS_LOG eg_noquery;
    error_log  $EG_NGINX_ERROR_LOG warn;
    location ^~ /.well-known/acme-challenge/ { root $EG_ACME_ROOT; default_type text/plain; }
    location / { return 301 https://$EG_DOMAIN\$request_uri; }
}

# Catch-all (dedicated server only): any other Host (scanners on the bare IP, Host-header tricks)
# gets no answer; on 443 the TLS handshake is refused, so no certificate is revealed.
server {
$l80d
$l443d
    server_name _;
    server_tokens off;
    ssl_reject_handshake on;
    access_log off;
    return 444;
}
"
    fi
  else
    proto='$eg_forwarded_proto'
    listen="    # The provider's edge ends TLS and forwards plain HTTP to these ports (EG_EDGE_PORTS)."
    for p in $EG_EDGE_PORTS; do
      listen+=$'\n'"    listen $p;"; [ "$v6" = yes ] && listen+=$'\n'"    listen [::]:$p;"
    done
    # shellcheck disable=SC2016  # nginx variables, not shell
    redirect='    # --- B4: plain HTTP from the internet is redirected to HTTPS ----------------------------------
    # Only when the edge EXPLICITLY reports http in X-Forwarded-Proto (a missing header must not
    # loop every HTTPS visitor). A client sending the header itself only redirects itself.
    # Requests from this machine (deploy.sh health check: curl http://127.0.0.1 -H Host:...) are exempt.
    set $eg_to_https "";
    if ($http_x_forwarded_proto = http) { set $eg_to_https "1"; }
    if ($remote_addr = 127.0.0.1) { set $eg_to_https ""; }
    if ($eg_to_https) { return 301 https://$host$request_uri; }'
  fi

  eg_render "$HERE/nginx/entrygate-limits.conf.tmpl" > "$dir/entrygate-limits.conf"
  eg_render "$HERE/nginx/entrygate-headers.conf.tmpl" "EG_HSTS_VALUE=$hsts" > "$dir/entrygate-headers.conf"
  eg_render "$HERE/nginx/entrygate-proxy.conf.tmpl" "EG_HSTS_VALUE=$hsts" "EG_PROTO_VAR=$proto" > "$dir/entrygate-proxy.conf"
  if [ "$EG_MODE" = dedicated ] && [ "$has_cert" = 0 ]; then
    # Bootstrap: only what certbot needs to prove the domain. The full site follows the certificate.
    listen="    listen 80;"; [ "$v6" = yes ] && listen+=$'\n'"    listen [::]:80;"
    cat > "$dir/entrygate-site.conf" <<EOF
# Entry Gate ACME bootstrap (provision.sh): replaced by the full site once the certificate exists.
server {
$listen
    server_name $EG_DOMAIN;
    server_tokens off;
    location ^~ /.well-known/acme-challenge/ { root $EG_ACME_ROOT; default_type text/plain; }
    location / { return 503; }
}
EOF
  else
    eg_render "$HERE/nginx/entrygate-site.conf.tmpl" "EG_LISTEN=$listen" "EG_TLS=$tls" "EG_REAL_IP=$realip" \
      "EG_HTTPS_REDIRECT=$redirect" "EG_EXTRA_SERVERS=$extra" > "$dir/entrygate-site.conf"
  fi
  [ -f "$dir/entrygate-deny.conf" ] \
    || printf '# fail2ban entrygate-nginx-limit-req bans (managed by fail2ban; may be empty)\n' > "$dir/entrygate-deny.conf"
}

if [ -n "$RENDER_DIR" ]; then
  mkdir -p "$RENDER_DIR"
  render_nginx "$RENDER_DIR" 1
  say "Rendered nginx files for $EG_MODE / $EG_DOMAIN (nginx $(nginx_version)) into $RENDER_DIR"
  exit 0
fi

# B1 check of the shared http-level real-IP settings (read-only; the file belongs to another app).
check_edge_include() {
  local f=$EG_SHARED_EDGE_INCLUDE
  if [ -n "$EG_TRUSTED_PROXY_CIDRS" ]; then
    info "real client IP: EG_TRUSTED_PROXY_CIDRS ($EG_TRUSTED_PROXY_CIDRS); the site does not depend on ${f:-a shared include}"
    return 0
  fi
  if [ -z "$f" ] || [ ! -f "$f" ]; then
    warn "B1: ${f:-no shared include} not found and EG_TRUSTED_PROXY_CIDRS is empty: nginx sees the edge"
    warn "    proxy as the client, so all visitors share ONE rate-limit bucket. Ask the provider for its ranges."
    return 0
  fi
  grep -nE '^\s*(set_real_ip_from|real_ip_header|real_ip_recursive)\b' "$f" | sed 's/^/    /' || true
  if grep -qE '^\s*set_real_ip_from\s+(0\.0\.0\.0/0|::/0|all)\s*;' "$f"; then
    warn "B1: $f trusts EVERY address: any client can choose its IP with one header and bypass the"
    warn "    per-IP limits. Ask the provider for its proxy ranges; put them in EG_TRUSTED_PROXY_CIDRS."
  elif ! grep -qE '^\s*set_real_ip_from\b' "$f"; then
    warn "B1: $f has no set_real_ip_from: every visitor appears as the provider's proxy."
  else
    info "OK: set_real_ip_from is restricted in $f (compare the ranges with the provider's list)."
  fi
}

# ======================================================================================= preflight
step_preflight() {
  echo "===================================================================================="
  echo " Entry Gate server build   mode: $EG_MODE   domain: $EG_DOMAIN"
  echo " config: $EG_CONFIG_FILE"
  if [ "$HOST_WIDE" = 1 ]; then echo " machine-wide steps: ON"; else echo " machine-wide steps: OFF (shared-edge; --host-wide to include)"; fi
  if [ "$EG_APPLY" = 1 ]; then echo " MODE: APPLY (changes this server)"; else echo " MODE: DRY RUN (nothing is changed; add --apply)"; fi
  if [ "$EG_MODE" = shared-edge ] && [ "$HOST_WIDE" = 1 ]; then
    echo " WARNING: this server is SHARED. Firewall, SSH, update and Postgres server settings apply"
    echo " to the WHOLE machine and every app on it. Agree the change with the other app's owner,"
    echo " keep this SSH session open, and test a NEW SSH login before closing it."
  fi
  echo "===================================================================================="
  if [ "$EG_APPLY" = 1 ]; then
    [ "$(id -u)" -eq 0 ] || die "--apply must run as root"
    if [ "$ASSUME_YES" = 0 ]; then
      [ -t 0 ] || die "not a terminal: add --yes to confirm --apply"
      local answer
      read -r -p "Change this server now? Type 'yes' to continue: " answer
      [ "$answer" = yes ] || { echo 'Aborted, nothing changed.'; exit 1; }
    fi
    exec 9>/run/entrygate-provision.lock
    flock -n 9 || die "another provision.sh is running"
  elif [ "$(id -u)" -ne 0 ]; then
    warn "not root: some read-only checks are incomplete"
  fi

  say "preflight: operating system and size"
  local os_id="" os_ver="" os_code=""
  if [ -r /etc/os-release ]; then
    os_id=$(sed -nE 's/^ID="?([^"]*)"?$/\1/p' /etc/os-release)
    os_ver=$(sed -nE 's/^VERSION_ID="?([^"]*)"?$/\1/p' /etc/os-release)
    os_code=$(sed -nE 's/^VERSION_CODENAME="?([^"]*)"?$/\1/p' /etc/os-release)
  fi
  info "OS: ${os_id:-unknown} ${os_ver} (${os_code})"
  case "$os_id:$os_ver" in
    ubuntu:24.04|ubuntu:26.04) ;;
    ubuntu:*|debian:*) warn "untested OS version: the build targets Ubuntu 24.04 LTS (26.04 expected to work)" ;;
    *) if [ "$EG_APPLY" = 1 ]; then die "only Ubuntu/Debian (apt, systemd) are supported"; else warn "unsupported OS"; fi ;;
  esac
  local mem_mb disk_gb
  mem_mb=$(awk '/^MemTotal/{print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 0)
  disk_gb=$(df -Pk / 2>/dev/null | awk 'NR==2{print int($4/1048576)}' || echo 0)
  info "RAM ${mem_mb} MB, free disk on / ${disk_gb} GB"
  [ "${mem_mb:-0}" -ge 1800 ] || warn "less than 2 GB RAM: the API (300 MB cap), Postgres and nginx need ~1.2 GB"
  [ "${disk_gb:-0}" -ge 10 ] || warn "less than 10 GB free on /: photos (~50 KB each), backups and logs need room"
  if [ -z "$(swapon --show 2>/dev/null)" ]; then
    info "no swap (a 1 GB swap file is a cheap safety net on 2 GB; see SERVER_SECURITY.md)"
  fi
  if eg_have docker; then
    warn "docker is installed: published container ports bypass ufw. Check 'docker ps' before relying on the firewall."
  fi

  if [ "$EG_MODE" = shared-edge ]; then
    say "preflight: shared-server safeguards (other apps are never changed)"
    if [ -d /etc/nginx/sites-enabled ]; then
      info "other nginx sites (left untouched): $(find /etc/nginx/sites-enabled -mindepth 1 -maxdepth 1 ! -name entrygate -printf '%f ' 2>/dev/null)"
    fi
    check_edge_include
  else
    say "preflight: dedicated-server checks"
    if [ -d /etc/nginx/sites-enabled ]; then
      local others
      others=$(find /etc/nginx/sites-enabled -mindepth 1 -maxdepth 1 ! -name entrygate ! -name default -printf '%f ' 2>/dev/null || true)
      [ -z "$others" ] || warn "other nginx sites exist ($others): is this really a dedicated server? The catch-all would answer their unknown hosts."
    fi
    local ip
    ip=$(getent ahostsv4 "$EG_DOMAIN" 2>/dev/null | awk 'NR==1{print $1}' || true)
    info "$EG_DOMAIN resolves to: ${ip:-nothing yet} (Let's Encrypt needs it to point here; this host: $(hostname -I 2>/dev/null || true))"
    [ -n "$EG_ADMIN_EMAIL" ] || warn "EG_ADMIN_EMAIL is empty: certbot needs it"
  fi
}

# ======================================================================================== packages
step_packages() {
  say "packages: base tools"
  if ! eg_have apt-get; then warn "apt-get not found: install steps are Debian/Ubuntu only"; return 0; fi
  if [ "$HOST_WIDE" = 1 ]; then
    apt_update_once
    run env DEBIAN_FRONTEND=noninteractive apt-get -y -q -o Dpkg::Options::=--force-confold upgrade
  else
    info "apt upgrade of the whole machine: skipped (machine-wide)"
  fi
  # Small, additive tools the scripts use. python3 = CIDR checks; rclone = off-server copy to R2
  # or another object store.
  install_missing ca-certificates curl gnupg openssl jq rsync logrotate cron python3 iproute2 util-linux
  case "$EG_BACKUP_TARGET" in r2|rclone) install_missing rclone ;; esac
  # age = backup encryption (ADR-052). Post-quantum recipients (age1pq1...) need age >= 1.3, which
  # Ubuntu 24.04 does not ship: then the pinned official release (SHA-256 checked) goes into
  # /usr/local/bin, ahead of any apt copy on PATH. Classic recipients work with the apt package.
  if eg_age_pq_configured; then
    eg_age_install_release || true
  else
    install_missing age
  fi
}

# ========================================================================================= runtime
# Upgrades the installed nodejs package to the newest release apt offers (NodeSource pins it).
# Running processes keep the old Node until restarted: PM2 is told below.
node_upgrade() {
  APT_UPDATED=0; apt_update_once
  run env DEBIAN_FRONTEND=noninteractive apt-get install -y -q --only-upgrade nodejs
  if [ "$EG_APPLY" = 1 ]; then
    info "Node now $(node -v). The API keeps the old Node until PM2 restarts:"
    info "  runuser -l $EG_APP_USER -c 'pm2 update'   (restarts PM2 and its apps; or the next deploy)"
  fi
}

step_runtime() {
  local codename node_major pg_major
  codename=$(sed -nE 's/^VERSION_CODENAME="?([^"]*)"?$/\1/p' /etc/os-release 2>/dev/null || true)
  codename=${codename:-noble}
  node_major=$(eg_node_major)
  if [ "$EG_MODE" = dedicated ]; then
    say "runtime: Node $EG_NODE_MAJOR (NodeSource), PostgreSQL $EG_PG_MAJOR (PGDG), nginx, certbot, PM2 $EG_PM2_VERSION"
    run install -d -m 755 /etc/apt/keyrings
    if [ "$node_major" != "$EG_NODE_MAJOR" ]; then
      info "Node found: ${node_major} (want $EG_NODE_MAJOR)"
      run_sh "curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg"
      printf 'deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_%s.x nodistro main\n' "$EG_NODE_MAJOR" \
        | put_file /etc/apt/sources.list.d/nodesource.list || true
      # Prefer NodeSource's nodejs over the distro's (older) one.
      printf 'Package: nodejs\nPin: origin deb.nodesource.com\nPin-Priority: 600\n' | put_file /etc/apt/preferences.d/nodesource || true
      APT_UPDATED=0; apt_update_once
      run env DEBIAN_FRONTEND=noninteractive apt-get install -y -q nodejs
    elif ! eg_node_ok; then
      # Same major but older than the minimum (it carries security fixes): NodeSource's
      # node_<major>.x always has the newest release of that major.
      info "Node $(node -v) is older than $EG_NODE_MIN_VERSION: upgrading from NodeSource node_${EG_NODE_MAJOR}.x"
      node_upgrade
    else
      info "Node $(node -v) OK (>= $EG_NODE_MIN_VERSION)"
    fi
    if [ "$EG_APPLY" = 1 ] && ! eg_node_ok; then
      die "Node $(eg_node_version) installed; need $EG_NODE_MAJOR.x >= $EG_NODE_MIN_VERSION (apt-cache policy nodejs: has NodeSource published it yet?)"
    fi
    pg_major=$(eg_pg_major)
    if ! dpkg -s "postgresql-$EG_PG_MAJOR" >/dev/null 2>&1; then
      info "PostgreSQL found: ${pg_major} (want $EG_PG_MAJOR)"
      [ "$pg_major" = 0 ] || warn "another PostgreSQL major ($pg_major) runs here: moving data is a manual dump/restore (SERVER_SECURITY.md)"
      run_sh "curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc | gpg --dearmor --yes -o /etc/apt/keyrings/postgresql.gpg"
      printf 'deb [signed-by=/etc/apt/keyrings/postgresql.gpg] https://apt.postgresql.org/pub/repos/apt %s-pgdg main\n' "$codename" \
        | put_file /etc/apt/sources.list.d/pgdg.list || true
      APT_UPDATED=0; apt_update_once
      run env DEBIAN_FRONTEND=noninteractive apt-get install -y -q "postgresql-$EG_PG_MAJOR"
    else
      info "postgresql-$EG_PG_MAJOR installed"
    fi
    install_missing nginx certbot
    if [ "$(pm2 -v 2>/dev/null || true)" != "$EG_PM2_VERSION" ]; then
      run npm install -g --no-fund --no-audit "pm2@$EG_PM2_VERSION"
    else
      info "PM2 $EG_PM2_VERSION installed"
    fi
  else
    say "runtime: shared-edge uses the machine's Node, PM2, PostgreSQL and nginx (never installed here; Node upgraded within its major only with --host-wide)"
    if eg_node_ok; then info "Node $(node -v) OK ($EG_NODE_MAJOR.x >= $EG_NODE_MIN_VERSION)"
    elif [ "$HOST_WIDE" = 1 ] && [ "$node_major" = "$EG_NODE_MAJOR" ] && dpkg -s nodejs >/dev/null 2>&1; then
      # The machine's Node is shared with the other app: upgraded only with --host-wide, and only
      # within the same major (a patch/minor update of an LTS line).
      warn "Node $(node -v) < $EG_NODE_MIN_VERSION: upgrading the machine's nodejs package (machine-wide: the other app runs on it too)"
      node_upgrade
    else
      warn "Node $(eg_node_version) found; Entry Gate needs Node $EG_NODE_MAJOR.x >= $EG_NODE_MIN_VERSION (security release)."
      info "Upgrade it together with the other app's owner (apt-get install --only-upgrade nodejs), or re-run with --host-wide."
    fi
    if eg_have pm2; then info "PM2 $(pm2 -v 2>/dev/null || true) found"; else warn "pm2 not found (the other app normally installs it globally)"; fi
    pg_major=$(eg_pg_major)
    if [ "$pg_major" -ge "$EG_PG_MIN_MAJOR" ]; then info "PostgreSQL $pg_major OK (>= $EG_PG_MIN_MAJOR)"
    else warn "PostgreSQL ${pg_major} found (need >= $EG_PG_MIN_MAJOR)"; fi
    if eg_have nginx; then info "nginx $(nginx_version) found"; else warn "nginx not found"; fi
    if [ "$EG_APPLY" = 1 ]; then
      if ! eg_node_ok || ! eg_have pm2 || ! eg_have nginx || [ "$pg_major" -lt "$EG_PG_MIN_MAJOR" ]; then
        die "shared-edge needs the machine's runtime (see above). On a fresh machine use EG_MODE=dedicated."
      fi
    fi
  fi
}

# =========================================================================================== users
step_users() {
  say "users: '$EG_APP_USER', folders and permissions (B14)"
  if id "$EG_APP_USER" >/dev/null 2>&1; then info "user $EG_APP_USER exists"
  else run useradd --create-home --shell /bin/bash "$EG_APP_USER"; fi
  # No password login for the service user (reached with runuser only).
  run passwd -l "$EG_APP_USER"
  if [ "$(stat -c %U "$EG_BASE" 2>/dev/null || echo none)" = "$EG_APP_USER" ]; then
    info "B14: $EG_BASE is owned by $EG_APP_USER (old layout): code ownership moves to root"
  fi
  # B14 layout: code and secrets are root-owned; the app user can read them but not change them.
  run install -d -o root -g root -m 755 "$EG_BASE" "$EG_BASE/releases"
  run install -d -o root -g "$EG_APP_USER" -m 750 "$EG_SHARED"
  run install -d -o root -g "$EG_APP_USER" -m 710 "$EG_DATA"
  # Photos and audit archive files: the only places the API writes (never served by nginx).
  run install -d -o "$EG_APP_USER" -g "$EG_APP_USER" -m 700 "$EG_UPLOADS" "$EG_AUDIT_ARCHIVE"
  run install -d -o root -g root -m 700 "$EG_BACKUP_DIR" "$EG_ETC"
  run install -d -o root -g root -m 755 "$EG_LIB"
  if [ "$EG_MODE" = dedicated ]; then run install -d -o root -g root -m 755 "$EG_ACME_ROOT"; fi
  if [ -L "$EG_BASE/current" ]; then run chown -h root:root "$EG_BASE/current"; fi
  if [ -f "$EG_BASE/previous-release" ]; then run chown root:root "$EG_BASE/previous-release"; fi
  local rel
  for rel in "$EG_BASE"/releases/*/; do
    [ -d "$rel" ] || continue
    if [ "$(stat -c %U "$rel")" != root ]; then
      if [ "$EG_APPLY" = 1 ]; then eg_lock_release "${rel%/}"; info "locked ${rel%/}"
      else info "[dry-run] would lock release ${rel%/} (root:$EG_APP_USER, read-only for the app)"; fi
    fi
  done
}

# ======================================================================================== postgres
step_postgres() {
  say "postgres: server settings and access rules (B5, B9)"
  if ! eg_have psql || [ "$(eg_pg_major)" = 0 ]; then
    if [ "$EG_APPLY" = 1 ]; then die "PostgreSQL is not running"; fi
    warn "PostgreSQL not running / not installed yet: checks skipped (dry run)"; return 0
  fi
  local current hba
  current=$(eg_psql -At <<'SQL' || true
select name || '=' || setting from pg_settings
 where name in ('listen_addresses','password_encryption','shared_buffers','max_connections') order by 1;
SQL
)
  printf '%s\n' "$current" | sed 's/^/    now: /'
  # pg_hba: no 'trust' for network connections, scram (not md5), no wide-open addresses.
  hba=$(eg_psql -At -F ' | ' <<'SQL' || true
select type, array_to_string(database, ','), array_to_string(user_name, ','), coalesce(address, ''), auth_method
  from pg_hba_file_rules where error is null order by line_number;
SQL
)
  printf '%s\n' "$hba" | sed 's/^/    pg_hba: /'
  if grep -qE '^host.*\| trust$' <<<"$hba"; then
    warn "pg_hba.conf has 'trust' for network connections: anyone reaching the port logs in without a password"
  fi
  if grep -qE '^host.*\| md5$' <<<"$hba"; then
    warn "pg_hba.conf uses md5 for some network connections: prefer scram-sha-256"
  fi
  if grep -qE '^host.*\| (0\.0\.0\.0/0|::/0|all) \|' <<<"$hba"; then
    warn "pg_hba.conf accepts network logins from ANY address: keep listen_addresses = localhost"
  fi
  if ! grep -qxE "listen_addresses=(localhost|127\.0\.0\.1|::1)(, ?(localhost|127\.0\.0\.1|::1))*" <<<"$current"; then
    warn "listen_addresses is not loopback-only (B5)"
  fi

  if [ "$HOST_WIDE" = 0 ]; then
    info "server settings: not changed (machine-wide: they affect every database on this server)"
    return 0
  fi
  local sql="alter system set listen_addresses = 'localhost';
alter system set password_encryption = 'scram-sha-256';"
  if [ "$EG_MODE" = dedicated ]; then
    # Sized for 2 GB shared with nginx and one ~300 MB API process (server.env EG_PG_*).
    sql+="
alter system set shared_buffers = '$EG_PG_SHARED_BUFFERS';
alter system set effective_cache_size = '$EG_PG_EFFECTIVE_CACHE_SIZE';
alter system set work_mem = '$EG_PG_WORK_MEM';
alter system set max_connections = $EG_PG_MAX_CONNECTIONS;
alter system set maintenance_work_mem = '64MB';
alter system set log_min_duration_statement = '2s';"
  else
    info "shared server: only loopback listening and scram are enforced (memory stays as the other owner set it)"
  fi
  if [ "$EG_APPLY" = 1 ]; then
    eg_psql <<<"$sql"
    eg_psql <<<"select pg_reload_conf();" >/dev/null
    local pending
    pending=$(eg_psql -At <<<"select coalesce(string_agg(name, ','), '') from pg_settings where pending_restart;")
    if [ -n "$pending" ]; then
      info "restart needed for: $pending"
      systemctl restart postgresql
      info "PostgreSQL restarted"
    fi
  else
    printf '%s\n' "$sql" | sed 's/^/    [dry-run] would run: /'
    info "[dry-run] then pg_reload_conf(); restart PostgreSQL only if a setting needs it"
  fi
}

# ======================================================================================== database
step_database() {
  say "database: roles, '$EG_DB_NAME', grants, limits and secrets"
  if ! eg_have psql || [ "$(eg_pg_major)" = 0 ]; then
    if [ "$EG_APPLY" = 1 ]; then die "PostgreSQL is not running"; fi
    warn "PostgreSQL not running yet: database steps skipped (dry run)"; return 0
  fi
  local app_url owner_url app_pw="" owner_pw="" new_api_env=0 new_migrate_env=0
  app_url=$(eg_env_get "$EG_API_ENV" DATABASE_URL)
  owner_url=$(eg_env_get "$EG_MIGRATE_ENV" MIGRATION_DATABASE_URL)
  # Passwords come from the existing secret files (re-runs, or files carried over from the old
  # server, SERVER_SECURITY.md "Move to a new server"); otherwise new random ones are generated.
  if [ -f "$EG_API_ENV" ]; then
    [ -n "$app_url" ] || die "$EG_API_ENV exists but has no DATABASE_URL"
    app_pw=$(eg_url_password "$app_url")
    [ "$(eg_url_user "$app_url")" = "$EG_APP_ROLE" ] || warn "api.env DATABASE_URL user is not $EG_APP_ROLE"
    [ "$(eg_url_db "$app_url")" = "$EG_DB_NAME" ] || warn "api.env DATABASE_URL database is not $EG_DB_NAME (EG_DB_NAME): make them match"
  else
    new_api_env=1; app_pw=$(openssl rand -hex 24)
  fi
  if [ -f "$EG_MIGRATE_ENV" ]; then
    [ -n "$owner_url" ] || die "$EG_MIGRATE_ENV exists but has no MIGRATION_DATABASE_URL"
    owner_pw=$(eg_url_password "$owner_url")
  else
    new_migrate_env=1; owner_pw=$(openssl rand -hex 24)
  fi
  { [ -n "$app_pw" ] && [ -n "$owner_pw" ]; } || die "could not read the role passwords from the secret files"

  local role pw
  for role in "$EG_OWNER_ROLE" "$EG_APP_ROLE"; do
    if [ "$role" = "$EG_OWNER_ROLE" ]; then pw=$owner_pw; else pw=$app_pw; fi
    if [ "$(eg_psql -At <<<"select 1 from pg_roles where rolname = '$role'")" = 1 ]; then
      if [ "$EG_APPLY" = 1 ]; then
        eg_psql <<<"alter role $role with login nosuperuser nocreatedb nocreaterole password '$pw';"
        info "role $role: password set from the secret file"
      else info "[dry-run] role $role exists: would (re)set its password from the secret file"; fi
    else
      if [ "$EG_APPLY" = 1 ]; then
        eg_psql <<<"create role $role with login nosuperuser nocreatedb nocreaterole password '$pw';"
        info "role $role created"
      else info "[dry-run] would create role $role (password from the secret file, or a new random one)"; fi
    fi
  done
  if [ "$(eg_psql -At <<<"select 1 from pg_database where datname = '$EG_DB_NAME'")" = 1 ]; then
    info "database $EG_DB_NAME exists"
  else
    run runuser -u postgres -- createdb -O "$EG_OWNER_ROLE" -E UTF8 -T template0 "$EG_DB_NAME"
  fi
  if [ "$EG_APPLY" = 1 ]; then
    eg_pg_apply_db_grants "$EG_DB_NAME"; info "grants, UTC and B9 timeouts ($EG_DB_STATEMENT_TIMEOUT) applied"
  else info "[dry-run] would apply grants, UTC default and B9 timeouts ($EG_DB_STATEMENT_TIMEOUT) to $EG_DB_NAME"; fi

  # ---- secrets (never overwritten; SERVER_SECURITY.md "Secrets" before changing any) ----
  if [ "$new_api_env" = 1 ]; then
    if [ "$EG_APPLY" = 1 ]; then
      ( umask 027; cat > "$EG_API_ENV" <<EOF
# Entry Gate runtime environment (generated by provision.sh). root:$EG_APP_USER 640: the API reads it
# and cannot change it. Which values may be rotated and what breaks: docs/SERVER_SECURITY.md "Secrets".
NODE_ENV=production
API_HOST=127.0.0.1
API_PORT=$EG_API_PORT
WEB_ORIGIN=https://$EG_DOMAIN
PUBLIC_WEB_URL=https://$EG_DOMAIN
DATABASE_URL=postgresql://$EG_APP_ROLE:$app_pw@localhost:5432/$EG_DB_NAME
DB_POOL_MAX=$EG_DB_POOL_MAX
JWT_ACCESS_SECRET=$(openssl rand -hex 32)
JWT_REFRESH_SECRET=$(openssl rand -hex 32)
# HMAC for ID numbers: NEVER change after go-live (breaks watchlist and repeat-visitor matching).
ID_HASH_KEY=$(openssl rand -hex 32)
# Encrypts stored channel secrets and derives the audit-archive signing key: carry it over, never lose it.
CONFIG_ENCRYPTION_KEY=$(openssl rand -hex 32)
UPLOAD_DIR=$EG_UPLOADS
AUDIT_ARCHIVE_DIR=$EG_AUDIT_ARCHIVE
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=${EG_ADMIN_EMAIL:+mailto:$EG_ADMIN_EMAIL}
EOF
      )
      info "wrote $EG_API_ENV (new secrets)"
    else
      info "[dry-run] would write $EG_API_ENV with new random secrets (never overwritten later)"
    fi
  else
    info "$EG_API_ENV exists: kept as is"
    local origin; origin=$(eg_env_get "$EG_API_ENV" WEB_ORIGIN)
    [ "$origin" = "https://$EG_DOMAIN" ] || warn "api.env WEB_ORIGIN is '$origin', not https://$EG_DOMAIN: update WEB_ORIGIN and PUBLIC_WEB_URL (domain change?)"
    if ! grep -q '^AUDIT_ARCHIVE_DIR=' "$EG_API_ENV"; then
      # Older files predate the archive job; without it the archive would land inside a release.
      run_sh "echo 'AUDIT_ARCHIVE_DIR=$EG_AUDIT_ARCHIVE' >> '$EG_API_ENV'"
    fi
  fi
  if [ "$new_migrate_env" = 1 ]; then
    # Owner credentials: root-only. deploy.sh reads them over ssh to migrate through a tunnel; the
    # API user can't, so a compromised API can't get schema-owner rights (ADR-009).
    if [ "$EG_APPLY" = 1 ]; then
      ( umask 077; echo "MIGRATION_DATABASE_URL=postgresql://$EG_OWNER_ROLE:$owner_pw@localhost:5432/$EG_DB_NAME" > "$EG_MIGRATE_ENV" )
      info "wrote $EG_MIGRATE_ENV"
    else info "[dry-run] would write $EG_MIGRATE_ENV (root only)"; fi
  fi
  # B14: the API reads its env file but cannot change it (no NODE_OPTIONS injection on restart).
  if [ -f "$EG_API_ENV" ] || [ "$EG_APPLY" = 0 ]; then run chown "root:$EG_APP_USER" "$EG_API_ENV"; run chmod 640 "$EG_API_ENV"; fi
  if [ -f "$EG_MIGRATE_ENV" ] || [ "$EG_APPLY" = 0 ]; then run chown root:root "$EG_MIGRATE_ENV"; run chmod 600 "$EG_MIGRATE_ENV"; fi
  app_pw=""; owner_pw=""
}

# ============================================================================================= pm2
step_pm2() {
  say "pm2: boot service pm2-$EG_APP_USER (own PM2 daemon, separate from any other app)"
  if ! eg_have pm2; then
    if [ "$EG_APPLY" = 1 ]; then die "pm2 not found"; fi
    warn "pm2 not installed yet (dry run)"; return 0
  fi
  if [ -f "/etc/systemd/system/pm2-$EG_APP_USER.service" ]; then info "pm2-$EG_APP_USER.service exists"
  else
    run env PATH="$PATH:$(dirname "$(command -v node)")" "$(command -v pm2)" startup systemd -u "$EG_APP_USER" --hp "/home/$EG_APP_USER"
  fi
}

# ======================================================================================= logrotate
step_logrotate() {
  say "logrotate: PM2 and backup logs (B13), nginx logs check"
  # System logrotate instead of the pm2-logrotate module: no extra Node process (~40-60 MB) on a
  # 2 GB machine. copytruncate because PM2 keeps the files open.
  # su root <group of /var/log>: Ubuntu's /var/log is root:syslog 775, and logrotate skips files in a
  # group-writable directory unless told which user/group rotates them.
  put_file /etc/logrotate.d/entrygate <<EOF || true
# Entry Gate (deploy/vps/provision.sh, SECURITY_PLAN B13). A full disk stops Postgres for every app.
/home/$EG_APP_USER/.pm2/logs/*.log /home/$EG_APP_USER/.pm2/pm2.log {
    su $EG_APP_USER $EG_APP_USER
    daily
    maxsize 10M
    rotate 14
    missingok
    notifempty
    compress
    delaycompress
    copytruncate
}
/var/log/entrygate-backup.log /var/log/entrygate-provision.log {
    su root $(stat -c %G /var/log)
    monthly
    rotate 12
    missingok
    notifempty
    compress
}
EOF
  if [ -f /etc/logrotate.d/nginx ] && grep -q '/var/log/nginx/\*\.log' /etc/logrotate.d/nginx; then
    info "nginx logs (entrygate.*.log included) are rotated by /etc/logrotate.d/nginx"
  else
    warn "/etc/logrotate.d/nginx missing or not covering /var/log/nginx/*.log: nginx logs may fill the disk"
  fi
  if systemctl is-enabled logrotate.timer >/dev/null 2>&1 || [ -x /etc/cron.daily/logrotate ]; then
    info "logrotate runs daily"
  else
    warn "logrotate timer/cron not found"
  fi
}

# =========================================================================================== nginx
NGX_MANAGED="/etc/nginx/conf.d/entrygate-limits.conf /etc/nginx/snippets/entrygate-headers.conf /etc/nginx/snippets/entrygate-proxy.conf /etc/nginx/sites-available/entrygate"

# Installs rendered files from DIR, tests, reloads; restores the previous files if nginx -t fails.
install_nginx_files() { # dir
  local dir=$1 bk f
  bk=/root/nginx-backup-entrygate-$(date +%Y%m%d-%H%M%S)
  mkdir -p "$bk"
  for f in $NGX_MANAGED; do if [ -f "$f" ]; then cp -a "$f" "$bk/"; fi; done
  install -d -m 755 /etc/nginx/snippets /etc/nginx/conf.d /etc/nginx/sites-available /etc/nginx/sites-enabled
  install -m 644 "$dir/entrygate-limits.conf" /etc/nginx/conf.d/entrygate-limits.conf
  install -m 644 "$dir/entrygate-headers.conf" /etc/nginx/snippets/entrygate-headers.conf
  install -m 644 "$dir/entrygate-proxy.conf" /etc/nginx/snippets/entrygate-proxy.conf
  install -m 644 "$dir/entrygate-site.conf" /etc/nginx/sites-available/entrygate
  [ -f "$EG_NGINX_DENY" ] || install -m 644 "$dir/entrygate-deny.conf" "$EG_NGINX_DENY"
  ln -sfn /etc/nginx/sites-available/entrygate /etc/nginx/sites-enabled/entrygate
  if nginx -t 2>/dev/null; then
    systemctl reload nginx 2>/dev/null || systemctl restart nginx
    info "nginx reloaded (previous files in $bk)"
  else
    nginx -t || true
    warn "nginx -t failed: restoring the previous entrygate files from $bk"
    for f in $NGX_MANAGED; do
      if [ -f "$bk/$(basename "$f")" ]; then cp -a "$bk/$(basename "$f")" "$f"; else rm -f "$f"; fi
    done
    [ -f /etc/nginx/sites-available/entrygate ] || rm -f /etc/nginx/sites-enabled/entrygate
    if nginx -t 2>/dev/null; then systemctl reload nginx; fi
    die "nginx configuration rejected; the previous entrygate files are back"
  fi
}

step_nginx() {
  say "nginx: site, limits, headers, real IP, TLS in dedicated mode (B1-B4, B7, B8)"
  local tmp has_cert=0 cert=/etc/letsencrypt/live/$EG_DOMAIN/fullchain.pem
  tmp=$(mktemp -d)
  if [ -f "$cert" ] || [ "$EG_MODE" = shared-edge ]; then has_cert=1; fi
  [ "$EG_MODE" = shared-edge ] && check_edge_include
  render_nginx "$tmp" "$has_cert"
  if [ "$EG_APPLY" = 0 ]; then
    info "[dry-run] rendered for nginx $(nginx_version); would install conf.d/entrygate-limits.conf,"
    info "  snippets/entrygate-{headers,proxy,deny}.conf, sites-available/entrygate, then nginx -t + reload"
    info "  (review the files: bash provision.sh --render-nginx /tmp/eg-nginx)"
    eg_have nginx || warn "nginx not installed yet: 'nginx -t' runs on --apply"
    if [ "$EG_MODE" = dedicated ]; then
      if [ "$has_cert" = 1 ]; then info "certificate present: $cert"
      else info "[dry-run] no certificate yet: would serve the ACME bootstrap, run certbot (webroot), then install the full site"; fi
      if [ -e /etc/nginx/sites-enabled/default ]; then info "[dry-run] would disable the distro 'default' site (the catch-all replaces it)"; fi
    fi
    rm -rf "$tmp"; return 0
  fi
  eg_have nginx || die "nginx is not installed"
  if [ "$EG_MODE" = dedicated ]; then
    install -d -m 755 "$EG_ACME_ROOT"
    if [ -e /etc/nginx/sites-enabled/default ]; then
      mkdir -p /root/nginx-backup-entrygate-default
      cp -a /etc/nginx/sites-enabled/default /root/nginx-backup-entrygate-default/ 2>/dev/null || true
      rm -f /etc/nginx/sites-enabled/default
      info "disabled the distro default site (the catch-all answers unknown hosts)"
    fi
  fi
  install_nginx_files "$tmp"
  if [ "$EG_MODE" = dedicated ] && [ "$has_cert" = 0 ]; then
    say "nginx: requesting the Let's Encrypt certificate for $EG_DOMAIN (webroot)"
    certbot certonly --webroot -w "$EG_ACME_ROOT" -d "$EG_DOMAIN" --email "$EG_ADMIN_EMAIL" \
      --agree-tos --no-eff-email --non-interactive --key-type ecdsa \
      || die "certbot failed: check that $EG_DOMAIN points to this server and port 80 is open"
    render_nginx "$tmp" 1
    install_nginx_files "$tmp"
  fi
  if [ "$EG_MODE" = dedicated ]; then
    put_file /etc/letsencrypt/renewal-hooks/deploy/entrygate-nginx-reload 755 <<'EOF' || true
#!/bin/sh
# Entry Gate (provision.sh): load a renewed certificate. Runs after every successful renewal.
nginx -t -q && systemctl reload nginx
EOF
    if systemctl is-active certbot.timer >/dev/null 2>&1; then info "certbot.timer active (renewals)"
    else warn "certbot.timer not active: renewals will not run (systemctl enable --now certbot.timer)"; fi
  fi
  rm -rf "$tmp"
}

# ======================================================================================== firewall
step_firewall() {
  say "firewall (ufw, B5)"
  if ! eg_have ufw; then install_missing ufw; fi
  if eg_have ufw; then ufw status verbose 2>/dev/null | sed 's/^/    now: /' || true; fi
  local ports="$EG_SSH_PORT" live p c client
  live=$(sshd -T 2>/dev/null | awk '/^port /{print $2}' | sort -u | tr '\n' ' ' || true)
  for p in $live; do [[ " $ports " == *" $p "* ]] || ports+=" $p"; done
  if [ -n "$live" ] && [ "$live" != "$EG_SSH_PORT " ]; then warn "sshd listens on '$live' but EG_SSH_PORT=$EG_SSH_PORT: all stay open"; fi
  run ufw default deny incoming
  run ufw default allow outgoing
  # Who is connected over SSH right now (SSH_CLIENT is often dropped by sudo): every open SSH
  # session's peer address. The allow-list is applied only if at least one of them stays allowed.
  local peers="" inside=0 a
  client=${SSH_CLIENT:-}; client=${client%% *}; [ -n "$client" ] && peers=$client
  for p in $ports; do
    for a in $(ss -Htn state established "( sport = :$p )" 2>/dev/null | awk '{print $4}'); do
      a=${a%:*}; a=${a#[}; a=${a%]}; a=${a#::ffff:}; peers+=" $a"
    done
  done
  for a in $peers; do if eg_ip_in_cidrs "$a" "$EG_ADMIN_SSH_CIDRS"; then inside=1; fi; done
  if [ -n "$EG_ADMIN_SSH_CIDRS" ] && [ -n "${peers// /}" ] && [ "$inside" = 0 ]; then
    warn "no open SSH session ($peers) is inside EG_ADMIN_SSH_CIDRS: the SSH allow-list is NOT applied (lock-out)"
    for p in $ports; do run ufw limit "$p/tcp" comment 'ssh (rate-limited)'; done
  elif [ -n "$EG_ADMIN_SSH_CIDRS" ]; then
    for p in $ports; do
      for c in $EG_ADMIN_SSH_CIDRS; do run ufw limit from "$c" to any port "$p" proto tcp comment 'ssh admin'; done
      # Remove the open-to-all rule an earlier run may have added (no error if absent).
      if [ "$EG_APPLY" = 1 ]; then ufw delete limit "$p/tcp" >/dev/null 2>&1 || true
      else info "[dry-run] would remove 'limit $p/tcp' (open to all) if present"; fi
    done
  else
    # `limit`: more than 6 new connections in 30 s from one address are dropped.
    for p in $ports; do run ufw limit "$p/tcp" comment 'ssh (rate-limited)'; done
  fi
  if [ "$EG_MODE" = dedicated ]; then
    run ufw allow 80/tcp comment 'http: ACME + redirect'
    run ufw allow 443/tcp comment 'https'
  else
    for p in $EG_EDGE_PORTS; do
      if [ "$EG_EDGE_ONLY_FIREWALL" = yes ]; then
        for c in $EG_TRUSTED_PROXY_CIDRS; do run ufw allow from "$c" to any port "$p" proto tcp comment 'edge proxy -> nginx'; done
      else
        run ufw allow "$p/tcp" comment 'nginx (edge forwards here)'
      fi
    done
  fi
  for p in $EG_FIREWALL_EXTRA_PORTS; do run ufw allow "$p" comment 'extra (server.env)'; done
  run ufw --force enable
}

# ============================================================================================= ssh
step_ssh() {
  say "ssh: keys only, root by key only (B6)"
  local dropin=/etc/ssh/sshd_config.d/10-entrygate-hardening.conf extra=""
  if eg_have sshd; then
    sshd -T 2>/dev/null | grep -E '^(passwordauthentication|kbdinteractiveauthentication|permitrootlogin|maxauthtries|logingracetime|x11forwarding|allowtcpforwarding) ' | sed 's/^/    now: /' || true
  fi
  if [ ! -s /root/.ssh/authorized_keys ]; then
    warn "/root/.ssh/authorized_keys is empty or missing: refusing to disable password login (lock-out)"; return 0
  fi
  if ! grep -qE '^\s*Include\s+/etc/ssh/sshd_config\.d/\*\.conf' /etc/ssh/sshd_config 2>/dev/null; then
    warn "/etc/ssh/sshd_config does not include sshd_config.d/*.conf: add the settings by hand"; return 0
  fi
  if [ "$EG_MODE" = dedicated ]; then
    # deploy.sh needs only local forwarding (-L, the Postgres tunnel). Shared servers keep the
    # distro default because the other app's tooling may need more.
    extra=$'AllowTcpForwarding local\nAllowAgentForwarding no'
  fi
  # The first value sshd reads wins, and sshd_config.d files are read in name order before the
  # rest of sshd_config: "10-" comes before e.g. cloud-init's 50-cloud-init.conf.
  if put_file "$dropin" <<EOF
# Entry Gate host hardening (deploy/vps/provision.sh, SECURITY_PLAN B6). Remove to undo.
PasswordAuthentication no
KbdInteractiveAuthentication no
# deploy.sh logs in as root with a key; that keeps working.
PermitRootLogin prohibit-password
MaxAuthTries 3
LoginGraceTime 20
X11Forwarding no
ClientAliveInterval 300
ClientAliveCountMax 2
$extra
EOF
  then
    if [ "$EG_APPLY" = 1 ]; then
      if sshd -t; then
        systemctl reload ssh 2>/dev/null || systemctl reload sshd
        info "sshd reloaded. NOW open a NEW ssh session to check you can still log in."
      else
        rm -f "$dropin"; warn "sshd -t failed: the drop-in was removed, sshd was not reloaded"
      fi
    else
      info "[dry-run] would run: sshd -t && systemctl reload ssh"
    fi
  fi
}

# ======================================================================================== fail2ban
step_fail2ban() {
  say "fail2ban: sshd jail (B6), entrygate-nginx-limit-req jail (B10)"
  local ssh_jail=0 nginx_jail=0 nginx_action="" ignore ssh_ports live f2b_changed=0
  if [ "$HOST_WIDE" = 1 ]; then ssh_jail=1; install_missing fail2ban
  elif ! eg_have fail2ban-client; then
    info "skipped: fail2ban is not installed and installing it is machine-wide (--host-wide)"; return 0
  else
    info "fail2ban already installed: only the entrygate nginx jail is managed (sshd jail is machine-wide)"
  fi
  ignore=$(echo "127.0.0.1/8 ::1 $EG_OFFICE_CIDRS $EG_ADMIN_SSH_CIDRS $EG_TRUSTED_PROXY_CIDRS" | tr -s ' ')
  # Where to ban nginx offenders. Behind an edge proxy every packet comes from the proxy, so a
  # firewall ban does nothing (or, with an unknown proxy, bans everybody): ban inside nginx instead
  # (a 'deny' line for this site only). With direct clients the firewall drops them early.
  if [ "$EG_MODE" = shared-edge ] || [ -n "$EG_TRUSTED_PROXY_CIDRS" ]; then
    if [ -n "$EG_TRUSTED_PROXY_CIDRS" ]; then nginx_jail=1; nginx_action="entrygate-nginx-deny"
    else
      warn "B10: nginx jail NOT enabled: the edge proxy's addresses are unknown (EG_TRUSTED_PROXY_CIDRS empty),"
      warn "     so fail2ban could ban the proxy itself and with it every visitor."
    fi
  else
    nginx_jail=1; nginx_action='%(banaction)s[name=entrygate-nginx, port="http,https", protocol=tcp]'
  fi
  if [ "$EG_APPLY" = 1 ] && [ ! -f "$EG_NGINX_ERROR_LOG" ]; then
    # fail2ban refuses to start a jail whose log file is missing.
    install -d -m 755 /var/log/nginx; touch "$EG_NGINX_ERROR_LOG"
  fi
  put_file /etc/fail2ban/action.d/entrygate-nginx-deny.conf <<EOF && f2b_changed=1
# Entry Gate (provision.sh, SECURITY_PLAN B10): ban by adding 'deny <ip>;' to a file the entrygate
# nginx site includes, then reload nginx. Affects ONLY the entrygate site.
[Definition]
actionstart = touch <denyfile>
actionstop = <actionflush>
actionflush = echo '# fail2ban entrygate-nginx-limit-req bans' > <denyfile>; nginx -t -q && systemctl reload nginx
actioncheck =
actionban = grep -qxF 'deny <ip>;' <denyfile> || echo 'deny <ip>;' >> <denyfile>; nginx -t -q && systemctl reload nginx
actionunban = grep -vxF 'deny <ip>;' <denyfile> > <denyfile>.tmp; cat <denyfile>.tmp > <denyfile>; rm -f <denyfile>.tmp; nginx -t -q && systemctl reload nginx

[Init]
denyfile = $EG_NGINX_DENY
EOF
  ssh_ports=$EG_SSH_PORT
  live=$(sshd -T 2>/dev/null | awk '/^port /{print $2}' | sort -u | paste -sd, - || true)
  [ -n "$live" ] && ssh_ports=$live
  local sshd_section="" action_line=""
  if [ "$ssh_jail" = 1 ]; then
    sshd_section="[sshd]
enabled  = true
port     = $ssh_ports
backend  = systemd
maxretry = $EG_F2B_SSH_MAXRETRY
findtime = $EG_F2B_FINDTIME
bantime  = $EG_F2B_BANTIME
ignoreip = $ignore
"
  fi
  [ -n "$nginx_action" ] && action_line="action   = $nginx_action"
  put_file /etc/fail2ban/jail.d/entrygate.local <<EOF && f2b_changed=1
# Entry Gate (deploy/vps/provision.sh, SECURITY_PLAN B6 + B10). Remove to undo.
$sshd_section
# nginx answered 429 (limit_req) to one address too often: a script, not a person.
[entrygate-nginx-limit-req]
enabled  = $([ "$nginx_jail" = 1 ] && echo true || echo false)
filter   = nginx-limit-req
logpath  = $EG_NGINX_ERROR_LOG
backend  = auto
maxretry = $EG_F2B_NGINX_MAXRETRY
findtime = $EG_F2B_FINDTIME
bantime  = $EG_F2B_BANTIME
ignoreip = $ignore
$action_line
EOF
  # harden-server.sh (before provision.sh existed) wrote the sshd jail to its own file.
  if [ -f /etc/fail2ban/jail.d/entrygate-sshd.local ]; then run rm -f /etc/fail2ban/jail.d/entrygate-sshd.local; f2b_changed=1; fi
  if [ "$EG_APPLY" = 1 ]; then
    systemctl enable --now fail2ban >/dev/null 2>&1 || true
    if [ "$f2b_changed" = 1 ]; then systemctl restart fail2ban; sleep 2; fi
    fail2ban-client status 2>/dev/null | sed 's/^/    /' || warn "fail2ban is not running"
  else
    info "[dry-run] would run: systemctl enable --now fail2ban; systemctl restart fail2ban (if a file changed)"
  fi
}

# ======================================================================================== upgrades
step_upgrades() {
  say "upgrades: unattended security updates (B11)"
  install_missing unattended-upgrades
  local reboot=false
  if [ "$EG_AUTO_REBOOT" = yes ]; then
    if [ "$EG_MODE" = dedicated ]; then reboot=true
    else warn "EG_AUTO_REBOOT=yes ignored on a shared server (reboots are planned with the other owner)"; fi
  fi
  put_file /etc/apt/apt.conf.d/20auto-upgrades <<'EOF' || true
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
  # The distro's 50unattended-upgrades limits origins to the security pocket; this file (read
  # after it) only sets the reboot policy.
  put_file /etc/apt/apt.conf.d/52entrygate-unattended-upgrades <<EOF || true
// Entry Gate (provision.sh, SECURITY_PLAN B11). Reboot policy: server.env EG_AUTO_REBOOT.
Unattended-Upgrade::Automatic-Reboot "$reboot";
Unattended-Upgrade::Automatic-Reboot-Time "$EG_AUTO_REBOOT_TIME";
Unattended-Upgrade::Remove-Unused-Dependencies "false";
EOF
  run systemctl enable --now unattended-upgrades
}

# ========================================================================================= backups
step_backups() {
  say "backups: tools, server.env, cron (B12)"
  run install -d -o root -g root -m 755 "$EG_LIB"
  run install -m 644 "$HERE/lib/common.sh" "$EG_LIB/common.sh"
  run install -m 644 "$HERE/verify-audit-chain.mjs" "$EG_LIB/verify-audit-chain.mjs"
  run install -m 755 "$HERE/backup.sh" /usr/local/bin/entrygate-backup
  run install -m 755 "$HERE/restore.sh" /usr/local/bin/entrygate-restore
  run install -m 755 "$HERE/verify-server.sh" /usr/local/bin/entrygate-verify
  if [ -f "$EG_CONFIG_FILE" ]; then
    if [ "$(readlink -f "$EG_CONFIG_FILE")" != "$EG_SERVER_ENV" ]; then
      run install -d -o root -g root -m 700 "$EG_ETC"
      run install -o root -g root -m 600 "$EG_CONFIG_FILE" "$EG_SERVER_ENV"
    else info "$EG_SERVER_ENV is the config in use"; fi
  else
    warn "no server.env: create $EG_SERVER_ENV from server.env.example (the backup cron reads it)"
  fi
  if [ -f "$EG_BACKUP_SECRETS" ]; then
    run chown root:root "$EG_BACKUP_SECRETS"; run chmod 600 "$EG_BACKUP_SECRETS"
  fi
  put_file /etc/cron.d/entrygate-backup <<EOF || true
# Entry Gate nightly backup (provision.sh, SECURITY_PLAN B12). Schedule: server.env EG_BACKUP_CRON.
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
$EG_BACKUP_CRON root /usr/local/bin/entrygate-backup >> /var/log/entrygate-backup.log 2>&1
EOF
  if [ -z "$EG_BACKUP_AGE_RECIPIENTS" ]; then
    warn "B12: EG_BACKUP_AGE_RECIPIENTS is empty: backups are NOT encrypted and are NOT copied off the server."
    warn "     Losing this disk loses the data AND the backups (SERVER_SECURITY.md 'Backups')."
  fi
  case "$EG_BACKUP_TARGET" in
    none) warn "B12: EG_BACKUP_TARGET=none: no off-server copy" ;;
    r2)
      if [ -z "$EG_R2_ACCESS_KEY_ID" ] || [ -z "$EG_R2_SECRET_ACCESS_KEY" ]; then
        warn "B12: R2 keys missing: put EG_R2_ACCESS_KEY_ID / EG_R2_SECRET_ACCESS_KEY in $EG_BACKUP_SECRETS (root 600)"
      fi
      info "off-server copy: Cloudflare R2 bucket $EG_R2_BUCKET (daily $EG_BACKUP_KEEP_DAILY / weekly $EG_BACKUP_KEEP_WEEKLY / monthly $EG_BACKUP_KEEP_MONTHLY)"
      if [ "$EG_APPLY" = 1 ] && [ -n "$EG_R2_SECRET_ACCESS_KEY" ] && eg_have rclone; then
        eg_remote_setup
        if rclone lsf --max-depth 1 "$EG_REMOTE_BASE/" >/dev/null 2>&1; then info "R2 bucket reachable with the configured key"
        else warn "B12: cannot list $EG_R2_BUCKET with the configured key (check account id, key, bucket name)"; fi
      fi ;;
    rclone)
      [ -f /root/.config/rclone/rclone.conf ] || warn "B12: /root/.config/rclone/rclone.conf missing (run 'rclone config')"
      info "off-server copy: rclone to $EG_BACKUP_RCLONE_REMOTE" ;;
    rsync)
      [ -f "$EG_BACKUP_RSYNC_SSH_KEY" ] || warn "B12: rsync key $EG_BACKUP_RSYNC_SSH_KEY missing (ssh-keygen -t ed25519 -N '' -f $EG_BACKUP_RSYNC_SSH_KEY)"
      info "off-server copy: rsync to $EG_BACKUP_RSYNC_DEST" ;;
  esac
}

# ========================================================================================== alerts
# Telegram alerts through the standalone server-notify tool (deploy/server-notify, reusable by any
# project): installs it, then adds only this app's pieces (watch.d/entrygate.conf, checks.d/entrygate).
# The bot token and chat id are server-wide (/etc/server-notify), set once by the owner.
step_alerts() {
  say "alerts: server-notify (Telegram), app checks, daily backup report"
  if [ "$EG_NOTIFY" != telegram ]; then info "EG_NOTIFY=$EG_NOTIFY: no alerts (set EG_NOTIFY=telegram in server.env)"; return 0; fi
  local tool=$HERE/../server-notify
  [ -f "$tool/install.sh" ] || { warn "deploy/server-notify not found next to deploy/vps (copy both folders to the server)"; return 0; }
  run bash "$tool/install.sh"
  run install -o root -g root -m 755 "$HERE/notify-check.sh" /etc/server-notify/checks.d/entrygate
  put_file /etc/server-notify/watch.d/entrygate.conf 600 <<EOF || true
# Vedra Visit (Entry Gate), written by deploy/vps/provision.sh step alerts.
WATCH_HTTP+=" vedra-visit-api=http://127.0.0.1:$EG_API_PORT/api/v1/health"
WATCH_PM2+=" $EG_APP_USER:entrygate-api"
EOF
  if [ "$EG_APPLY" = 1 ]; then
    grep -qs '^NOTIFY_TELEGRAM_TOKEN=.' /etc/server-notify/telegram.secrets \
      || warn "alerts: bot token missing: put NOTIFY_TELEGRAM_TOKEN in /etc/server-notify/telegram.secrets (root 600)"
    grep -qs '^NOTIFY_TELEGRAM_CHAT_ID=.' /etc/server-notify/notify.conf \
      || warn "alerts: chat id missing: server-notify chats, then NOTIFY_TELEGRAM_CHAT_ID in /etc/server-notify/notify.conf"
  fi
  info "daily backup report: $EG_NOTIFY_BACKUP_DAILY (EG_NOTIFY_BACKUP_DAILY)"
}

# ========================================================================================== verify
step_verify() {
  say "verify: read-only server check"
  local v=/usr/local/bin/entrygate-verify
  [ -x "$v" ] || v="$HERE/verify-server.sh"
  if [ "$EG_APPLY" = 1 ] || [ -n "${EG_VERIFY_IN_DRY_RUN:-}" ]; then
    bash "$v" || warn "verify-server reported FAIL items (see above)"
  else
    info "[dry-run] would run: entrygate-verify (bash verify-server.sh runs any time; it changes nothing)"
  fi
}

# ============================================================================================ main
if [ "$EG_APPLY" = 1 ] && [ "$(id -u)" -eq 0 ]; then
  touch /var/log/entrygate-provision.log && chmod 600 /var/log/entrygate-provision.log
  exec > >(tee -a /var/log/entrygate-provision.log) 2>&1
  echo "---- provision.sh --apply $(date -Iseconds) ----"
fi
step_preflight
for step in $ALL_STEPS; do
  [ "$step" = preflight ] && continue
  wanted "$step" || continue
  if [[ $HOST_STEPS == *" $step "* ]] && [ "$HOST_WIDE" = 0 ]; then
    say "$step: skipped (machine-wide; shared-edge needs --host-wide, agreed with the other app's owner)"
    continue
  fi
  "step_$step"
done
echo
if [ "$EG_APPLY" = 1 ]; then
  say "Done ($EG_WARNINGS warning(s)). Log: /var/log/entrygate-provision.log"
  info "Next, on the laptop: DOMAIN=$EG_DOMAIN bash deploy/vps/deploy.sh   then on the server: entrygate-verify"
else
  say "Dry run finished ($EG_WARNINGS warning(s)). Nothing was changed. Re-run with --apply to change."
fi
