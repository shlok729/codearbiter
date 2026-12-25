#!/bin/sh
# Restores a backup into a new database. It never changes an existing one.
# Usage: scripts/restore-db.sh BACKUP NEW_DATABASE
#
# To go live with it, set POSTGRES_DB to the new name (docs/deployment.md).
# ENV_FILE and PROJECT are as in backup-db.sh.
set -eu
[ $# -eq 2 ] || { echo "Usage: $0 BACKUP NEW_DATABASE" >&2; exit 2; }
case $2 in
  *[!a-z0-9_]* | [!a-z]*) echo 'Use lower-case letters, digits and _ in the database name.' >&2; exit 2 ;;
esac
backup=$(realpath "$1")
cd "$(dirname "$0")/.."
compose() {
  docker compose ${PROJECT:+--project-name "$PROJECT"} \
    --env-file "${ENV_FILE:-.env.prod}" -f docker-compose.prod.yml "$@"
}

# Fails if the database exists.
compose exec -T -e NEW_DATABASE="$2" postgres sh -c 'createdb -U "$POSTGRES_USER" "$NEW_DATABASE"'
# One transaction: a failed restore leaves an empty database, never half of one.
compose exec -T -e NEW_DATABASE="$2" postgres sh -c \
  'pg_restore -U "$POSTGRES_USER" -d "$NEW_DATABASE" --single-transaction --exit-on-error' < "$backup"
compose exec -T -e NEW_DATABASE="$2" postgres sh -c 'psql -U "$POSTGRES_USER" -d "$NEW_DATABASE" -qc ANALYZE'
echo "Restored into $2"
