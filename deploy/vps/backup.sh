#!/usr/bin/env bash
# Entry Gate nightly backup (SECURITY_PLAN B12). Installed as /usr/local/bin/entrygate-backup by
# provision.sh; run by cron (EG_BACKUP_CRON, as ROOT) and by deploy.sh before every migration.
#
# 1. DATABASE, FULL, every run: db-<stamp>.sql.gz.age (pg_dump of EG_DB_NAME; includes the
#    append-only audit trail, so a restore brings the hash chain back too) + manifest-<stamp>.sha256.
#    Kept locally EG_BACKUP_KEEP_DAYS days; off-server under db/daily/<stamp>/, promoted to
#    db/weekly/ (newest weekly 7+ days old) and db/monthly/ (first set of a month); sets beyond
#    EG_BACKUP_KEEP_DAILY / _WEEKLY / _MONTHLY are deleted (a bucket lock that still holds one just
#    makes that fail quietly until it expires).
# 2. FILES, INCREMENTAL: photos (uploads) and signed audit archive files are each encrypted ONCE
#    and uploaded ONCE to files/uploads/<path>.age and files/audit-archive/<path>.age. A local
#    state (path, size, mtime) remembers what is up there, so the off-server copy grows with the
#    photo folder, not with photos x nights. A file the app removed (retention.imageDays purge) is
#    deleted off-server after EG_BACKUP_DELETE_GRACE_DAYS (30), longer than the 15-day bucket lock.
#    rsync targets keep removed files (delete them on the target; see SERVER_SECURITY.md).
#    Locally the files are NOT tarred each night unless no off-server target is set
#    (EG_BACKUP_LOCAL_FILES=auto): they are already on this disk; the off-server copy is the backup.
#
# Every file is encrypted with `age` to the PUBLIC key(s) in EG_BACKUP_AGE_RECIPIENTS; the private
# key is never on the server. Without a key the DB dump is written unencrypted (.gz) and NOTHING is
# copied off the server (plain personal data never leaves the machine).
#
# Runs pg_dump as the local `postgres` superuser (peer auth): the backup never needs the
# entrygate_owner password, so a compromised API process can't get schema-owner rights (ADR-009).
#
# Usage: entrygate-backup [--local-only]   (--local-only: DB dump only, no off-server copy;
#        deploy.sh uses it for the restore point before a migration)
# Exit 0 when the LOCAL DB backup succeeded (an off-server failure is logged loudly and recorded
# in the status file, which verify-server.sh checks); non-zero when the local backup failed.
set -euo pipefail
umask 077   # names, mobiles and photos are personal data: owner-only

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
if [ -f "$HERE/lib/common.sh" ]; then . "$HERE/lib/common.sh"
elif [ -f /usr/local/lib/entrygate/common.sh ]; then . /usr/local/lib/entrygate/common.sh
else echo "entrygate-backup: lib/common.sh not found (run provision.sh --only backups)" >&2; exit 1; fi

LOCAL_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --local-only) LOCAL_ONLY=1 ;;
    -h|--help) sed -n '2,32p' "$0"; exit 0 ;;
    *) die "unknown option $arg" ;;
  esac
done
[ "$(id -u)" -eq 0 ] || die "run as root"
# The backup does not need the site's domain; old installs may have no server.env yet.
: "${EG_DOMAIN:=backup.invalid}"
eg_init_config "" ""
EG_APPLY=1

# Any failure that ends the run early (dump, encryption, lock) is reported at once.
START=$(date +%s)
trap 'rc=$?; [ "$rc" -eq 0 ] || eg_notify error "Backup FAILED (exit $rc): no new backup was made. See /var/log/entrygate-backup.log on the server."' EXIT
exec 9>/run/entrygate-backup.lock
flock -w 900 9 || die "another backup is still running"

STAMP=$(date -u +%Y%m%d-%H%M%S)
NOW=$(date -u +%s)
DIR=$EG_BACKUP_DIR
STATE=$DIR/offsite-state
mkdir -p "$DIR" "$STATE"; chmod 700 "$DIR" "$STATE"
find "$DIR" -maxdepth 1 -name '*.part' -delete

RECIPIENTS=()
for r in $EG_BACKUP_AGE_RECIPIENTS; do RECIPIENTS+=(-r "$r"); done
if [ ${#RECIPIENTS[@]} -gt 0 ]; then
  # Before any work: a post-quantum recipient with an old age would fail after the dump (ADR-052).
  AGE_MSG=$(eg_age_ready) || die "$AGE_MSG"
  EXT=.age
  encrypt() { age "${RECIPIENTS[@]}"; }
else
  EXT=""
  encrypt() { cat; }
  echo "!!> NOT ENCRYPTED: EG_BACKUP_AGE_RECIPIENTS is empty. The dump holds personal data in clear and stays on this server only."
fi
LOCAL_FILES=$EG_BACKUP_LOCAL_FILES
if [ "$LOCAL_FILES" = auto ]; then
  if [ "$EG_BACKUP_TARGET" = none ] || [ -z "$EXT" ]; then LOCAL_FILES=yes; else LOCAL_FILES=no; fi
fi

# tar exit 1 = "file changed while reading" (a live upload): the archive is still usable.
tar_dir() { local rc=0; tar -cf - -C "$1" . || rc=$?; [ "$rc" -le 1 ]; }

SET=()
write_set_file() { # name producer [args]
  local name=$1; shift
  "$@" | gzip -c | encrypt > "$DIR/$name.part"
  [ -s "$DIR/$name.part" ] || die "$name is empty"
  mv "$DIR/$name.part" "$DIR/$name"
  SET+=("$name")
}

# ---- 1. local set -----------------------------------------------------------------------------
dump_db() { runuser -u postgres -- pg_dump --no-password "$EG_DB_NAME"; }
write_set_file "db-$STAMP.sql.gz$EXT" dump_db
if [ "$LOCAL_FILES" = yes ] && [ "$LOCAL_ONLY" = 0 ]; then
  if [ -d "$EG_UPLOADS" ]; then write_set_file "uploads-$STAMP.tar.gz$EXT" tar_dir "$EG_UPLOADS"; fi
  if [ -d "$EG_AUDIT_ARCHIVE" ]; then write_set_file "audit-archive-$STAMP.tar.gz$EXT" tar_dir "$EG_AUDIT_ARCHIVE"; fi
fi
( cd "$DIR" && sha256sum "${SET[@]}" > "manifest-$STAMP.sha256" )
echo "entrygate backup $STAMP: local ok: ${SET[*]} ($(cd "$DIR" && du -ch "${SET[@]}" | tail -n1 | cut -f1), $([ -n "$EXT" ] && echo encrypted || echo NOT encrypted))"
find "$DIR" -maxdepth 1 \( -name 'db-*.sql.gz*' -o -name 'uploads-*.tar.gz*' -o -name 'audit-archive-*.tar.gz*' -o -name 'manifest-*.sha256' \) \
  -mtime +"$EG_BACKUP_KEEP_DAYS" -delete

# ---- 2. off-server copy ---------------------------------------------------------------------------
DB_OFFSITE=none; FILES_OFFSITE=none; FILES_UPLOADED=0; FILES_PENDING_DELETE=0
RC=(--retries 3 --low-level-retries 10 --contimeout 30s --timeout 5m -q)
RS_SSH="ssh -i $EG_BACKUP_RSYNC_SSH_KEY -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=30"

# Copies the listed files (paths relative to SRC) to DEST/ on the target. $3=1: never overwrite.
put_files() { # src dest listfile no_overwrite
  local extra=()
  case "$EG_BACKUP_TARGET" in
    r2|rclone)
      [ "$4" = 1 ] && extra=(--ignore-existing)
      rclone copy "${RC[@]}" "${extra[@]}" --files-from "$3" "$1" "$EG_REMOTE_BASE/$2" ;;
    rsync)
      [ "$4" = 1 ] && extra=(--ignore-existing)
      rsync -a --mkpath "${extra[@]}" --files-from="$3" -e "$RS_SSH" "$1/" "${EG_BACKUP_RSYNC_DEST%/}/$2/" ;;
  esac
}

# Rclone sets under a tier, newest last.
sets() { rclone lsf --dirs-only "$EG_REMOTE_BASE/db/$1/" 2>/dev/null | sed 's#/$##' | grep -E '^[0-9]{8}-[0-9]{6}$' | sort || true; }
prune_tier() { # tier keep
  local d
  for d in $(sets "$1" | head -n "-$2"); do
    rclone purge "$EG_REMOTE_BASE/db/$1/$d" 2>/dev/null && echo "    pruned db/$1/$d" \
      || echo "    db/$1/$d kept for now (bucket lock still holds it, or no delete right)"
  done
}

offsite_db() {
  local list; list=$(mktemp)
  printf '%s\n' "db-$STAMP.sql.gz$EXT" "manifest-$STAMP.sha256" > "$list"
  if put_files "$DIR" "db/daily/$STAMP" "$list" 0; then
    DB_OFFSITE=ok
    if [ "$EG_BACKUP_TARGET" != rsync ]; then
      local w m
      w=$(sets weekly | tail -n1)
      if [ -z "$w" ] || [ $(( (NOW - $(date -u -d "${w:0:8}" +%s)) / 86400 )) -ge 7 ]; then
        rclone copy "${RC[@]}" "$EG_REMOTE_BASE/db/daily/$STAMP" "$EG_REMOTE_BASE/db/weekly/$STAMP" \
          && echo "    promoted to db/weekly/$STAMP" || DB_OFFSITE=partial
      fi
      m=$(sets monthly | tail -n1)
      if [ "${m:0:6}" != "${STAMP:0:6}" ]; then
        rclone copy "${RC[@]}" "$EG_REMOTE_BASE/db/daily/$STAMP" "$EG_REMOTE_BASE/db/monthly/$STAMP" \
          && echo "    promoted to db/monthly/$STAMP" || DB_OFFSITE=partial
      fi
      prune_tier daily "$EG_BACKUP_KEEP_DAILY"
      prune_tier weekly "$EG_BACKUP_KEEP_WEEKLY"
      prune_tier monthly "$EG_BACKUP_KEEP_MONTHLY"
    fi
  else
    DB_OFFSITE=failed
  fi
  rm -f "$list"
}

# Incremental copy of one folder: encrypt + upload only new or changed files, delete removed
# files off-server after the grace period. State lines: <path>\t<size>\t<mtime>.
offsite_files() { # kind srcdir
  local kind=$1 src=$2 st=$STATE/$1.state miss=$STATE/$1.missing cur todo gone known stg list chunk done_f n=0 rc=0
  [ -d "$src" ] || return 0
  touch "$st" "$miss"
  cur=$(mktemp); todo=$(mktemp); gone=$(mktemp); known=$(mktemp); done_f=$(mktemp); stg=$(mktemp -d "$DIR/.stage-XXXX")
  # Names with a tab or newline would break the state format; the app never creates them.
  find "$src" -type f ! -name $'*\t*' ! -name $'*\n*' -printf '%P\t%s\t%T@\n' | LC_ALL=C sort > "$cur"
  LC_ALL=C sort -o "$st" "$st"
  LC_ALL=C comm -23 "$cur" "$st" > "$todo"                                  # new or changed
  LC_ALL=C comm -23 <(cut -f1 "$st" | LC_ALL=C sort -u) <(cut -f1 "$cur" | LC_ALL=C sort -u) > "$gone"
  cut -f1 "$st" | LC_ALL=C sort -u > "$known"
  # Encrypt and upload in chunks of 500 files (bounded staging space and memory).
  while [ -s "$todo" ] && [ "$rc" = 0 ]; do
    chunk=$(mktemp); head -n 500 "$todo" > "$chunk"; tail -n +501 "$todo" > "$todo.rest"; mv "$todo.rest" "$todo"
    local newl chgl rel
    newl=$(mktemp); chgl=$(mktemp)
    while IFS=$'\t' read -r rel _ _; do
      mkdir -p "$stg/$(dirname "$rel")"
      age "${RECIPIENTS[@]}" -o "$stg/$rel.age" "$src/$rel" || { rc=1; break; }
      if LC_ALL=C grep -qxF -- "$rel" "$known"; then echo "$rel.age" >> "$chgl"; else echo "$rel.age" >> "$newl"; fi
    done < "$chunk"
    if [ "$rc" = 0 ] && { [ ! -s "$newl" ] || put_files "$stg" "files/$kind" "$newl" 1; } \
                      && { [ ! -s "$chgl" ] || put_files "$stg" "files/$kind" "$chgl" 0; }; then
      cat "$chunk" >> "$done_f"; n=$((n + $(wc -l < "$chunk")))
    else
      rc=1
    fi
    rm -rf "${stg:?}"/* "$chunk" "$newl" "$chgl"
  done
  # New state: what is still here unchanged + what was uploaded now. Unfinished files are tried again.
  { LC_ALL=C comm -12 "$cur" "$st"; cat "$done_f"; } | LC_ALL=C sort -u > "$st.new" && mv "$st.new" "$st"
  # Removed locally (<path>\t<first seen missing>): keep the old date, add the newly removed with
  # now, forget the ones that came back. They are deleted off-server after the grace period.
  awk -F'\t' -v now="$NOW" '
    FILENAME == ARGV[1] { back[$1] = 1; next }                        # paths present now
    FILENAME == ARGV[2] { if (!($1 in back)) m[$1] = $2; next }       # already missing
    { if (!($1 in back) && !($1 in m)) m[$1] = now }                  # newly removed
    END { for (k in m) print k "\t" m[k] }' <(cut -f1 "$cur") "$miss" "$gone" | LC_ALL=C sort > "$miss.new"
  mv "$miss.new" "$miss"
  if [ "$EG_BACKUP_TARGET" != rsync ]; then
    local keep; keep=$(mktemp)
    while IFS=$'\t' read -r rel since; do
      if [ $(( (NOW - since) / 86400 )) -ge "$EG_BACKUP_DELETE_GRACE_DAYS" ]; then
        # Deleted, or already gone from the target: forget it. Otherwise (lock, network) retry next night.
        rclone deletefile "${RC[@]}" "$EG_REMOTE_BASE/files/$kind/$rel.age" 2>/dev/null \
          || [ -z "$(rclone lsf "$EG_REMOTE_BASE/files/$kind/$rel.age" 2>/dev/null)" ] \
          || printf '%s\t%s\n' "$rel" "$since" >> "$keep"
      else
        printf '%s\t%s\n' "$rel" "$since" >> "$keep"
      fi
    done < "$miss"
    mv "$keep" "$miss"
  fi
  FILES_PENDING_DELETE=$((FILES_PENDING_DELETE + $(wc -l < "$miss")))
  FILES_UPLOADED=$((FILES_UPLOADED + n))
  echo "    files/$kind: $n uploaded, $(wc -l < "$st") on the target, $(wc -l < "$miss") removed locally (deleted off-server after ${EG_BACKUP_DELETE_GRACE_DAYS} days)"
  rm -rf "$cur" "$todo" "$gone" "$known" "$done_f" "$stg"
  return "$rc"
}

if [ "$LOCAL_ONLY" = 1 ]; then
  DB_OFFSITE=skipped-local-only; FILES_OFFSITE=skipped-local-only
elif [ "$EG_BACKUP_TARGET" = none ]; then
  echo "!!> NO OFF-SERVER COPY (EG_BACKUP_TARGET=none): losing this disk loses the data and the backups."
elif [ -z "$EXT" ]; then
  DB_OFFSITE=refused-unencrypted; FILES_OFFSITE=refused-unencrypted
  echo "!!> Off-server copy REFUSED: nothing is encrypted (set EG_BACKUP_AGE_RECIPIENTS)."
else
  # Problems here never stop the run: the local dump is done, and the status file must be written.
  problem=""
  case "$EG_BACKUP_TARGET" in
    r2|rclone) eg_have rclone || problem="rclone is not installed" ;;
    rsync) eg_have rsync || problem="rsync is not installed" ;;
  esac
  if [ "$EG_BACKUP_TARGET" = r2 ] && { [ -z "$EG_R2_ACCOUNT_ID" ] || [ -z "$EG_R2_ACCESS_KEY_ID" ] || [ -z "$EG_R2_SECRET_ACCESS_KEY" ]; }; then
    problem="R2 is not set up (EG_R2_ACCOUNT_ID in server.env, the keys in $EG_BACKUP_SECRETS)"
  fi
  if [ -n "$problem" ]; then
    echo "!!> $problem: no off-server copy."
    DB_OFFSITE=failed; FILES_OFFSITE=failed
  else
    eg_remote_setup
    # A different target (new bucket, new server) starts a fresh file state: everything is checked
    # again; objects already there are not uploaded twice (--ignore-existing).
    target_id="$EG_BACKUP_TARGET ${EG_REMOTE_BASE:-} ${EG_BACKUP_RSYNC_DEST:-}"
    if [ "$(cat "$STATE/target" 2>/dev/null)" != "$target_id" ]; then
      rm -f "$STATE"/*.state "$STATE"/*.missing; echo "$target_id" > "$STATE/target"
    fi
    offsite_db
    FILES_OFFSITE=ok
    offsite_files uploads "$EG_UPLOADS" || FILES_OFFSITE=failed
    offsite_files audit-archive "$EG_AUDIT_ARCHIVE" || FILES_OFFSITE=failed
  fi
  echo "entrygate backup $STAMP: off-server ($EG_BACKUP_TARGET) db=$DB_OFFSITE files=$FILES_OFFSITE"
  if [ "$DB_OFFSITE" = failed ] || [ "$FILES_OFFSITE" = failed ]; then
    echo "!!> entrygate backup $STAMP: OFF-SERVER COPY FAILED. The local DB copy is fine; the next run retries."
  fi
fi

# ---- status for verify-server.sh (no secrets, no personal data) -----------------------------------
{
  echo "last_success_epoch=$NOW"
  echo "stamp=$STAMP"
  echo "encrypted=$([ -n "$EXT" ] && echo yes || echo no)"
  echo "offsite_target=$EG_BACKUP_TARGET"
  echo "db_offsite=$DB_OFFSITE"
  echo "files_offsite=$FILES_OFFSITE"
  echo "files_uploaded=$FILES_UPLOADED"
  echo "files_pending_delete=$FILES_PENDING_DELETE"
  if [ "$DB_OFFSITE" = ok ] || [ "$DB_OFFSITE" = partial ]; then echo "last_db_offsite_epoch=$NOW"
  else grep -s '^last_db_offsite_epoch=' "$EG_BACKUP_STATUS" || true; fi
  if [ "$FILES_OFFSITE" = ok ]; then echo "last_files_offsite_epoch=$NOW"
  else grep -s '^last_files_offsite_epoch=' "$EG_BACKUP_STATUS" || true; fi
} > "$EG_BACKUP_STATUS.part"
mv "$EG_BACKUP_STATUS.part" "$EG_BACKUP_STATUS"

# ---- Telegram report (server-notify, EG_NOTIFY=telegram) ------------------------------------------
# Counts and sizes only; no names or numbers of people. The deploy-time --local-only dump is silent.
if [ "$LOCAL_ONLY" = 0 ]; then
  db_size=$(du -h "$DIR/db-$STAMP.sql.gz$EXT" 2>/dev/null | cut -f1 || true)
  photos=$(wc -l < "$STATE/uploads.state" 2>/dev/null || echo 0)
  disk=$(df -P / | awk 'NR==2 {print $5}' || true)
  took=$(( $(date +%s) - START ))
  if [ "$EG_BACKUP_TARGET" = none ] || [ -z "$EXT" ]; then
    eg_notify warn "Backup made, but it is NOT copied off the server ($([ -z "$EXT" ] && echo "not encrypted" || echo "no off-server target")). Losing this disk loses the data."
  elif [ "$DB_OFFSITE" = failed ] || [ "$FILES_OFFSITE" = failed ]; then
    eg_notify error "Backup: local copy OK, but the upload to $EG_BACKUP_TARGET FAILED (database: $DB_OFFSITE, photos: $FILES_OFFSITE). The next run retries. Log: /var/log/entrygate-backup.log"
  elif [ "$EG_NOTIFY_BACKUP_DAILY" = yes ]; then
    eg_notify ok "Daily backup OK
Database: $db_size, encrypted, copied to $EG_BACKUP_TARGET$([ "$DB_OFFSITE" = partial ] && echo " (weekly/monthly copy failed)")
Photos: $photos in $EG_BACKUP_TARGET (+$FILES_UPLOADED new)
Kept: $EG_BACKUP_KEEP_DAILY daily, $EG_BACKUP_KEEP_WEEKLY weekly, $EG_BACKUP_KEEP_MONTHLY monthly
Disk: $disk used, took ${took} s"
  fi
fi
