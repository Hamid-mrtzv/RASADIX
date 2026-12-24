#!/bin/sh
# Breaks the same things on every platform and says how many RASADIX found.
#   sh test/faults.sh                          all three at once, about 14 minutes
#   sh test/faults.sh docker|dokploy|kubernetes
# Each runs on its own throwaway machine or cluster. "dokploy" has the network, the proxy and
# the kinds of services that Dokploy v0.31.13 makes, but not Dokploy itself.
set -eu
cd "$(dirname "$0")/.."

results=${FAULTS_RESULTS:-$(mktemp -d)}
if [ $# = 0 ]; then
  for platform in docker dokploy kubernetes; do
    # A result of an earlier run must not stand in for this one.
    : >"$results/$platform.txt"
    FAULTS_RESULTS=$results sh "$0" "$platform" >"$results/$platform.log" 2>&1 &
  done
  wait
  for platform in docker dokploy kubernetes; do
    [ -s "$results/$platform.txt" ] || { cat "$results/$platform.log" >&2; exit 1; }
  done
  exec node dist/test/faults.js "$results/docker.txt" "$results/dokploy.txt" "$results/kubernetes.txt"
fi
platform=$1

# The programs, the same on every platform. /fall ends the app once.
serve='const { env } = process; const s = require("http").createServer((q, r) => { if (q.url === "/fall") process.exit(1); r.writeHead(Number(env.CODE || 200)).end("x") }); setTimeout(() => s.listen(8080), 1000 * (env.LATE || 0))'
memory='const all = []; setTimeout(() => setInterval(() => all.push(Buffer.alloc(2e7, 1)), 50), 5000)'
# A PostgreSQL with room for 7 clients. HELD of them come after WAIT seconds, and stay.
bank='docker-entrypoint.sh postgres -c max_connections=10 &
until pg_isready -q -h 127.0.0.1 -U postgres; do sleep 1; done
psql -U postgres -c "CREATE ROLE watch LOGIN PASSWORD '"'watch'"'"
sleep $WAIT
export PGPASSWORD=watch
for i in $(seq $HELD); do
  (while :; do psql -h 127.0.0.1 -U watch -d postgres -c "SELECT pg_sleep(9999)"; sleep 1; done) >/dev/null 2>&1 &
done
wait'
image=postgres:18.7-alpine
databases="bank=postgresql://watch:watch@bank:5432/postgres calm=postgresql://watch:watch@calm:5432/postgres"
# reports <token> <name of the backup> <status> <service>: what a backup script sends.
report='const [token, service, status] = process.argv.slice(1);
const at = new Date().toISOString().slice(0, 19) + "Z";
const id = `${service}-${Date.now()}`;
fetch("http://127.0.0.1:3100/v1/events", {
  method: "POST",
  headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  body: JSON.stringify({ v: 1, id, kind: "backup", service, env: "production", at,
    data: { backup: "orders", status, dueHours: 26 } }),
}).then(({ status }) => process.exit(status === 202 ? 0 : 1))'

if [ "$platform" != kubernetes ]; then
  machine=rasadix-faults-$platform
  machine_options="--tmpfs /srv/full:size=20m"
  . test/machine.sh
  docker exec "$machine" sh -c 'mkdir -p /srv/full/empty /srv/routes && head -c 19m /dev/zero >/srv/full/data'
  docker exec -i "$machine" sh -c 'cat >/srv/rasadix/compose.override.yaml' <<YAML
services: { collector: { volumes: ["/srv/full/empty:/disks/full:ro"] } }
YAML
fi

case $platform in
docker)
  on network create web >/dev/null
  on run -d --name traefik --network web -v /var/run/docker.sock:/var/run/docker.sock:ro traefik:v3.8.0 \
    --api.insecure --entrypoints.web.address=:80 --entrypoints.websecure.address=:443 \
    --providers.docker.exposedbydefault=false >/dev/null
  settings="-e s|^#.TRAEFIK_URL=.*|TRAEFIK_URL=http://traefik:8080| -e s|^#.PROXY_NETWORK=.*|PROXY_NETWORK=web|"
  # run <name> <options, image and command...>
  run() {
    name=$1
    shift
    on run -d --name "$name" --network web --restart always "$@" >/dev/null
  }
  # site <name> <port> <options...>: the domain <name>.test leads to this port of the app.
  site() {
    name=$1 port=$2
    shift 2
    run "$name" --no-healthcheck --label traefik.enable=true \
      --label "traefik.http.routers.$name.rule=Host(\`$name.test\`)" \
      --label "traefik.http.routers.$name.entrypoints=${entry:-web}" \
      --label "traefik.http.services.$name.loadbalancer.server.port=$port" "$@"
  }
  secure="--label traefik.http.routers.secure.tls=true"
  unhealthy() {
    run sick --health-cmd "$check" --health-interval 5s --health-retries 3 --label traefik.enable=true \
      --label 'traefik.http.routers.sick.rule=Host(`sick.test`)' --label traefik.http.routers.sick.entrypoints=web \
      --label traefik.http.services.sick.loadbalancer.server.port=8080 rasadix-app node -e "$serve"
  }
  limit="--memory 64m --memory-swap 64m"
  no_image() { :; }
  finished() { on run -d --name finished "$image" true >/dev/null; }
  stop() { on stop -t 1 "$1" >/dev/null; }
  inside() { on exec "$@"; }
  ;;
dokploy)
  on swarm init >/dev/null
  on network create --driver overlay --attachable dokploy-network >/dev/null
  on run -d --name dokploy-traefik --restart always --network dokploy-network -v /srv/routes:/routes:ro \
    -v /var/run/docker.sock:/var/run/docker.sock:ro traefik:v3.8.0 --api.insecure \
    --entrypoints.web.address=:80 --entrypoints.websecure.address=:443 --providers.file.directory=/routes \
    --providers.docker.exposedbydefault=false --providers.swarm.exposedbydefault=false >/dev/null
  # Installed from the template, with its file where Dokploy puts one.
  settings=template
  run() {
    name=$1
    shift
    on service create -d --no-resolve-image --name "$name" --network dokploy-network "$@" >/dev/null
  }
  route() {
    docker exec -i "$machine" sh -c "cat >/srv/routes/$1.yml" <<YAML
http:
  routers:
    $1-router-1: { rule: "Host(\`$1.test\`)", service: $1-service-1, entryPoints: [${entry:-web}]${tls:-} }
  services:
    $1-service-1: { loadBalancer: { servers: [{ url: "http://$1:$2" }], passHostHeader: true } }
YAML
  }
  site() {
    name=$1 port=$2
    shift 2
    route "$name" "$port"
    run "$name" --no-healthcheck "$@"
  }
  secure=
  tls_of_secure=", tls: {}"
  unhealthy() {
    route sick 8080
    run sick --health-cmd "$check" --health-interval 5s --health-retries 3 rasadix-app node -e "$serve"
  }
  limit="--limit-memory 64m"
  no_image() { run image localhost:1/none:1; }
  finished() { run finished --restart-condition none "$image" true; }
  stop() { on service scale -d "$1=0" >/dev/null; }
  inside() {
    name=$1
    shift
    on exec "$(on ps -qf "label=com.docker.swarm.service.name=$name" | head -n 1)" "$@"
  }
  ;;
kubernetes)
  name=rasadix-faults
  . test/cluster.sh
  kubectl create namespace shop >/dev/null
  proxy
  # postgres <name> <clients> <seconds>
  postgres() {
    kubectl -n shop create configmap "$1" --from-literal=run="$bank" >/dev/null
    kubectl apply -f - >/dev/null <<YAML
apiVersion: v1
kind: Service
metadata: { name: $1, namespace: shop }
spec: { selector: { app: $1 }, ports: [{ port: 5432 }] }
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: $1, namespace: shop }
spec:
  selector: { matchLabels: { app: $1 } }
  template:
    metadata: { labels: { app: $1 } }
    spec:
      containers:
        - name: main
          image: $image
          command: [sh, /run.d/run]
          env: [{ name: POSTGRES_PASSWORD, value: x }, { name: HELD, value: "$2" }, { name: WAIT, value: "$3" }]
          volumeMounts: [{ name: run, mountPath: /run.d }]
      volumes: [{ name: run, configMap: { name: $1 } }]
YAML
  }
  # backup <name> <command>. Not every minute: while the next run is going on, nothing is
  # said about the last one, and the collector looks at that same moment.
  backup() {
    kubectl apply -f - >/dev/null <<YAML
apiVersion: batch/v1
kind: CronJob
metadata: { name: $1, namespace: shop, annotations: { rasadix.io/backup-hours: "26" } }
spec:
  schedule: "*/3 * * * *"
  concurrencyPolicy: Forbid
  jobTemplate:
    spec:
      backoffLimit: 0
      template: { spec: { restartPolicy: Never, containers: [{ name: main, image: "$image", command: ["$2"] }] } }
YAML
  }
  ;;
esac

began=$(date +%s)
# These two are well at first, as anything is that somebody already watches.
break_at=$((began + 150))
crash="const left = $break_at * 1000 - Date.now(); if (left > 0) { $serve } setTimeout(() => process.exit(3), Math.max(left, 2000))"
check="test \$(date +%s) -lt $break_at"
if [ "$platform" = kubernetes ]; then
  # What `app` starts is named by these two, which it reads itself.
  unset image
  for name_port in good:8080 wrongport:8080 stopped:8080 hiccup:8080 secure:8080; do
    app "${name_port%:*}" 1 "" "$serve"
    site "${name_port%:*}" "${name_port#*:}"
  done
  site wrongport 9999
  kubectl -n shop patch ingress secure --type merge -p '{"spec":{"tls":[{"hosts":["secure.test"]}]}}' >/dev/null
  app error 1 "" "process.env.CODE = 500; $serve"
  site error 8080
  app slow 1 "" "process.env.LATE = 80; $serve"
  site slow 8080
  app sick 1 "readinessProbe: { exec: { command: [sh, -c, '$check'] }, periodSeconds: 5 }" "$serve"
  site sick 8080
  app crash 1 "" "$crash"
  site crash 8080
  app memory 1 "resources: { limits: { memory: 64Mi } }" "$memory"
  image=localhost:1/none:1
  app image 1 "" "$serve"
  image=postgres:18.7-alpine
  postgres bank 12 240
  postgres calm 2 0
  backup dump false
  backup saved true
  kubectl -n shop create job finished --image="$image" -- true >/dev/null
  cp -R ops/kubernetes "$work/install"
  sed "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$secret/" ops/kubernetes/.env.example >"$work/install/.env"
  kubectl create namespace rasadix --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  # In a cluster a service is called after its namespace too.
  $own create secret generic databases --from-literal=DATABASES="$(echo "$databases" |
    sed -e 's/bank=/shop-bank=/; s/calm=/shop-calm=/; s/@\([a-z]*\):/@\1.shop:/g')" >/dev/null
  kubectl apply -k "$work/install" >/dev/null 2>&1 || fail "the installation failed"
  until_true 240 "the app and the collector" $own wait --for=condition=Available deployment --all --timeout=5s
  stop() { kubectl -n shop scale deployment "$1" --replicas=0 >/dev/null; }
  inside() {
    deployment=$1
    shift
    kubectl -n shop exec "deployment/$deployment" -- "$@"
  }
else
  for name in good stopped hiccup; do site "$name" 8080 rasadix-app node -e "$serve"; done
  site wrongport 9999 rasadix-app node -e "$serve"
  site error 8080 -e CODE=500 rasadix-app node -e "$serve"
  site slow 8080 -e LATE=80 rasadix-app node -e "$serve"
  entry=websecure tls=${tls_of_secure:-}
  # shellcheck disable=SC2086 # Several options in one variable, or none.
  site secure 8080 $secure rasadix-app node -e "$serve"
  unset entry tls
  unhealthy
  site crash 8080 rasadix-app node -e "$crash"
  # shellcheck disable=SC2086
  run memory --no-healthcheck $limit rasadix-app node -e "$memory"
  no_image
  run bank -e POSTGRES_PASSWORD=x -e HELD=12 -e WAIT=240 "$image" sh -c "$bank"
  run calm -e POSTGRES_PASSWORD=x -e HELD=2 -e WAIT=0 "$image" sh -c "$bank"
  finished
  if [ "$settings" = template ]; then
    docker exec "$machine" mkdir -p /srv/files
    docker cp -q ops/dokploy/docker-compose.yml "$machine:/srv/rasadix/compose.yaml"
    awk "/^'''$/ { exit } on; /^content = '''$/ { on = 1 }" ops/dokploy/template.toml |
      docker exec -i "$machine" sh -c 'cat >/srv/files/gate.cfg'
    sed -n 's/^  "\([A-Z_]*=.*\)",$/\1/p' ops/dokploy/template.toml |
      sed -e 's/^RASADIX_APP_IMAGE=.*/RASADIX_APP_IMAGE=rasadix-app/' \
        -e 's/^RASADIX_MIGRATE_IMAGE=.*/RASADIX_MIGRATE_IMAGE=rasadix-migrate/' \
        -e "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$secret/" -e "s|^DATABASES=.*|DATABASES=$databases|" |
      docker exec -i "$machine" sh -c 'cat >/srv/rasadix/.env'
  else
    # shellcheck disable=SC2086
    sed -e "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$secret/" $settings -e "s|^# PROXY_EXTERNAL=|PROXY_EXTERNAL=|" \
      -e "s|^# DATABASES=.*|DATABASES=$databases|" .env.example | docker exec -i "$machine" sh -c 'cat >/srv/rasadix/.env'
  fi
  on compose up -d >/dev/null 2>&1 || fail "docker compose up -d failed"
  until_true 60 "the app" on compose exec -T app wget -q -O /dev/null http://127.0.0.1:3100/ready
  for pair in dump:failed saved:success; do
    token=$(on compose exec -T app node dist/src/sources/cli.js add "${pair%:*}" --env production --service "${pair%:*}" --kind backup)
    on compose exec -T app node -e "$report" "$token" "${pair%:*}" "${pair#*:}" || fail "the event of a backup was not taken"
  done
fi
installed=$(date +%s)
sleep 90
stop stopped
inside hiccup wget -q -O /dev/null http://127.0.0.1:8080/fall 2>/dev/null || true

# R7 needs six minutes, and the bank is full only after four. Healthy services get as long
# to raise a false alarm.
sleep $((660 - $(date +%s) + installed))
sql "SELECT DISTINCT 'service|' || regexp_replace(service, '^shop-', '') FROM event" >"$results/$platform.part"
# A finding that was corrected later still opened an incident, so it counts.
sql "SELECT DISTINCT 'finding|' || regexp_replace(service, '^shop-', '') || '|' || rule || '|' || coalesce(facts_json->'observed'->>'cause', '')
  FROM finding f JOIN incident i ON i.id = f.incident_id" >>"$results/$platform.part"
mv "$results/$platform.part" "$results/$platform.txt"
echo "installed in $((installed - began)) seconds with everything else"
# Not with exec, which would leave the machine behind.
[ -n "${FAULTS_RESULTS:-}" ] || node dist/test/faults.js "$results/$platform.txt"
