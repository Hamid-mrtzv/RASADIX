# RASADIX in Kubernetes

A collector in the cluster finds every Deployment, StatefulSet and DaemonSet, and every pod that
is not part of a job. Once a minute it reports how many instances should run, do run and are
ready, and it asks the domains of every Ingress. The app, its rules and its pages are the same as
on Docker.

## Install

You need `kubectl`, a storage class, and a registry the cluster can pull from. There is no
public image, so push your own from a clean checkout. `PLATFORM=linux/arm64` in front is for ARM nodes:

```sh
sh ops/publish.sh registry.example.com/rasadix 13 > /dev/null
```

1. In `ops/kubernetes/kustomization.yaml`, set the name and tag of both images. Commit that, or the
   next publish is refused. No pull secret is named, so the nodes must be able to pull by themselves.
2. Copy `ops/kubernetes/.env.example` to `ops/kubernetes/.env` and set `POSTGRES_PASSWORD`. Git
   ignores this file.
3. In `ops/kubernetes/collector/collector.env`, set `MONITORED_ENV`.
4. Check that `kubectl config current-context` is the cluster you mean, then install everything:

```sh
kubectl apply -k ops/kubernetes
```

The collector and the app try again until the database is ready, which can take two minutes.
Then add a person and open the page:

```sh
kubectl -n rasadix exec deployment/app -c app -- node dist/src/web/cli.js add sara --role operator
kubectl -n rasadix port-forward service/app 3100
```

The page is on <http://127.0.0.1:3100>. RASADIX makes no Ingress for itself. If you add one, it
needs HTTPS, because browsers do not keep the session cookie over plain HTTP.

`kubectl delete -k ops/kubernetes` removes everything, **with the namespace and the database**.

## Only the collector

For a RASADIX that runs elsewhere, add a source there. It prints the token once:

```sh
docker compose exec app node dist/src/sources/cli.js add shop-cluster --env shop-cluster \
  --service '*' --kind state --kind exit --kind route --kind backup --kind log --kind db
```

The environment has to be one that no other collector uses, and the server refuses it otherwise. The kinds
of a source cannot be changed. One that was added before P11 has no `db`, and before P10 no `backup` and
`log`: disable it, add another one and replace the token.

Set the image in `ops/kubernetes/collector/kustomization.yaml` with the same `images:` lines as in
the folder above. Set `RASADIX_URL`, an HTTPS address, and `MONITORED_ENV=shop-cluster` in
`collector.env`. Then:

```sh
kubectl create namespace rasadix
kubectl -n rasadix create secret generic collector-token --from-literal=token="$TOKEN"
kubectl apply -k ops/kubernetes/collector
```

## What it may read

The account may `list` nine kinds of objects: pods, services, Deployments, StatefulSets,
DaemonSets, ReplicaSets, EndpointSlices, Ingresses and CronJobs. It has no access to Secrets, ConfigMaps
or exec, none to logs [unless you add it](#logs), and it can change nothing ([why](adr/0003-kubernetes-access.md)). Ask the cluster:

```sh
kubectl auth can-i --list --as=system:serviceaccount:rasadix:collector
```

A pod also carries the variables written directly into it. The collector drops them when it reads
the list, and they reach no queue, log or event.

### Logs

To [count known errors](../README.md#logs), set `LOG_CODES=on` in `collector.env`, add `logs.yaml` to the
resources in `ops/kubernetes/collector/kustomization.yaml`, and apply again. The account may then
read the log of every pod. Only codes and counts leave the collector ([why](adr/0004-codes-from-logs.md)).

### Databases

To [count the connections of a PostgreSQL](../README.md#watch-a-database), make one Secret with the same
line as in `.env` there, and restart the collector. A service is called `<namespace>-<name>`:

```sh
kubectl -n rasadix create secret generic databases \
  --from-literal=DATABASES='shop-orders=postgresql://rasadix_watch:password@orders.shop:5432/postgres'
kubectl -n rasadix rollout restart deployment/collector
```

The collector gets this one Secret from the cluster and still may not read any. In a cluster it forgets the size
of a database when its pod is replaced. A database that is already full then stays unknown until it lets
the collector in once.

## Backups

Mark a CronJob that makes a backup, with the hours within which the next success has to come:

```sh
kubectl -n shop annotate cronjob dump rasadix.io/backup-hours=26
```

- Its last success and failure come from the status of the CronJob. A run that ends is reported within
  a minute. A script that ends with 0 after a failure counts as a success.
- With the default `concurrencyPolicy: Allow`, a run may fail while an older one still works, and then
  look like a success. Set `Forbid` for a backup.
- The time shown for a failure is when the run was due: the CronJob does not say when it ended.
- A marked CronJob is known from its first run that ended on. Until then nothing is expected of it.
- Without the annotation, or when the CronJob is deleted, the backup is retired. The collector has
  to have seen it before: its memory is gone when its pod is replaced. If R11 then keeps coming back,
  send one `"status":"retired"` yourself, with the service `<namespace>-<name>` and the name of the
  CronJob as the backup.

## What it tells apart

| Sign | Kubernetes says |
|---|---|
| Restarts again and again | `CrashLoopBackOff`, or two ends in a row (1.37 shows only those) |
| The image does not arrive | `ErrImagePull`, `ImagePullBackOff`, `InvalidImageName` and the like |
| Cannot start as it is set up | `CreateContainerConfigError`, `CreateContainerError`, `RunContainerError`, `StartError` |
| No node takes it | `Unschedulable` |
| Its check fails | The container runs and is not ready |
| Killed for lack of memory | `OOMKilled` with exit code 137 |

- A service is named `<namespace>-<name>`. A long name, or two with the same one, get a suffix.
- A pod counts as running when all of its containers run.
- A new version that does not start is **not** reported while the old one still has enough ready
  instances: the service is healthy, only its update is stuck.
- Pods of other controllers, such as a database operator, have no list that says how many there
  should be. The pods that exist are counted. One that vanished is not noticed.
- The first 199 services by name are watched, those of `kube-system` included, and 100 domains.
  The log of the collector says when it leaves some out.
- A volume or a secret file that cannot be mounted keeps a pod waiting without a sign. The service
  is reported as down, without a reason.

## Domains

Each host of an Ingress gets one `GET /` a minute, at the address in the status of the Ingress, or
where a visitor would go. The README has the rules under "Watch domains"; `DOMAINS` and
`DOMAINS_SKIP` are in `collector.env`.

- Only a host with a path `/` is checked. Wildcards, and hosts that only have other paths, are
  counted in the log of the collector.
- Only `spec.tls` says that a host uses HTTPS. When the certificate is set elsewhere, for example
  by an annotation, and the proxy sends visitors to HTTPS, the domain stays unknown. Add it to
  `DOMAINS` with `https://`.
- Gateway API and the routes of Traefik's own `IngressRoute` are not read. Use `DOMAINS` for them.
- **A NetworkPolicy may keep the collector away from a pod.** Then the page may say that the port
  is closed or silent although the proxy reaches it. Allow the namespace `rasadix` there.
- When the address of the Ingress refuses the connection, the proxy may listen elsewhere. The
  domain is then unknown, unless a visitor's way to it is refused too. A private name, such as
  one ending in `.lan`, has no such second way.
- When the pod of the collector is replaced, what it had not sent yet is lost, and that minute may
  be refused once as a repetition.

## Not available in a cluster

Free disk space (R4) and requests (R2, R5) have no source here. R9 takes the place of R2. They stay unknown, not healthy, and senders can still deliver them from files.
