#!/usr/bin/env bash
# server-notify installer: puts server-notify + server-watch on a Linux server (Debian/Ubuntu).
#
# Standalone and project-neutral: copy the server-notify/ folder to any server or project and run
#   sudo bash install.sh            (idempotent: never overwrites an existing config or secret)
#   sudo bash install.sh --no-watch (only the sender; no 5-minute health cron)
# Then: put the bot token in /etc/server-notify/telegram.secrets, run `server-notify chats`, put
# the chat id in /etc/server-notify/notify.conf, run `server-notify test`. See README.md.
set -euo pipefail
umask 022
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
WATCH=1
for a in "$@"; do
  case "$a" in
    --no-watch) WATCH=0 ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) echo "unknown option $a" >&2; exit 1 ;;
  esac
done
[ "$(id -u)" -eq 0 ] || { echo "run as root (sudo)" >&2; exit 1; }

missing=""
for t in curl jq flock; do command -v "$t" >/dev/null || missing="$missing $t"; done
if [ -n "$missing" ]; then
  echo "installing:$missing"
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends curl jq util-linux >/dev/null
fi

install -m 755 "$HERE/server-notify.sh" /usr/local/bin/server-notify
install -m 755 "$HERE/server-watch.sh" /usr/local/bin/server-watch
install -d -o root -g root -m 700 /etc/server-notify /etc/server-notify/watch.d /etc/server-notify/checks.d /var/lib/server-notify
[ -f /etc/server-notify/notify.conf ] || install -o root -g root -m 600 "$HERE/notify.conf.example" /etc/server-notify/notify.conf
[ -f /etc/server-notify/watch.conf ] || install -o root -g root -m 600 "$HERE/watch.conf.example" /etc/server-notify/watch.conf
if [ ! -f /etc/server-notify/telegram.secrets ]; then
  printf '%s\n' "# Telegram bot token from @BotFather (root 600). One line, no quotes." "NOTIFY_TELEGRAM_TOKEN=" \
    > /etc/server-notify/telegram.secrets
fi
chown root:root /etc/server-notify/telegram.secrets; chmod 600 /etc/server-notify/telegram.secrets

if [ "$WATCH" = 1 ]; then
  cat > /etc/cron.d/server-notify <<'EOF'
# server-notify: health checks every 5 minutes; alerts only on change (server-watch).
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
*/5 * * * * root /usr/local/bin/server-watch >> /var/log/server-notify.log 2>&1
EOF
  chmod 644 /etc/cron.d/server-notify
else
  rm -f /etc/cron.d/server-notify
fi

# /var/log is root:syslog 775 on Ubuntu: logrotate needs to be told the group.
cat > /etc/logrotate.d/server-notify <<EOF
/var/log/server-notify.log {
    su root $(stat -c %G /var/log)
    monthly
    rotate 6
    missingok
    notifempty
    compress
}
EOF
chmod 644 /etc/logrotate.d/server-notify

echo "installed: /usr/local/bin/server-notify, /usr/local/bin/server-watch$([ "$WATCH" = 1 ] && echo ', cron every 5 min')"
grep -q '^NOTIFY_TELEGRAM_TOKEN=.' /etc/server-notify/telegram.secrets \
  || echo "next: put the bot token in /etc/server-notify/telegram.secrets"
grep -q '^NOTIFY_TELEGRAM_CHAT_ID=.' /etc/server-notify/notify.conf \
  || echo "next: server-notify chats, then NOTIFY_TELEGRAM_CHAT_ID in /etc/server-notify/notify.conf, then server-notify test"
