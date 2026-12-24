#!/bin/sh
# Installs everything on a clean Docker inside a container, and breaks services
# there. It does not read or change the Docker of this computer.
set -eu
cd "$(dirname "$0")/.."

# The machine gets images made without Compose, so what Compose would build is checked here.
POSTGRES_PASSWORD=unused docker compose -p rasadix-collector --profile docker build -q
docker compose -p rasadix-second -f ops/collector/compose.yaml build -q
machine=rasadix-collector-machine
. test/machine.sh
sed -e "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$secret/" \
  -e "s|^NOTIFY_URL=.*|NOTIFY_URL=http://receiver:8080/|" \
  -e "s|^# TRAEFIK_URL=.*|TRAEFIK_URL=http://traefik:8080|" \
  -e "s|^# PROXY_NETWORK=.*|PROXY_NETWORK=web|" \
  -e "s|^# PROXY_EXTERNAL=|PROXY_EXTERNAL=|" \
  -e "s|^# DOMAINS_SKIP=.*|DOMAINS_SKIP=skipped.test|" .env.example |
  docker exec -i "$machine" sh -c 'cat > /srv/rasadix/.env'

# These run before the collector does, so it has to learn about them.
on run -d --name old --restart always postgres:18.7-alpine sleep 9999 >/dev/null
# A proxy that was there first, with one domain from a file and the rest from labels.
# "app" is a stranger on the same network, which must never get the token.
on network create web >/dev/null
docker exec -i "$machine" sh -c 'mkdir /srv/routes && cat > /srv/routes/file.yml' <<'FILE'
http:
  routers:
    file: { rule: "Host(`file.test`)", service: file, entryPoints: [web] }
  services:
    file: { loadBalancer: { servers: [{ url: "http://good:8080" }] } }
FILE
on run -d --name traefik --network web -v /srv/routes:/routes:ro \
  -v /var/run/docker.sock:/var/run/docker.sock:ro traefik:v3.8.0 --api.insecure \
  --entrypoints.web.address=:80 --entrypoints.web.asdefault=true \
  --entrypoints.websecure.address=:443 --providers.file.directory=/routes \
  --providers.docker.exposedbydefault=false >/dev/null
# site <name> <port of the domain> [options...]: an app on 8080 with the domain <name>.test.
site() {
  name=$1
  port=$2
  shift 2
  on run -d --name "$name" --network web --label "secret=$secret" --label traefik.enable=true \
    --label "traefik.http.routers.$name.rule=Host(\`$name.test\`)" \
    --label "traefik.http.services.$name.loadbalancer.server.port=$port" "$@" rasadix-app node -e '
      const server = () => require("http").createServer((request, response) => {
        const { method, url, headers } = request;
        console.log("asked", method, url, headers["user-agent"], headers.authorization ? "TOKEN" : "");
        response.writeHead(302, { location: "http://good.test/followed" }).end();
      });
      // The last two are the ports of the app and the gate.
      for (const port of [8080, 3100, 2375]) server().listen(port)' >/dev/null
}
site good 8080 --no-healthcheck
site wrongport 9999 --no-healthcheck
site skipped 8080 --no-healthcheck
site closing 8080 --no-healthcheck --init
site sick 8080 --health-cmd 'test ! -e /tmp/sick' --health-interval 1s --health-retries 1
# Traefik answers for this one with a certificate it made up.
site secure 8080 --no-healthcheck --label traefik.http.routers.secure.tls=true \
  --label traefik.http.routers.secure.entrypoints=websecure
site stranger 3100 --no-healthcheck --network-alias app --network-alias gate

on compose up -d >/dev/null 2>&1 || fail "docker compose up -d failed"
until_true 60 "the first samples" sh -c "[ \"\$(docker exec -i -w /srv/rasadix $machine docker compose exec -T db psql -U rasadix -d rasadix -tAc \"SELECT count(*) FROM event WHERE kind = 'disk'\")\" -gt 0 ]"
pass "AT54 one command starts the app, the gate and the collector with a token"

# Takes the notifications of the app and prints them.
on run -d --no-healthcheck --name receiver --network rasadix_public rasadix-app node -e '
  require("http").createServer((request, response) => {
    request.on("data", (part) => process.stdout.write(part + "\n"));
    request.on("end", () => response.end());
  }).listen(8080)' >/dev/null
told() { on logs receiver 2>&1 | grep -c "$1" || true; }

# ask <expected> <request line> [header]: talks to the gate from its own network.
on run -d --name asker --network rasadix_gate postgres:18.7-alpine sleep 9999 >/dev/null
ask() {
  # The pause matters: HAProxy gives up on a client that closes its side at once.
  got=$(on exec asker sh -c '{ printf "%s HTTP/1.1\r\nHost: gate\r\nConnection: close\r\n%b\r\n" "$0" "$1"; sleep 0.3; } |
    nc -w 3 gate 2375 | head -n 1 | cut -d " " -f 2' "$2" "${3:-}")
  [ "$got" = "$1" ] || fail "the gate answered $got to: $2 ${3:-}"
}
db=$(on compose ps -q db)
ask 200 "GET /containers/json?all=1"
ask 200 "GET /events?since=1&until=2"
ask 200 "GET /system/df"
for request in "POST /containers/json" "HEAD /containers/json" "DELETE /containers/$db" \
  "POST /containers/$db/exec" "POST /containers/create" "GET /containers/$db/json" \
  "GET /containers/$db/logs?stdout=1" "GET /containers/$db/archive?path=/etc" \
  "GET /v1.51/containers/json" "GET //containers/json" "GET /containers/json/" \
  "GET /containers/./json" "GET /containers/x/../json" "GET /containers/%6ason" \
  "GET /containers/json%2f..%2f$db%2fjson" "GET /events/../info" "GET /services" \
  "GET /secrets" "GET /configs" "GET /images/json" "GET /system/df/" "GET /info" "GET /"; do
  ask 403 "$request"
done
ask 403 "GET /containers/json" 'Connection: Upgrade\r\nUpgrade: tcp\r\n'
ask 403 "GET /containers/json" 'Content-Length: 3\r\n\r\nabc'
ask 403 "GET /containers/json" 'Transfer-Encoding: chunked\r\n'
# From here on, the logs are switched on.
docker exec "$machine" sed -i 's/^LOG_CODES=.*/LOG_CODES=on/' /srv/rasadix/.env
on compose up -d gate collector >/dev/null 2>&1 || fail "the logs could not be switched on"
until_true 60 "the gate after the change" on exec asker nc -z gate 2375
ask 200 "GET /containers/$db/logs?stdout=1&tail=1"
for request in "POST /containers/$db/logs" "HEAD /containers/$db/logs" "GET /containers/$db/json" \
  "GET /containers/rasadix-db-1/logs?stdout=1" "GET /containers/$db/logs/" "GET /containers/$db/attach/logs" \
  "GET /containers/$db/archive?path=/logs" "GET /services/$db/logs?stdout=1" "GET /v1.51/containers/$db/logs"; do
  ask 403 "$request"
done
ask 403 "GET /containers/$db/logs?stdout=1" 'Connection: Upgrade\r\nUpgrade: tcp\r\n'
on rm -f asker >/dev/null
pass "AT49 AT78 the gate answers three questions, logs only when switched on, and nothing else"

for name in app collector db enroll migrate; do
  mounts=$(on inspect -f '{{range .Mounts}}{{.Source}} {{end}}' "$(on compose ps -aq "$name")")
  case $mounts in *docker.sock*) fail "$name can reach the socket" ;; esac
done
[ -z "$(on port "$(on compose ps -q gate)")" ] || fail "the gate has a published port"
ask_app=$(on compose exec -T app sh -c 'wget -T 3 -q -O - http://gate:2375/containers/json 2>&1' || true)
case $ask_app in *'"Id"'*) fail "the app can reach the gate" ;; esac
pass "AT49 only the gate has the socket, and only the collector reaches the gate"

# The five cases of table 4.5, each with a secret in every place Docker offers.
start() { # start <name> <options and command...>
  name=$1
  shift
  on run -d --name "$name" -e "SECRET=$secret" --label "secret=$secret" "$@" >/dev/null
}
image=postgres:18.7-alpine
start crash --restart always $image sh -c "echo '$secret connect ECONNREFUSED $secret'; sleep 2; exit 3"
start stopped --init $image sleep 9999
start memory --memory 16m --memory-swap 16m $image sh -c 'x=$(head -c 200m /dev/zero | tr "\0" x); exit 4'
start unhealthy --health-cmd false --health-interval 1s --health-retries 1 $image sleep 9999
start finished $image true
sleep 1
on stop -t 1 stopped >/dev/null
on kill old >/dev/null

domains() { sql "SELECT DISTINCT ON (payload_json->>'route') service || ' ' || concat_ws(' ', payload_json->>'route', payload_json->>'status', payload_json->>'backend', payload_json->>'port')
  FROM event WHERE kind = 'route' ORDER BY payload_json->>'route', at DESC"; }
routed() { [ "$(domains | wc -l)" -ge 7 ]; }
until_true 200 "a sample of every domain" routed
shown=$(domains)
for line in "good good.test 302 open 8080" "good file.test 302 open 8080" \
  "wrongport wrongport.test 502 refused 9999" "closing closing.test 302 open 8080" \
  "sick sick.test 302 open 8080"; do
  echo "$shown" | grep -qx "$line" || fail "expected the domain '$line' in: $shown"
done
case $shown in *skipped*) fail "a domain that was left out is checked: $shown" ;; esac
[ -z "$(on logs skipped 2>&1)" ] || fail "a domain that was left out was contacted"
on logs good 2>&1 | grep -v "^asked GET / rasadix-check *$" && fail "something else than one plain request arrived"
pass "AT61 AT62 AT63 domains of labels and files reach their service, and one is left out"
# From now on Traefik does not know these two any more.
on exec sick touch /tmp/sick
on stop -t 1 closing >/dev/null

# Samples are taken once a minute; two of them follow every change above.
rows() {
  sql "SELECT service || ' ' || concat_ws(' ', coalesce(payload_json->>'desired', '?'), payload_json->>'running', payload_json->>'ready', payload_json->>'reason')
    FROM event e WHERE kind = 'state' AND at = (SELECT max(at) FROM event WHERE kind = 'state' AND service = 'unhealthy') ORDER BY 1"
}
seen() { [ "$(sql "SELECT count(DISTINCT at) FROM event WHERE kind = 'state' AND service = 'unhealthy'")" -ge 2 ]; }
until_true 200 "two samples of the broken services" seen
sleep 5
states=$(rows)
has() { echo "$states" | grep -Eqx "$1" || fail "expected the state '$1' in: $states"; }
has 'crash 1 (0 0 crash_loop|0 0 none|1 1 none)'
has 'stopped 0 0 0 none'
has 'old 0 0 0 none'
has 'memory 1 0 0 none'
has 'unhealthy 1 1 0 unhealthy'
has 'finished 0 0 0 none'
has 'rasadix-app 1 1 1 none'
has 'rasadix-db 1 1 1 none'
has 'rasadix-migrate 0 0 0 none'
exits=$(sql "SELECT DISTINCT service || ' ' || concat_ws(' ', payload_json->>'workload', payload_json->>'exitCode', payload_json->>'planned', payload_json->>'oom') FROM event WHERE kind = 'exit' ORDER BY 1")
ended() { echo "$exits" | grep -Eqx "$1" || fail "expected the exit '$1' in: $exits"; }
ended 'crash crash 3 false false'
ended 'stopped stopped [0-9]+ true false'
ended 'old old 137 true false'
ended 'memory memory 137 false true'
ended 'finished finished 0 false false'
[ "$(sql "SELECT payload_json->>'app' FROM event WHERE service = 'rasadix-db' LIMIT 1")" = postgres ] ||
  fail "the database was not recognized"
pass "AT52 crash, stop, memory, failed check and finished are told apart"

# A minute is evaluated half a minute after it ends.
opened() { [ "$(sql "SELECT count(*) FROM incident WHERE service = 'crash'")" = 1 ]; }
until_true 120 "one incident for the crash loop" opened
[ "$(sql "SELECT count(*) FROM incident WHERE service IN ('stopped', 'old', 'finished')")" = 0 ] ||
  fail "a stop on purpose opened an incident"
pass "AT52 a stop on purpose opens no incident, a crash loop does"

# rules <service>: what its incidents say, with the worst severity of each rule.
rules() {
  sql "SELECT string_agg(DISTINCT rule || ' ' || f.severity, ', ') FROM finding f JOIN incident i ON i.id = f.incident_id
    WHERE service = '$1' AND superseded_at IS NULL"
}
found() { rules "$1" | grep -q "$2"; }
until_true 240 "a crashed service is reported" found memory "R6 critical"
until_true 60 "a killed service is reported" found memory "R8 warning"
until_true 300 "a wrong port is reported" found wrongport "R9 critical"
until_true 300 "the forgotten domain of an unhealthy service is reported" found sick "R9 critical"
cause() { sql "SELECT DISTINCT facts_json->'observed'->>'cause' FROM finding f JOIN incident i ON i.id = f.incident_id
  WHERE service = '$1' AND rule = 'R9' AND superseded_at IS NULL"; }
[ "$(cause wrongport)" = refused ] || fail "the wrong port was explained by: $(cause wrongport)"
[ "$(cause sick)" = not_ready ] || fail "the unhealthy service was explained by: $(cause sick)"
pass "AT64 a broken domain is found, with the cause that was seen"
until_true 300 "a certificate nobody can trust is reported" found secure "R9 critical"
[ "$(cause secure)" = cert_chain ] || fail "the made-up certificate was explained by: $(cause secure)"
pass "AT76 a certificate of the proxy itself is told apart from a domain that is down"
until_true 420 "an unready service is reported" found unhealthy "R7 warning"
[ "$(rules unhealthy)" = "R7 warning" ] || fail "the unready service has: $(rules unhealthy)"
[ "$(sql "SELECT string_agg(DISTINCT service, ' ' ORDER BY service) FROM incident")" = "crash memory secure sick unhealthy wrongport" ] ||
  fail "unexpected incidents: $(sql "SELECT service, rule FROM incident JOIN finding f ON f.incident_id = incident.id")"
until_true 30 "a message for each incident" sh -c "docker exec $machine docker logs receiver 2>&1 | grep -q unhealthy"
# One message when it opens, one when it becomes critical, however often it restarts.
case $(told '"service":"crash"') in [12]) ;; *) fail "the crash loop was told $(told '"service":"crash"') times" ;; esac
pass "AT56 AT57 AT58 down, not ready and out of memory are found, and nothing else"

[ "$(sql "SELECT string_agg(DISTINCT payload_json->>'code', ' ') FROM event WHERE kind = 'log' AND service = 'crash'")" = connection_refused ] ||
  fail "the log of the crash gave: $(sql "SELECT service, payload_json FROM event WHERE kind = 'log' LIMIT 9")"
[ "$(sql "SELECT count(*) FROM event WHERE kind = 'log' AND service IN ('good', 'stopped', 'finished', 'old')")" = 0 ] ||
  fail "the log of a service without a problem was read"
pass "AT78 a known error arrives as a code and a count"

real=$(on inspect -f '{{.Image}}' rasadix-db-1 | cut -c 8-19)
[ "$(sql "SELECT DISTINCT payload_json->>'image' || ' ' || (payload_json->>'tag') FROM event WHERE kind = 'state' AND service = 'rasadix-db'")" = "$real 18.7-alpine" ] ||
  fail "the version of the database is not $real 18.7-alpine"
pass "AT73 a service is reported with the image it runs"

# What docker system df prints is rounded, and other containers write in the meantime.
part() { sql "SELECT payload_json->>'$1' FROM event WHERE kind = 'storage' ORDER BY at DESC LIMIT 1"; }
for pair in "Images images" "Containers containers" "LocalVolumes volumes" "BuildCache buildCache"; do
  size=$(on system df --format '{{.Type}}|{{.Size}}' | tr -d ' ' | sed -n "s/^${pair% *}|//p")
  awk -v said="$size" -v sent="$(part "${pair#* }")" 'BEGIN {
    unit = said; sub(/[0-9.]+/, "", unit); value = said + 0
    value *= unit == "GB" ? 1e9 : unit == "MB" ? 1e6 : unit == "kB" ? 1e3 : 1
    gap = value - sent; if (gap < 0) gap = -gap
    exit !(sent != "" && gap <= 5e7 + value * 0.02) }' || fail "${pair#* } is $(part "${pair#* }"), docker system df says $size"
done
pass "AT74 the share of images, containers, volumes and build cache agrees with docker system df"

# One simple request, as a backup script would send it.
key=$(on compose exec -T app node dist/src/sources/cli.js add backups --env production --service dump --kind backup)
on compose exec -T app node -e '
  const [token, at] = process.argv.slice(1);
  fetch("http://127.0.0.1:3100/v1/events", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ v: 1, id: "backup-1", kind: "backup", service: "dump", env: "production", at,
      data: { backup: "orders", status: "failed", dueHours: 26 } }),
  }).then(({ status }) => process.exit(status === 202 ? 0 : 1))' "$key" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" ||
  fail "the event of a backup was not taken"
until_true 180 "a failed backup is reported" found dump "R11 warning"
pass "AT77 one request reports a backup, and its failure is found"

password=$(on compose exec -T app node dist/src/web/cli.js add tester --role viewer)
statuses() {
  on compose exec -T app node -e '
    const base = "http://127.0.0.1:3100";
    const cookie = (it) => it.headers.getSetCookie().map((one) => one.split(";")[0]).join("; ");
    (async () => {
      const login = await fetch(`${base}/login`);
      const csrf = /name="csrf" value="([^"]*)"/.exec(await login.text())[1];
      const session = await fetch(`${base}/session`, {
        method: "POST", redirect: "manual", headers: { cookie: cookie(login) },
        body: new URLSearchParams({ csrf, login: "tester", password: process.argv[1] }),
      });
      const answer = await fetch(`${base}/v1/status/services`, { headers: { cookie: cookie(session) } });
      for (const { service, state } of (await answer.json()).services) console.log(service, state);
    })();' -- "$password"
}
shown=$(statuses)
for line in "crash broken" "memory broken" "unhealthy broken" "stopped off" "old off" \
  "finished off" "closing off" "good healthy" "wrongport broken" "sick broken" "rasadix-db healthy" "rasadix-app healthy"; do
  echo "$shown" | grep -qx "$line" || fail "expected '$line' on the status page: $shown"
done
pass "AT55 the status page tells broken, off and healthy apart"

free=$(sql "SELECT payload_json->>'freePct' FROM event WHERE kind = 'disk' ORDER BY at DESC LIMIT 1")
docker exec "$machine" df -Pk /var/lib/docker/volumes | awk -v free="$free" '
  NR == 2 { real = 100 * $4 / ($3 + $4); exit (free - real > 1 || real - free > 1) }' ||
  fail "free space is $free, df disagrees"
pass "AT53 free space agrees with df on the partition of Docker"

# A restart in the same minute, then a gate that is away.
on compose restart collector >/dev/null 2>&1
on compose stop gate >/dev/null 2>&1
before=$(sql "SELECT max(at) FROM event WHERE kind = 'state'")
sleep 65
[ "$(sql "SELECT max(at) FROM event WHERE kind = 'state'")" = "$before" ] ||
  fail "samples appeared while Docker could not be read"
on compose start gate >/dev/null 2>&1
until_true 100 "samples after the gate is back" sh -c "[ \"\$(docker exec -i -w /srv/rasadix $machine docker compose exec -T db psql -U rasadix -d rasadix -tAc \"SELECT max(at) > '$before' FROM event WHERE kind = 'state'\")\" = t ]"
case $(on compose logs collector 2>&1) in
  *refused*) fail "the server refused an event of the collector" ;;
esac
pass "AT50 no data while Docker is out of reach, and none refused after a restart"

on compose stop collector >/dev/null 2>&1
silent() { [ "$(sql "SELECT count(*) FROM silence WHERE ended_at IS NULL")" = "$1" ]; }
until_true 240 "the silence of the collector is noticed" silent 1
sleep 35
[ "$(told silentSince)" = 1 ] || fail "the silence was told $(told silentSince) times"
shown=$(statuses)
case $shown in *"rasadix-db unknown"*) ;; *) fail "the status page lost a service: $shown" ;; esac
[ -z "$(echo "$shown" | grep -v " unknown$")" ] || fail "a status is claimed without data: $shown"
on compose start collector >/dev/null 2>&1
until_true 120 "the return of the collector is recorded" silent 0
[ "$(sql "SELECT count(*) FROM silence WHERE ended_at > started_at")" = 1 ] || fail "the silence was not recorded once"
pass "AT60 a silent collector is told once, claims no health, and its return is recorded"

# Another server: here the same Docker, seen by a second collector as an environment of its own.
# It also counts the connections of a database, with a role that owns nothing.
add() { on compose exec -T app node dist/src/sources/cli.js add "$1" --env "$2" --service '*' \
  --kind state --kind exit --kind disk --kind storage --kind route --kind log --kind db; }
twice=$(add again production 2>&1) && fail "two collectors may share an environment"
case $twice in *"already watches"*) ;; *) fail "the refusal says: $twice" ;; esac
second=$(add second second) || fail "a second server cannot be added"
on run -d --name orders-db --network rasadix_public -e POSTGRES_PASSWORD="$secret" $image \
  -c max_connections=20 >/dev/null
until_true 60 "the database of the second server" on exec orders-db pg_isready -h 127.0.0.1 -U postgres
on exec orders-db psql -q -U postgres -c "CREATE ROLE watch LOGIN PASSWORD '$secret'"
on tag rasadix-app rasadix-collector-collector
docker exec -i "$machine" sh -c 'cat > /srv/rasadix/ops/collector/.env' <<SETTINGS
RASADIX_URL=http://rasadix-app:3100/v1/events
RASADIX_TOKEN=$second
MONITORED_ENV=second
PROXY_NETWORK=rasadix_public
PROXY_EXTERNAL=true
DATABASES=orders-db=postgresql://watch:$secret@orders-db:5432/postgres
SETTINGS
other() { docker exec -i -w /srv/rasadix/ops/collector "$machine" docker compose "$@"; }
other up -d >/dev/null 2>&1 || fail "the collector of the second server does not start"
counted() { [ "$(sql "SELECT count(*) FROM event WHERE env = 'second' AND kind = 'db'")" -gt 0 ]; }
until_true 200 "the connections of a database" counted
[ "$(sql "SELECT DISTINCT payload_json->>'capacity' || ' ' || (payload_json->>'used') || ' ' || coalesce(payload_json->>'rejected', 'unknown')
  FROM event WHERE kind = 'db'")" = "17 0 unknown" ] || fail "the connections are: $(sql "SELECT payload_json FROM event WHERE kind = 'db'")"
pass "AT80 the connections of a database are counted, and refusals stay unknown"
[ "$(sql "SELECT string_agg(DISTINCT env, ' ' ORDER BY env) FROM event WHERE kind = 'state' AND service = 'good'")" = "production second" ] ||
  fail "the same name on two servers is not kept apart"
[ "$(sql "SELECT count(*) FROM event WHERE env = 'second' AND source_id <> 'second'")" = 0 ] || fail "the servers are mixed"
case "$(other exec -T collector cat /state/collector.json; other logs 2>&1)" in
  *"$secret"*) fail "the password of the database was kept" ;;
  *"$second"*) fail "the token of the second server was kept" ;;
esac
other down >/dev/null 2>&1
pass "AT81 a second server reports as itself, and two may not share a name"

token=$(on compose exec -T collector cat /state/token)
[ -z "$(on logs stranger 2>&1 | grep -v '^asked GET / rasadix-check *$')" ] || fail "a stranger called app was sent something"
kept=$(on compose exec -T collector cat /state/collector.json)
stored=$(on compose exec -T db pg_dump -U rasadix rasadix)
logs=$(on compose logs 2>&1)
for place in "$kept" "$stored" "$logs"; do
  case $place in
    *"$secret"*) fail "a secret of a container was kept" ;;
    *"$token"*) fail "the token was kept outside its file" ;;
  esac
done
on compose up -d --wait >/dev/null 2>&1 || fail "not everything became healthy"
[ "$(on compose exec -T collector cat /state/token)" = "$token" ] || fail "the token changed"
pass "AT52 no secret in the queue, the logs or the database, and the token stays"
