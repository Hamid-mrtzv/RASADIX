#!/bin/sh
# Writes an encrypted backup of the Compose database, and deletes those of 7 days or older.
# Usage: BACKUP_KEY_FILE=<file> sh ops/backup.sh <directory>
set -eu
compose() { docker compose -f "$(dirname "$0")/../compose.yaml" "$@"; }
: "${BACKUP_KEY_FILE:?names a file that holds the backup key}"
directory=${1:?give a directory for the backups}
[ -s "$BACKUP_KEY_FILE" ] || { echo "The backup key file is empty" >&2; exit 1; }
umask 077
file="$directory/rasadix-$(date -u +%Y%m%dT%H%M%SZ).dump.enc"
trap 'exit 1' HUP INT TERM
trap 'rm -f "$file.part" "$file.failed"' EXIT

# A pipe hides a failure of its first command, so that one leaves a mark.
{ compose exec -T db pg_dump -U rasadix -Fc rasadix || touch "$file.failed"; } |
  openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass "file:$BACKUP_KEY_FILE" -out "$file.part"
[ ! -e "$file.failed" ] || { echo "The dump failed, nothing was kept" >&2; exit 1; }
mv "$file.part" "$file"
find "$directory" -maxdepth 1 -name 'rasadix-*.dump.enc' -mtime +6 -delete
echo "$file"
