#!/usr/bin/env bash
# Entry Gate server scripts: shared helpers (sourced, never run on its own).
#
# Used by provision.sh, verify-server.sh, backup.sh and restore.sh. provision.sh installs a copy as
# /usr/local/lib/entrygate/common.sh so the installed tools (entrygate-backup, entrygate-restore,
# entrygate-verify) find it without the repo.
#
# What is here:
#   - eg_load_config   reads server.env SAFELY: only `EG_NAME=value` lines, no `source`, no eval,
#                      so a config file can never run a command (it is read by root from cron).
#   - eg_defaults      the default for every EG_* setting (documented in server.env.example)
#   - eg_validate      strict format checks: values end up in nginx files, cron and shell commands
#   - eg_render        replaces @@NAME@@ placeholders in a template (deploy/vps/nginx/*.tmpl)
#   - output helpers   say / warn / fail / run (dry-run aware) / put_file
#   - eg_pg_apply_db_grants  the per-database grants and limits, shared by provision and restore
#   - eg_node_ok       Node is major EG_NODE_MAJOR and >= EG_NODE_MIN_VERSION
#   - eg_age_*         age version checks and the checksum-verified install of the official
#                      release (post-quantum recipients need age >= 1.3, ADR-052)
#
# Fixed by design (not settings): Linux user `entrygate`, Postgres roles `entrygate_owner` and
# `entrygate_app` (the migrations grant and revoke rights by these names), and the paths below.

# ---- fixed names and paths (docs/SERVER_SECURITY.md "Layout") ----------------------------------
EG_APP_USER=entrygate
EG_OWNER_ROLE=entrygate_owner
EG_APP_ROLE=entrygate_app
EG_BASE=/srv/entrygate
EG_SHARED=$EG_BASE/shared
EG_API_ENV=$EG_SHARED/api.env
EG_MIGRATE_ENV=$EG_SHARED/migrate.env
EG_DATA=/var/lib/entrygate
EG_UPLOADS=$EG_DATA/uploads
EG_AUDIT_ARCHIVE=$EG_DATA/audit-archive
EG_BACKUP_DIR=/var/backups/entrygate
EG_BACKUP_STATUS=$EG_BACKUP_DIR/last-run.status
EG_ETC=/etc/entrygate
EG_SERVER_ENV=$EG_ETC/server.env
# Backup credentials (R2 / S3 keys): root 600, created by hand on the server, never in the repo.
EG_BACKUP_SECRETS=$EG_ETC/backup.secrets
EG_LIB=/usr/local/lib/entrygate
EG_ACME_ROOT=/var/www/entrygate-acme
EG_NGINX_DENY=/etc/nginx/snippets/entrygate-deny.conf
EG_NGINX_ERROR_LOG=/var/log/nginx/entrygate.error.log
EG_NGINX_ACCESS_LOG=/var/log/nginx/entrygate.access.log
export EG_APP_USER EG_OWNER_ROLE EG_APP_ROLE EG_BASE EG_SHARED EG_API_ENV EG_MIGRATE_ENV EG_DATA \
  EG_UPLOADS EG_AUDIT_ARCHIVE EG_BACKUP_DIR EG_BACKUP_STATUS EG_ETC EG_SERVER_ENV EG_BACKUP_SECRETS EG_LIB \
  EG_ACME_ROOT EG_NGINX_DENY EG_NGINX_ERROR_LOG EG_NGINX_ACCESS_LOG

# ---- output -------------------------------------------------------------------------------------
EG_WARNINGS=${EG_WARNINGS:-0}
EG_APPLY=${EG_APPLY:-0}
say()  { printf '==> %s\n' "$*"; }
info() { printf '    %s\n' "$*"; }
warn() { printf '!!> %s\n' "$*"; EG_WARNINGS=$((EG_WARNINGS + 1)); }
die()  { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

# Runs a command only with --apply (EG_APPLY=1); otherwise prints it.
run() {
  if [ "$EG_APPLY" = 1 ]; then "$@"; else printf '    [dry-run] would run: %s\n' "$*"; fi
}

# Writes stdin to a file only with --apply; otherwise shows it. Usage: put_file PATH [MODE] [OWNER]
# Unchanged content is not rewritten (keeps mtimes and avoids needless reloads); returns 0 when the
# file changed (or would change), 1 when it was already identical.
put_file() {
  local path=$1 mode=${2:-644} owner=${3:-root:root} content
  content=$(cat)
  if [ -f "$path" ] && [ "$(cat "$path")" = "$content" ]; then
    info "unchanged: $path"
    if [ "$EG_APPLY" = 1 ]; then chmod "$mode" "$path"; chown "$owner" "$path"; fi
    return 1
  fi
  if [ "$EG_APPLY" = 1 ]; then
    install -d -m 755 "$(dirname "$path")"
    printf '%s\n' "$content" > "$path.eg-new"
    chmod "$mode" "$path.eg-new"; chown "$owner" "$path.eg-new"
    mv -f "$path.eg-new" "$path"
    info "wrote $path ($mode $owner)"
  else
    info "[dry-run] would write $path ($mode $owner):"
    printf '%s\n' "$content" | sed 's/^/      | /'
  fi
  return 0
}

# ---- configuration ------------------------------------------------------------------------------
# Reads KEY=VALUE lines. Values may be "double" or 'single' quoted (no escapes, no expansion) or
# bare (a trailing ` # comment` is removed). Real environment variables win over the file, so a
# one-off run can override a value (EG_DOMAIN=x provision.sh).
eg_load_config() { # file
  local file=$1 line key val n=0
  [ -r "$file" ] || die "cannot read config $file"
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    line=${line%$'\r'}
    [[ $line =~ ^[[:space:]]*(#.*)?$ ]] && continue
    [[ $line =~ ^[[:space:]]*(export[[:space:]]+)?(EG_[A-Z0-9_]+)=(.*)$ ]] \
      || die "$file:$n: not an EG_NAME=value line"
    key=${BASH_REMATCH[2]}; val=${BASH_REMATCH[3]}
    if [[ $val =~ ^\"([^\"]*)\"[[:space:]]*(#.*)?$ ]]; then val=${BASH_REMATCH[1]}
    elif [[ $val =~ ^\'([^\']*)\'[[:space:]]*(#.*)?$ ]]; then val=${BASH_REMATCH[1]}
    else
      val=${val%%[[:space:]]#*}
      val=${val%"${val##*[![:space:]]}"}
      [[ $val == *[\"\'\`\$\\\;\|\&\<\>]* ]] && die "$file:$n: $key: quote the value or remove shell characters"
    fi
    # The environment wins (see above); otherwise take the file's value.
    if [ -z "${!key+x}" ]; then printf -v "$key" '%s' "$val"; export "${key?}"; fi
  done < "$file"
  EG_CONFIG_FILE=$file; export EG_CONFIG_FILE
}

# Finds the config: --config value > deploy/vps/server.env next to the scripts > /etc/entrygate.
eg_find_config() { # [explicit] [scripts_dir]
  local explicit=${1:-} here=${2:-}
  if [ -n "$explicit" ]; then printf '%s' "$explicit"; return; fi
  if [ -n "$here" ] && [ -f "$here/server.env" ]; then printf '%s' "$here/server.env"; return; fi
  if [ -f "$EG_SERVER_ENV" ]; then printf '%s' "$EG_SERVER_ENV"; return; fi
  printf ''
}

# Defaults for every setting (server.env.example explains each one).
eg_defaults() {
  : "${EG_MODE:=shared-edge}"
  : "${EG_DOMAIN:=}"
  : "${EG_ADMIN_EMAIL:=}"
  : "${EG_API_PORT:=4100}"
  : "${EG_EDGE_PORTS:=80 3000}"
  : "${EG_LISTEN_IPV6:=yes}"
  : "${EG_SSH_PORT:=22}"
  : "${EG_ADMIN_SSH_CIDRS:=}"
  : "${EG_OFFICE_CIDRS:=}"
  : "${EG_TRUSTED_PROXY_CIDRS:=}"
  : "${EG_REAL_IP_HEADER:=X-Forwarded-For}"
  : "${EG_EDGE_ONLY_FIREWALL:=no}"
  : "${EG_FIREWALL_EXTRA_PORTS:=}"
  : "${EG_SHARED_EDGE_INCLUDE:=/etc/nginx/conf.d/cozy-common.conf}"
  : "${EG_HOST_WIDE:=auto}"
  : "${EG_NODE_MAJOR:=26}"
  # 26.15.0 (2026-12-07) was a security release; 26.15.1 is the newest Node 26 LTS (2026-12-17).
  : "${EG_NODE_MIN_VERSION:=26.15.1}"
  : "${EG_PG_MAJOR:=18}"
  : "${EG_PG_MIN_MAJOR:=16}"
  : "${EG_PM2_VERSION:=7.1.4}"
  : "${EG_DB_NAME:=vedravisit}"
  : "${EG_DB_POOL_MAX:=5}"
  : "${EG_DB_STATEMENT_TIMEOUT:=120s}"
  : "${EG_PG_SHARED_BUFFERS:=256MB}"
  : "${EG_PG_EFFECTIVE_CACHE_SIZE:=768MB}"
  : "${EG_PG_WORK_MEM:=4MB}"
  : "${EG_PG_MAX_CONNECTIONS:=50}"
  : "${EG_NGINX_API_RATE:=20r/s}"
  : "${EG_NGINX_API_BURST:=100}"
  : "${EG_NGINX_LOGIN_RATE:=10r/m}"
  : "${EG_NGINX_LOGIN_BURST:=10}"
  : "${EG_NGINX_CONN_LIMIT:=100}"
  : "${EG_HSTS_MAX_AGE:=86400}"
  : "${EG_HSTS_INCLUDE_SUBDOMAINS:=no}"
  : "${EG_F2B_BANTIME:=1h}"
  : "${EG_F2B_FINDTIME:=10m}"
  : "${EG_F2B_SSH_MAXRETRY:=5}"
  : "${EG_F2B_NGINX_MAXRETRY:=10}"
  : "${EG_AUTO_REBOOT:=no}"
  : "${EG_AUTO_REBOOT_TIME:=04:30}"
  : "${EG_BACKUP_CRON:=0 4 * * *}"
  : "${EG_BACKUP_KEEP_DAYS:=14}"
  : "${EG_BACKUP_AGE_RECIPIENTS:=}"
  : "${EG_AGE_VERSION:=1.4.0}"
  : "${EG_AGE_SHA256:=}"
  : "${EG_BACKUP_TARGET:=none}"
  : "${EG_R2_ACCOUNT_ID:=}"
  : "${EG_R2_ACCESS_KEY_ID:=}"
  : "${EG_R2_SECRET_ACCESS_KEY:=}"
  : "${EG_R2_BUCKET:=vedravisit-backups}"
  : "${EG_BACKUP_KEEP_DAILY:=14}"
  : "${EG_BACKUP_KEEP_WEEKLY:=8}"
  : "${EG_BACKUP_KEEP_MONTHLY:=12}"
  : "${EG_BACKUP_LOCK_DAYS:=15}"
  : "${EG_BACKUP_DELETE_GRACE_DAYS:=30}"
  : "${EG_NOTIFY:=none}"                  # telegram = alerts + daily backup report via server-notify
  : "${EG_NOTIFY_PROJECT:=Vedra Visit}"
  : "${EG_NOTIFY_BACKUP_DAILY:=yes}"      # yes = a message after every nightly backup, not only on failure
  : "${EG_BACKUP_LOCAL_FILES:=auto}"
  : "${EG_BACKUP_RSYNC_DEST:=}"
  : "${EG_BACKUP_RSYNC_SSH_KEY:=/root/.ssh/entrygate_backup}"
  : "${EG_BACKUP_RCLONE_REMOTE:=}"
  : "${EG_BACKUP_MAX_AGE_HOURS:=26}"
  local v
  for v in $(compgen -v EG_); do export "${v?}"; done
}

# Host-wide steps (firewall, sshd, fail2ban sshd jail, OS upgrades, Postgres server settings)
# change every app on the machine. auto = on for a dedicated server, off on a shared one.
eg_host_wide_enabled() {
  case "$EG_HOST_WIDE" in
    yes) return 0 ;;
    no) return 1 ;;
    *) [ "$EG_MODE" = dedicated ] ;;
  esac
}

_eg_re() { [[ $2 =~ $3 ]] || { printf 'config: %s=%q is invalid: %s\n' "$1" "$2" "$4" >&2; EG_CONFIG_ERRORS=$((EG_CONFIG_ERRORS + 1)); }; }
_eg_list() { # name value regex hint: every space-separated item must match
  local item
  for item in $2; do _eg_re "$1" "$item" "$3" "$4"; done
}

# EG_BACKUP_AGE_RECIPIENTS: every item is an age PUBLIC key of one of two kinds (ADR-052):
#   classic X25519        age1 + 58 bech32 characters (62 in total)
#   post-quantum hybrid   age1pq1 + 1952 bech32 characters (1959 in total): Bech32 of the
#                         1216-byte ML-KEM-768 + X25519 public key, age >= 1.3 (C2SP age spec)
# Errors never print the value: a pasted PRIVATE key must not end up in a terminal or the
# provision log, and a 1959-character key is unreadable anyway (only its start and length).
_eg_age_recipients() {
  local item n=0 b32='qpzry9x8gf2tvdw0s3jn54khce6mua7l'
  if [[ ${EG_BACKUP_AGE_RECIPIENTS^^} == *AGE-SECRET-KEY* ]]; then
    printf '\n%s\n' '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!' >&2
    printf 'config: EG_BACKUP_AGE_RECIPIENTS holds an age PRIVATE key (AGE-SECRET-KEY-...).\n' >&2
    printf '        Only the PUBLIC key (age1... / age1pq1...) belongs on the server. Remove it now,\n' >&2
    printf '        and treat that private key as exposed: make a new pair (docs/SERVER_SECURITY.md).\n' >&2
    printf '%s\n\n' '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!' >&2
    EG_CONFIG_ERRORS=$((EG_CONFIG_ERRORS + 1))
    return
  fi
  for item in $EG_BACKUP_AGE_RECIPIENTS; do
    n=$((n + 1))
    # Length is checked apart from the pattern: {1952} is above the POSIX RE_DUP_MAX (255).
    if [[ $item =~ ^age1pq1[$b32]+$ ]]; then [ ${#item} -eq 1959 ] && continue
    elif [[ $item =~ ^age1[$b32]+$ ]]; then [ ${#item} -eq 62 ] && continue
    fi
    printf 'config: EG_BACKUP_AGE_RECIPIENTS item %d (%s..., %d characters) is not an age public key: expected age1... (62 characters, classic) or age1pq1... (1959 characters, post-quantum), lowercase\n' \
      "$n" "${item:0:12}" "${#item}" >&2
    EG_CONFIG_ERRORS=$((EG_CONFIG_ERRORS + 1))
  done
}

# Strict checks. Every value ends up in nginx files, cron lines or commands, so only the
# characters each one needs are allowed (this is also what stops config injection).
eg_validate() {
  EG_CONFIG_ERRORS=0
  local cidr='^([0-9]{1,3}(\.[0-9]{1,3}){3}(/[0-9]{1,2})?|[0-9A-Fa-f:]*:[0-9A-Fa-f:.]*(/[0-9]{1,3})?)$'
  local port='^[0-9]{1,5}$' yn='^(yes|no)$'
  _eg_re EG_MODE "$EG_MODE" '^(dedicated|shared-edge)$' 'dedicated or shared-edge'
  _eg_re EG_DOMAIN "$EG_DOMAIN" '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$' 'a lowercase host name, e.g. visit.example.com'
  if [ -n "$EG_ADMIN_EMAIL" ] || [ "$EG_MODE" = dedicated ]; then
    _eg_re EG_ADMIN_EMAIL "$EG_ADMIN_EMAIL" '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' 'an email address (required in dedicated mode: Let'"'"'s Encrypt account)'
  fi
  _eg_re EG_API_PORT "$EG_API_PORT" "$port" 'a port number'
  _eg_list EG_EDGE_PORTS "$EG_EDGE_PORTS" "$port" 'port numbers'
  _eg_re EG_LISTEN_IPV6 "$EG_LISTEN_IPV6" "$yn" 'yes or no'
  _eg_re EG_SSH_PORT "$EG_SSH_PORT" "$port" 'a port number'
  _eg_list EG_ADMIN_SSH_CIDRS "$EG_ADMIN_SSH_CIDRS" "$cidr" 'IP addresses or CIDR ranges'
  _eg_list EG_OFFICE_CIDRS "$EG_OFFICE_CIDRS" "$cidr" 'IP addresses or CIDR ranges'
  _eg_list EG_TRUSTED_PROXY_CIDRS "$EG_TRUSTED_PROXY_CIDRS" "$cidr" 'IP addresses or CIDR ranges'
  _eg_re EG_REAL_IP_HEADER "$EG_REAL_IP_HEADER" '^[A-Za-z0-9-]+$' 'a header name'
  _eg_re EG_EDGE_ONLY_FIREWALL "$EG_EDGE_ONLY_FIREWALL" "$yn" 'yes or no'
  _eg_list EG_FIREWALL_EXTRA_PORTS "$EG_FIREWALL_EXTRA_PORTS" '^[0-9]{1,5}(/(tcp|udp))?$' 'ports like 8080 or 51820/udp'
  _eg_re EG_SHARED_EDGE_INCLUDE "$EG_SHARED_EDGE_INCLUDE" '^(/[A-Za-z0-9._-]+)*$' 'an absolute path or empty'
  _eg_re EG_HOST_WIDE "$EG_HOST_WIDE" '^(auto|yes|no)$' 'auto, yes or no'
  _eg_re EG_NODE_MAJOR "$EG_NODE_MAJOR" '^[0-9]{2}$' 'a Node major version, e.g. 26'
  _eg_re EG_NODE_MIN_VERSION "$EG_NODE_MIN_VERSION" '^[0-9]{2}\.[0-9]+\.[0-9]+$' 'an exact Node version, e.g. 26.15.1'
  if [ "${EG_NODE_MIN_VERSION%%.*}" != "$EG_NODE_MAJOR" ]; then
    printf 'config: EG_NODE_MIN_VERSION (%s) must be a version of EG_NODE_MAJOR (%s)\n' "$EG_NODE_MIN_VERSION" "$EG_NODE_MAJOR" >&2
    EG_CONFIG_ERRORS=$((EG_CONFIG_ERRORS + 1))
  fi
  _eg_re EG_PG_MAJOR "$EG_PG_MAJOR" '^[0-9]{2}$' 'a PostgreSQL major version, e.g. 18'
  _eg_re EG_PG_MIN_MAJOR "$EG_PG_MIN_MAJOR" '^[0-9]{2}$' 'a PostgreSQL major version'
  _eg_re EG_PM2_VERSION "$EG_PM2_VERSION" '^[0-9]+\.[0-9]+\.[0-9]+$' 'an exact version, e.g. 7.1.4'
  _eg_re EG_DB_NAME "$EG_DB_NAME" '^[a-z_][a-z0-9_]{0,62}$' 'lowercase letters, digits and _'
  _eg_re EG_DB_POOL_MAX "$EG_DB_POOL_MAX" '^[0-9]{1,2}$' 'a number 1-50'
  _eg_re EG_DB_STATEMENT_TIMEOUT "$EG_DB_STATEMENT_TIMEOUT" '^[0-9]+(ms|s|min)$' 'e.g. 120s'
  local mem='^[0-9]+(kB|MB|GB)$'
  _eg_re EG_PG_SHARED_BUFFERS "$EG_PG_SHARED_BUFFERS" "$mem" 'e.g. 256MB'
  _eg_re EG_PG_EFFECTIVE_CACHE_SIZE "$EG_PG_EFFECTIVE_CACHE_SIZE" "$mem" 'e.g. 768MB'
  _eg_re EG_PG_WORK_MEM "$EG_PG_WORK_MEM" "$mem" 'e.g. 4MB'
  _eg_re EG_PG_MAX_CONNECTIONS "$EG_PG_MAX_CONNECTIONS" '^[0-9]{2,4}$' 'e.g. 50'
  _eg_re EG_NGINX_API_RATE "$EG_NGINX_API_RATE" '^[0-9]+r/[sm]$' 'e.g. 20r/s'
  _eg_re EG_NGINX_API_BURST "$EG_NGINX_API_BURST" '^[0-9]+$' 'a number'
  _eg_re EG_NGINX_LOGIN_RATE "$EG_NGINX_LOGIN_RATE" '^[0-9]+r/[sm]$' 'e.g. 10r/m'
  _eg_re EG_NGINX_LOGIN_BURST "$EG_NGINX_LOGIN_BURST" '^[0-9]+$' 'a number'
  _eg_re EG_NGINX_CONN_LIMIT "$EG_NGINX_CONN_LIMIT" '^[0-9]+$' 'a number'
  _eg_re EG_HSTS_MAX_AGE "$EG_HSTS_MAX_AGE" '^[0-9]+$' 'seconds'
  _eg_re EG_HSTS_INCLUDE_SUBDOMAINS "$EG_HSTS_INCLUDE_SUBDOMAINS" "$yn" 'yes or no'
  _eg_re EG_F2B_BANTIME "$EG_F2B_BANTIME" '^[0-9]+[smhdw]?$' 'e.g. 1h'
  _eg_re EG_F2B_FINDTIME "$EG_F2B_FINDTIME" '^[0-9]+[smhdw]?$' 'e.g. 10m'
  _eg_re EG_F2B_SSH_MAXRETRY "$EG_F2B_SSH_MAXRETRY" '^[0-9]+$' 'a number'
  _eg_re EG_F2B_NGINX_MAXRETRY "$EG_F2B_NGINX_MAXRETRY" '^[0-9]+$' 'a number'
  _eg_re EG_AUTO_REBOOT "$EG_AUTO_REBOOT" "$yn" 'yes or no'
  _eg_re EG_AUTO_REBOOT_TIME "$EG_AUTO_REBOOT_TIME" '^[0-2][0-9]:[0-5][0-9]$' 'HH:MM'
  _eg_re EG_BACKUP_CRON "$EG_BACKUP_CRON" '^[0-9*/,-]+( [0-9*/,-]+){4}$' 'five cron fields, e.g. "0 4 * * *"'
  _eg_re EG_BACKUP_KEEP_DAYS "$EG_BACKUP_KEEP_DAYS" '^[0-9]{1,3}$' 'days'
  _eg_age_recipients
  _eg_re EG_AGE_VERSION "$EG_AGE_VERSION" '^[0-9]+\.[0-9]+\.[0-9]+$' 'an exact age release, e.g. 1.4.0'
  _eg_re EG_AGE_SHA256 "$EG_AGE_SHA256" '^([0-9a-f]{64})?$' '64 lowercase hex characters (SHA-256 of the release tarball) or empty'
  if eg_age_pq_configured && [[ $EG_AGE_VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] && ! eg_ver_ge "$EG_AGE_VERSION" "$EG_AGE_PQ_MIN"; then
    printf 'config: EG_AGE_VERSION=%s cannot encrypt to post-quantum (age1pq1...) recipients: needs >= %s\n' "$EG_AGE_VERSION" "$EG_AGE_PQ_MIN" >&2
    EG_CONFIG_ERRORS=$((EG_CONFIG_ERRORS + 1))
  fi
  _eg_re EG_BACKUP_TARGET "$EG_BACKUP_TARGET" '^(none|r2|rclone|rsync)$' 'none, r2, rclone or rsync'
  _eg_re EG_NOTIFY "$EG_NOTIFY" '^(none|telegram)$' 'none or telegram'
  _eg_re EG_NOTIFY_BACKUP_DAILY "$EG_NOTIFY_BACKUP_DAILY" '^(yes|no)$' 'yes or no'
  _eg_re EG_BACKUP_RSYNC_DEST "$EG_BACKUP_RSYNC_DEST" '^([A-Za-z0-9._-]+@)?[A-Za-z0-9.-]+:[A-Za-z0-9._/~-]*$|^$' 'user@host:/path/'
  _eg_re EG_BACKUP_RSYNC_SSH_KEY "$EG_BACKUP_RSYNC_SSH_KEY" '^(/[A-Za-z0-9._-]+)+$' 'an absolute path'
  _eg_re EG_BACKUP_RCLONE_REMOTE "$EG_BACKUP_RCLONE_REMOTE" '^[A-Za-z0-9._-]+:[A-Za-z0-9._/-]*$|^$' 'remote:bucket/path'
  _eg_re EG_R2_ACCOUNT_ID "$EG_R2_ACCOUNT_ID" '^([0-9a-f]{32})?$' '32 hex characters (Cloudflare account id)'
  _eg_re EG_R2_ACCESS_KEY_ID "$EG_R2_ACCESS_KEY_ID" '^([0-9a-f]{32})?$' '32 hex characters (R2 API token: Access Key ID)'
  _eg_re EG_R2_SECRET_ACCESS_KEY "$EG_R2_SECRET_ACCESS_KEY" '^([0-9a-f]{64})?$' '64 hex characters (R2 API token: Secret Access Key)'
  _eg_re EG_R2_BUCKET "$EG_R2_BUCKET" '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$' 'an R2 bucket name'
  _eg_re EG_BACKUP_KEEP_DAILY "$EG_BACKUP_KEEP_DAILY" '^[0-9]{1,3}$' 'a count'
  _eg_re EG_BACKUP_KEEP_WEEKLY "$EG_BACKUP_KEEP_WEEKLY" '^[0-9]{1,3}$' 'a count'
  _eg_re EG_BACKUP_KEEP_MONTHLY "$EG_BACKUP_KEEP_MONTHLY" '^[0-9]{1,3}$' 'a count'
  _eg_re EG_BACKUP_LOCK_DAYS "$EG_BACKUP_LOCK_DAYS" '^[0-9]{1,4}$' 'days'
  _eg_re EG_BACKUP_DELETE_GRACE_DAYS "$EG_BACKUP_DELETE_GRACE_DAYS" '^[0-9]{1,4}$' 'days'
  _eg_re EG_BACKUP_LOCAL_FILES "$EG_BACKUP_LOCAL_FILES" '^(auto|yes|no)$' 'auto, yes or no'
  if [[ $EG_BACKUP_LOCK_DAYS =~ ^[0-9]+$ && $EG_BACKUP_DELETE_GRACE_DAYS =~ ^[0-9]+$ ]] \
     && [ "$EG_BACKUP_DELETE_GRACE_DAYS" -le "$EG_BACKUP_LOCK_DAYS" ]; then
    printf 'config: EG_BACKUP_DELETE_GRACE_DAYS (%s) must be longer than EG_BACKUP_LOCK_DAYS (%s): a locked object cannot be deleted\n' \
      "$EG_BACKUP_DELETE_GRACE_DAYS" "$EG_BACKUP_LOCK_DAYS" >&2
    EG_CONFIG_ERRORS=$((EG_CONFIG_ERRORS + 1))
  fi
  _eg_re EG_BACKUP_MAX_AGE_HOURS "$EG_BACKUP_MAX_AGE_HOURS" '^[0-9]{1,4}$' 'hours'
  if [ "$EG_BACKUP_TARGET" = rsync ] && [ -z "$EG_BACKUP_RSYNC_DEST" ]; then
    printf 'config: EG_BACKUP_TARGET=rsync needs EG_BACKUP_RSYNC_DEST\n' >&2; EG_CONFIG_ERRORS=$((EG_CONFIG_ERRORS + 1))
  fi
  if [ "$EG_BACKUP_TARGET" = rclone ] && [ -z "$EG_BACKUP_RCLONE_REMOTE" ]; then
    printf 'config: EG_BACKUP_TARGET=rclone needs EG_BACKUP_RCLONE_REMOTE\n' >&2; EG_CONFIG_ERRORS=$((EG_CONFIG_ERRORS + 1))
  fi
  # Not an error: the server can be built before the R2 account exists. backup.sh reports the
  # off-server copy as failed and verify-server.sh fails on it until it is set up.
  if [ "$EG_BACKUP_TARGET" = r2 ] && [ -z "$EG_R2_ACCOUNT_ID" ]; then
    printf 'config warning: EG_BACKUP_TARGET=r2 but EG_R2_ACCOUNT_ID is empty: no off-server copy until it is set\n' >&2
  fi
  if [ "$EG_EDGE_ONLY_FIREWALL" = yes ] && [ -z "$EG_TRUSTED_PROXY_CIDRS" ]; then
    printf 'config: EG_EDGE_ONLY_FIREWALL=yes needs EG_TRUSTED_PROXY_CIDRS (else the site is unreachable)\n' >&2
    EG_CONFIG_ERRORS=$((EG_CONFIG_ERRORS + 1))
  fi
  [ "$EG_CONFIG_ERRORS" = 0 ] || die "$EG_CONFIG_ERRORS invalid setting(s) in ${EG_CONFIG_FILE:-the environment}"
}

# Loads, fills defaults, validates. Usage: eg_init_config "$explicit_config" "$scripts_dir"
eg_init_config() {
  local file
  # Backup credentials first: values already set are not replaced, so an empty EG_R2_* line in
  # server.env (the usual case) does not wipe the key kept in backup.secrets.
  if [ -r "$EG_BACKUP_SECRETS" ]; then eg_load_config "$EG_BACKUP_SECRETS"; fi
  file=$(eg_find_config "${1:-}" "${2:-}")
  if [ -n "$file" ]; then eg_load_config "$file"
  else EG_CONFIG_FILE="(none: defaults + environment)"; export EG_CONFIG_FILE; fi
  eg_defaults
  eg_validate
}

# ---- templates ----------------------------------------------------------------------------------
# Prints TEMPLATE with every @@NAME@@ replaced: first by NAME=VALUE arguments, then by the EG_*
# variable of that name. Fails if a placeholder is left (a typo must not reach nginx).
eg_render() { # template [NAME=VALUE ...]
  local tpl=$1 content kv name
  shift
  content=$(cat "$tpl") || return 1
  # bash 5.2: '&' in a replacement means "the match" unless disabled; values are quoted anyway.
  shopt -u patsub_replacement 2>/dev/null || true
  for kv in "$@"; do
    name=${kv%%=*}
    content=${content//"@@${name}@@"/"${kv#*=}"}
  done
  for name in $(grep -o '@@EG_[A-Z0-9_]*@@' <<<"$content" | sort -u | tr -d '@'); do
    [ -n "${!name+x}" ] || { echo "template $tpl: $name is not set" >&2; return 1; }
    content=${content//"@@${name}@@"/"${!name}"}
  done
  if grep -q '@@[A-Z0-9_]*@@' <<<"$content"; then
    echo "template $tpl: unreplaced placeholder(s): $(grep -o '@@[A-Z0-9_]*@@' <<<"$content" | sort -u | tr '\n' ' ')" >&2
    return 1
  fi
  printf '%s\n' "$content"
}

# ---- off-server backup remote (rclone) ------------------------------------------------------------
# Sets EG_REMOTE_BASE to the rclone path the backup sets live under (daily/, weekly/, monthly/
# below it; empty = no rclone target). Call it directly, not in $(...) (the exports would be lost).
# For R2 it defines the remote `egr2` through environment variables: no rclone.conf with the key on disk,
# and the key never appears on a command line (ps). Standard storage class only: Infrequent Access
# is outside R2's free tier and charges for every retrieval (a restore test would cost money).
# NO_HEAD: rclone re-reads each upload with HEAD ?versionId=..., which R2 answers 501 Not
# Implemented (seen with Ubuntu 24.04's rclone 1.60 on a bucket with lock rules). Integrity still
# holds: every PUT carries Content-MD5 and R2 rejects a body that does not match it.
# shellcheck disable=SC2034  # EG_REMOTE_BASE is read by the scripts that source this file
eg_remote_setup() {
  EG_REMOTE_BASE=""
  case "$EG_BACKUP_TARGET" in
    r2)
      export RCLONE_CONFIG_EGR2_TYPE=s3 RCLONE_CONFIG_EGR2_PROVIDER=Cloudflare \
        RCLONE_CONFIG_EGR2_ACCESS_KEY_ID="$EG_R2_ACCESS_KEY_ID" \
        RCLONE_CONFIG_EGR2_SECRET_ACCESS_KEY="$EG_R2_SECRET_ACCESS_KEY" \
        RCLONE_CONFIG_EGR2_ENDPOINT="https://$EG_R2_ACCOUNT_ID.r2.cloudflarestorage.com" \
        RCLONE_CONFIG_EGR2_REGION=auto RCLONE_CONFIG_EGR2_ACL=private \
        RCLONE_CONFIG_EGR2_STORAGE_CLASS=STANDARD \
        RCLONE_CONFIG_EGR2_NO_CHECK_BUCKET=true RCLONE_CONFIG_EGR2_NO_HEAD=true
      EG_REMOTE_BASE="egr2:$EG_R2_BUCKET" ;;
    rclone) EG_REMOTE_BASE=${EG_BACKUP_RCLONE_REMOTE%/} ;;
  esac
}

# ---- small utilities ----------------------------------------------------------------------------
eg_have() { command -v "$1" >/dev/null 2>&1; }

# Sends a Telegram message through the standalone server-notify tool (deploy/server-notify) when
# EG_NOTIFY=telegram. Never fails the caller. Status and counts only: no personal data (rule 5).
eg_notify() { # level text
  [ "${EG_NOTIFY:-none}" = telegram ] && eg_have server-notify || return 0
  server-notify send --level "$1" --project "${EG_NOTIFY_PROJECT:-Vedra Visit}" -- "$2" || true
}

# True when version $1 >= version $2 (x.y.z, compared field by field).
eg_ver_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" = "$2" ]; }

# Full version of the installed Node (x.y.z), or 0.0.0.
eg_node_version() {
  local v; v=$(node -p 'process.versions.node' 2>/dev/null || true)
  [[ $v =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || v=0.0.0
  printf '%s\n' "$v"
}

# Major version of the installed Node, or 0.
eg_node_major() { local v; v=$(eg_node_version); printf '%s\n' "${v%%.*}"; }

# True when the installed Node is major EG_NODE_MAJOR and at least EG_NODE_MIN_VERSION (the
# minimum carries the latest security fixes: docs/SERVER_SECURITY.md "Software requirements").
eg_node_ok() {
  local v; v=$(eg_node_version)
  [ "${v%%.*}" = "$EG_NODE_MAJOR" ] && eg_ver_ge "$v" "$EG_NODE_MIN_VERSION"
}

# ---- age (backup encryption, ADR-052) -------------------------------------------------------------
# Post-quantum hybrid recipients (age1pq1...) need age >= 1.3.0; Ubuntu 24.04's apt age is 1.1.1.
# provision.sh then installs EG_AGE_VERSION from the official release into /usr/local/bin (first
# on root's PATH and on the backup cron's PATH), only after its SHA-256 matched.
EG_AGE_PQ_MIN=1.3.0
EG_AGE_RELEASE_URL=https://github.com/FiloSottile/age/releases/download

# SHA-256 of the official release tarballs (age-v<ver>-linux-<arch>.tar.gz). Obtained 2026-12-20:
# downloaded from the release page and hashed locally; equal to the digest GitHub publishes for the
# asset (api.github.com/repos/FiloSottile/age/releases). A version not listed here needs
# EG_AGE_SHA256 in server.env, else nothing is installed (never an unverified binary).
eg_age_known_sha256() { # version arch
  case "$1/$2" in
    1.4.0/amd64) echo 63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd ;;
    1.4.0/arm64) echo 2d6f8a8c3eb30f365103993601a71fce71e57eeccf6a4c43c42192f899eab436 ;;
  esac
}

# True when at least one configured recipient is post-quantum (age1pq1...).
eg_age_pq_configured() { [[ " $EG_BACKUP_AGE_RECIPIENTS " == *" age1pq1"* ]]; }

# Version (x.y.z) of an age binary (default: the one on PATH); empty when unknown. Release builds
# print "v1.4.0", Ubuntu's prints "1.1.1".
eg_age_version() { # [binary]
  local out
  out=$("${1:-age}" --version 2>/dev/null | head -n1) || true
  if [[ $out =~ ([0-9]+\.[0-9]+\.[0-9]+) ]]; then printf '%s' "${BASH_REMATCH[1]}"; fi
}

# Returns 0 when the age on PATH can encrypt to every configured recipient; otherwise prints why.
eg_age_ready() {
  local v
  eg_have age || { echo "age is not installed (provision.sh packages step)"; return 1; }
  eg_age_pq_configured || return 0
  v=$(eg_age_version)
  if [ -n "$v" ] && eg_ver_ge "$v" "$EG_AGE_PQ_MIN"; then return 0; fi
  echo "age ${v:-of unknown version} at $(command -v age) cannot encrypt to post-quantum (age1pq1...) recipients: needs >= $EG_AGE_PQ_MIN (provision.sh --only packages installs $EG_AGE_VERSION)"
  return 1
}

# CPU name used by the age release files (amd64 / arm64), or empty.
eg_age_arch() {
  case "$(uname -m)" in x86_64|amd64) echo amd64 ;; aarch64|arm64) echo arm64 ;; esac
}

# Installs age + age-keygen EG_AGE_VERSION from the official release into /usr/local/bin.
# Idempotent (nothing to do when that version is there). Dry run unless EG_APPLY=1. The apt
# package, if any, is left alone (other users of the machine may use it): /usr/local/bin is
# earlier on PATH. Refuses without a known SHA-256 and on any mismatch.
eg_age_install_release() {
  local ver=$EG_AGE_VERSION arch sha cur url tmp
  cur=$(eg_age_version /usr/local/bin/age)
  if [ "$cur" = "$ver" ] && [ -x /usr/local/bin/age-keygen ]; then
    info "age $ver (official release) installed in /usr/local/bin"; return 0
  fi
  arch=$(eg_age_arch)
  [ -n "$arch" ] || die "age release: unsupported CPU $(uname -m) (amd64 or arm64 only)"
  sha=${EG_AGE_SHA256:-$(eg_age_known_sha256 "$ver" "$arch")}
  if [ -z "$sha" ]; then
    warn "no SHA-256 known for age $ver linux-$arch: set EG_AGE_SHA256 in server.env (docs/SERVER_SECURITY.md 'age'). Not installing an unverified binary."
    [ "$EG_APPLY" = 1 ] && die "age $ver: no checksum configured"
    return 1
  fi
  url="$EG_AGE_RELEASE_URL/v$ver/age-v$ver-linux-$arch.tar.gz"
  info "age in /usr/local/bin: ${cur:-none}; installing $ver (official release, SHA-256 $sha)"
  if [ "$EG_APPLY" != 1 ]; then
    info "[dry-run] would download $url, check its SHA-256, install age + age-keygen into /usr/local/bin"
    return 0
  fi
  tmp=$(mktemp -d) || die "mktemp failed"
  if ! curl -fsSL --proto '=https' --tlsv1.2 --max-time 300 -o "$tmp/age.tar.gz" "$url"; then
    rm -rf "$tmp"; die "age $ver: download failed ($url)"
  fi
  if ! printf '%s  %s\n' "$sha" "$tmp/age.tar.gz" | sha256sum -c --status -; then
    rm -rf "$tmp"; die "age $ver: SHA-256 MISMATCH for $url (expected $sha). NOT installed."
  fi
  tar -xzf "$tmp/age.tar.gz" -C "$tmp" --no-same-owner age/age age/age-keygen \
    || { rm -rf "$tmp"; die "age $ver: unexpected tarball layout"; }
  install -o root -g root -m 755 "$tmp/age/age" "$tmp/age/age-keygen" /usr/local/bin/ \
    || { rm -rf "$tmp"; die "age $ver: install into /usr/local/bin failed"; }
  rm -rf "$tmp"
  [ "$(eg_age_version /usr/local/bin/age)" = "$ver" ] || die "age $ver: installed binary reports $(eg_age_version /usr/local/bin/age)"
  info "installed age $ver + age-keygen into /usr/local/bin (SHA-256 verified)"
}

# Major version of the running PostgreSQL server, or 0.
eg_pg_major() {
  local v
  v=$(runuser -u postgres -- psql -X -Atc 'show server_version_num' 2>/dev/null || true)
  [[ $v =~ ^[0-9]+$ ]] || v=0
  echo $((v / 10000))
}

# Runs psql as the postgres superuser (peer authentication on the local socket, no password).
# SQL goes through stdin, never -c, so passwords never appear in the process list.
eg_psql() { runuser -u postgres -- psql -q -X -v ON_ERROR_STOP=1 "$@"; }

# Reads one VAR=value from an env file (root only), without sourcing it.
eg_env_get() { # file name
  [ -r "$1" ] || return 0
  grep -m1 "^$2=" "$1" 2>/dev/null | cut -d= -f2- || true
}

# Password part of postgresql://user:password@host:port/db (our passwords are hex: no escaping).
eg_url_password() { sed -nE 's#^postgres(ql)?://[^:/@]+:([^@]*)@.*#\2#p' <<<"$1"; }
eg_url_user() { sed -nE 's#^postgres(ql)?://([^:/@]+)[:@].*#\2#p' <<<"$1"; }
eg_url_db() { sed -nE 's#^postgres(ql)?://[^/]+/([^?]+).*#\2#p' <<<"$1"; }

# True if IP lies in one of the CIDRs (python3 ipaddress: IPv4 and IPv6). Missing python = false.
eg_ip_in_cidrs() { # ip "cidr cidr ..."
  python3 - "$1" "$2" <<'PY' 2>/dev/null
import ipaddress, sys
ip = ipaddress.ip_address(sys.argv[1])
sys.exit(0 if any(ip in ipaddress.ip_network(c, strict=False) for c in sys.argv[2].split()) else 1)
PY
}

# The per-database grants and limits (ADR-009, ADR-018, ADR-047 B9). Idempotent. Used after
# creating the database (provision) and after a restore (a plain dump has no database-level
# grants, and `ALTER ROLE ... IN DATABASE` settings are lost with the dropped database).
eg_pg_apply_db_grants() { # db
  local db=$1
  eg_psql <<SQL
revoke all on database $db from public;
grant connect, temporary on database $db to $EG_APP_ROLE;
-- UTC sessions by default (ADR-018): the Prisma 7 pg adapter drops timestamptz offsets.
alter database $db set timezone to 'UTC';
-- B9: a runaway query or a forgotten open transaction of the API cannot hold the small pool.
-- Only the runtime role, only in this database; the owner (migrations) is not limited.
alter role $EG_APP_ROLE in database $db set statement_timeout = '$EG_DB_STATEMENT_TIMEOUT';
alter role $EG_APP_ROLE in database $db set idle_in_transaction_session_timeout = '$EG_DB_STATEMENT_TIMEOUT';
SQL
  eg_psql -d "$db" <<SQL
alter schema public owner to $EG_OWNER_ROLE;
revoke create on schema public from public;
grant usage on schema public to $EG_APP_ROLE;
-- Tables the owner creates (migrations) are DML-accessible to the app role (ADR-009). The
-- append-only audit tables revoke UPDATE/DELETE/TRUNCATE again in their own migration.
alter default privileges for role $EG_OWNER_ROLE in schema public grant select, insert, update, delete on tables to $EG_APP_ROLE;
alter default privileges for role $EG_OWNER_ROLE in schema public grant usage, select on sequences to $EG_APP_ROLE;
alter default privileges for role $EG_OWNER_ROLE in schema public grant execute on functions to $EG_APP_ROLE;
SQL
}

# B14: a release is code. root owns it, the app user may read it but not change it, nginx
# (other) may enter the folder and read only web/. Same rules as deploy.sh's lock step.
eg_lock_release() { # dir
  local rel=$1
  [ -d "$rel" ] || return 0
  chown -R "root:$EG_APP_USER" "$rel"
  chmod -R u=rwX,g=rX,o= "$rel"
  chmod 0751 "$rel"
  if [ -d "$rel/web" ]; then chown -R root:root "$rel/web"; chmod -R u=rwX,go=rX "$rel/web"; fi
}
