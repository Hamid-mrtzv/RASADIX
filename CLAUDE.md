# RASADIX

Read-only incident investigation for small teams on Docker, Dokploy, Traefik and
PostgreSQL. Deterministic rules find the problem; an optional model only ranks next checks.

@docs/skills.md

## Sources of truth

- **Spec:** `AI-SRE/`. Only `contracts/` and `fixtures/` are in git. If the rest is
  missing, stop and ask for it.
  Start a phase from `AI-SRE/phase-P<n>.tex`; design is `AI-SRE/docs/03-design.tex`,
  rules are `AI-SRE/docs/04-detection.tex`, payloads are `AI-SRE/contracts/`.
- **Progress:** `AI-SRE/features.csv` (F01-F48). A human marks rows `verified`.
- **Words:** `GLOSSARY.md`. **Decisions:** `docs/adr/`, created with the first ADR.
- **Issue tracker:** GitHub Issues, through `gh`.
- **Workflow, commits, PRs:** `CONTRIBUTING.md`. Read it before committing or opening a PR.

## Hard boundaries

A change that crosses one of these needs a new design approved by the user first.

- The product only reads. It has no Docker socket, shell execution or remediation path.
- One NestJS process and one PostgreSQL database. The monitored database is a separate one.
- `evaluate()` and the rules are pure: no I/O, no real clock, no Prisma, no model imports.
- The model receives rule codes and approved numbers only. The report works with it off.
- Missing data yields `unknown`, never `healthy`. Closeness in time is context, not cause.
- Secrets, tokens and customer data stay out of git, logs, fixtures and prompts.

## Avoid over-engineering

Build the smallest change that passes the current phase's acceptance tests.

- Use `minimalist` before writing code: skip, reuse, stdlib, platform, installed
  dependency, one line, and only then new code.
- Build F37-F48 only after the user reopens scope.
- A new dependency, service, table or abstraction needs a present use. Name it in the PR.
- Extract shared code at the second real use.
- Keep validation, authorization, redaction and tests. Those are requirements.

## Working rules

- Report only commands you ran, with their real results. Say what was not tested.
- Expected values in fixtures come from the spec. Fix the code, not the assertion.
- Work on a branch. Pushing, merging and deploying each need the user's go-ahead.
