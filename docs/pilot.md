# Pilot guide

How to run RASADIX beside one low-risk service, watch it, and decide whether it goes on.
Use a separate test environment, three sources you control and a named operations owner.
Start with the model and notifications off.

## Install on Dokploy

Dokploy runs each Application as a Swarm service and each Compose project as containers. The
collector finds both, and shows them under the "App Name" of Dokploy. For Compose the name of the
service follows. Install RASADIX beside it, from a shell on the server:

1. In `.env`, set `POSTGRES_PASSWORD`, `MONITORED_ENV`, and the three lines for Dokploy.
2. Run `docker compose up -d --build --wait`. The page is on port 3100 of the server itself only.
   [install.md](install.md) has another way, as a Dokploy template.
3. Open `/status`. After four minutes every service has a state.

An app that was stopped before RASADIX first saw it has no known service, so its domain is reported
under `dokploy-traefik`. Start it once, or add the domain to `DOMAINS_SKIP`.

## Connect the sources

The collector already reports the state, exits, disk and domains of the Docker it runs on; see
"Watch Docker" and "Watch domains" in the [README](../README.md). Requests and deploys come from files.
Do not send exits or disk samples from files for the same service: R3 would count them twice.

The local sender reads only the files in its settings, takes named fields from them, and
sends each event until the server has it. It runs beside the service, has no Docker socket
and starts no commands. One sender needs one token, and one token may cover several kinds.

```sh
docker compose exec app node dist/src/sources/cli.js add stage-host --env stage \
  --service orders --kind proxy --kind db --kind disk --kind exit --kind deploy --kind backup
```

```json
{
  "url": "http://app:3100/v1/events",
  "state": "/state/queue.json",
  "inputs": [
    { "type": "traefik", "file": "/in/access.log",
      "routers": { "orders@docker": { "service": "orders", "env": "stage" } } },
    { "type": "dokploy", "file": "/in/deploys.jsonl",
      "apps": { "shop/orders": { "service": "orders", "env": "stage" } },
      "backups": { "shop/orders-db/orders": { "service": "orders", "env": "stage", "dueHours": 26 } } },
    { "type": "db", "file": "/in/db.jsonl", "service": "orders", "env": "stage" },
    { "type": "disk", "file": "/in/disk.jsonl", "service": "orders", "env": "stage" },
    { "type": "exit", "file": "/in/exits.jsonl", "service": "orders", "env": "stage" }
  ]
}
```

```sh
docker run -d --name rasadix-sender --restart unless-stopped --read-only --cap-drop ALL \
  --network rasadix_public \
  -e RASADIX_TOKEN -v /srv/rasadix/in:/in:ro -v /srv/rasadix/state:/state \
  rasadix-app node dist/adapters/send.js /in/sender.json
```

The container runs as user 1000, who must be able to read the files and write to the state
folder. Mount folders, not single files, or the sender keeps reading a rotated log. Run one
sender per state file. This is for the host that runs the app, which is not reachable from
elsewhere. On another host, leave out `--network` and use the HTTPS address of a proxy in front
of the app.

**Traefik** writes the log itself, with `accesslog.format=json`,
`accesslog.fields.headers.names.Date=keep` and no buffering. A minute is sent 15 seconds after
it ends; a request that takes longer is not counted. After a rotation, the minutes that may be
split between two files are not sent: they are unknown, not quiet. The same goes for the minutes
around a damaged line, until the next request is logged.

**The other files** hold one JSON object per line, appended by monitoring you already have.
Other fields are ignored. Only append to them: cutting lines from the front would send exits
twice. Rotate them when the sender is up to date, because lines it has not read are lost. It logs
every replaced file.

```text
db.jsonl     {"at":"2026-12-01T10:44:00Z","used":41,"capacity":97,"rejected":0}
disk.jsonl   {"at":"2026-12-01T10:44:00Z","mount":"root","freePct":38.5}
exits.jsonl  {"at":"2026-12-01T10:44:12Z","workload":"orders-worker","exitCode":1,"planned":false}
deploys.jsonl  the body of a Dokploy "custom" notification
```

- The keys of `apps` are `project/application`, and those of `backups` are
  `project/application/database`, or the volume in place of the database. `dueHours` is by when the
  next success has to come. The error text of a failed backup is not kept.
- `at` is UTC. `db` and `disk` have one line per minute, dated at the start of the minute.
- `used` counts client sessions, and `capacity` leaves out reserved connections.
- `rejected` counts connections the database refused because it was full. Take it from the
  database log. If you cannot, write `null`: a zero would claim that nothing was refused.
- Or let the collector count: "Watch a database" in the README. Do not do both for one service.
- `planned` is `null` when nobody knows.

While the server is away, the sender keeps 30 minutes or 20 MB and drops the oldest first. It
logs how many it dropped or had refused, and keeps both counts in its state file. The result of a backup
is kept longer and sent when the server is back, with the time at which the run ended.

## Notifications

The app announces an incident when it opens, and again when it becomes critical. It also says once
that a collector was silent for three minutes; its return is recorded on `/sources` and not sent.
**In the pilot this goes to a test receiver or a private chat, never the team's channel.** Choose one:

- **Telegram:** get a token from `@BotFather`, write to the bot once from the chat, and set
  `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`. The server must reach `api.telegram.org`. The
  message holds the service, the environment, the names of the problems and the time.
- **Your own receiver:** set `NOTIFY_URL`. The app posts:

```json
{ "key": "<incident>:<revision>", "incident": "<id>", "env": "stage", "service": "orders",
  "severity": "critical", "rules": ["R1"], "windowEnd": "2026-12-01T10:45:00.000Z" }
{ "key": "silence:<number>", "source": "collector", "env": "stage",
  "silentSince": "2026-12-01T10:41:03.000Z" }
```

`Idempotency-Key` repeats the key. When an answer gets lost, the same message comes again, so
your receiver must drop keys it has seen. **Telegram cannot do that, so a message may arrive
twice.** No answer, a 5xx, 408, 425 or 429 is tried again after 30, 120 and 600 seconds. When
Telegram answers 429 with a waiting time, nothing is sent before it is over, unless the app
restarts meanwhile. After the last
attempt, and at once for any other answer, the message has failed, and the sources page shows it.
With no destination set, what waits is cancelled.

An incident stays open until an operator closes it. While it is open, a problem that went away
and came back belongs to it and sends no new message. Close what is solved.

## Watch the system itself

`/sources` shows it to people, and `/v1/status` gives the same as JSON to a signed-in user:
the last event of each source, refused events by reason since the app started, how far detection
is, the age of the oldest waiting work, and failed notifications. A periodic source is stale
when a service in its scope has sent no proxy, database or disk sample for three minutes, so give
it only the services and kinds it really sends. Deploys and exits have no rhythm: their silence
means nothing, and their arrival does not hide a missing sample.

### Know when RASADIX is down

A host that is down sends no message, so a service outside it has to notice. Set `HEARTBEAT_URL` to an
address it gives you, for example a check at healthchecks.io or a push monitor of an Uptime Kuma on
another machine. After every complete scan, once a minute, the app sends it one `GET` with no body, no
name and no number. The service still sees the address of your server and the time.

1. Make a check there that expects a request every minute, and that waits 5 minutes before it raises
   the alarm. An update or a restart stays within that.
2. Put its address in `.env` as `HEARTBEAT_URL`, then `docker compose up -d`. Whoever has the address can
   fake the heartbeat, so treat it as a secret.
3. **See the first request arrive there.** Many services raise no alarm for a check that never heard anything.
4. Try it: `docker compose stop app`, wait for the alarm, then `docker compose start app`.

The heartbeat stops when the host, its network, the app or the database is down, when a scan hangs or
fails for even one service, and with `DETECTION=off`. It does not say that your services are fine, that
a collector reports, or that your domains can be reached from outside. When the service outside is away,
detection goes on, and the log of the app says once that the heartbeat did not arrive.

Something outside that can reach the page may call `/ready` as well. That checks the database, not detection.

## Retention, backup and restore

Every hour, and at startup, the app deletes events after 7 days, incidents 30 days after they
closed, and the audit trail after 90. Open incidents stay. The periods are settings in `.env`.
Deleting an event leaves the evidence snapshot in its incident. How a backup last succeeded, and what
followed, is kept however old it is.

```sh
umask 077 && openssl rand -hex 32 > ~/rasadix-backup.key    # keep a copy elsewhere
BACKUP_KEY_FILE=~/rasadix-backup.key sh ops/backup.sh /srv/backups
BACKUP_KEY_FILE=~/rasadix-backup.key sh ops/restore.sh /srv/backups/<file> drill
```

Run the backup daily. It deletes backups of 7 days and older from that folder. The restore only
creates a new database and refuses an existing one. If you interrupt it, drop that database
before you try again. While it runs, a decrypted copy is in the
temporary folder.

A restored database holds records that expired since. Start an app on it with detection, the
model and notifications off. It deletes them at startup and logs how many; stop it with Ctrl-C:

```sh
RASADIX_DATABASE=drill DETECTION=off MODEL_MODE=off NOTIFY_URL= TELEGRAM_BOT_TOKEN= \
  docker compose run --rm --no-deps app
docker compose exec db dropdb -U rasadix drill    # when the drill is done
```

Never restore over the live database without a plan for the data it has received since.

## When something fails

| What you see | What to do |
|---|---|
| A source is stale | Read the sender's log, then the refused events on `/sources` |
| The collector is stale | `docker compose logs collector gate`. It names what it could not read. Nothing is reported meanwhile, and `/status` shows unknown |
| A domain is missing or unknown | `docker compose logs collector`. It names what it could not read from Traefik and how many rules it left out |
| A domain is reported that should not be | Add it to `DOMAINS_SKIP`, then `docker compose up -d` |
| `enroll` fails after an upgrade | Someone disabled the source `collector`. The rest keeps running |
| The collector gets 401 after `rotate` or a restore | `docker compose up -d`, then `docker compose restart collector`: it reads its token when it starts |
| R11 returns for a backup nobody needs | Send one event for it with `"status":"retired"` |
| There are no log codes | `LOG_CODES` is off by default, and only services in trouble are read. `docker compose logs collector` says when the gate answered 403 |
| Detection is behind | Look at the oldest work and the watermark. Events are still stored; it catches up on 30 minutes |
| The heartbeat stopped | Is the host up, does `/ready` answer 200, and what does `docker compose logs app` say about `Scan` and `Heartbeat`? |
| `/ready` answers 503 | Restore the database. Senders keep their events and repeat them. Compare their dropped count |
| The model does not answer | `MODEL_MODE=off`. The fixed report stays |
| Data has leaked | Empty `NOTIFY_URL`, `TELEGRAM_BOT_TOKEN` and `HEARTBEAT_URL`, `MODEL_MODE=off`, disable the source, find the path. Start again after the redaction tests pass |

To stop everything that leaves the app: empty `NOTIFY_URL`, `TELEGRAM_BOT_TOKEN` and `HEARTBEAT_URL`, set
`MODEL_MODE=off` and `DETECTION=off`, then `docker compose up -d`. `disable <id>` revokes a source. Nothing here
changes the monitored services.

**To go back a version:** stop as above, check out the previous version, run
`docker compose up -d --build --no-deps app`, then check `/ready`, one new event and one
repeated event. Leave the database as it is. Migrations only add or loosen, and dropping a column
waits for a later release, so the previous version still works.

**Going back to a version before P10** is not complete. An incident with R10 or R11, before P8 with R9, or
before P7 with R6 to R8, stays in the list, but its page answers with an error until you return. Go back with the
collector too: `docker compose up -d --build`. A version before P7 also cannot read a
message about a silent collector, so first stop the app and delete those:

```sh
docker compose exec db psql -U rasadix -c 'DELETE FROM notification WHERE incident_id IS NULL'
```

## Load and failure test

```sh
pnpm build && pnpm load                                    # about 2 minutes
LOAD_SECONDS=600 OUTAGE_SECONDS=120 pnpm load              # the full run
```

It starts its own database and app, sends 5 events a second from 10 sources with 10% repeats,
kills the database and the app, floods one source, and counts the events.

## Shadow mode and the decision

Run at least seven days without the team's channel, beside the usual manual investigation. For
each incident add up to three rows to a scorecard: `manual`, `off` (rules) and `on` (rules and
model). Keep it outside git and without customer data.

| Column | Values |
|---|---|
| `truth`, `predicted` | Rules with spaces between, `none`, or `unknown` |
| `coverage` | `complete` or `partial` |
| `seconds_to_evidence` | From noticing the problem to the first useful evidence |
| `first_check_helpful` | `yes` or `no` |
| `evidence_error` | Empty, or what was wrong |
| `reviewer` | Two names with `;` between. They judge separately and do not see the mode |
| `data` | `real`. Anything else is ignored |

The other columns are those of `pnpm compare`. Copy [pilot-gates.json](pilot-gates.json), fill it
in, and run `pnpm score <scorecard.csv> <gates.json>`. Below 30 real incidents with two reviewers
each, the result is unknown: go on longer. The time and model comparisons also need 30 pairs. The script never decides. Record the decision in a copy
of [pilot-report.md](pilot-report.md).

Stop at once if data leaks, someone gets access they should not have, or accepted events are lost.
