# Prompt template

For build, review and repair tasks. Delete lines that add nothing. Ready-made prompts for
each phase are in `temp/prompts/`; use this for everything else.

```text
Goal: <one observable outcome>
Scope: <phase and feature IDs, e.g. P1 / F09 / AT09>
Read first: <exact files>
Out of scope: <the nearby work to leave alone>

Task:
<what to build, review or fix, with one concrete example of input and expected output>

Done when:
- <a check someone can run, with its expected result>

Report: commands run and their real results, changed paths, what is untested, rollback.
```

- **One goal per prompt.** Two goals are two prompts.
- **Point to files** instead of pasting them. Repo-wide rules are already in `CLAUDE.md`.
- **Build:** ask for a failing test first.
- **Review:** use a fresh session, read-only. Ask for severity, reproduction, location,
  expected vs actual, and pass / fail / blocked per acceptance ID.
- **Repair:** attach the review. Fix confirmed findings only and leave assertions alone.

## Example

```text
Goal: A repeated event delivery is stored once.
Scope: P1 / F09 / AT09
Read first: temp/phase-P1.tex, contracts/event.schema.json, src/events/
Out of scope: rate limiting, other event kinds

Task:
Two concurrent POST /v1/events with the same source, id and body: one returns 202, the
other 200 with the same id. The same id with a different body returns 409.

Done when:
- An integration test on a real PostgreSQL sends both requests at once and finds one row.
- The 409 case has its own test.

Report: commands run and their real results, changed paths, what is untested, rollback.
```
