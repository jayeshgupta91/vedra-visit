#!/usr/bin/env bash
# Entry Gate restore (SECURITY_PLAN B12). Installed as /usr/local/bin/entrygate-restore by
# provision.sh. Run as root on the server. docs/SERVER_SECURITY.md "Restore" has the full runbook.
#
# The private age key should NOT come to the server: decrypt on your own computer and pipe the
# plain (gzip) stream in with `--db -`:
#   age -d -i ~/entrygate-backup.key db-<stamp>.sql.gz.age | ssh <server> entrygate-restore --test --db -
# A post-quantum key pair (age1pq1... / AGE-SECRET-KEY-PQ-1...) needs age >= 1.3 wherever it
# decrypts: on the owner's computer too (ADR-052).
#
# Modes:
#   --test   (default) restore the DB into a SCRATCH database (entrygate_restore_test), verify
#            every tenant's audit hash chain with the app's own verifier (read-only), show row
#            counts, check the set's checksums, then drop the scratch database (--keep keeps it).
#            The live database and files are not touched. Monthly restore test.
#   --live   replace the LIVE database (and photos / audit archive files when given). Takes a
#            local restore point first, stops the API, restores, re-applies grants, starts the API,
#            verifies the chain. Asks you to type the database name (or --yes).
#   --verify-chain        only verify the audit chain of the live database (read-only).
#   --list-remote         list the DB backup sets in the off-server copy (R2 / rclone target).
#   --fetch <stamp> [--tier daily|weekly|monthly]
#                         download a DB set (still encrypted) into /var/backups/entrygate/fetched-<stamp>/
#   --restore-files uploads|audit-archive|all --identity KEYFILE [--live]
#                         rebuild the photo / audit-archive folder from the incremental off-server
#                         copy (files/<kind>/<path>.age): download, check, decrypt each file.
#                         Without --live into /var/backups/entrygate/restored-<kind>/ for a look;
#                         with --live into the real folder (files already there are kept).
#                         This one needs the private key ON the server: shred it afterwards.
#   --list-files [N]      show N (default 5) random photo objects of the off-server copy
#   --cat-remote <kind/path.age>
#                         print one encrypted object (photo test without the key on the server:
#                         ssh <server> entrygate-restore --cat-remote uploads/x.jpg.age | age -d -i key > x.jpg)
#
# Inputs (for --test / --live):
#   --db FILE|-                db-<stamp>.sql.gz[.age] or - (decrypted gzip SQL on stdin)
#   --uploads FILE             uploads-<stamp>.tar.gz[.age]        (--live; local tar sets only,
#   --audit-archive FILE       audit-archive-<stamp>.tar.gz[.age]   i.e. servers without an off-server target)
#   --identity KEYFILE         age private key, only if you must decrypt ON the server (then
#                              `shred -u` it right after)
#   --scratch NAME --keep --skip-chain --yes
set -euo pipefail
umask 077

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
if [ -f "$HERE/lib/common.sh" ]; then . "$HERE/lib/common.sh"
elif [ -f /usr/local/lib/entrygate/common.sh ]; then . /usr/local/lib/entrygate/common.sh
else echo "entrygate-restore: lib/common.sh not found" >&2; exit 1; fi

MODE="test"; DB_IN=""; UPLOADS_IN=""; AUDIT_IN=""; IDENTITY=""; SCRATCH=entrygate_restore_test
KEEP=0; SKIP_CHAIN=0; ASSUME_YES=0; FETCH=""; TIER=daily; FILES_KIND=""; LIVE=0; LIVE_FILES=0; NFILES=5; CAT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --test) MODE="test" ;;
    --live) LIVE=1 ;;
    --restore-files) MODE=files; FILES_KIND=${2:?--restore-files needs uploads, audit-archive or all}; shift ;;
    --list-files) MODE=listfiles; if [[ ${2:-} =~ ^[0-9]+$ ]]; then NFILES=$2; shift; fi ;;
    --cat-remote) MODE="cat"; CAT=${2:?--cat-remote needs kind/path.age}; shift ;;
    --verify-chain) MODE=verify ;;
    --list-remote) MODE=list ;;
    --fetch) MODE=fetch; FETCH=${2:?--fetch needs a stamp}; shift ;;
    --tier) TIER=${2:?}; shift ;;
    --db) DB_IN=${2:?}; shift ;;
    --uploads) UPLOADS_IN=${2:?}; shift ;;
    --audit-archive) AUDIT_IN=${2:?}; shift ;;
    --identity) IDENTITY=${2:?}; shift ;;
    --scratch) SCRATCH=${2:?}; shift ;;
    --keep) KEEP=1 ;;
    --skip-chain) SKIP_CHAIN=1 ;;
    --yes) ASSUME_YES=1 ;;
    -h|--help) sed -n '2,40p' "$0"; exit 0 ;;
    *) die "unknown option $1 (see --help)" ;;
  esac
  shift
done
# --live means "the real folder" for --restore-files and "the live database" otherwise.
if [ "$LIVE" = 1 ]; then if [ "$MODE" = files ]; then LIVE_FILES=1; elif [ "$MODE" = test ]; then MODE=live; fi; fi
[ "$(id -u)" -eq 0 ] || die "run as root"
: "${EG_DOMAIN:=restore.invalid}"   # not needed here; old installs may have no server.env
eg_init_config "" ""
EG_APPLY=1
[[ $SCRATCH =~ ^entrygate_restore_[a-z0-9_]{1,40}$|^entrygate_restore_test$ ]] || die "--scratch must start with entrygate_restore_"
[[ $TIER =~ ^(daily|weekly|monthly)$ ]] || die "--tier must be daily, weekly or monthly"
[ -z "$FETCH" ] || [[ $FETCH =~ ^[0-9]{8}-[0-9]{6}$ ]] || die "--fetch needs a stamp like 20261220-040000"
[ -z "$IDENTITY" ] || warn "a private key is on this server now: run 'shred -u $IDENTITY' when you are done"
# A post-quantum identity (AGE-SECRET-KEY-PQ-1...) needs age >= 1.3 to decrypt (ADR-052).
if [ -n "$IDENTITY" ] && [ -r "$IDENTITY" ] && grep -q '^AGE-SECRET-KEY-PQ-' "$IDENTITY"; then
  av=$(eg_age_version)
  { [ -n "$av" ] && eg_ver_ge "$av" "$EG_AGE_PQ_MIN"; } \
    || die "the identity is post-quantum: age ${av:-(missing or unknown version)} cannot decrypt it, needs >= $EG_AGE_PQ_MIN (provision.sh --only packages)"
fi

# Prints the plain (gzip) content of a backup file: decrypts .age files, '-' = stdin.
open_input() { # file
  local f=$1
  if [ "$f" = - ]; then cat; return; fi
  [ -r "$f" ] || die "cannot read $f"
  if [[ $f == *.age ]]; then
    [ -n "$IDENTITY" ] || die "$f is encrypted: decrypt on your computer and pipe it with '-' (see --help), or pass --identity"
    age -d -i "$IDENTITY" "$f"
  else
    cat "$f"
  fi
}

# Checks a set's checksums when the manifest sits next to the file (encrypted files are checked
# as stored, so this needs no key).
check_manifest() { # file
  local f=$1 dir stamp m
  [ "$f" != - ] || return 0
  dir=$(dirname "$f"); stamp=$(basename "$f" | grep -oE '[0-9]{8}-[0-9]{6}' || true)
  m="$dir/manifest-$stamp.sha256"
  if [ -n "$stamp" ] && [ -f "$m" ]; then
    ( cd "$dir" && sha256sum --quiet -c "$(basename "$m")" ) && info "checksums OK ($m)" || die "checksum mismatch in $m: the backup is damaged or was changed"
  else
    info "no manifest next to $f: checksums not checked"
  fi
}

app_url_for_db() { # db -> DATABASE_URL of the app role, pointing at db
  local url; url=$(eg_env_get "$EG_API_ENV" DATABASE_URL)
  [ -n "$url" ] || return 1
  printf '%s' "${url%/*}/$1"
}

verify_chain() { # db
  local db=$1 url script=$EG_LIB/verify-audit-chain.mjs
  [ -f "$script" ] || script=$HERE/verify-audit-chain.mjs
  if [ ! -f "$EG_BASE/current/apps/api/dist/modules/audit/audit-chain.js" ]; then
    warn "no release in $EG_BASE/current yet: audit chain NOT verified (deploy, then: entrygate-restore --verify-chain)"
    return 0
  fi
  url=$(app_url_for_db "$db") || { warn "no DATABASE_URL in $EG_API_ENV: chain not verified"; return 0; }
  say "audit chain of $db (read-only, the app's own verifier)"
  # The URL goes through stdin, never argv (ps shows argv).
  if printf '%s' "$url" | runuser -u "$EG_APP_USER" -- node "$script" --release "$EG_BASE/current" | sed 's/^/    /'; then
    info "audit chain: every tenant OK"
  else
    warn "audit chain: BROKEN or not checkable (see above). Keep this backup and investigate (SERVER_SECURITY.md 'Incident')."
    return 1
  fi
}

load_db() { # target-db source
  local db=$1 src=$2
  say "loading the dump into $db"
  open_input "$src" | gunzip -c | eg_psql -d "$db" >/dev/null
  eg_pg_apply_db_grants "$db"
  info "loaded; grants, UTC and B9 limits applied"
}

counts() { # db
  eg_psql -At -d "$1" <<'SQL' | sed 's/^/    /'
select 'tenants: ' || count(*) from tenants;
select 'users: ' || count(*) from users;
select 'visits: ' || (select count(*) from visits);
select 'audit rows: ' || count(*) from audit_logs;
select 'newest audit row (UTC): ' || coalesce(max(at)::text, '-') from audit_logs;
SQL
}

extract_into() { # source dir
  open_input "$1" | gunzip -c | runuser -u "$EG_APP_USER" -- tar -x --no-same-owner -f - -C "$2"
}

# Rebuilds one folder from files/<kind>/ of the off-server copy. LIVE_FILES=1 writes into the
# real folder as the app user and never replaces a file that is already there.
restore_files() { # kind
  local kind=$1 dl target n=0 bad=0 f rel
  [ -n "$IDENTITY" ] || die "--restore-files needs --identity (the private key; shred it afterwards)"
  dl=$(mktemp -d "$EG_BACKUP_DIR/.download-XXXX")
  if [ "$LIVE_FILES" = 1 ]; then
    if [ "$kind" = uploads ]; then target=$EG_UPLOADS; else target=$EG_AUDIT_ARCHIVE; fi
  else
    target=$EG_BACKUP_DIR/restored-$kind; mkdir -p "$target"
  fi
  say "downloading files/$kind (encrypted) ..."
  rclone copy -q --transfers 8 "$EG_REMOTE_BASE/files/$kind" "$dl" || { rm -rf "$dl"; die "download failed"; }
  say "decrypting into $target"
  while IFS= read -r -d '' f; do
    rel=${f#"$dl"/}; rel=${rel%.age}
    if [ -e "$target/$rel" ]; then continue; fi
    mkdir -p "$target/$(dirname "$rel")"
    if age -d -i "$IDENTITY" -o "$target/$rel.part" "$f"; then mv "$target/$rel.part" "$target/$rel"; n=$((n + 1))
    else rm -f "$target/$rel.part"; bad=$((bad + 1)); fi
  done < <(find "$dl" -type f -name '*.age' -print0)
  rm -rf "$dl"
  if [ "$LIVE_FILES" = 1 ]; then chown -R "$EG_APP_USER:$EG_APP_USER" "$target"; chmod 700 "$target"; fi
  info "files/$kind: $n restored, $bad could not be decrypted"
  [ "$bad" = 0 ]
}

case "$MODE" in
  list|fetch|files|listfiles|cat)
    case "$EG_BACKUP_TARGET" in r2|rclone) ;; *) die "this needs EG_BACKUP_TARGET r2 or rclone (rsync: copy back from the target by hand)" ;; esac
    eg_have rclone || die "rclone is not installed"
    eg_remote_setup
    case "$MODE" in
      list)
        for t in daily weekly monthly; do
          echo "db/$t:"; rclone lsf --dirs-only "$EG_REMOTE_BASE/db/$t/" 2>/dev/null | sed 's#/$##; s/^/    /' || echo "    (none)"
        done
        for k in uploads audit-archive; do
          echo "files/$k: $(rclone size --json "$EG_REMOTE_BASE/files/$k" 2>/dev/null | jq -r '"\(.count) objects, \(.bytes/1048576|floor) MB"' 2>/dev/null || echo '?')"
        done ;;
      fetch)
        dest=$EG_BACKUP_DIR/fetched-$FETCH
        rclone copy -q "$EG_REMOTE_BASE/db/$TIER/$FETCH" "$dest" || die "download failed"
        ( cd "$dest" && sha256sum --quiet --ignore-missing -c "manifest-$FETCH.sha256" ) && info "checksums OK"
        ls -l "$dest" | sed 's/^/    /'
        info "next (on your computer): ssh <server> cat $dest/db-$FETCH.sql.gz.age | age -d -i <key> | ssh <server> entrygate-restore --test --db -" ;;
      files)
        rc=0
        case "$FILES_KIND" in
          uploads|audit-archive) restore_files "$FILES_KIND" || rc=1 ;;
          all) restore_files uploads || rc=1; restore_files audit-archive || rc=1 ;;
          *) die "--restore-files uploads|audit-archive|all" ;;
        esac
        warn "shred the private key now: shred -u $IDENTITY"
        exit "$rc" ;;
      listfiles)
        rclone lsf -R --files-only "$EG_REMOTE_BASE/files/uploads" 2>/dev/null | shuf -n "$NFILES" | sed 's#^#uploads/#' ;;
      cat)
        [[ $CAT =~ ^(uploads|audit-archive)/[A-Za-z0-9._/-]+\.age$ && $CAT != *..* ]] || die "--cat-remote expects uploads/<path>.age or audit-archive/<path>.age"
        rclone cat "$EG_REMOTE_BASE/files/$CAT" ;;
    esac
    exit 0 ;;
  verify)
    verify_chain "$EG_DB_NAME"; exit $? ;;
esac

[ -n "$DB_IN" ] || die "--db FILE (or --db - with the decrypted stream on stdin) is required"
check_manifest "$DB_IN"

if [ "$MODE" = test ]; then
  [ -z "$UPLOADS_IN" ] || check_manifest "$UPLOADS_IN"
  say "restore TEST into scratch database $SCRATCH (live data untouched)"
  runuser -u postgres -- dropdb --if-exists --force "$SCRATCH" 2>/dev/null || runuser -u postgres -- dropdb --if-exists "$SCRATCH"
  runuser -u postgres -- createdb -O "$EG_OWNER_ROLE" -E UTF8 -T template0 "$SCRATCH"
  rc=0
  load_db "$SCRATCH" "$DB_IN" || rc=1
  [ "$rc" = 0 ] && counts "$SCRATCH"
  if [ "$rc" = 0 ] && [ "$SKIP_CHAIN" = 0 ]; then verify_chain "$SCRATCH" || rc=1; fi
  if [ "$KEEP" = 1 ]; then info "kept $SCRATCH (drop it when done: runuser -u postgres -- dropdb $SCRATCH)"
  else runuser -u postgres -- dropdb --if-exists "$SCRATCH"; info "scratch database dropped"; fi
  if [ "$rc" = 0 ]; then say "RESTORE TEST PASSED ($(date -u +%Y-%m-%dT%H:%MZ)). Note it in SERVER_SECURITY.md's restore log."
  else say "RESTORE TEST FAILED"; fi
  exit "$rc"
fi

# ---- live restore ---------------------------------------------------------------------------------
cat <<EOF
====================================================================================
 LIVE RESTORE of database '$EG_DB_NAME'$( [ -n "$UPLOADS_IN" ] && echo ' + photos' )$( [ -n "$AUDIT_IN" ] && echo ' + audit archive files' )
 The current database is REPLACED. A local restore point is taken first.
 Audit rows written since the backup are lost from the database (the restore point keeps them).
====================================================================================
EOF
if [ "$ASSUME_YES" = 0 ]; then
  [ -t 0 ] && [ "$DB_IN" != - ] || die "with --db - (stdin) add --yes; otherwise run in a terminal"
  read -r -p "Type the database name ($EG_DB_NAME) to continue: " answer
  [ "$answer" = "$EG_DB_NAME" ] || { echo "Aborted, nothing changed."; exit 1; }
fi
if [ "$(eg_psql -At <<<"select 1 from pg_database where datname = '$EG_DB_NAME'")" = 1 ]; then
  say "restore point first"
  /usr/local/bin/entrygate-backup --local-only || die "could not take the restore point; nothing changed"
fi
API_WAS_RUNNING=0
if runuser -l "$EG_APP_USER" -c 'pm2 describe entrygate-api' >/dev/null 2>&1; then
  API_WAS_RUNNING=1; runuser -l "$EG_APP_USER" -c 'pm2 stop entrygate-api' >/dev/null; info "API stopped"
fi
runuser -u postgres -- dropdb --if-exists --force "$EG_DB_NAME"
runuser -u postgres -- createdb -O "$EG_OWNER_ROLE" -E UTF8 -T template0 "$EG_DB_NAME"
load_db "$EG_DB_NAME" "$DB_IN"
counts "$EG_DB_NAME"
if [ -n "$UPLOADS_IN" ]; then
  check_manifest "$UPLOADS_IN"; say "photos into $EG_UPLOADS (existing files kept, same names replaced)"
  extract_into "$UPLOADS_IN" "$EG_UPLOADS"
fi
if [ -n "$AUDIT_IN" ]; then
  check_manifest "$AUDIT_IN"; say "audit archive files into $EG_AUDIT_ARCHIVE"
  extract_into "$AUDIT_IN" "$EG_AUDIT_ARCHIVE"
fi
if [ "$API_WAS_RUNNING" = 1 ]; then
  runuser -l "$EG_APP_USER" -c 'pm2 start entrygate-api' >/dev/null; info "API started"
else
  info "API was not running under PM2: deploy (deploy.sh) to start it; it also applies newer migrations"
fi
[ "$SKIP_CHAIN" = 1 ] || verify_chain "$EG_DB_NAME" || true
say "LIVE RESTORE done. Check: entrygate-verify, then sign in and look at today's visits and the audit log."
