# Architecture

RASADIX answers one question after an alert: did the app fail, did the proxy never reach it, or
did the database run out of connections? It collects small facts about the running services, checks
them against fixed rules every minute, and shows a report with the evidence. It never changes
anything on the systems it watches.

![RASADIX architecture](architecture.svg)

## The parts

| Part | Job | Code |
|---|---|---|
| **Docker gate** | The only container with the Docker socket. An HAProxy that passes on three GET requests and answers 403 to the rest | [ops/gate.cfg](../ops/gate.cfg) |
| **Collector** | Finds the services of a Docker host or a Kubernetes cluster, and reports their state once a minute. It can also check domains and count database connections | [adapters/](../adapters) |
| **App** | One NestJS process: receives events, runs the rules, keeps incidents and serves the pages | [src/](../src) |
| **Database** | One PostgreSQL with events, incidents, evidence and the audit trail. The databases RASADIX watches are separate | [prisma/](../prisma) |
| **Model** | Optional, off by default. Claude, or a local model through Ollama | [src/explanation/](../src/explanation) |

On Docker, only the collector shares a network with the gate, and only the app and its setup steps
reach the database. In Kubernetes there is no gate: the API server limits the collector to listing
nine kinds of objects.

```mermaid
flowchart LR
  subgraph host[Watched Docker host]
    docker[Docker socket] --- gate[Docker gate]
    gate --> collector[Collector]
    traefik[Traefik API and domains] -.-> collector
    pg[Watched PostgreSQL] -.-> collector
  end
  collector -->|events, with a token| app[App]
  app <--> db[(RASADIX database)]
  app -.->|rule codes and numbers| model[Model]
  app -.-> notify[Telegram or webhook]
  person[Operator] --> app
```

Dotted lines are optional.

## From a signal to a report

1. **Collect.** The collector turns what it sees into *events*: small JSON facts such as "0 of 1
   instances of `web` are ready". Other senders can report proxy traffic, releases and backups in the same
   [format](../contracts/event.schema.json).
2. **Receive.** The app checks the token, the format, and whether this source may report this
   service. It stores each event once, so sending one again is harmless.
3. **Evaluate.** 30 seconds after each minute, the app gives the last five complete minutes of every
   service to the [eleven rules](../README.md#detection). `evaluate()` is a pure function: the same
   events always give the same findings.
4. **Merge.** A service has at most one active incident. New findings join it instead of opening
   another one. Data up to two minutes late can correct a result, and the old result stays in the
   database, marked as superseded.
5. **Explain.** The report comes from fixed text and the measured numbers. If a model is on, it is
   asked afterwards, and the report does not wait for it.
6. **Show.** The operator sees what was found, the evidence, what changed shortly before, what is
   unknown and what to check next. A new or newly critical incident can also be announced.

## An example

A web service crashes and stays down:

```mermaid
sequenceDiagram
  participant C as Collector
  participant A as App
  participant D as Database
  participant M as Model (optional)
  loop once a minute
    C->>A: web: 1 should run, 0 do
    A->>D: store the event once
  end
  A->>D: read the last minutes
  Note over A: R6: nothing ran for three samples in a row
  A->>D: open a critical incident, with its evidence
  A->>M: R6, one number, the allowed checks
  M-->>A: R6, check EXIT_HISTORY
  Note over A: check the answer, or drop it
```

The page now says that the service is down, shows the three samples, and suggests looking at the
history of its exits.

## What the model may do

The rules decide what is wrong. The model only puts the next checks in order, and picks one from an
approved list for each rule.

- **It receives** rule codes, temporary evidence IDs, one number per rule and the allowed checks. It
  gets no service names, logs or secrets.
- **Its answer is checked** against the question. One that is late, malformed or about other evidence is dropped.
- **Without it**, the report is complete. Only the suggested order is missing.

## Rules the design keeps

- **It only reads.** There is no code path that runs a command or repairs something. The commands on
  a page are for a person to run.
- **Missing is not healthy.** Without data, a service is *unknown*. When a collector is silent for
  three minutes, so is everything it watches.
- **Close in time is not a cause.** A release shortly before an incident is shown as context.
- **Secrets stay where they are.** The collector picks named fields and drops the rest. Of a log, only
  a known error code and a count leave it, and only if someone switched that on.

## Read more

- The reasons behind these choices: [docs/adr/](adr)
- The words used here: [GLOSSARY.md](../GLOSSARY.md)
- How to install it: [docs/install.md](install.md)
