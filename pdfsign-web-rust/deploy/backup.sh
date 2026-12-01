#!/usr/bin/env bash
# Daily backup of PDFSign: a Postgres dump plus a copy of the stored files.
#
#   DATABASE_URL=postgres://…  STORAGE_DIR=/opt/pdfsign/storage  BACKUP_DIR=/backup/pdfsign \
#     bash deploy/backup.sh
#
# Cron (03:15 every night), reading the app's own env file:
#   15 3 * * * set -a; . /opt/pdfsign/pdfsign-web.env; set +a; BACKUP_DIR=/backup/pdfsign bash /opt/pdfsign/deploy/backup.sh >> /var/log/pdfsign-backup.log 2>&1
#
# Keeps KEEP_DAYS (default 14) database dumps. Files are copied incrementally and never
# deleted from the backup, so a file purged or lost on the server can still be found here.
# BACKUP_DIR should be another disk or a mounted remote; a backup on the same disk does not
# survive that disk. Restore: pg_restore -d "$DATABASE_URL" --clean db/<file>.dump, then
# copy files/ back into STORAGE_DIR.
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL is required}"
: "${STORAGE_DIR:?STORAGE_DIR is required}"
: "${BACKUP_DIR:?BACKUP_DIR is required}"
KEEP_DAYS="${KEEP_DAYS:-14}"
stamp="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_DIR/db" "$BACKUP_DIR/files"
chmod 700 "$BACKUP_DIR"

tmp="$BACKUP_DIR/db/.pdfsign-$stamp.dump.part"
pg_dump --format=custom --no-owner --dbname="$DATABASE_URL" --file="$tmp"
# A dump that cannot be listed is not a backup.
pg_restore --list "$tmp" > /dev/null
mv "$tmp" "$BACKUP_DIR/db/pdfsign-$stamp.dump"
find "$BACKUP_DIR/db" -name 'pdfsign-*.dump' -mtime +"$KEEP_DAYS" -delete
find "$BACKUP_DIR/db" -name '.pdfsign-*.part' -mmin +120 -delete

# documents/ (customer PDFs), templates/ (signature images), keys/ (e-signature key),
# branding/ (company logos).
for d in documents templates keys branding; do
  [ -d "$STORAGE_DIR/$d" ] || continue
  if command -v rsync > /dev/null; then
    rsync -a "$STORAGE_DIR/$d/" "$BACKUP_DIR/files/$d/"
  else
    mkdir -p "$BACKUP_DIR/files/$d" && cp -au "$STORAGE_DIR/$d/." "$BACKUP_DIR/files/$d/"
  fi
done

echo "$(date -Is) backup ok: $(du -sh "$BACKUP_DIR/db/pdfsign-$stamp.dump" | cut -f1) database, $(du -sh "$BACKUP_DIR/files" | cut -f1) files, $(df -h --output=avail "$BACKUP_DIR" | tail -1 | tr -d ' ') free"
