# RASADIX

**A read-only AI SRE that shows the evidence before it names a cause.**

RASADIX (from Persian _rasad_, رصد: to observe) helps a small on-call team answer one
question after an alert: did the app fail, did the proxy never reach it, or did the
database run out of connections? It collects summarized signals from Docker, Dokploy,
Traefik and PostgreSQL, runs five deterministic rules, and shows the likely cause, the
evidence behind it, what is still unknown, and the next check to make.

- **Rules decide, the model only assists.** An optional LLM may rank the next checks.
  Every report still works with the model switched off.
- **Read-only by design.** No Docker socket, no command execution, no auto-remediation.
- **Missing data is reported as missing**, never as "healthy".

![RASADIX architecture](docs/architecture.svg)

**Status:** phase P0, the runnable base: app, private database, migrations, health checks
and CI. Event ingest, detection and reports are not built yet; the diagram is the target.

## Run it

You need Docker.

```sh
cp .env.example .env    # then set POSTGRES_PASSWORD
docker compose up -d --build --wait
curl http://127.0.0.1:3100/ready
```

`/live` says the process is running. `/ready` also needs the database, and returns 503
without it. `docker compose down` stops everything and keeps the data.

## Develop

You need Node 24 or newer and pnpm.

```sh
pnpm install --frozen-lockfile
pnpm build          # generates the Prisma client and type-checks
pnpm test           # unit and contract tests; build first
pnpm lint           # pnpm format fixes most findings
pnpm smoke          # real stack in Docker: migrations, database loss, bad settings
```

`pnpm smoke` uses its own throwaway containers and port 3199. CI runs the same commands.

## Working on it

- [CONTRIBUTING.md](CONTRIBUTING.md): how work moves, commit and PR formats
- [docs/skills.md](docs/skills.md): the agent skills used here, and how to restore them
- [docs/prompt-template.md](docs/prompt-template.md): how to write a task prompt
- [CLAUDE.md](CLAUDE.md): rules every coding agent follows
- [GLOSSARY.md](GLOSSARY.md): the words we use, and the ones we avoid

Event schemas are in `contracts/` and synthetic replay cases are in `fixtures/`. The design
docs and phase prompts stay in `temp/` on the maintainer's machine, outside git. Ask for a
copy before starting a phase.
