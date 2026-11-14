#!/usr/bin/env bash
# T-C4: daily backup of the production stack. Run from the repository directory
# on the server, from cron:
#
#   15 2 * * *  cd /opt/operator-platform && ./scripts/backup.sh >> backups/backup.log 2>&1
#
# Writes, under BACKUP_DIR (default ./backups):
#   db-<stamp>.dump              pg_dump custom format (one consistent snapshot)
#   attachments-<stamp>.tar.gz   every stored attachment
#   <stamp>.sha256               checksums of both
# and deletes sets older than KEEP_DAYS (default 14).
#
# Copy BACKUP_DIR off the server as well: a backup on the same disk does not
# survive the disk.
set -euo pipefail
# Git Bash on Windows would rewrite container paths such as /data; harmless on Linux.
export MSYS_NO_PATHCONV=1

COMPOSE_CMD=${COMPOSE_CMD:-"docker compose -f docker-compose.prod.yml --env-file .env.production"}
read -r -a COMPOSE <<<"$COMPOSE_CMD"
BACKUP_DIR=${BACKUP_DIR:-./backups}
KEEP_DAYS=${KEEP_DAYS:-14}

stamp=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$BACKUP_DIR"
umask 077

# Written under a temporary name first, so a half-written file is never taken
# for a backup.
"${COMPOSE[@]}" exec -T db pg_dump -U operator -d operator_platform --format=custom --no-owner \
  > "$BACKUP_DIR/db-$stamp.dump.partial"
mv "$BACKUP_DIR/db-$stamp.dump.partial" "$BACKUP_DIR/db-$stamp.dump"

"${COMPOSE[@]}" exec -T api tar -czf - -C /data attachments \
  > "$BACKUP_DIR/attachments-$stamp.tar.gz.partial"
mv "$BACKUP_DIR/attachments-$stamp.tar.gz.partial" "$BACKUP_DIR/attachments-$stamp.tar.gz"

(cd "$BACKUP_DIR" && sha256sum "db-$stamp.dump" "attachments-$stamp.tar.gz" > "$stamp.sha256")

# Retention: whole sets older than KEEP_DAYS days.
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'db-*.dump' -o -name 'attachments-*.tar.gz' -o -name '*.sha256' \) \
  -mtime +"$KEEP_DAYS" -print -delete | sed 's/^/deleted old backup: /'

db_size=$(du -h "$BACKUP_DIR/db-$stamp.dump" | cut -f1)
att_size=$(du -h "$BACKUP_DIR/attachments-$stamp.tar.gz" | cut -f1)
echo "$(date -u +%FT%TZ) backup $stamp ok: db $db_size, attachments $att_size, kept ${KEEP_DAYS} days"
