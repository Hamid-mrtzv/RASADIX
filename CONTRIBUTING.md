# Contributing

## How work moves

Phases run in order, P0 to P5. Finish one before starting the next.

1. **Pick** one change from the current phase. Most phases are two changes, so about two PRs.
2. **Settle** open decisions with `/grill-with-docs`. Skip this when the spec already answers them.
3. **Branch** from `main`: `p<phase>/<short-name>`, for example `p1/ingest-proxy-events`.
   Work outside a phase uses the commit type: `docs/…`, `fix/…`.
4. **Build** the smallest version test-first: `minimalist`, then `tdd`.
5. **Check** with `pnpm lint`, `pnpm build`, `pnpm test` and `pnpm test:db`, plus
   `pnpm smoke` for changes to startup, the database, Docker or health checks.
6. **Review** in a fresh session with `code-review` and the phase's review prompt.
   The session that wrote the code does not approve it.
7. **Repair** confirmed findings only, each with a failing test first.
8. **Merge** by squash once the maintainer approves. The PR title becomes the commit subject.
9. **Record** the evidence in `temp/features.csv`. The maintainer marks the row `verified`.

A phase is done when all six of its features are verified. Data exposure or a way to
execute commands blocks a release at any percentage.

## Commits

```text
<type>(<scope>): <what changes, imperative, 72 characters at most>

<why it is needed; required for 40+ changed lines or 4+ files>

Refs: F09
```

- **Types:** `feat` `fix` `test` `refactor` `docs` `build` `ci` `chore`
- **Scopes:** the module: `sources` `events` `detection` `incidents` `reports` `jobs`
  `web` `prisma` `adapters`. Leave it out for repo-wide changes.
- **Refs:** the feature ID, when there is one.
- One logical change per commit, with its tests. Every commit builds.

```text
feat(events): return the original id for a duplicate delivery

Senders retry after a timeout, so the same event can arrive twice.
Storing it twice would inflate the counts the rules depend on.

Refs: F09
```

Before each commit, scan what is staged and lint the message:

```sh
python3 .claude/skills/commit-craft/scripts/secret_gate.py
python3 .claude/skills/commit-craft/scripts/message_linter.py --staged -m "<message>"
```

## Pull requests

- The title uses the commit subject format.
- The body follows [the template](.github/pull_request_template.md); the `pr` skill fills it in.
- One change per PR. If the summary needs "and also", split it.
- Evidence is real output. List anything untested as untested.

## Prompts

Write task prompts with [docs/prompt-template.md](docs/prompt-template.md).
