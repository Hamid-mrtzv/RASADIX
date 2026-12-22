#!/bin/sh
# Restores a backup into a new, separate database next to the live one. Never touches the
# live database, and refuses a name that exists.
# Usage: BACKUP_KEY_FILE=<file> sh ops/restore.sh <backup> <new database>
set -eu
cd "$(dirname "$0")/.."
: "${BACKUP_KEY_FILE:?names a file that holds the backup key}"
file=${1:?give the backup file}
name=${2:?give a name for the new database}
case $name in
  rasadix | postgres | template* | *[!a-z0-9_]*) echo "Choose another database name" >&2; exit 1 ;;
esac
docker compose exec -T db createdb -U rasadix "$name"
plain=$(mktemp)
trap 'rm -f "$plain"' EXIT
if openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass "file:$BACKUP_KEY_FILE" -in "$file" -out "$plain" &&
  docker compose exec -T db pg_restore -U rasadix --no-owner --exit-on-error --single-transaction -d "$name" <"$plain"; then
  echo "Restored into $name"
else
  docker compose exec -T db dropdb -U rasadix "$name"
  echo "The restore failed, and $name was removed" >&2
  exit 1
fi
