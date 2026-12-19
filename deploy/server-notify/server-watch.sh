#!/usr/bin/env bash
# server-watch: health checks for a Linux server, alerting through server-notify (Telegram).
#
# STANDALONE and project-neutral. Run by cron every 5 minutes (install.sh). Each check gives a
# level (ok / warn / crit) per key; a message is sent only when a level CHANGES (problem seen on
# WATCH_CONFIRM_RUNS runs in a row, then "resolved" when it is ok again), plus a reminder every
# WATCH_REMIND_HOURS while a problem lasts. So: no message every 5 minutes, no flapping on a restart.
#
# Built-in checks (thresholds in /etc/server-notify/watch.conf):
#   disk use per mount, available memory, PostgreSQL answering (pg_isready), HTTP URLs, PM2 apps
#   (online, not crash-looping).
# Projects plug in WITHOUT editing this file:
#   /etc/server-notify/watch.d/*.conf   add to WATCH_HTTP / WATCH_PM2 (e.g. WATCH_HTTP+=" name=url")
#   /etc/server-notify/checks.d/*       executables printing lines  key|ok|warn|crit|message
#                                       (the project name may lead the message)
# WATCH_HEARTBEAT_URL (optional, e.g. a healthchecks.io ping URL) is called on every run: if this
# server dies, that outside service notices the missing pings and alerts. A dead server cannot
# send its own alert.
#
# Usage: server-watch [--dry-run]   (--dry-run: print the check results, send nothing, keep state)
set -uo pipefail
umask 077

NOTIFY_ETC=${NOTIFY_ETC:-/etc/server-notify}
NOTIFY_VAR=${NOTIFY_VAR:-/var/lib/server-notify}
STATE=$NOTIFY_VAR/watch
NOTIFY=${NOTIFY_BIN:-/usr/local/bin/server-notify}
DRY=0; [ "${1:-}" = --dry-run ] && DRY=1

load_conf() { # same safety rule as server-notify: root-owned, not group/world writable
  local f=$1
  [ -f "$f" ] || return 0
  if [ "$(id -u)" -eq 0 ]; then
    [ "$(stat -c %u "$f")" = 0 ] || { echo "skip $f: not owned by root" >&2; return 0; }
    [ $(( 0$(stat -c %a "$f") & 022 )) -eq 0 ] || { echo "skip $f: group/world writable" >&2; return 0; }
  fi
  # shellcheck disable=SC1090
  . "$f"
}

WATCH_DISKS="/"
WATCH_DISK_WARN=85
WATCH_DISK_CRIT=95
WATCH_MEM_MIN_MB=150
WATCH_POSTGRES=auto        # auto = check when pg_isready is installed
WATCH_HTTP=""              # "name=url name=url": 2xx/3xx = ok
WATCH_PM2=""               # "user:app user:app": online and not crash-looping
WATCH_PM2_LOOP=3           # this many restarts between two runs = crash loop
WATCH_CONFIRM_RUNS=2
WATCH_REMIND_HOURS=6
WATCH_HEARTBEAT_URL=""
load_conf "$NOTIFY_ETC/watch.conf"
for f in "$NOTIFY_ETC"/watch.d/*.conf; do [ -e "$f" ] && load_conf "$f"; done

mkdir -p "$STATE"; chmod 700 "$NOTIFY_VAR" "$STATE" 2>/dev/null || true
exec 9>"$NOTIFY_VAR/watch.lock"
flock -n 9 || exit 0   # the previous run is still going

RESULTS=()   # key|level|message
add() { RESULTS+=("$1|$2|$3"); }
NOW=$(date +%s)

# ---- built-in checks -------------------------------------------------------------------------------
for m in $WATCH_DISKS; do
  [ -d "$m" ] || continue
  read -r pct avail < <(df -P -BM "$m" | awk 'NR==2 {gsub("%","",$5); gsub("M","",$4); print $5, $4}')
  msg="Disk $m ${pct}% used, $((avail / 1024)) GB free"
  if [ "$pct" -ge "$WATCH_DISK_CRIT" ]; then add "disk$m" crit "$msg"
  elif [ "$pct" -ge "$WATCH_DISK_WARN" ]; then add "disk$m" warn "$msg"
  else add "disk$m" ok "$msg"; fi
done

avail_mb=$(awk '/^MemAvailable:/ {print int($2/1024)}' /proc/meminfo)
if [ "$avail_mb" -lt "$WATCH_MEM_MIN_MB" ]; then add mem warn "Memory low: ${avail_mb} MB available"
else add mem ok "Memory ${avail_mb} MB available"; fi

if [ "$WATCH_POSTGRES" = 1 ] || { [ "$WATCH_POSTGRES" = auto ] && command -v pg_isready >/dev/null; }; then
  if pg_isready -q -t 10; then add postgres ok "PostgreSQL answering"
  else add postgres crit "PostgreSQL is NOT answering (every app on this server that uses it is down)"; fi
fi

for e in $WATCH_HTTP; do
  name=${e%%=*}; url=${e#*=}
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$url" || true)
  case "$code" in
    2??|3??) add "http-$name" ok "$name answers (HTTP $code)" ;;
    000) add "http-$name" crit "$name does not answer (no connection / timeout)" ;;
    *) add "http-$name" crit "$name answers HTTP $code" ;;
  esac
done

if [ -n "$WATCH_PM2" ] && command -v pm2 >/dev/null && command -v jq >/dev/null; then
  for e in $WATCH_PM2; do
    u=${e%%:*}; app=${e#*:}
    home=$(getent passwd "$u" | cut -d: -f6)
    if [ -z "$home" ]; then add "pm2-$u-$app" warn "PM2 app $app: user $u does not exist"; continue; fi
    line=$(runuser -u "$u" -- env HOME="$home" PM2_HOME="$home/.pm2" pm2 jlist 2>/dev/null \
      | jq -r --arg a "$app" '.[] | select(.name == $a) | "\(.pm2_env.status) \(.pm2_env.restart_time)"' | head -n1)
    if [ -z "$line" ]; then add "pm2-$u-$app" crit "App $app is not running (not in PM2 of $u)"; continue; fi
    status=${line% *}; restarts=${line#* }
    prev_f=$STATE/pm2-$u-$app.restarts
    prev=$(cat "$prev_f" 2>/dev/null || echo "$restarts")
    [ "$DRY" = 1 ] || echo "$restarts" > "$prev_f"
    if [ "$status" != online ]; then add "pm2-$u-$app" crit "App $app is $status"
    elif [ $((restarts - prev)) -ge "$WATCH_PM2_LOOP" ]; then
      add "pm2-$u-$app" crit "App $app is crash-looping: $((restarts - prev)) restarts in the last minutes"
    else add "pm2-$u-$app" ok "App $app online"; fi
  done
fi

# ---- project checks (checks.d) ----------------------------------------------------------------------
for c in "$NOTIFY_ETC"/checks.d/*; do
  [ -f "$c" ] && [ -x "$c" ] || continue
  if [ "$(id -u)" -eq 0 ] && { [ "$(stat -c %u "$c")" != 0 ] || [ $(( 0$(stat -c %a "$c") & 022 )) -ne 0 ]; }; then
    add "check-$(basename "$c")" warn "check $(basename "$c") skipped: must be root-owned, not group/world writable"
    continue
  fi
  out=$(timeout 120 "$c" 2>/dev/null); rc=$?
  if [ "$rc" -ne 0 ] && [ -z "$out" ]; then add "check-$(basename "$c")" warn "check $(basename "$c") failed to run (exit $rc)"; continue; fi
  while IFS='|' read -r k l m; do
    case "$l" in ok|warn|crit) add "$k" "$l" "$m" ;; esac
  done <<< "$out"
done

# ---- state machine: alert on change, remind, resolve ------------------------------------------------
dur() { local s=$1; if [ "$s" -ge 3600 ]; then echo "$((s / 3600)) h $(((s % 3600) / 60)) min"; else echo "$((s / 60)) min"; fi; }
send() { # level text
  if [ "$DRY" = 1 ]; then echo "  would send [$1]: $2"; return 0; fi
  "$NOTIFY" send --level "$1" -- "$2" || true
}

for r in "${RESULTS[@]}"; do
  key=${r%%|*}; rest=${r#*|}; level=${rest%%|*}; msg=${rest#*|}
  [ "$DRY" = 1 ] && echo "$level  $key  $msg"
  sf=$STATE/$(printf '%s' "$key" | tr -c 'A-Za-z0-9._-' '_').state
  alerted=ok since=0 lastsent=0 pend=ok pendn=0
  # shellcheck disable=SC1090
  [ -f "$sf" ] && . "$sf"
  if [ "$level" = ok ]; then
    if [ "$alerted" != ok ]; then send ok "Resolved: $msg (lasted $(dur $((NOW - since))))"; fi
    alerted=ok since=0 lastsent=0 pend=ok pendn=0
  elif [ "$level" = "$alerted" ]; then
    pend=$level pendn=0
    if [ $((NOW - lastsent)) -ge $((WATCH_REMIND_HOURS * 3600)) ]; then
      send "$([ "$level" = crit ] && echo error || echo warn)" "Still: $msg (for $(dur $((NOW - since))))"
      lastsent=$NOW
    fi
  else
    if [ "$pend" = "$level" ]; then pendn=$((pendn + 1)); else pend=$level pendn=1; fi
    [ "$alerted" = ok ] && [ "$pendn" -eq 1 ] && since=$NOW
    if [ "$pendn" -ge "$WATCH_CONFIRM_RUNS" ]; then
      [ "$since" = 0 ] && since=$NOW
      send "$([ "$level" = crit ] && echo error || echo warn)" "$msg (since $(date -d "@$since" '+%d %b %H:%M %Z'))"
      alerted=$level lastsent=$NOW pendn=0
    fi
  fi
  [ "$DRY" = 1 ] || printf 'alerted=%s\nsince=%s\nlastsent=%s\npend=%s\npendn=%s\n' \
    "$alerted" "$since" "$lastsent" "$pend" "$pendn" > "$sf"
done

if [ -n "$WATCH_HEARTBEAT_URL" ] && [ "$DRY" = 0 ]; then
  curl -fsS -m 10 --retry 2 -o /dev/null "$WATCH_HEARTBEAT_URL" || true
fi
exit 0
