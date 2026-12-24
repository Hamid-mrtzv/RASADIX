#!/bin/sh
# Runs the real stack in a throwaway Compose project and breaks its database.
set -eu
cd "$(dirname "$0")/.."

export POSTGRES_PASSWORD="canary$(openssl rand -hex 16)"
export RASADIX_PORT="${RASADIX_PORT:-3199}"
# Asked for, but without a key: everything below must work with the model off.
export MODEL_MODE=claude ANTHROPIC_API_KEY=
# Nobody listens there at first. The path stands for the secret in such an address.
export HEARTBEAT_URL=http://outside:8080/canary-heartbeat
# The collector would add events of this host. test/collector.sh covers it.
export COMPOSE_PROFILES=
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
trap '[ $? = 0 ] || echo "FAIL smoke test stopped early" >&2; for it in ${sender:-} ${outside:-}; do docker rm -f "$it" >/dev/null 2>&1; done; rm -rf "${work:-/nonexistent}"; compose down -v --remove-orphans >/dev/null 2>&1' EXIT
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

source_cli() { compose exec -T app node dist/src/sources/cli.js "$@"; }
# post <token>: sends the same event each time and prints the status code.
event="{\"v\":1,\"id\":\"smoke-1\",\"kind\":\"proxy\",\"service\":\"orders\",\"env\":\"stage\",\"at\":\"$(date -u +%Y-%m-%dT%H:%M:00Z)\",\"data\":{\"total\":1,\"errors\":0,\"upstream5xx\":0,\"gatewayNoOrigin\":0}}"
post() {
  curl -s -o /dev/null -m 10 -w '%{http_code}' "$url/v1/events" \
    -H "Authorization: Bearer $1" -H 'Content-Type: application/json' -d "$event"
}
token=$(source_cli add smoke --env stage --service orders --kind proxy)
[ "$(post "$token")" = 202 ] || fail "a valid event was not accepted"
[ "$(post "$token")" = 200 ] || fail "a repeated event was not a duplicate"
old_token=$token
token=$(source_cli rotate smoke)
[ "$(post "$old_token")" = 401 ] || fail "a rotated token still works"
compose pause db >/dev/null 2>&1
[ "$(post "$token")" = 503 ] || fail "an event was answered without the database"
compose unpause db >/dev/null 2>&1
expect /ready 200
[ "$(post "$token")" = 200 ] || fail "the event was lost"
source_cli disable smoke
[ "$(post "$token")" = 401 ] || fail "a disabled source still works"
pass "sources: add, send, repeat, rotate, database loss, disable"

user_cli() { compose exec -T app node dist/src/web/cli.js "$@"; }
login_password=$(user_cli add smoke --role viewer)
page=$(curl -s -i -m 10 "$url/login")
cookie=$(printf '%s' "$page" | sed -n 's/^Set-Cookie: \([^;]*\).*/\1/p')
csrf=$(printf '%s' "$page" | sed -n 's/.*name="csrf" value="\([^"]*\)".*/\1/p')
session=$(curl -s -i -m 10 "$url/session" -H "Cookie: $cookie" \
  --data-urlencode "csrf=$csrf" --data-urlencode login=smoke \
  --data-urlencode "password=$login_password" | sed -n 's/^Set-Cookie: \([^;]*\).*/\1/p')
[ -n "$session" ] || fail "a new user could not log in"
sources=$(curl -s -m 10 "$url/sources" -H "Cookie: $session")
case $sources in *'data-source="smoke"'*) ;; *) fail "the sources page is empty" ;; esac
user_cli disable smoke
status=$(curl -s -o /dev/null -m 10 -w '%{http_code}' "$url/v1/incidents" -H "Cookie: $session")
[ "$status" = 401 ] || fail "a disabled user is still signed in"
pass "users: add, log in, read a page, disable"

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
[ "$(sql "SELECT count(*) FROM event")" = 1 ] || fail "data was lost"
pass "app never restarted and data survived"

outside=$(docker run -d --network rasadix-smoke_public --network-alias outside \
  "$(docker inspect -f '{{.Image}}' "$container")" node -e \
  "require('http').createServer((q, r) => { console.log(q.method, q.url); r.end() }).listen(8080)")
expect /ready 200 # leaves an idle connection open, which a frozen database never closes
compose pause db >/dev/null 2>&1
compose stop -t 10 app >/dev/null 2>&1
exit_code=$(docker inspect -f '{{.State.ExitCode}}' "$container")
[ "$exit_code" != 137 ] || fail "app had to be killed while the database was frozen"
beats() { docker logs "$outside" 2>&1 | wc -l | tr -d ' '; }
before=$(beats)
docker start "$container" >/dev/null
expect /ready 503
sleep 5 # The first scan starts at once and gives up after 2.5 seconds.
[ "$(beats)" = "$before" ] || fail "a heartbeat was sent without the database"
compose unpause db >/dev/null 2>&1
docker restart "$container" >/dev/null
expect /ready 200
pass "app stops promptly while the database is frozen"

# It scans as soon as it starts, so the restart above must have left a watermark.
scanned=0
for _ in 1 2 3 4 5 6 7 8 9 10; do
  scanned=$(sql "SELECT count(*) FROM scan WHERE env = 'stage' AND service = 'orders'")
  [ "$scanned" = 1 ] && break
  sleep 1
done
[ "$scanned" = 1 ] || fail "the app did not scan the stored event"
pass "detection runs in the production image"

beats=
for _ in 1 2 3 4 5 6 7 8 9 10; do
  beats=$(docker logs "$outside" 2>&1 | sort -u)
  [ -n "$beats" ] && break
  sleep 1
done
[ "$beats" = "GET /canary-heartbeat" ] || fail "no heartbeat arrived: $beats"
pass "a heartbeat follows the scan, and none while the database is frozen"

# The local sender runs from the same image, beside a service.
sender_token=$(source_cli add host --env stage --service orders --kind disk --kind exit)
work=$(mktemp -d)
mkdir "$work/in" "$work/state" && chmod 777 "$work/state"
cat >"$work/in/sender.json" <<JSON
{"url": "http://app:3100/v1/events", "state": "/state/queue.json", "inputs": [
  {"type": "disk", "file": "/in/disk.jsonl", "service": "orders", "env": "stage"}]}
JSON
echo "{\"at\":\"$(date -u +%Y-%m-%dT%H:%M:00Z)\",\"mount\":\"root\",\"freePct\":50}" >"$work/in/disk.jsonl"
chmod -R a+rX "$work/in"
sender=$(RASADIX_TOKEN=$sender_token docker run -d --network rasadix-smoke_public -e RASADIX_TOKEN \
  -v "$work/in:/in:ro" -v "$work/state:/state" --read-only --cap-drop ALL \
  "$(docker inspect -f '{{.Image}}' "$container")" node dist/adapters/send.js /in/sender.json)
arrived=0
for _ in 1 2 3 4 5 6 7 8 9 10; do
  arrived=$(sql "SELECT count(*) FROM event WHERE source_id = 'host'")
  [ "$arrived" = 1 ] && break
  sleep 1
done
docker stop -t 5 "$sender" >/dev/null
[ "$arrived" = 1 ] || { docker logs "$sender" >&2; fail "the local sender delivered nothing"; }
pass "the local sender delivers a file from a read-only container"

# An event of 8 days and an incident closed 31 days ago are past their time.
sql "INSERT INTO event (source_id, external_id, service, env, kind, at, received_at, payload_json, digest)
  VALUES ('host', 'old', 'orders', 'stage', 'exit', now() - interval '8 days', now() - interval '8 days', '{}', 'd');
  INSERT INTO incident (id, env, service, state, opened_at, seen_at, closed_at) VALUES
  ('old', 'stage', 'orders', 'closed', now() - interval '32 days', now() - interval '31 days', now() - interval '31 days'),
  ('open', 'stage', 'orders', 'open', now() - interval '32 days', now() - interval '31 days', NULL)" >/dev/null
export COMPOSE_PROJECT_NAME=rasadix-smoke BACKUP_KEY_FILE="$work/key"
openssl rand -hex 32 >"$BACKUP_KEY_FILE"
state="SELECT 'event', count(*), max(pk) FROM event UNION ALL SELECT 'incident', count(*), 0 FROM incident UNION ALL SELECT 'source', count(*), 0 FROM source ORDER BY 1"
live=$(sql "$state")
restored() { compose exec -T db psql -U rasadix -d drill -tAc "$1"; }
touch -t 202001010000 "$work/rasadix-20200101T000000Z.dump.enc"
root=$PWD
backup="$work/$(cd "$work" && BACKUP_KEY_FILE=key sh "$root/ops/backup.sh" .)" || fail "the backup failed"
[ ! -e "$work/rasadix-20200101T000000Z.dump.enc" ] || fail "an old backup was kept"
[ "$(head -c 8 "$backup")" = Salted__ ] || fail "the backup is not encrypted"
sh ops/restore.sh "$backup" rasadix >/dev/null 2>&1 && fail "the live database can be overwritten"
echo wrong >"$work/wrong"
BACKUP_KEY_FILE="$work/wrong" sh ops/restore.sh "$backup" drill >/dev/null 2>&1 &&
  fail "a wrong key restored something"
sh ops/restore.sh "$backup" drill >/dev/null || fail "the restore failed"
[ "$(restored "$state")" = "$live" ] || fail "the restored database differs"
[ "$(sql "$state")" = "$live" ] || fail "the restore changed the live database"
sh ops/restore.sh "$backup" drill >/dev/null 2>&1 && fail "an existing database was reused"
pass "an encrypted backup is restored into a separate database"

drill=$(RASADIX_DATABASE=drill DETECTION=off MODEL_MODE=off NOTIFY_URL= TELEGRAM_BOT_TOKEN= \
  docker compose run -d --no-deps app)
left=
for _ in 1 2 3 4 5 6 7 8 9 10; do
  left=$(restored "SELECT (SELECT string_agg(id, ',') FROM incident) || ' ' || (SELECT count(*) FROM event WHERE external_id = 'old')")
  [ "$left" = "open 0" ] && break
  sleep 1
done
docker rm -f "$drill" >/dev/null
[ "$left" = "open 0" ] || fail "the restored database kept expired records: $left"
[ "$(sql "$state")" = "$live" ] || fail "the drill changed the live database"
pass "the app deletes expired records from the restored database only"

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

case $(compose logs app 2>&1) in
  *"ANTHROPIC_API_KEY is empty"*) ;;
  *) fail "the app does not say why the model is off" ;;
esac
pass "an empty model key leaves the model off and the app running"

# Captured first, so a failing inspection stops the script instead of passing.
database=$(compose ps -q db)
ports=$(docker port "$database")
[ -z "$ports" ] || fail "database port is published"
image=$(docker inspect -f '{{.Image}}' "$container")
visible=$(compose logs 2>&1 && docker image inspect "$image" && docker history --no-trunc "$image")
case $visible in
  *"$POSTGRES_PASSWORD"*) fail "password found in the logs or the image" ;;
  *"$token"* | *"$old_token"* | *"$sender_token"*) fail "source token found in the logs" ;;
  *canary-heartbeat*) fail "heartbeat address found in the logs" ;;
  *"$login_password"* | *"${session#*=}"*) fail "login secret found in the logs" ;;
  *"Database check failed"*) ;;
  *) fail "app logs do not explain why it was not ready" ;;
esac
pass "database is private and no secret is in the logs or the image"
