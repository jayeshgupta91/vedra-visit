#!/usr/bin/env bash
# Entry Gate: OPT-IN host hardening of the shared VPS (SECURITY_PLAN B1, B5, B6, B11).
#
#   !! The server is SHARED with cozyinvites. Firewall, SSH and package-update changes affect
#   !! every app on it. Run this only with the owner's go and with whoever runs cozyinvites.
#
# DRY-RUN BY DEFAULT: without --apply it only READS the current state and prints what it would
# change. Nothing is installed, written or reloaded unless --apply is given.
#
# Usage (on the server, as root, from an uploaded copy of deploy/vps, see README.md):
#   bash harden-server.sh                      # dry run: checks + planned changes
#   bash harden-server.sh --apply              # apply (asks for confirmation)
#   bash harden-server.sh --apply --yes        # apply without the prompt
#   bash harden-server.sh --apply --skip-ufw   # leave the firewall alone (also: --skip-ssh,
#                                              #   --skip-fail2ban, --skip-upgrades)
# Optional env:
#   PROVIDER_CIDRS="a.b.c.d/nn e.f.g.h/nn"     allow 80/3000 ONLY from the provider's proxy ranges
#                                              (only if the provider publishes them; default: any)
#
# What it does (idempotent; every step can be re-run):
#   checks  B1 trusted proxy: cozy-common.conf must trust only the provider's proxy addresses
#           B5 Postgres (5432) and the API (4100) must listen on loopback only
#   B5  ufw: default deny incoming, allow outgoing; allow the SSH port (rate-limited), 80, 3000
#   B6  sshd: keys only, root by key only (deploy.sh keeps working), MaxAuthTries 3,
#       LoginGraceTime 20, via /etc/ssh/sshd_config.d/10-entrygate-hardening.conf, `sshd -t`
#       before reloading; refused when root has no authorized SSH key
#   B6  fail2ban with the sshd jail (1 h ban after 5 failures in 10 min)
#   B11 unattended-upgrades for security updates only, never an automatic reboot
#
# Before --apply: keep your current SSH session OPEN and test a NEW session after the sshd step.
set -euo pipefail

APPLY=0; ASSUME_YES=0
SKIP_UFW=0; SKIP_SSH=0; SKIP_F2B=0; SKIP_UPG=0
for arg in "$@"; do
  case "$arg" in
    --apply) APPLY=1 ;;
    --yes) ASSUME_YES=1 ;;
    --skip-ufw) SKIP_UFW=1 ;;
    --skip-ssh) SKIP_SSH=1 ;;
    --skip-fail2ban) SKIP_F2B=1 ;;
    --skip-upgrades) SKIP_UPG=1 ;;
    -h|--help) sed -n '2,33p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg (see --help)"; exit 2 ;;
  esac
done

WARNINGS=0
say()  { echo "==> $*"; }
warn() { echo "!!> $*"; WARNINGS=$((WARNINGS + 1)); }
# Runs a command only with --apply; otherwise prints it.
run() {
  if [ "$APPLY" = 1 ]; then "$@"; else echo "    [dry-run] would run: $*"; fi
}
# Installs packages only with --apply (one apt-get update per run).
APT_UPDATED=0
install_pkg() {
  if [ "$APPLY" = 1 ] && [ "$APT_UPDATED" = 0 ]; then apt-get update -q; APT_UPDATED=1; fi
  run env DEBIAN_FRONTEND=noninteractive apt-get install -y -q "$@"
}
# Writes stdin to a file only with --apply (mode 644, root); otherwise prints it.
put_file() { # path
  local content; content=$(cat)
  if [ "$APPLY" = 1 ]; then
    printf '%s\n' "$content" > "$1"; chmod 644 "$1"
    echo "    wrote $1"
  else
    echo "    [dry-run] would write $1:"; printf '%s\n' "$content" | sed 's/^/      | /'
  fi
}

cat <<'BANNER'
====================================================================================
 Entry Gate host hardening (SECURITY_PLAN B1, B5, B6, B11)
 WARNING: this server is SHARED with cozyinvites (and possibly other apps).
 The firewall, SSH and update settings below apply to the WHOLE machine.
 Agree the change with the cozyinvites owner first, keep this SSH session open,
 and test a new SSH login before closing it.
====================================================================================
BANNER
if [ "$APPLY" = 1 ]; then say "Mode: APPLY"; else say "Mode: DRY RUN (nothing will be changed; add --apply to change)"; fi
if [ "$APPLY" = 1 ] && [ "$ASSUME_YES" = 0 ]; then
  if [ -t 0 ]; then
    read -r -p "Change this SHARED server now? Type 'yes' to continue: " answer
    [ "$answer" = yes ] || { echo 'Aborted, nothing changed.'; exit 1; }
  else
    echo 'Not a terminal: add --yes to confirm --apply.'; exit 1
  fi
fi

if [ "$(id -u)" -ne 0 ]; then
  if [ "$APPLY" = 1 ]; then echo "Run as root."; exit 1; fi
  warn "not root: some read-only checks may be incomplete"
fi
if ! command -v apt-get >/dev/null; then
  if [ "$APPLY" = 1 ]; then echo "Only Debian/Ubuntu (apt) is supported."; exit 1; fi
  warn "apt-get not found: install steps are Debian/Ubuntu only"
fi

# ------------------------------------------------------------------------------------------------
say "Check B1: trusted proxy (real client IP) in cozy-common.conf"
# Every per-IP limit (nginx eg_* zones, the API's limits) and the IP in the audit trail rely on the
# real visitor address. nginx's real_ip module replaces the address with X-Forwarded-For /
# X-Real-IP ONLY when the connection comes from a set_real_ip_from range. If that range is
# 0.0.0.0/0, anyone can choose their own IP with one header. We do not guess the provider's ranges.
COZY=/etc/nginx/conf.d/cozy-common.conf
if [ -f "$COZY" ]; then
  grep -nE '^\s*(set_real_ip_from|real_ip_header|real_ip_recursive)\b' "$COZY" | sed 's/^/    /' || true
  if grep -qE '^\s*set_real_ip_from\s+(0\.0\.0\.0/0|::/0|all)\s*;' "$COZY"; then
    warn "cozy-common.conf trusts EVERY address (0.0.0.0/0 or ::/0): any client can spoof its IP."
    warn "  Ask the provider for its proxy IP ranges and list only those in set_real_ip_from."
    warn "  Until then the per-IP limits can be bypassed (SECURITY_PLAN B1)."
  elif ! grep -qE '^\s*set_real_ip_from\b' "$COZY"; then
    warn "cozy-common.conf has no set_real_ip_from: nginx sees the provider's proxy as the client,"
    warn "  so every visitor shares ONE rate-limit bucket. Add the provider's ranges (SECURITY_PLAN B1)."
  else
    echo "    OK: set_real_ip_from is restricted. Check the ranges above against the provider's list."
  fi
else
  warn "$COZY not found: \$cozy_proto and the real-IP settings come from it (nginx -t will fail without it)"
fi
echo "    Live check from OUTSIDE the server (should still end in 429, and the audit IP must be yours):"
echo "      for i in \$(seq 1 25); do curl -s -o /dev/null -w '%{http_code} ' -H 'X-Forwarded-For: 1.2.3.\$i' \\"
echo "        -H 'Content-Type: application/json' -d '{\"login\":\"x@y.z\",\"password\":\"x\"}' https://<domain>/api/v1/auth/login; done"

# ------------------------------------------------------------------------------------------------
say "Check B5: Postgres (5432) and the API (4100) listen on loopback only"
if command -v ss >/dev/null; then
  for port in 5432 4100; do
    lines=$(ss -Htln "sport = :$port" 2>/dev/null | awk '{print $4}' || true)
    if [ -z "$lines" ]; then
      echo "    port $port: nothing listening"
      continue
    fi
    bad=$(printf '%s\n' "$lines" | grep -vE '^(127\.[0-9.]+|\[::1\]|::1):' || true)
    if [ -n "$bad" ]; then
      warn "port $port listens on a public address: $(echo "$bad" | tr '\n' ' ')"
      [ "$port" = 5432 ] && warn "  set listen_addresses = 'localhost' in postgresql.conf (affects cozyinvites too)"
      [ "$port" = 4100 ] && warn "  remove API_HOST from /srv/entrygate/shared/api.env (default 127.0.0.1)"
    else
      echo "    port $port: loopback only ($(echo "$lines" | tr '\n' ' '))"
    fi
  done
else
  warn "ss not found: cannot check listening ports"
fi

# SSH port actually in use (so the firewall never locks it out).
SSH_PORT=22
if command -v sshd >/dev/null; then
  SSH_PORT=$(sshd -T 2>/dev/null | awk '/^port /{print $2; exit}' || true)
  SSH_PORT=${SSH_PORT:-22}
fi
echo "    SSH port in use: $SSH_PORT"

# ------------------------------------------------------------------------------------------------
if [ "$SKIP_UFW" = 1 ]; then
  say "B5 firewall: skipped (--skip-ufw)"
else
  say "B5 firewall (ufw): deny incoming except SSH ($SSH_PORT, rate-limited), 80 and 3000"
  if command -v docker >/dev/null; then
    warn "docker is installed: published container ports bypass ufw (Docker writes its own iptables rules)."
    warn "  Check 'docker ps' for published ports before relying on ufw."
  fi
  if command -v ufw >/dev/null; then
    ufw status verbose 2>/dev/null | sed 's/^/    /' || true
  else
    install_pkg ufw
  fi
  run ufw default deny incoming
  run ufw default allow outgoing
  # `limit`: more than 6 new connections in 30 s from one address are dropped (brute force).
  run ufw limit "$SSH_PORT/tcp" comment 'ssh (rate-limited)'
  if [ -n "${PROVIDER_CIDRS:-}" ]; then
    for cidr in $PROVIDER_CIDRS; do
      run ufw allow from "$cidr" to any port 80 proto tcp comment 'provider proxy -> nginx'
      run ufw allow from "$cidr" to any port 3000 proto tcp comment 'provider proxy -> nginx'
    done
  else
    echo "    PROVIDER_CIDRS not set: 80 and 3000 stay open to everyone (nginx still redirects http)."
    run ufw allow 80/tcp comment 'nginx (provider maps the domain here)'
    run ufw allow 3000/tcp comment 'nginx (provider maps the domain here)'
  fi
  run ufw --force enable
fi

# ------------------------------------------------------------------------------------------------
SSHD_DROPIN=/etc/ssh/sshd_config.d/10-entrygate-hardening.conf
if [ "$SKIP_SSH" = 1 ]; then
  say "B6 sshd: skipped (--skip-ssh)"
else
  say "B6 sshd: keys only, root by key only"
  if command -v sshd >/dev/null; then
    sshd -T 2>/dev/null | grep -E '^(passwordauthentication|kbdinteractiveauthentication|permitrootlogin|maxauthtries|logingracetime) ' | sed 's/^/    now: /' || true
  fi
  KEYS=/root/.ssh/authorized_keys
  if [ ! -s "$KEYS" ]; then
    warn "$KEYS is empty or missing: refusing to disable password login (you would be locked out)."
    SKIP_SSH=1
  elif ! grep -qE '^\s*Include\s+/etc/ssh/sshd_config\.d/\*\.conf' /etc/ssh/sshd_config 2>/dev/null; then
    warn "/etc/ssh/sshd_config does not include sshd_config.d/*.conf: add the settings by hand instead."
    SKIP_SSH=1
  fi
  if [ "$SKIP_SSH" = 0 ]; then
    # The first value sshd reads wins, and sshd_config.d files are read in name order before the
    # rest of sshd_config: "10-" comes before e.g. cloud-init's 50-cloud-init.conf.
    put_file "$SSHD_DROPIN" <<'EOF'
# Entry Gate host hardening (deploy/vps/harden-server.sh, SECURITY_PLAN B6). Remove to undo.
PasswordAuthentication no
KbdInteractiveAuthentication no
# deploy.sh logs in as root with a key; that keeps working.
PermitRootLogin prohibit-password
MaxAuthTries 3
LoginGraceTime 20
EOF
    if [ "$APPLY" = 1 ]; then
      if sshd -t; then
        systemctl reload ssh 2>/dev/null || systemctl reload sshd
        echo "    sshd reloaded. NOW open a NEW ssh session to check you can still log in."
      else
        rm -f "$SSHD_DROPIN"
        warn "sshd -t failed: the drop-in was removed, sshd was not reloaded."
      fi
    else
      echo "    [dry-run] would run: sshd -t && systemctl reload ssh"
    fi
  fi
fi

# ------------------------------------------------------------------------------------------------
if [ "$SKIP_F2B" = 1 ]; then
  say "B6 fail2ban: skipped (--skip-fail2ban)"
else
  say "B6 fail2ban: sshd jail"
  command -v fail2ban-client >/dev/null || install_pkg fail2ban
  put_file /etc/fail2ban/jail.d/entrygate-sshd.local <<EOF
# Entry Gate host hardening (deploy/vps/harden-server.sh, SECURITY_PLAN B6). Remove to undo.
[sshd]
enabled  = true
port     = $SSH_PORT
backend  = systemd
maxretry = 5
findtime = 10m
bantime  = 1h
EOF
  run systemctl enable --now fail2ban
  run systemctl restart fail2ban
  if [ "$APPLY" = 1 ]; then
    sleep 2
    fail2ban-client status sshd | sed 's/^/    /' || warn "fail2ban sshd jail not running"
  fi
fi

# ------------------------------------------------------------------------------------------------
if [ "$SKIP_UPG" = 1 ]; then
  say "B11 unattended-upgrades: skipped (--skip-upgrades)"
else
  say "B11 unattended-upgrades: security updates only, no automatic reboot"
  dpkg -s unattended-upgrades >/dev/null 2>&1 || install_pkg unattended-upgrades
  put_file /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
  # The distro's 50unattended-upgrades already limits origins to the security pocket; this file
  # (read after it) only makes sure nothing reboots the shared server on its own.
  put_file /etc/apt/apt.conf.d/52entrygate-unattended-upgrades <<'EOF'
// Entry Gate host hardening (SECURITY_PLAN B11). Shared server: reboots are planned by hand.
Unattended-Upgrade::Automatic-Reboot "false";
Unattended-Upgrade::Remove-Unused-Dependencies "false";
EOF
  run unattended-upgrade --dry-run
fi

# ------------------------------------------------------------------------------------------------
echo
if [ "$APPLY" = 1 ]; then
  say "Done ($WARNINGS warning(s)). Check: ufw status verbose; fail2ban-client status sshd;"
  echo "    ssh -o PubkeyAuthentication=no root@<server>   (must be refused)"
else
  say "Dry run finished ($WARNINGS warning(s)). Nothing was changed. Re-run with --apply to change."
fi
