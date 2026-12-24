# Install RASADIX

Three ways, one for each platform. All of them only read what they watch. At the end you see every
service with its state.

Measured for Docker on an empty machine that already had the base images: 4 minutes until everything ran, most
of it the build, and 3 more until the first services had a state. Downloading the base images comes on top.

| You run | Go to |
|---|---|
| Docker, with or without Compose or Swarm | [Docker](#docker) |
| Dokploy | [Dokploy](#dokploy) |
| Kubernetes | [Kubernetes](#kubernetes) |

You need about 1 GB of memory and 2 GB of disk for a week of data from 200 services. RASADIX has no
public image. Docker builds one on the server; for Dokploy and Kubernetes you push your own.

## Docker

On the server, with Docker Compose 2.24 or newer and a copy of this repository:

```sh
cp .env.example .env
sed -i "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 24)/" .env
docker compose up -d --build --wait
docker compose exec app node dist/src/web/cli.js add sara --role operator
```

The last line prints a password once. The page listens on port 3100 of the server itself only. From
your own computer:

```sh
ssh -L 3100:127.0.0.1:3100 you@your-server
```

Then open <http://127.0.0.1:3100/status>. To watch domains too, set the three lines for Traefik in
`.env` ([Watch domains](../README.md#watch-domains)) and run `docker compose up -d` again.

## Dokploy

**From a shell.** Do the same as for Docker, on the Dokploy server. In `.env`, also take the `# ` away
from the lines `TRAEFIK_URL`, `PROXY_NETWORK` and `PROXY_EXTERNAL`. They are right for Dokploy as they are.

**As a template.** Dokploy then manages RASADIX like any other project, and the server builds nothing.
You need a registry, for example the one of your GitHub account.

1. On your own computer, with Docker, Git and Node, sign in with `docker login ghcr.io`. Then build and
   push both images from a clean checkout. The last argument is a version you choose:

   ```sh
   sh ops/publish.sh ghcr.io/you/rasadix 13 > ../rasadix-template.txt
   ```

   A server with an ARM processor needs `PLATFORM=linux/arm64` in front. New packages on GitHub are
   private; check that before you go on.
2. If the images are private, open **Registry** in Dokploy and add `ghcr.io` with your name and a token
   that may only read packages.
3. In Dokploy, create a **Compose** service, open **Advanced**, paste the line from
   `rasadix-template.txt` under **Import**, and confirm. Then press **Deploy**.
4. Under **Domains**, switch HTTPS on for the domain. Without it nobody can sign in, because browsers
   do not keep the session cookie over plain HTTP.
5. Open a terminal of the container `app` and add yourself:

   ```sh
   node dist/src/web/cli.js add sara --role operator
   ```

**To update,** publish the next version, change `RASADIX_VERSION` under **Environment**, and deploy.
**To go back,** put the old number there and deploy again. Users, sources, events and incidents stay.
Going back to a version before P10 has [limits](pilot.md#when-something-fails). When
`ops/dokploy/docker-compose.yml` or `ops/gate.cfg` changed, paste the new one over the old in Dokploy first.

**Do not import again to update.** An import replaces the settings and makes a new password, which the
existing database does not accept. Keep a copy of `POSTGRES_PASSWORD` from **Environment**: with the old
one back in place, the data is there again.

The template mounts the Docker socket into one container, the gate, which passes on three read-only
questions ([why](adr/0001-docker-gate.md)).

## Kubernetes

With `kubectl`, a storage class and a registry the cluster can pull from:

1. Push both images with `ops/publish.sh` as in step 1 above, and put their names and the version in
   `ops/kubernetes/kustomization.yaml`. Commit that, or the next publish is refused. The manifests name
   no pull secret, so the nodes must be able to pull by themselves.
2. Install, add yourself, and open the page:

   ```sh
   sed "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 24)/" ops/kubernetes/.env.example > ops/kubernetes/.env
   kubectl apply -k ops/kubernetes
   kubectl -n rasadix wait --for=condition=Available deployment --all --timeout=5m
   kubectl -n rasadix exec deployment/app -c app -- node dist/src/web/cli.js add sara --role operator
   kubectl -n rasadix port-forward service/app 3100
   ```

[kubernetes.md](kubernetes.md) has the settings and what the collector may read.

## Is it working?

- `/status` lists your services within two minutes. At first they are "unknown": a state needs three
  samples, one a minute.
- `/sources` shows when the collector last reported.
- Break something small. Point the domain of a test service at a wrong port: after three to four
  minutes there is an incident that says that nothing listens on that port.

| You see | Look at |
|---|---|
| Nothing on `/status` after five minutes | `docker compose logs collector gate` |
| `/ready` answers 503 | `docker compose logs migrate db` |
| You are sent back to the sign-in page | The address has to be `http://127.0.0.1` or start with `https://` |
| No domains | `TRAEFIK_URL`, and whether `PROXY_NETWORK` is a network of Traefik |

## Remove it

`docker compose down` keeps the data, and `docker compose down -v` deletes it.
`kubectl delete -k ops/kubernetes` deletes everything, with the database.
