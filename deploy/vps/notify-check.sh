#!/usr/bin/env bash
# Entry Gate (Vedra Visit) project check for server-watch (deploy/server-notify). Installed by
# provision.sh (step alerts) as /etc/server-notify/checks.d/entrygate; server-watch runs it every
# 5 minutes and alerts on changes. Prints lines "key|ok|warn|crit|message" (server-watch format).
#
# Checks the backup status file written by entrygate-backup: last successful run and last
# off-server upload. The app, health URL and PM2 process are watched through watch.d/entrygate.conf.
# Status only, no personal data.
set -uo pipefail
. /usr/local/lib/entrygate/common.sh 2>/dev/null || { echo "entrygate-backup|warn|Vedra Visit: helper library missing (provision.sh --only backups)"; exit 0; }
P=${EG_NOTIFY_PROJECT:-Vedra Visit}
[ -f "$EG_SERVER_ENV" ] && . "$EG_SERVER_ENV"
P=${EG_NOTIFY_PROJECT:-$P}
MAX_H=26   # nightly backup + 2 h slack (same limit as verify-server.sh)

now=$(date +%s)
st=$EG_BACKUP_STATUS
if [ ! -f "$st" ]; then
  echo "entrygate-backup|crit|$P: no backup has run yet (no $st)"; exit 0
fi
get() { sed -n "s/^$1=//p" "$st" | tail -n1; }
last=$(get last_success_epoch); off=$(get last_db_offsite_epoch); target=$(get offsite_target)

age_h=$(( (now - ${last:-0}) / 3600 ))
if [ "$age_h" -ge "$MAX_H" ]; then echo "entrygate-backup|crit|$P: no successful backup for $age_h h"
else echo "entrygate-backup|ok|$P: last backup $age_h h ago"; fi

if [ -n "$target" ] && [ "$target" != none ]; then
  off_h=$(( (now - ${off:-0}) / 3600 ))
  if [ "$off_h" -ge "$MAX_H" ]; then echo "entrygate-offsite|crit|$P: database not copied to $target for $off_h h"
  else echo "entrygate-offsite|ok|$P: database copied to $target $off_h h ago"; fi
fi
exit 0
