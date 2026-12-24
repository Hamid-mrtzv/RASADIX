# Only a small gate sees the Docker socket

To find services by itself, RASADIX has to read the state of Docker. Whoever can open the
Docker socket controls the host, even when it is mounted read-only. So neither the app nor
the collector gets it. A separate container, the Docker gate, holds the socket and passes on
exactly `GET /containers/json`, `GET /events` and `GET /system/df`; every other method, path or spelling gets
403. Only the collector shares a network with it. A switch adds the logs of a container
([ADR 4](0004-codes-from-logs.md)).

## Considered options

- **The socket in the collector.** Simplest, but one flaw in our code or in a dependency would
  give away the host, and "RASADIX only reads" would be a promise instead of a fact.
- **A ready-made socket proxy.** The usual one allows paths by prefix, so allowing the list of
  containers also allows inspecting one, which returns its environment variables, and reading
  its logs.
- **HAProxy with our own rules (chosen).** An official image and a dozen lines that compare the
  whole path as it was sent.

## Consequences

- What Docker shows only through inspect stays unknown: the restart policy, and why a
  container that ended before the collector watched it did so.
- The gate runs as root, without capabilities and with a read-only file system, because the
  socket belongs to root. A flaw in HAProxy itself remains a risk to the host. The collector is
  optional for that reason.
- `/system/df` says what fills the disk, but it also names every image and volume. The collector
  adds up the sizes and keeps nothing else.
- The list of containers also carries their command lines and labels, where people sometimes
  put secrets. The collector picks fields by name, and `test/collector.sh` checks that nothing
  else is kept.
