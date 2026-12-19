#!/usr/bin/env bash
# Entry Gate: COMPATIBILITY WRAPPER around provision.sh (kept so old notes and commands still work).
#
# Before provision.sh this script did the app part of a server setup at once (user, folders,
# database + roles, secrets, PM2 boot unit, backup cron, nginx site). It now runs exactly those
# provision.sh steps, applied immediately as before (no dry run), never the machine-wide ones:
#   DOMAIN=gate.example.com bash setup-server.sh
# equals
#   EG_DOMAIN=gate.example.com bash provision.sh --apply --yes \
#     --only packages,runtime,users,database,pm2,logrotate,nginx,backups
# Settings come from server.env next to this script (or /etc/entrygate/server.env); without one,
# the defaults are the shared-edge server of today (server.env.example). Prefer provision.sh.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
if [ -n "${DOMAIN:-}" ] && [ -z "${EG_DOMAIN:-}" ]; then export EG_DOMAIN=$DOMAIN; fi
exec bash "$HERE/provision.sh" --apply --yes \
  --only packages,runtime,users,database,pm2,logrotate,nginx,backups "$@"
