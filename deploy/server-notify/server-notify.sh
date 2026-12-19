#!/usr/bin/env bash
# server-notify: send a short alert to a Telegram chat from any Linux server or project.
#
# STANDALONE and project-neutral: it knows nothing about Entry Gate / Vedra Visit. Any script on
# the machine (a backup, a deploy, a cron job, server-watch) calls it; copy this folder to another
# project or server and run install.sh. Installed as /usr/local/bin/server-notify.
#
#   server-notify send [--level info|ok|warn|error] [--project NAME] [--] TEXT   (TEXT "-" = stdin)
#   server-notify test            send a test message (checks token + chat id)
#   server-notify chats           list the chats the bot has seen (to find the chat id)
#   server-notify flush           send messages queued while Telegram was unreachable
#
# Config (root-owned, not group/world writable; installed by install.sh):
#   /etc/server-notify/notify.conf        NOTIFY_TELEGRAM_CHAT_ID, NOTIFY_SERVER_NAME, ...
#   /etc/server-notify/telegram.secrets   NOTIFY_TELEGRAM_TOKEN (root 600)
# The token never appears on a command line (ps): curl reads the URL from a config on stdin.
# A message that cannot be sent is queued (/var/lib/server-notify/queue) and sent on the next call,
# so an alert raised during a network outage is not lost. Exit 0 = sent, queued, or dropped because
# no token / chat id is set up yet.
#
# Rule for callers: messages carry status and counts only, never personal data (names, phone
# numbers, ids of people), because Telegram is an outside service.
set -euo pipefail
umask 077

NOTIFY_ETC=${NOTIFY_ETC:-/etc/server-notify}
NOTIFY_VAR=${NOTIFY_VAR:-/var/lib/server-notify}
QUEUE=$NOTIFY_VAR/queue
QUEUE_MAX=200
TG_API=https://api.telegram.org

die() { printf 'server-notify: %s\n' "$*" >&2; exit 1; }

# Sources a root-owned config file; refuses one that another user could have changed (it is run
# as shell code by root).
load_conf() {
  local f=$1
  [ -f "$f" ] || return 0
  if [ "$(id -u)" -eq 0 ]; then
    [ "$(stat -c %u "$f")" = 0 ] || die "$f must be owned by root"
    [ $(( 0$(stat -c %a "$f") & 022 )) -eq 0 ] || die "$f must not be group/world writable"
  fi
  # shellcheck disable=SC1090
  . "$f"
}

load_conf "$NOTIFY_ETC/notify.conf"
load_conf "$NOTIFY_ETC/telegram.secrets"
: "${NOTIFY_TELEGRAM_CHAT_ID:=}"
: "${NOTIFY_TELEGRAM_TOKEN:=}"
: "${NOTIFY_SERVER_NAME:=$(hostname -s)}"
: "${NOTIFY_ENABLED:=1}"

# POST to a Telegram Bot API method; the token travels in the curl config on stdin, not argv.
# Prints the response body; returns non-zero unless Telegram answered ok.
tg_call() { # method [curl args...]
  local method=$1; shift
  [ -n "$NOTIFY_TELEGRAM_TOKEN" ] || { echo "no token (NOTIFY_TELEGRAM_TOKEN in $NOTIFY_ETC/telegram.secrets)" >&2; return 2; }
  local body
  body=$(printf 'url = "%s/bot%s/%s"\n' "$TG_API" "$NOTIFY_TELEGRAM_TOKEN" "$method" \
    | curl -sS --max-time 20 --connect-timeout 10 -K - "$@" 2>&1) || { echo "$body" >&2; return 1; }
  printf '%s' "$body"
  case "$body" in *'"ok":true'*) return 0 ;; *) return 1 ;; esac
}

# Sends one finished message text; 0 = delivered.
deliver() {
  [ -n "$NOTIFY_TELEGRAM_CHAT_ID" ] || { echo "no chat id (NOTIFY_TELEGRAM_CHAT_ID in $NOTIFY_ETC/notify.conf)" >&2; return 2; }
  tg_call sendMessage --data-urlencode "chat_id=$NOTIFY_TELEGRAM_CHAT_ID" \
    --data-urlencode "text=$1" --data "disable_web_page_preview=true" >/dev/null
}

enqueue() {
  mkdir -p "$QUEUE"; chmod 700 "$NOTIFY_VAR" "$QUEUE" 2>/dev/null || true
  printf '%s' "$1" > "$QUEUE/$(date -u +%Y%m%dT%H%M%S)-$$-$RANDOM.msg"
  # Bounded: during a long outage keep the newest messages only.
  ls -1 "$QUEUE"/*.msg 2>/dev/null | sort | head -n -"$QUEUE_MAX" | xargs -r rm -f
}

# Sends queued messages oldest first; stops at the first failure (Telegram still unreachable).
flush_queue() {
  [ -d "$QUEUE" ] || return 0
  local f n=0
  for f in $(ls -1 "$QUEUE"/*.msg 2>/dev/null | sort); do
    deliver "(delayed) $(cat "$f")" || return 1
    rm -f "$f"; n=$((n + 1))
  done
  [ "$n" -eq 0 ] || echo "server-notify: sent $n queued message(s)"
}

format() { # level project text
  local icon
  case "$1" in
    ok) icon="✅" ;; warn) icon="🟠" ;; error|crit) icon="🔴" ;; *) icon="ℹ️" ;;
  esac
  local head="$icon ${2:+$2 · }$NOTIFY_SERVER_NAME"
  # Telegram's limit is 4096 characters.
  printf '%s\n%s' "$head" "$3" | head -c 4000
}

cmd_send() {
  local level=info project=${NOTIFY_PROJECT:-} text=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --level) level=${2:?}; shift 2 ;;
      --project) project=${2:?}; shift 2 ;;
      --) shift; break ;;
      -*) die "unknown option $1" ;;
      *) break ;;
    esac
  done
  text=${1:-}
  [ "$text" = - ] && text=$(cat)
  [ -n "$text" ] || die "no message text"
  [ "$NOTIFY_ENABLED" = 1 ] || return 0
  # Not set up yet: drop (queueing would flood the chat with stale alerts once the token is added).
  if [ -z "$NOTIFY_TELEGRAM_TOKEN" ] || [ -z "$NOTIFY_TELEGRAM_CHAT_ID" ]; then
    echo "server-notify: not configured (token / chat id), message dropped" >&2; return 0
  fi
  local msg; msg=$(format "$level" "$project" "$text")
  exec 8>"/run/server-notify.lock" 2>/dev/null || exec 8>"/tmp/server-notify.lock"
  flock -w 60 8 || true
  if flush_queue && deliver "$msg" 2>/dev/null; then return 0; fi
  enqueue "$msg"
  echo "server-notify: Telegram not reachable, message queued in $QUEUE" >&2
}

cmd_test() {
  [ -n "$NOTIFY_TELEGRAM_TOKEN" ] || die "token missing: put NOTIFY_TELEGRAM_TOKEN=... in $NOTIFY_ETC/telegram.secrets"
  local me; me=$(tg_call getMe) || die "token rejected by Telegram: $me"
  echo "bot: @$(printf '%s' "$me" | sed -n 's/.*"username":"\([^"]*\)".*/\1/p')"
  [ -n "$NOTIFY_TELEGRAM_CHAT_ID" ] || die "chat id missing: run 'server-notify chats', put NOTIFY_TELEGRAM_CHAT_ID=... in $NOTIFY_ETC/notify.conf"
  deliver "$(format ok "" "Test message from server-notify. Alerts from this server arrive here.")" \
    || die "could not send to chat $NOTIFY_TELEGRAM_CHAT_ID (is the bot a member of that chat?)"
  echo "sent a test message to chat $NOTIFY_TELEGRAM_CHAT_ID"
}

cmd_chats() {
  command -v jq >/dev/null || die "jq is needed (apt-get install jq)"
  local up; up=$(tg_call getUpdates) || die "getUpdates failed: $up"
  local out
  out=$(printf '%s' "$up" | jq -r '[.result[] | (.message // .my_chat_member // .channel_post // .edited_message) | .chat? | select(.)]
    | unique_by(.id)[] | "\(.id)\t\(.type)\t\(.title // .username // .first_name // "")"')
  if [ -z "$out" ]; then
    echo "No chats seen yet. Add the bot to your group (or open the bot and press Start), send any"
    echo "message in that chat, then run 'server-notify chats' again (Telegram keeps updates ~24 h)."
  else
    printf 'chat id\ttype\tname\n%s\n' "$out"
    echo "Put the id (with its minus sign for groups) in $NOTIFY_ETC/notify.conf as NOTIFY_TELEGRAM_CHAT_ID."
  fi
}

case "${1:-}" in
  send) shift; cmd_send "$@" ;;
  test) cmd_test ;;
  chats) cmd_chats ;;
  flush) flush_queue ;;
  -h|--help|help|"") sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//' ;;
  *) die "unknown command $1 (send, test, chats, flush)" ;;
esac
