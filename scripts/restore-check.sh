#!/usr/bin/env bash
# T-C4: proves a backup can be restored. Restores a dump into a scratch database
# (restore_check) next to the live one, compares row counts of the core tables,
# lists the attachment archive, then drops the scratch database. The live
# database is only read.
#
#   ./scripts/restore-check.sh                         # newest backup
#   ./scripts/restore-check.sh backups/db-<stamp>.dump # a specific one
#
# Exit 0: restored and every table matches (or the live table only grew since
# the backup). Exit 1: checksum mismatch, restore error, or a table the backup
# lost rows from.
set -euo pipefail
# Git Bash on Windows would rewrite container paths such as /data; harmless on Linux.
export MSYS_NO_PATHCONV=1

COMPOSE_CMD=${COMPOSE_CMD:-"docker compose -f docker-compose.prod.yml --env-file .env.production"}
read -r -a COMPOSE <<<"$COMPOSE_CMD"
BACKUP_DIR=${BACKUP_DIR:-./backups}

dump=${1:-$(ls -t "$BACKUP_DIR"/db-*.dump 2>/dev/null | head -1 || true)}
if [ -z "$dump" ] || [ ! -f "$dump" ]; then
  echo "no backup found in $BACKUP_DIR" >&2
  exit 1
fi
dir=$(dirname "$dump")
stamp=$(basename "$dump" .dump)
stamp=${stamp#db-}
archive="$dir/attachments-$stamp.tar.gz"

echo "checking backup $stamp"
(cd "$dir" && sha256sum --check --quiet "$stamp.sha256")
echo "  checksums ok"

psql() { "${COMPOSE[@]}" exec -T db psql -v ON_ERROR_STOP=1 -U operator "$@"; }

psql -d postgres -q -c 'DROP DATABASE IF EXISTS restore_check' -c 'CREATE DATABASE restore_check'
trap 'psql -d postgres -q -c "DROP DATABASE IF EXISTS restore_check" >/dev/null 2>&1 || true' EXIT

"${COMPOSE[@]}" exec -T db pg_restore -U operator -d restore_check --no-owner --exit-on-error < "$dump"
echo "  restored into restore_check"

# Every system's tables (s1_, s2_, s3_, ...) are read from the live schema: a list
# kept by hand missed S2's tables, then S3's, until a rehearsal noticed.
system_tables=$(psql -d operator_platform -tA -c "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename ~ '^s[0-9]+_' ORDER BY 1" | tr -d '\r')
if [ -z "$system_tables" ]; then
  echo "no system tables found in the live database" >&2
  exit 1
fi

status=0
printf '  %-22s %10s %10s\n' table live restored
for table in tenants tenant_systems events workflow_runs hitl_tasks dlq_items audit_log api_tokens \
             $system_tables; do
  live=$(psql -d operator_platform -tA -c "SELECT count(*) FROM $table")
  restored=$(psql -d restore_check -tA -c "SELECT count(*) FROM $table")
  verdict=ok
  if [ "$restored" -gt "$live" ] || { [ "$restored" -lt "$live" ] && [ "$restored" -eq 0 ]; }; then
    verdict=MISMATCH
    status=1
  elif [ "$restored" -lt "$live" ]; then
    verdict="ok (live has newer rows)"
  fi
  printf '  %-22s %10s %10s  %s\n' "$table" "$live" "$restored" "$verdict"
done

# Read from stdin: a path such as C:/... would otherwise look like host:path to tar.
if listing=$(tar -tzf - < "$archive"); then
  files=$(printf '%s\n' "$listing" | grep -vc '/$' || true)
  echo "  attachment archive readable: $files file(s)"
else
  echo "  attachment archive UNREADABLE: $archive" >&2
  status=1
fi

if [ "$status" -eq 0 ]; then echo "restore check passed"; else echo "restore check FAILED" >&2; fi
exit "$status"
