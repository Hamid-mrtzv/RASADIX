#!/bin/sh
# Moves the Dokploy template to this version and back, on a throwaway machine. The other version
# is a commit, by default the last one before the newest migration.
set -eu
cd "$(dirname "$0")/.."
old=${1:-$(git log -1 --format=%h --diff-filter=A -- prisma/migrations)^}
machine=rasadix-upgrade-machine
. test/machine.sh
for target in app migrate; do
  git archive "$old" | docker build -q --target "$target" -t "rasadix-upgrade-$target:old" - >/dev/null
  docker tag "$project-$target" "rasadix-upgrade-$target:new"
done
docker save rasadix-upgrade-app:old rasadix-upgrade-app:new rasadix-upgrade-migrate:old \
  rasadix-upgrade-migrate:new | docker exec -i "$machine" docker load >/dev/null
# As Dokploy lays them out: the gate's settings are in ../files.
docker exec "$machine" mkdir -p /srv/files
docker cp -q ops/dokploy/docker-compose.yml "$machine:/srv/rasadix/compose.yaml"
docker cp -q ops/gate.cfg "$machine:/srv/files/"
on network create dokploy-network >/dev/null
# quiet: the logs of the version that runs now, before the next one replaces them.
quiet() {
  logs=$(on compose logs 2>&1) || fail "the logs cannot be read"
  case $logs in *"$secret"*) fail "the password is in the logs" ;; esac
}
# run <version>
run() {
  printf '%s\n' RASADIX_IMAGE=rasadix-upgrade "RASADIX_VERSION=$1" "POSTGRES_PASSWORD=$secret" \
    MONITORED_ENV=production | docker exec -i "$machine" sh -c 'cat >/srv/rasadix/.env'
  on compose up -d --wait app gate collector >/dev/null 2>&1 || fail "$1 did not start"
  [ "$(on compose ps app --format '{{.Image}}')" = "rasadix-upgrade-app:$1" ] || fail "$1 does not run"
  since=$(sql "SELECT now()")
  until_true 100 "$1: the collector reports" sh -c "docker exec -w /srv/rasadix $machine \
    docker compose exec -T db psql -U rasadix -d rasadix -tAc \
    \"SELECT 1 FROM event WHERE kind = 'state' AND received_at > '$since' LIMIT 1\" | grep -q 1"
}
kept="SELECT 'user', string_agg(login || role || password_hash, ',' ORDER BY login) FROM app_user
  UNION ALL SELECT 'source', string_agg(id || token_hash, ',' ORDER BY id) FROM source
  UNION ALL SELECT 'incident', string_agg(id || state, ',' ORDER BY id) FROM incident
  UNION ALL SELECT 'event', string_agg(digest, ',' ORDER BY pk) FROM event WHERE pk <= "

run old
on compose exec -T app node dist/src/web/cli.js add sara --role operator >/dev/null
sql "INSERT INTO incident (id, env, service, state, opened_at, seen_at)
  VALUES ('kept', 'stage', 'orders', 'open', now(), now())" >/dev/null
last=$(sql "SELECT max(pk) FROM event")
before=$(sql "$kept $last")
steps=$(sql "SELECT count(*) FROM _prisma_migrations")
pass "$old is installed from the template, and its collector reports"
quiet
run new
[ "$(sql "SELECT count(*) FROM _prisma_migrations")" -gt "$steps" ] || fail "no migration lies between them"
[ "$(sql "$kept $last")" = "$before" ] || fail "the update lost something"
pass "AT91 the update migrates, keeps users, sources, incidents and events, and the collector goes on"
quiet
run old
[ "$(sql "$kept $last")" = "$before" ] || fail "going back lost something"
pass "AT91 going back keeps them too, and the collector goes on"
quiet
pass "AT92 no password in the logs of either version"
