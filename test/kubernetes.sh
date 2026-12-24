#!/bin/sh
# Installs everything on a throwaway cluster, and breaks services there. It needs kind and
# kubectl. It keeps its own settings, so it never reaches a cluster of this computer.
set -eu
cd "$(dirname "$0")/.."

name=rasadix-kubernetes
work=$(mktemp -d)
export KUBECONFIG="$work/kubeconfig"
secret="canary$(openssl rand -hex 16)"
node_image="kindest/node:v1.37.0@sha256:a1ed56cfb0e7b93589bdf97c8cd566405a265939e3620fc4f5de89adff580ae5"
own="kubectl -n rasadix"
pass() { echo "ok   $1"; }
fail() {
  echo "FAIL $1" >&2
  $own logs deployment/collector --tail 20 >&2 || true
  kubectl get pods -A >&2 || true
  exit 1
}
sql() { $own exec db-0 -- psql -U rasadix -d rasadix -tAc "$1"; }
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
trap '[ $? = 0 ] || echo "FAIL kubernetes test stopped early" >&2; kind delete cluster -q --name "$name"; rm -rf "$work"' EXIT
kind delete cluster -q --name "$name"

docker build -q --target app -t rasadix-app:local . >/dev/null
docker build -q --target migrate -t rasadix-migrate:local . >/dev/null
images="postgres:18.7-alpine traefik:v3.8.0"
for it in $images; do
  docker image inspect "$it" >/dev/null 2>&1 || docker pull -q "$it" >/dev/null
done
kind create cluster -q --name "$name" --image "$node_image" --wait 120s
docker save $images rasadix-app:local rasadix-migrate:local |
  docker exec -i "$name-control-plane" ctr -n k8s.io images import - >/dev/null

# Problems first, each with a secret in every place a pod offers.
kubectl create namespace shop >/dev/null
# app <name> <replicas> <extra fields of the container> <command...>
app() {
  kubectl apply -f - >/dev/null <<YAML
apiVersion: apps/v1
kind: Deployment
metadata: { name: $1, namespace: shop, annotations: { note: $secret } }
spec:
  replicas: $2
  selector: { matchLabels: { app: $1 } }
  template:
    metadata: { labels: { app: $1 }, annotations: { note: $secret } }
    spec:
      terminationGracePeriodSeconds: 1
      containers:
        - name: main
          image: ${image:-rasadix-app:local}
          env: [{ name: SECRET, value: $secret }]
          command: [${program:-node}, -e, '$4']
          $3
YAML
}
# site <name> <port behind the Service>: the domain <name>.test leads to it.
site() {
  kubectl apply -f - >/dev/null <<YAML
apiVersion: v1
kind: Service
metadata: { name: $1, namespace: shop }
spec: { selector: { app: $1 }, ports: [{ name: web, port: 80, targetPort: $2 }] }
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: $1, namespace: shop }
spec:
  rules:
    - host: $1.test
      http:
        paths:
          - { path: /, pathType: Prefix, backend: { service: { name: $1, port: { name: web } } } }
YAML
}
serve='require("http").createServer((q, r) => { console.log("asked", q.method, q.url, q.headers["user-agent"], q.headers.authorization ? "TOKEN" : ""); r.writeHead(302, { location: "/x" }).end() }).listen(8080)'
app good 2 "" "$serve"
site good 8080
app wrongport 1 "" "$serve"
site wrongport 9999
app sick 1 "readinessProbe: { exec: { command: ['false'] }, periodSeconds: 1 }" "$serve"
site sick 8080
app stopped 0 "" "$serve"
site stopped 8080
app skipped 1 "" "$serve"
site skipped 8080
app crash 1 "" "console.log(process.env.SECRET, \"connect ECONNREFUSED\"); setTimeout(() => process.exit(3), 2000)"
app memory 1 "resources: { limits: { memory: 64Mi } }" "const all = []; setInterval(() => all.push(Buffer.alloc(2e7, 1)), 50)"
image=localhost:1/none:1
app pull 1 "" "$serve"
unset image
app config 1 "envFrom: [{ secretRef: { name: missing } }]" "$serve"
program=nowhere
app start 1 "" ""
unset program
app room 1 "resources: { requests: { cpu: 1000 } }" "$serve"
kubectl apply -f - >/dev/null <<YAML
apiVersion: batch/v1
kind: Job
metadata: { name: once, namespace: shop }
spec:
  template:
    spec: { restartPolicy: Never, containers: [{ name: main, image: "postgres:18.7-alpine", command: ["true"] }] }
---
apiVersion: batch/v1
kind: CronJob
metadata: { name: dump, namespace: shop, annotations: { rasadix.io/backup-hours: "2", note: $secret } }
spec:
  schedule: "* * * * *"
  jobTemplate:
    spec:
      template:
        spec: { restartPolicy: Never, containers: [{ name: main, image: "postgres:18.7-alpine", command: ["true"], env: [{ name: SECRET, value: $secret }] }] }
---
apiVersion: batch/v1
kind: CronJob
metadata: { name: broken, namespace: shop, annotations: { rasadix.io/backup-hours: "2" } }
spec:
  schedule: "* * * * *"
  jobTemplate:
    spec:
      backoffLimit: 0
      template:
        spec: { restartPolicy: Never, containers: [{ name: main, image: "postgres:18.7-alpine", command: ["false"] }] }
---
apiVersion: batch/v1
kind: CronJob
metadata: { name: unmarked, namespace: shop }
spec:
  schedule: "* * * * *"
  jobTemplate:
    spec:
      template:
        spec: { restartPolicy: Never, containers: [{ name: main, image: "postgres:18.7-alpine", command: ["true"] }] }
---
apiVersion: v1
kind: Pod
metadata: { name: tool, namespace: shop }
spec: { containers: [{ name: main, image: "postgres:18.7-alpine", command: [sleep, "99999"] }] }
---
apiVersion: v1
kind: Namespace
metadata: { name: proxy }
---
apiVersion: v1
kind: ServiceAccount
metadata: { name: traefik, namespace: proxy }
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata: { name: test-proxy }
roleRef: { apiGroup: rbac.authorization.k8s.io, kind: ClusterRole, name: cluster-admin }
subjects: [{ kind: ServiceAccount, name: traefik, namespace: proxy }]
---
apiVersion: v1
kind: Service
metadata: { name: traefik, namespace: proxy }
spec: { clusterIP: 10.96.0.80, selector: { app: traefik }, ports: [{ port: 80 }] }
---
apiVersion: apps/v1
kind: DaemonSet
metadata: { name: traefik, namespace: proxy }
spec:
  selector: { matchLabels: { app: traefik } }
  template:
    metadata: { labels: { app: traefik } }
    spec:
      serviceAccountName: traefik
      containers:
        - name: traefik
          image: traefik:v3.8.0
          args:
            - --entrypoints.web.address=:80
            - --providers.kubernetesingress=true
            - --providers.kubernetesingress.ingressendpoint.ip=10.96.0.80
YAML

# What a person does: fill in two files and apply once.
cp -R ops/kubernetes "$work/install"
sed "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$secret/" ops/kubernetes/.env.example >"$work/install/.env"
sed -i.bak 's/^DOMAINS_SKIP=.*/DOMAINS_SKIP=skipped.test/' "$work/install/collector/collector.env"
kubectl apply -k "$work/install" >/dev/null || fail "kubectl apply -k failed"
until_true 180 "the app and the collector" $own wait --for=condition=Available deployment --all --timeout=5s
pass "AT72 one kubectl apply installs the app, the database and the collector"

# F67: what the account of the collector may do, asked of the cluster itself.
# may <verb> <resource[/part]>: kubectl itself would take the part for the name of an object.
may() {
  part=
  case $2 in */*) part=--subresource=${2#*/} ;; esac
  kubectl auth can-i "$1" "${2%/*}" $part --as=system:serviceaccount:rasadix:collector -A 2>/dev/null || true
}
for what in pods services deployments.apps statefulsets.apps daemonsets.apps replicasets.apps \
  endpointslices.discovery.k8s.io ingresses.networking.k8s.io cronjobs.batch; do
  [ "$(may list "$what")" = yes ] || fail "the collector may not list $what"
  for verb in create update patch delete deletecollection; do
    [ "$(may $verb "$what")" = no ] || fail "the collector may $verb $what"
  done
done
for what in "get secrets" "list secrets" "list configmaps" "get pods/log" "create pods/exec" "get pods/exec" \
  "create pods/attach" "create pods/portforward" "get nodes/proxy" "list nodes" "list events" "list jobs.batch" \
  "create serviceaccounts/token" "impersonate users"; do
  [ "$(may $what)" = no ] || fail "the collector may $what"
done
[ "$(may '*' '*')" = no ] || fail "the collector may do everything"
# The question itself has to work, or every "no" above means nothing.
[ "$(kubectl auth can-i get pods --subresource=log -A)" = yes ] || fail "the question about logs is not understood"
for container in enroll:collector app:app migrate:app; do
  $own get deployment "${container#*:}" -o json | node -e '
    const { spec } = JSON.parse(require("fs").readFileSync(0)).spec.template;
    const it = [...spec.initContainers, ...spec.containers].find(({ name }) => name === process.argv[1]);
    const account = (it.volumeMounts ?? []).some(({ mountPath }) => mountPath.includes("serviceaccount"));
    process.exit(account || spec.automountServiceAccountToken !== false ? 1 : 0)' "${container%:*}" ||
    fail "${container%:*} has the account of the cluster"
done
inside=$($own exec deployment/collector -c collector -- env)
case $inside in *"$secret"*) fail "the collector knows the password of the database" ;; esac
case $inside in *PLATFORM=kubernetes*) ;; *) fail "the settings of the collector are not shown" ;; esac
pass "AT67 the collector may list nine kinds of objects and nothing else"

# The logs need a second permission, which a person adds by name.
sed -i.bak 's/^LOG_CODES=.*/LOG_CODES=on/' "$work/install/collector/collector.env"
sed -i.bak 's/collector.yaml\]/collector.yaml, logs.yaml]/' "$work/install/collector/kustomization.yaml"
kubectl apply -k "$work/install" >/dev/null || fail "the logs cannot be switched on"
# The cluster takes a moment to know a new role.
logs_open() { [ "$(may get pods/log)" = yes ]; }
until_true 20 "the permission to read logs" logs_open
for what in "create pods/exec" "get secrets" "list configmaps" "delete pods"; do
  [ "$(may $what)" = no ] || fail "with the logs, the collector may $what"
done

domains() { sql "SELECT DISTINCT ON (payload_json->>'route') service || ' ' || concat_ws(' ', payload_json->>'route', payload_json->>'status', payload_json->>'backend', payload_json->>'port')
  FROM event WHERE kind = 'route' ORDER BY payload_json->>'route', at DESC"; }
routed() { domains | grep -qx "$1"; }
for line in "shop-good good.test 302 open 8080" "shop-wrongport wrongport.test 502 refused 9999" "shop-sick sick.test 404 no_address" \
  "shop-stopped stopped.test 404 no_address"; do
  until_true 150 "the domain '$line'" routed "$line"
done
shown=$(domains)
case $shown in *skipped*) fail "a domain that was left out is checked: $shown" ;; esac
asked=$(kubectl -n shop logs deployment/good --all-pods --tail -1)
echo "$asked" | grep -q "asked GET / rasadix-check *$" || fail "no request of the check arrived: $asked"
echo "$asked" | grep -v "asked GET / rasadix-check *$" && fail "something else than one plain request arrived"
pass "AT70 each Ingress leads to its service, and one without a ready address is seen"

rows() { sql "SELECT DISTINCT ON (service) service || ' ' || concat_ws(' ', coalesce(payload_json->>'desired', '?'), payload_json->>'running', payload_json->>'ready', payload_json->>'reason')
  FROM event WHERE kind = 'state' ORDER BY service, at DESC"; }
stated() { rows | grep -Eqx "$1"; }
has() { until_true 90 "the state '$1'" stated "$1"; }
has 'shop-good 2 2 2 none'
has 'shop-sick 1 1 0 unhealthy'
has 'shop-stopped 0 0 0 none'
has 'shop-crash 1 (0 0 crash_loop|1 1 none)'
has 'shop-memory 1 (0 0 crash_loop|1 1 none)'
has 'shop-pull 1 0 0 image_pull'
has 'shop-config 1 0 0 config'
has 'shop-start 1 0 0 config'
has 'shop-room 1 0 0 unschedulable'
has 'shop-tool 1 1 1 none'
has 'proxy-traefik 1 1 1 none'
has 'rasadix-db 1 1 1 none'
has 'rasadix-app 1 1 1 none'
has 'kube-system-coredns 2 2 2 none'
has 'kube-system-etcd-.* 1 1 1 none'
case $(rows) in *once*) fail "a job is shown as a service" ;; esac
pass "AT68 AT69 counts and reasons agree with the cluster, and a job is no service"

rules() { sql "SELECT string_agg(DISTINCT rule || ' ' || f.severity, ', ') FROM finding f JOIN incident i ON i.id = f.incident_id
  WHERE service = '$1' AND superseded_at IS NULL"; }
found() { rules "$1" | grep -q "$2"; }
told() { sql "SELECT DISTINCT facts_json->'observed'->>'$3' FROM finding f JOIN incident i ON i.id = f.incident_id
  WHERE service = '$1' AND rule = '$2' AND superseded_at IS NULL"; }
for service in pull config start room crash; do
  until_true 300 "$service is reported" found "shop-$service" "R6 critical"
done
until_true 60 "memory is reported" found shop-memory "R8 warning"
until_true 60 "a wrong port is reported" found shop-wrongport "R9 critical"
until_true 60 "a domain without a ready address is reported" found shop-sick "R9 critical"
for pair in "pull image_pull" "config config" "start config" "room unschedulable"; do
  [ "$(told "shop-${pair% *}" R6 reason)" = "${pair#* }" ] || fail "${pair% *} was told as: $(told "shop-${pair% *}" R6 reason)"
done
[ "$(told shop-wrongport R9 cause)" = refused ] || fail "the wrong port was explained by: $(told shop-wrongport R9 cause)"
[ "$(told shop-sick R9 cause)" = not_ready ] || fail "the unready service was explained by: $(told shop-sick R9 cause)"
until_true 300 "an unready service is reported" found shop-sick "R7 warning"
coded() { [ "$(sql "SELECT string_agg(DISTINCT payload_json->>'code', ' ') FROM event WHERE kind = 'log' AND service = 'shop-crash'")" = connection_refused ]; }
until_true 120 "the known error of the log" coded
[ "$(sql "SELECT count(*) FROM event WHERE kind = 'log' AND service = 'shop-good'")" = 0 ] || fail "the log of a service without a problem was read"
pass "AT78 a known error arrives as a code and a count"
backed() { sql "SELECT DISTINCT service || ' ' || (payload_json->>'backup') || ' ' || (payload_json->>'status') FROM event WHERE kind = 'backup'"; }
ended() { backed | grep -qx "$1"; }
until_true 120 "a finished backup" ended "shop-dump dump success"
until_true 120 "a failed backup" ended "shop-broken broken failed"
until_true 120 "a failed backup is reported" found shop-broken "R11 warning"
case $(backed) in *unmarked*) fail "a CronJob nobody marked is a backup" ;; esac
kubectl -n shop delete cronjob dump >/dev/null
until_true 120 "a removed backup" ended "shop-dump dump retired"
pass "AT77 a marked CronJob tells success, failure and its end"
[ "$(sql "SELECT count(DISTINCT payload_json->>'image') FROM event WHERE kind = 'state' AND service = 'shop-good'")" = 1 ] || fail "shop-good has another number of versions than one"
kubectl -n shop scale deployment/good --replicas 3 >/dev/null
kubectl -n shop set image deployment/good main=rasadix-migrate:local >/dev/null
moved() { [ "$(sql "SELECT count(DISTINCT payload_json->>'image') || ' ' || max(payload_json->>'desired') FROM event WHERE kind = 'state' AND service = 'shop-good'")" = "2 3" ]; }
until_true 120 "another version and number of instances" moved
pass "AT73 another image and another number of instances are seen"
others=$(sql "SELECT string_agg(DISTINCT service, ' ') FROM incident WHERE service NOT IN
  ('shop-pull', 'shop-config', 'shop-start', 'shop-room', 'shop-crash', 'shop-memory', 'shop-wrongport', 'shop-sick', 'shop-broken')")
[ -z "$others" ] || fail "unexpected incidents: $others"
pass "AT71 the same problems give the same rules and causes as on Docker, and nothing else"

# Every command an incident offers, pasted as it is.
sql "SELECT payload_json->>'object' FROM event WHERE service = 'shop-crash' AND kind = 'state' LIMIT 1" |
  grep -qx "shop/deployment/crash" || fail "the state does not name its object"
node --input-type=module -e '
  import { commandsFor } from "./dist/src/reports/commands.js";
  const facts = { observed: { cause: "refused", tls: 0 }, limits: {} };
  for (const rule of ["R3", "R6", "R7", "R8", "R9"])
    for (const { command } of commandsFor({ rule, resource: "good.test", facts }, "shop-crash", "shop/deployment/crash"))
      if (/^kubectl/.test(command) && !/ top /.test(command)) console.log(command);
  for (const { command } of commandsFor({ rule: "R11", resource: "broken", facts }, "shop-broken", "shop/cronjob/broken"))
    console.log(command);' | sort -u >"$work/commands"
[ "$(wc -l <"$work/commands")" -ge 5 ] || fail "too few commands: $(cat "$work/commands")"
while read -r command; do
  sh -c "$command" >"$work/output" 2>&1 </dev/null || fail "$command: $(cat "$work/output")"
done <"$work/commands"
pass "AT69 the commands of an incident work as they are"

# A restart, a new pod, then a cluster that does not answer the collector.
before=$(sql "SELECT count(*) FROM event WHERE kind = 'exit' AND service = 'shop-memory'")
$own exec deployment/collector -c collector -- sh -c 'kill -TERM $(pidof node)'
sleep 5
until_true 60 "the collector is back" $own wait --for=condition=Available deployment/collector --timeout=5s
$own exec deployment/collector -c collector -- sh -c 'cat /state/token' >"$work/token"
[ -s "$work/token" ] || fail "the collector has no token"
case $($own logs deployment/collector -c collector; $own logs deployment/collector -c collector --previous) in
  *refused*) fail "the server refused an event of the collector" ;;
esac
kubectl delete clusterrolebinding rasadix-collector >/dev/null
sleep 5
last=$(sql "SELECT max(at) FROM event WHERE kind = 'state'")
sleep 65
[ "$(sql "SELECT max(at) FROM event WHERE kind = 'state'")" = "$last" ] || fail "samples appeared without access"
$own logs deployment/collector -c collector | grep -q "platform: /api/v1/pods answered 403" || fail "the log does not say why"
kubectl apply -k "$work/install" >/dev/null
fresh() { [ "$(sql "SELECT max(at) > '$last' FROM event WHERE kind = 'state'")" = t ]; }
until_true 90 "samples after the access is back" fresh
pass "AT68 no data while the cluster refuses, and none refused after a restart"

kept=$($own exec deployment/collector -c collector -- cat /state/collector.json)
stored=$($own exec db-0 -- pg_dump -U rasadix rasadix)
logs=$($own logs deployment/collector --all-containers; $own logs deployment/app --all-containers)
for place in "$kept" "$stored" "$logs"; do
  case $place in
    *"$secret"*) fail "a secret of a pod was kept" ;;
    *"$(cat "$work/token")"*) fail "the token was kept outside its file" ;;
  esac
done
pass "AT67 no secret in the queue, the logs or the database"

# Only the collector, for an app elsewhere. Here that is the same app under its full name.
token=$($own exec deployment/app -c app -- node dist/src/sources/cli.js add outside --env elsewhere \
  --service '*' --kind state --kind exit --kind route)
$own delete deployment collector >/dev/null
$own create secret generic collector-token --from-literal=token="$token" >/dev/null
sed -i.bak -e 's|^RASADIX_URL=.*|RASADIX_URL=http://app.rasadix.svc.cluster.local:3100/v1/events|' \
  -e 's/^MONITORED_ENV=.*/MONITORED_ENV=elsewhere/' "$work/install/collector/collector.env"
sed -i.bak '$a\
images:\
  - { name: rasadix-app, newTag: local }' "$work/install/collector/kustomization.yaml"
kubectl apply -k "$work/install/collector" >/dev/null || fail "the collector alone cannot be applied"
alone() { [ "$(sql "SELECT count(*) FROM event WHERE env = 'elsewhere' AND kind = 'state'")" -gt 0 ]; }
until_true 120 "events of the collector alone" alone
pass "AT72 the collector alone reports to an app elsewhere"
