# RASADIX

**A read-only AI SRE that shows the evidence before it names a cause.**

RASADIX (from Persian _rasad_, رصد: to observe) helps a small on-call team answer one
question after an alert: did the app fail, did the proxy never reach it, or did the
database run out of connections? It collects summarized signals from Docker, Dokploy,
Kubernetes, Traefik and PostgreSQL, runs eleven deterministic rules, and shows the likely cause, the
evidence behind it, what is still unknown, and the next check to make.

- **Rules decide, the model only assists.** An optional LLM may rank the next checks.
  Every report still works with the model switched off.
- **Read-only by design.** No command execution, no auto-remediation. Only a small gate sees the
  Docker socket, and it lets three read-only questions through. In Kubernetes the collector may only
  list nine kinds of objects. Reading logs is a separate switch, off by default.
- **Missing data is reported as missing**, never as "healthy".

![RASADIX architecture](docs/architecture.svg)

**Status:** phase P10. A collector finds the services of a Docker host or a Kubernetes cluster by itself and
checks their domains, and local senders deliver events from files. The app runs the eleven rules every minute, shows which services are
broken, unknown, off or healthy, and gives each incident its evidence, what changed around it and a fixed report. It also warns before a
certificate ends, when a backup fails or stays away, and estimates when a disk is full. An
optional model can suggest the order of the next checks, and Telegram or a webhook can announce
incidents and a silent collector; both are off by default. It is ready for a pilot, but **no pilot has run yet**: whether it helps real teams is
[still open](docs/pilot-report.md).

## See it

With Docker, Node and pnpm, this replays a few problems and prints a login for each role.
The model in it is a fake.
It needs no network once the packages and the PostgreSQL image are there, and keeps nothing:

```sh
pnpm install --frozen-lockfile && pnpm build && pnpm demo
```

## Run it

You need Docker.

```sh
cp .env.example .env    # then set POSTGRES_PASSWORD and MONITORED_ENV
docker compose up -d --build --wait
curl http://127.0.0.1:3100/ready
```

`/live` says the process is running. `/ready` also needs the database, and returns 503
without it. `docker compose down` stops everything and keeps the data.

## Watch Docker

The command above also starts a collector for the Docker of the same host. It needs no
settings and no token: it finds plain containers, Compose projects and Swarm services, and
reports once a minute how many instances of each should run, do run and are ready. It also
reports every exit, and the free space of the partition Docker uses.

| It tells apart | How |
|---|---|
| Stopped on purpose, or crashed | Docker reports a signal before a stop, and none before a crash |
| Killed for lack of memory | Docker reports it before the end |
| Running but failing its health check | The state Docker shows |
| Not known | It ended while nobody watched, Swarm replaced it, or the collector was away for longer than Docker remembers |

R3, R4 and R6 to R10 [report problems](#detection), and `/status` shows every service. A service
that was removed becomes unknown, not broken, and leaves the page after a day of reports without
it. When the collector itself is silent for three minutes, everything it watched becomes unknown,
and one message says so.

The collector never sees the socket. The `gate` container does, and answers exactly
`GET /containers/json`, `GET /events` and `GET /system/df` ([why](docs/adr/0001-docker-gate.md)). Command lines,
labels, variables and logs are not sent. Of an image, a short hash and the tag are. To leave all of this out, empty `COMPOSE_PROFILES` in
`.env`. To watch another partition, mount an empty folder of it, read-only, under `/disks/<name>`
of the collector.

A source may report 200 services. With 200, the database grows by about 210 MB a day, or
1.5 GB with the usual 7 days. With 100 domains as well, it is about 280 MB and 2 GB.

## See what changed, and what comes next

- **What changed.** An incident lists the new versions, the new numbers of instances, the stops and
  the releases from an hour before it. The list never calls one of them the cause. Changed settings
  are not seen, and nothing older than the kept events (`EVENT_TTL_DAYS`) is known.
- **What fills the disk.** Once an hour the collector asks Docker for the size of its images,
  containers, volumes and build cache, the numbers of `docker system df`. Logs of containers are in
  none of them, and the page says so.
- **When it is full.** `/status` names a time only after six hours of samples without a gap that
  fall steadily. Otherwise it says why there is none.

### Backups

RASADIX does not make or test backups. It is told how each run ended, and reports a failure (R11), and
a success that did not come in time. That it never heard of a backup is all it can say about the others.
There are three ways to tell it:

- **One request** at the end of any script. `dueHours` is by when the next success has to come, 1 to
  840 hours. Leave some room: 26 for a daily one.

```sh
docker compose exec app node dist/src/sources/cli.js add backups --env production --service orders --kind backup
curl http://127.0.0.1:3100/v1/events -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"v":1,"id":"backup-'"$(date +%s)"'","kind":"backup","service":"orders","env":"production","at":"'"$(date -u +%Y-%m-%dT%H:%M:%SZ)"'","data":{"backup":"orders-db","status":"success","dueHours":26}}'
```

- **Dokploy** notifications of database and volume backups: see [the pilot guide](docs/pilot.md).
- **A CronJob** in Kubernetes with an annotation: see [docs/kubernetes.md](docs/kubernetes.md).

`"status":"failed"` reports a failure. `"status":"retired"` says that nobody expects this backup any
more; without it, R11 returns after every missed period.

### Logs

`LOG_CODES=on` in `.env` lets the collector look for ten known errors, such as a refused connection or
a full disk, in the logs of services in trouble. It reads up to 500 lines for each minute of a
problem, of at most 10 services and 3 containers each. **Only a code and a count leave the collector, never the text.** They
stand beside the incident as context. No code does not mean that the log is clean.

While it is on, the gate also answers `GET /containers/<id>/logs`, for every container.

## Watch domains

For a domain that answers 502, RASADIX says what it saw behind it: the service is off, keeps
restarting or is not ready, nothing listens on the port, the address stays silent, or the
connection works and the error comes from the app. What it did not see stays unknown.

Set these in `.env` and run `docker compose up -d`:

| Setting | Meaning |
|---|---|
| `TRAEFIK_URL` | The address of Traefik's own API, `http://dokploy-traefik:8080` on Dokploy. Empty finds no domains |
| `PROXY_NETWORK`, `PROXY_EXTERNAL` | A Docker network that Traefik is on, `dokploy-network` on Dokploy, and `true` |
| `DOMAINS` | Domains Traefik does not know, with their service: `https://shop.example.com=shop-web` |
| `DOMAINS_SKIP` | Domains to leave alone, with commas between them. `*` turns all checks off |

Once a minute, each domain gets one `GET /` with the user agent `rasadix-check`. Only the status
code and, with HTTPS, the dates of the certificate or what is wrong with it are kept. Redirects are not followed and the body is not read. The request goes to Traefik
directly. If that connection fails, it goes where a visitor would go. One more connection, without
a request, shows whether the address behind the domain is open.

- **Checked from this server.** A domain that fails only for visitors elsewhere looks fine.
- **Whole domains only.** A rule that also depends on a path, a header or a pattern is left out,
  and the log of the collector counts them. At most 100 domains are checked.
- **A domain belongs to the service behind it.** When Traefik forgets the domain of a service that
  stopped or is unhealthy, the collector still knows it. When nobody knows the service, the domain
  is filed under the proxy.
- **Other networks.** The address of a service that shares no network with the collector is unknown.

Traefik's folder of settings is never mounted, because certificates and their keys are in it
([why](docs/adr/0002-domains-from-the-proxy.md)). Its API needs no password on Dokploy, and is only
reachable from its Docker network. An API behind a password is not supported.

## Watch Kubernetes

```sh
kubectl apply -k ops/kubernetes
```

This installs the app, its database and a collector in a cluster, after three small settings.
[docs/kubernetes.md](docs/kubernetes.md) has them, what the collector may read, and how to install only
the collector for a RASADIX that runs elsewhere.

## Send events

Register a source, limited to one environment and the services and kinds it may report. The
token is printed once.

```sh
docker compose exec app node dist/src/sources/cli.js add web-proxy --env stage --service orders --kind proxy
```

`rotate <id>` replaces the token and `disable <id>` revokes it. Then send one event per
request; [the schema](contracts/event.schema.json) has the format:

```sh
curl http://127.0.0.1:3100/v1/events -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"v":1,"id":"px-1","kind":"proxy","service":"orders","env":"stage","at":"'"$(date -u +%Y-%m-%dT%H:%M:00Z)"'","data":{"total":100,"errors":2,"upstream5xx":1,"gatewayNoOrigin":1}}'
```

| Status | Meaning |
|---|---|
| 202, 200 | Stored, or already stored with the same content |
| 400, 413, 415 | Not a valid event, above 16 KB, or an unsupported encoding |
| 401, 403 | Unknown or disabled token, or an event outside the source's scope |
| 409 | The ID has other content, or that minute is already reported |
| 422 | Counts that do not add up, or a time outside the last 30 minutes |
| 429 | More than 10 events per second for one source |
| 503 | Not stored: the database did not answer. Send the same event again |

## Detection

30 seconds after each minute, the app evaluates the last five complete minutes of every
service. The limits are in `THRESHOLDS` in [rules.ts](src/detection/rules.ts).

| Rule | Reports |
|---|---|
| R1 | Database connections at 90% of capacity twice in a row, with a refused connection |
| R2 | At least 10 gateway errors without an answer from the origin, and 5% of 100 or more requests |
| R3 | Three unplanned exits of one workload |
| R4 | A mount with 10% or less free space for three minutes |
| R5 | More errors since a release 5 to 10 minutes ago. This is context, not a cause |
| R6 | A service that should run, with nothing running for three minutes. Critical |
| R7 | Fewer ready instances than there should be for five minutes, or a restart loop, an image that does not arrive or broken settings for three. Not shown while R6 is |
| R8 | An exit for lack of memory, as Docker reports it. Exit code 137 alone is not enough |
| R9 | A domain without an answer from the app for three minutes: 502, 503, 504, no connection, a certificate that ended, is for another name or that nobody can trust, or 404 when the proxy has no address for it. Critical. Not for a service that was stopped on purpose |
| R10 | A certificate that ends in less than 14 days, or in the last sixth of a shorter life than 84 days |
| R11 | A backup that failed, or did not succeed in time |

R10 and R11 are notices: they open an incident, but do not make a service broken on `/status`. Once
you close it, the same certificate stays quiet there, and a backup until the next run that fails or is missed.

R6 to R9 read what the collector saw once a minute. Three minutes are three samples in a row, so
R6 can also report an outage that ended after a little more than two. R7 needs six samples, so
that a start of less than five minutes raises nothing.

After an outage the app catches up on 30 minutes at most. Data up to two minutes late
corrects a result; the old one stays, marked as superseded. Set `DETECTION=off` in `.env`
and run `docker compose up -d` to stop detection and keep receiving events. Nothing announces
a silent collector then.

## Pages

Add people with a role. The password is generated and printed once.

```sh
docker compose exec app node dist/src/web/cli.js add sara --role operator
```

`reset <login>` replaces the password and signs the person out everywhere. `disable <login>`
takes effect on the next request. Then open <http://127.0.0.1:3100>. For any other address,
put an HTTPS proxy in front: browsers do not keep the session cookie over plain HTTP.

| Path | Shows |
|---|---|
| `/status` | Every service a collector reports: broken, unknown, off on purpose or healthy, with disks, backups and certificates, and what that covers |
| `/` | Incidents, newest first, by state and service |
| `/incidents/<id>` | The report, evidence, what changed around it, what is unknown, commands to run yourself, and the history |
| `/sources` | When each source last reported, refused events, the latest silences of a collector, how far detection has come, notifications, and the state of the model |

The commands on an incident only read, and RASADIX runs none of them.

A viewer can only read. An operator can also acknowledge, close with a reason, and say
whether the rules, and separately the model, were right. An incident with
repeated exits (R3) or a lack of memory (R8) never gets a hint to close, because silence does
not prove that it ended. Feedback is stored in the history and never changes a finding.
A form from an outdated page is refused, so nobody overwrites a colleague's decision.

The same data is under `/v1/incidents`, `/v1/status` and `/v1/status/services` as JSON, with the same session. Sessions last 12
hours. Times are shown for Tehran and stored in UTC.

## Model

Off unless you switch it on in `.env`, followed by `docker compose up -d`:

| Setting | Meaning |
|---|---|
| `MODEL_MODE` | `off`, `fake` (a test answer without a network) or `claude` |
| `ANTHROPIC_API_KEY` | Needed by `claude`. While it is empty, the model stays off |
| `MODEL_CALLS_PER_DAY` | 20 by default, from midnight UTC. Failed calls count too |

For a new problem, or one that got worse, the app sends one request. It holds the rule codes,
temporary evidence IDs, one rounded number per rule and the allowed checks: no service names,
releases, paths, comments or secrets. The address is fixed in
[model.ts](src/explanation/model.ts), and the model is Claude Opus 5.6, which needs 30 days
of data retention at Anthropic.

The answer may only order the rules and pick one allowed check for each. Every word and number
on the page comes from the server. An answer that is late (10 seconds), malformed, about other
evidence or about an older result is dropped, and the fixed report, which never waits, stands
alone. The page says why. Nothing is asked twice. Switching the model off hides its
suggestions and cancels what waits.

A correction from late data is not asked about again. The page then says that the result
changed.

`pnpm compare` prints what each mode tells the operator for the replay cases, in the format of
the pilot scorecard. It uses the fake model, so it does not show whether a real one helps.

## Pilot

[docs/pilot.md](docs/pilot.md) explains the local sender, notifications, retention, backup and
restore, what to do when something fails, and how to judge a pilot.

## Develop

You need Node 24.7 or newer and pnpm.

```sh
pnpm install --frozen-lockfile
pnpm build          # generates the Prisma client and type-checks
pnpm test           # unit and contract tests; build first
pnpm test:db        # intake, scans, incidents and pages against a throwaway PostgreSQL in Docker
pnpm lint           # pnpm format fixes most findings
pnpm collector      # installs everything on a clean Docker inside a container, and breaks services
pnpm kubernetes     # the same on a throwaway cluster; needs kind and kubectl
pnpm smoke          # real stack in Docker: migrations, database loss, backup and restore
pnpm load           # load, then a crash of the database and the app; counts every event
```

`pnpm smoke` uses its own throwaway containers and port 3199, and `pnpm load` ports 3196 and 3197.
CI runs the same commands, except the load test.

## Working on it

- [CONTRIBUTING.md](CONTRIBUTING.md): how work moves, commit and PR formats
- [docs/skills.md](docs/skills.md): the agent skills used here, and how to restore them
- [docs/prompt-template.md](docs/prompt-template.md): how to write a task prompt
- [CLAUDE.md](CLAUDE.md): rules every coding agent follows
- [GLOSSARY.md](GLOSSARY.md): the words we use, and the ones we avoid

Event schemas are in `contracts/` and synthetic replay cases are in `fixtures/`. The design
docs and phase prompts stay in `temp/` on the maintainer's machine, outside git. Ask for a
copy before starting a phase.
