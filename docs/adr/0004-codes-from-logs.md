# Only codes and counts of known errors leave the logs

A log often names the problem that a state only hints at: a refused connection, a full disk. It
also holds passwords, tokens and data of customers. So the collector reads the last lines of a
service in trouble, compares them with ten fixed patterns, and sends the name of the pattern and
how often it was seen. The text stays in the memory of the collector until the lines are counted,
and is never written or sent.

It is off by default. `LOG_CODES=on` opens `GET /containers/<id>/logs` in the Docker gate. In
Kubernetes a person also has to add a second role with `get` on `pods/log`.

## Considered options

- **Sending the text and hiding secrets in it.** More useful, but no list of patterns finds every
  secret, and what was sent once cannot be taken back.
- **Always on.** One switch less, but the collector could then read the log of every container on
  every installation, also where nobody wants that.
- **Codes and counts, switched on by a person (chosen).**

## Consequences

- While it is on, a flaw in the collector could give away logs. It could not before.
- An error nobody listed is not seen, so an empty result says nothing. The page says that no code
  is no proof of a clean log, and no rule uses the codes.
- Kubernetes keeps the log of each run of a container apart, and only of the last two. After a quick
  restart both are read. Of a loop faster than a minute, some runs are missed.
- A pattern is changed in code and in the schema together. Users cannot add their own, because their
  pattern could match, and so reveal, a value.
- Showing the text itself needs another decision.
