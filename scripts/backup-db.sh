#!/bin/sh
# Writes one checked backup of the production database, readable only by its owner.
# Usage: scripts/backup-db.sh [DIRECTORY]       (default: ./backups)
#
#   ENV_FILE       environment file of the stack (default: .env.prod)
#   PROJECT        Compose project name (default: from the Compose file)
#   KEEP_DAYS      delete this script's own backups older than this (default: keep all)
#
# The file holds password hashes, users' source code and hidden tests. Copy it off
# this host, encrypted (docs/deployment.md).
set -eu
umask 077
cd "$(dirname "$0")/.."
directory=${1:-backups}
compose() {
  docker compose ${PROJECT:+--project-name "$PROJECT"} \
    --env-file "${ENV_FILE:-.env.prod}" -f docker-compose.prod.yml "$@"
}

mkdir -p "$directory"
file="$directory/codearbiter-$(date -u +%Y%m%dT%H%M%SZ).dump"
trap 'rm -f "$file.partial"' EXIT

compose exec -T postgres sh -c 'pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB"' > "$file.partial"
# A dump that was cut short has no readable table of contents or misses data.
compose exec -T postgres pg_restore --file=/dev/null < "$file.partial"
mv "$file.partial" "$file"

if [ -n "${KEEP_DAYS:-}" ]; then
  find "$directory" -maxdepth 1 -name 'codearbiter-*.dump' -mtime "+$KEEP_DAYS" -delete
fi
echo "$file"
