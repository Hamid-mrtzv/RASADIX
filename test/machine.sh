# Sourced by scripts that need $machine: a clean Docker inside a container, with the images
# and files of RASADIX. The Docker of this computer is not read or changed.
project=$machine
secret="canary$(openssl rand -hex 16)"
pass() { echo "ok   $1"; }
fail() {
  echo "FAIL $1" >&2
  on compose logs --tail 20 >&2 || true
  exit 1
}
on() { docker exec -i -w /srv/rasadix "$machine" docker "$@"; }
sql() { on compose exec -T db psql -U rasadix -d rasadix -tAc "$1"; }
# until_true <seconds> <what> <command...>
until_true() {
  end=$(($(date +%s) + $1))
  what=$2
  shift 2
  until "$@" >/dev/null 2>&1; do
    [ "$(date +%s)" -lt "$end" ] || fail "timed out: $what"
    sleep 1
  done
}
trap '[ $? = 0 ] || echo "FAIL $machine stopped early" >&2; docker rm -fv "$machine" >/dev/null 2>&1' EXIT
docker rm -fv "$machine" >/dev/null 2>&1 || true

# Built outside and carried over, so the clean machine downloads nothing.
images="postgres:18.7-alpine haproxy:3.4.10-alpine traefik:v3.8.0"
for it in $images; do
  docker image inspect "$it" >/dev/null 2>&1 || docker pull -q "$it" >/dev/null
done
docker build -q --target app -t "$project-app" . >/dev/null
docker build -q --target migrate -t "$project-migrate" . >/dev/null
docker run -d --privileged --name "$machine" ${machine_options:-} docker:29-dind >/dev/null
until_true 60 "a clean Docker" docker exec "$machine" docker info
docker save $images "$project-app" "$project-migrate" | docker exec -i "$machine" docker load >/dev/null
for name in app enroll collector; do
  docker exec "$machine" docker tag "$project-app" "rasadix-$name"
done
docker exec "$machine" docker tag "$project-migrate" rasadix-migrate
docker exec "$machine" mkdir -p /srv/rasadix/ops/collector
docker cp -q compose.yaml "$machine:/srv/rasadix/"
docker cp -q ops/gate.cfg "$machine:/srv/rasadix/ops/"
docker cp -q ops/collector/compose.yaml "$machine:/srv/rasadix/ops/collector/"
