# In Kubernetes the collector lists nine kinds of objects

The collector runs in the cluster under its own account. That account may `list` pods, services,
Deployments, StatefulSets, DaemonSets, ReplicaSets, EndpointSlices, Ingresses and CronJobs, and
nothing else. Reading logs needs a second role that a person adds ([ADR 4](0004-codes-from-logs.md)). There is no gate as on Docker, because the API server itself refuses everything that a role
does not name.

## Considered options

- **The ready-made role `view`.** No role to maintain, but it also opens logs and ConfigMaps.
- **The gate in front of the API server.** One more part, and it could not hide more than the role.
- **Reading the printed table of the API instead of the objects.** It holds no variables, but no
  exit codes and no owners either, and its text is made for people.
- **A role of its own (chosen).** The cluster enforces it, and `kubectl auth can-i` proves it.

## Consequences

- A pod carries the variables written directly into it, and Kubernetes cannot leave them out of a
  list. The collector reads named fields and drops the rest of each page before it keeps
  anything. A value in a Secret is never read, only one that was written into the pod itself.
- A CronJob holds the same variables as the pods it starts, and is treated the same way. Only its
  name, one annotation and its times are used, and only when it is marked as a backup.
- Nodes are not on the list. Free disk space is unknown in a cluster, because reading it needs
  `nodes/proxy`, which also runs commands in containers.
- The collector asks once a minute. Kubernetes shows only the last end of a container, so quick
  restarts in between are missed. The service is still shown as restarting again and again.
- The step that gives the collector its token knows the password of the database but not the
  account of the cluster. For the collector itself it is the other way round.
