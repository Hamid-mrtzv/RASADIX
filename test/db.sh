#!/bin/sh
# Runs the database tests against a throwaway PostgreSQL on a random local port.
set -eu
cd "$(dirname "$0")/.."

password=$(openssl rand -hex 16)
container=$(docker run -d --rm --tmpfs /var/lib/postgresql \
  -e POSTGRES_USER=rasadix -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB=rasadix \
  -p 127.0.0.1::5432 postgres:18.7-alpine)
trap 'docker rm -f "$container" >/dev/null' EXIT

tries=0
until docker exec "$container" pg_isready -q -h 127.0.0.1 -U rasadix; do
  tries=$((tries + 1))
  [ "$tries" -lt 60 ] || { echo "PostgreSQL did not start" >&2; exit 1; }
  sleep 0.5
done

address=$(docker port "$container" 5432/tcp | head -n 1)
export DATABASE_URL="postgresql://rasadix:$password@$address/rasadix"
node_modules/.bin/prisma migrate deploy
node --test --test-concurrency=1 "dist/test/db/*.test.js"
