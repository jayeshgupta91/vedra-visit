#!/usr/bin/env bash
# Daily backup for Entry Gate: pg_dump (gzip) of the `vedravisit` database + a tar of visitor photos
# + a tar of the signed audit archive files, kept 14 days.
# Installed as /usr/local/bin/entrygate-backup by setup-server.sh; run by cron (04:00) as ROOT, and by
# deploy.sh before every migration (the restore point if a release must be undone).
# Runs as root via the local `postgres` superuser (peer auth, no password): the backup never needs the
# entrygate_owner password, which stays root-only, so a compromised API process (user `entrygate`)
# can't get schema-owner rights and rewrite the append-only audit trail (ADR-009).
# The dump includes the append-only audit trail; restoring it restores the hash chain as well.
# Off-server copy: NOT configured yet (see README.md, "Open items").
set -euo pipefail
umask 077   # visitor names, mobiles and photos are personal data: owner-only

BACKUP_DIR=/var/backups/entrygate
UPLOADS=/var/lib/entrygate/uploads
AUDIT_ARCHIVE=/var/lib/entrygate/audit-archive
KEEP_DAYS=14
STAMP=$(date +%Y%m%d-%H%M%S)

mkdir -p "$BACKUP_DIR"
find "$BACKUP_DIR" -name '*.part' -delete
sudo -u postgres pg_dump vedravisit | gzip > "$BACKUP_DIR/db-$STAMP.sql.gz.part"
mv "$BACKUP_DIR/db-$STAMP.sql.gz.part" "$BACKUP_DIR/db-$STAMP.sql.gz"

# GNU tar exit 1 = "file changed while reading" (live upload): the archive is still usable.
tar -czf "$BACKUP_DIR/uploads-$STAMP.tar.gz.part" -C "$UPLOADS" . || [ $? -eq 1 ]
mv "$BACKUP_DIR/uploads-$STAMP.tar.gz.part" "$BACKUP_DIR/uploads-$STAMP.tar.gz"

# Audit archive files: the DB keeps their manifests (audit_archives), the files are only here.
if [ -d "$AUDIT_ARCHIVE" ]; then
  tar -czf "$BACKUP_DIR/audit-archive-$STAMP.tar.gz.part" -C "$AUDIT_ARCHIVE" . || [ $? -eq 1 ]
  mv "$BACKUP_DIR/audit-archive-$STAMP.tar.gz.part" "$BACKUP_DIR/audit-archive-$STAMP.tar.gz"
fi

find "$BACKUP_DIR" \( -name 'db-*.sql.gz' -o -name 'uploads-*.tar.gz' -o -name 'audit-archive-*.tar.gz' \) -mtime +"$KEEP_DAYS" -delete
echo "entrygate backup $STAMP ok"
