#!/bin/sh
# Runs the real stack in a throwaway Compose project and breaks its database.
set -eu
cd "$(dirname "$0")/.."

export POSTGRES_PASSWORD="canary$(openssl rand -hex 16)"
export RASADIX_PORT="${RASADIX_PORT:-3199}"
url="http://127.0.0.1:$RASADIX_PORT"
compose() { docker compose -p rasadix-smoke "$@"; }
sql() { compose exec -T db psql -U rasadix -d rasadix -tAc "$1"; }
pass() { echo "ok   $1"; }
fail() { echo "FAIL $1" >&2; compose logs --tail 30 >&2; exit 1; }
# expect <path> <status>: polls, because recovery takes a moment.
expect() {
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    status=$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$url$1" || true)
    [ "$status" = "$2" ] && return 0
    sleep 1
  done
  fail "$1 returned $status, expected $2"
}
trap '[ $? = 0 ] || echo "FAIL smoke test stopped early" >&2; compose down -v --remove-orphans >/dev/null 2>&1' EXIT
compose down -v --remove-orphans >/dev/null 2>&1

compose up -d --build --wait || fail "stack did not start"
expect /live 200
expect /ready 200
pass "one command starts the database, migration and app"

sql "INSERT INTO source (id, token_hash, scopes) VALUES ('s1', 'h1', '{}')" >/dev/null
before=$(sql "SELECT * FROM source; SELECT * FROM _prisma_migrations")
compose run --rm -T migrate >/dev/null 2>&1 || fail "repeat migration failed"
[ "$before" = "$(sql "SELECT * FROM source; SELECT * FROM _prisma_migrations")" ] ||
  fail "repeat migration changed data"
pass "repeating the migration changes nothing"

compose run --rm -T migrate node_modules/.bin/prisma migrate diff --exit-code \
  --from-config-datasource --to-schema prisma/schema.prisma >/dev/null 2>&1 ||
  fail "migrations do not match schema.prisma"
pass "migrations match schema.prisma"

container=$(compose ps -q app)
started=$(docker inspect -f '{{.State.StartedAt}}' "$container")
for failure in stop pause; do
  case $failure in stop) recovery=start ;; pause) recovery=unpause ;; esac
  compose "$failure" db >/dev/null 2>&1
  expect /ready 503
  expect /live 200
  compose "$recovery" db >/dev/null 2>&1
  expect /ready 200
  pass "database $failure: not ready, still live, then recovers"
done
[ "$started" = "$(docker inspect -f '{{.State.StartedAt}}' "$container")" ] ||
  fail "app restarted while the database was down"
[ "$(sql "SELECT count(*) FROM source")" = 1 ] || fail "data was lost"
pass "app never restarted and data survived"

expect /ready 200 # leaves an idle connection open, which a frozen database never closes
compose pause db >/dev/null 2>&1
compose stop -t 10 app >/dev/null 2>&1
exit_code=$(docker inspect -f '{{.State.ExitCode}}' "$container")
compose unpause db >/dev/null 2>&1
[ "$exit_code" != 137 ] || fail "app had to be killed while the database was frozen"
docker start "$container" >/dev/null
expect /ready 200
pass "app stops promptly while the database is frozen"

for url_value in "" "not-a-url-$POSTGRES_PASSWORD"; do
  if output=$(compose run --rm --no-deps -T -e DATABASE_URL="$url_value" app 2>&1); then
    fail "app started with an invalid DATABASE_URL"
  fi
  case $output in
    *"$POSTGRES_PASSWORD"*) fail "startup error printed the setting" ;;
    *"DATABASE_URL must"*) ;;
    *) fail "startup error does not name the setting: $output" ;;
  esac
done
pass "production image refuses missing or invalid settings"

# Captured first, so a failing inspection stops the script instead of passing.
database=$(compose ps -q db)
ports=$(docker port "$database")
[ -z "$ports" ] || fail "database port is published"
image=$(docker inspect -f '{{.Image}}' "$container")
visible=$(compose logs 2>&1 && docker image inspect "$image" && docker history --no-trunc "$image")
case $visible in
  *"$POSTGRES_PASSWORD"*) fail "password found in the logs or the image" ;;
  *"Database check failed"*) ;;
  *) fail "app logs do not explain why it was not ready" ;;
esac
pass "database is private and the password is not in logs or the image"
