#!/usr/bin/env bash
# Entry Gate: COMPATIBILITY WRAPPER around provision.sh for the machine-wide hardening
# (SECURITY_PLAN B5, B6, B10, B11). Kept so old notes and commands still work. Prefer:
#   bash provision.sh --host-wide --only firewall,ssh,fail2ban,upgrades [--apply]
#
#   !! On a SHARED server (cozyinvites) these settings affect every app on it. Run only with the
#   !! owner's go and with whoever runs the other app. Keep your SSH session open.
#
# DRY-RUN BY DEFAULT, as before:
#   bash harden-server.sh                      # dry run: checks + planned changes
#   bash harden-server.sh --apply              # apply (asks for confirmation)
#   bash harden-server.sh --apply --yes        # apply without the prompt
#   bash harden-server.sh --apply --skip-ufw   # leave the firewall alone (also: --skip-ssh,
#                                              #   --skip-fail2ban, --skip-upgrades)
# Old env PROVIDER_CIDRS="a.b.c.d/nn ..." = EG_TRUSTED_PROXY_CIDRS + EG_EDGE_ONLY_FIREWALL=yes
# (allow the web ports only from the provider's proxy ranges). Better: set them in server.env.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
args=(--host-wide); steps="firewall,ssh,fail2ban,upgrades"
for arg in "$@"; do
  case "$arg" in
    --skip-ufw) steps=${steps/firewall/} ;;
    --skip-ssh) steps=${steps/ssh/} ;;
    --skip-fail2ban) steps=${steps/fail2ban/} ;;
    --skip-upgrades) steps=${steps/upgrades/} ;;
    -h|--help) sed -n '2,19p' "$0"; exit 0 ;;
    *) args+=("$arg") ;;
  esac
done
steps=$(echo "$steps" | tr -s ',' | sed 's/^,//; s/,$//')
[ -n "$steps" ] || { echo "Every part skipped: nothing to do."; exit 0; }
if [ -n "${PROVIDER_CIDRS:-}" ]; then
  export EG_TRUSTED_PROXY_CIDRS=$PROVIDER_CIDRS EG_EDGE_ONLY_FIREWALL=yes
fi
# Hardening does not need the site's domain; keep old invocations without server.env working.
if [ ! -f "$HERE/server.env" ] && [ ! -f /etc/entrygate/server.env ]; then
  export EG_DOMAIN=${EG_DOMAIN:-${DOMAIN:-harden.invalid}}
fi
exec bash "$HERE/provision.sh" "${args[@]}" --only "$steps"
