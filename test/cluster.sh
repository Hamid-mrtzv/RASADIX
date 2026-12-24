# Sourced by scripts that need a throwaway cluster called $name with the images of RASADIX.
# It keeps its own settings, so it never reaches a cluster of this computer.
cluster=$name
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
trap '[ $? = 0 ] || echo "FAIL kubernetes test stopped early" >&2; kind delete cluster -q --name "$cluster"; rm -rf "$work"' EXIT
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
# The proxy of the cluster. It tells every Ingress the address it listens on.
proxy() {
  kubectl apply -f - >/dev/null <<YAML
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
spec: { clusterIP: 10.96.0.80, selector: { app: traefik }, ports: [{ name: web, port: 80 }, { name: websecure, port: 443 }] }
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
            - --entrypoints.websecure.address=:443
            - --entrypoints.websecure.http.tls=true
            - --providers.kubernetesingress=true
            - --providers.kubernetesingress.ingressendpoint.ip=10.96.0.80
YAML
}
