# RASADIX

**A read-only AI SRE that shows the evidence before it names a cause.**

RASADIX (from Persian *rasad*, رصد: to observe) helps a small on-call team answer one
question after an alert: did the app fail, did the proxy never reach it, or did the
database run out of connections? It collects summarized signals from Docker, Dokploy,
Traefik and PostgreSQL, runs five deterministic rules, and shows the likely cause, the
evidence behind it, what is still unknown, and the next check to make.

- **Rules decide, the model only assists.** An optional LLM may rank the next checks.
  Every report still works with the model switched off.
- **Read-only by design.** No Docker socket, no command execution, no auto-remediation.
- **Missing data is reported as missing**, never as "healthy".

![RASADIX architecture](docs/architecture.svg)

**Status:** repository setup is done; product code has not started. Next is phase P0
(runnable NestJS app, private PostgreSQL, health checks, CI).

**Planned stack:** NestJS, TypeScript, Prisma, PostgreSQL, Docker Compose.

## Working on it

- [CONTRIBUTING.md](CONTRIBUTING.md): how work moves, commit and PR formats
- [docs/skills.md](docs/skills.md): the agent skills used here, and how to restore them
- [docs/prompt-template.md](docs/prompt-template.md): how to write a task prompt
- [CLAUDE.md](CLAUDE.md): rules every coding agent follows
- [GLOSSARY.md](GLOSSARY.md): the words we use, and the ones we avoid

The specification kit lives in `AI-SRE/`. Only its `contracts/` and `fixtures/` are in git,
because tests need them; the fixtures are synthetic. The design docs and phase prompts stay
on the maintainer's machine. Ask for a copy before starting a phase.
