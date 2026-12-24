# RASADIX

Read-only incident investigation for small teams on Docker, Dokploy, Kubernetes, Traefik and
PostgreSQL. Deterministic rules find the problem; an optional model only ranks next checks.

@docs/skills.md

## Sources of truth

- **Spec:** `temp/` (local, git-ignored). If it is missing, stop and ask for it.
  Where its text says `AI-SRE/`, read `temp/`.
  Start a phase from `temp/phase-P<n>.tex`; design is `temp/docs/03-design.tex`,
  rules are `temp/docs/04-detection.tex`. From P6 on, phases and design are in
  `temp/plan-v2.md`.
- **Payloads and replay cases:** `contracts/` and `fixtures/`, both in git.
- **Progress:** `temp/features.csv` (F01-F88). A human marks rows `verified`.
- **Words:** `GLOSSARY.md`. **Decisions:** `docs/adr/`.
- **Issue tracker:** GitHub Issues, through `gh`.
- **Workflow, commits, PRs:** `CONTRIBUTING.md`. Read it before committing or opening a PR.

## Hard boundaries

A change that crosses one of these needs a new design approved by the user first.

- The product only reads. It has no shell execution or remediation path.
- Only the gate container has the Docker socket, and it passes on three GET requests, and
  logs only while `LOG_CODES` is on ([ADR 1](docs/adr/0001-docker-gate.md)). The app and the
  collector never get it.
- One NestJS process and one PostgreSQL database. The monitored database is a separate one.
- `evaluate()` and the rules are pure: no I/O, no real clock, no Prisma, no model imports.
- The text of a log never leaves the collector, only a known code and a count
  ([ADR 4](docs/adr/0004-codes-from-logs.md)).
- The model receives rule codes and approved numbers only. The report works with it off.
- Missing data yields `unknown`, never `healthy`. Closeness in time is context, not cause.
- Secrets, tokens and customer data stay out of git, logs, fixtures and prompts.

## Avoid over-engineering

Build the smallest change that passes the current phase's acceptance tests.

- Use `minimalist` before writing code: skip, reuse, stdlib, platform, installed
  dependency, one line, and only then new code.
- Build F37-F48, and each phase after P6, only after the user asks for it.
- A new dependency, service, table or abstraction needs a present use. Name it in the PR.
- Extract shared code at the second real use.
- Keep validation, authorization, redaction and tests. Those are requirements.

## Working rules

- Report only commands you ran, with their real results. Say what was not tested.
- Expected values in fixtures come from the spec. Fix the code, not the assertion.
- Work on a branch. Pushing, merging and deploying each need the user's go-ahead.
