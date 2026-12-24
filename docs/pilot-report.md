# Pilot report

**Result: unknown. No pilot has run.** Everything below comes from synthetic data on one
developer machine. It shows that the parts work, not that they help a team.

## Scope

| | |
|---|---|
| Version | Phase P5, features F31 to F36 |
| Active by default | Intake, rules R1 to R5, fixed report, retention |
| Off by default | Model, notifications |
| Environment, sources, dates | Pending: the operator names them |
| Operations owner and on-call | Pending |
| Decision owner | Pending |

## What was tested

On 2026-12-22, on an Apple M5 with 10 cores and 16 GB, over the loopback network:

| Test | Result |
|---|---|
| 3000 deliveries in 10 minutes from 10 sources, 10% repeats | 2700 events stored, 2700 expected |
| 95th percentile of the answers | 10.5 ms, target 250 ms |
| Database killed for 2 minutes, app killed once | 0 events accepted meanwhile, 598 of 598 stored afterwards |
| 60 events at once from one source | Slowed down with 429, all stored |
| Accepted events lost | 0 of 3361 |
| Last sample to incident | 27.9 s, and 15.2 s after the outage; target 120 s |
| Encrypted backup into a separate database | Same rows, live database unchanged, expired records deleted |
| Previous version (`048bd44`) on the new schema | Ready, stores, recognizes a repeat, opens an incident |

The load numbers come from commit `03668ed` with a corrected count in the load test. An earlier run
reported 3 events accepted without a database: the test had counted disk samples from before the
outage.

## Gates

`pnpm score` prints these from the scorecard and [pilot-gates.json](pilot-gates.json). Synthetic
rows never count.

| Gate | State |
|---|---|
| Separate environment, three controlled sources, owner | Pending |
| At least 7 days in shadow mode | Pending |
| At least 30 real incidents, two reviewers each, some without a problem | Pending |
| At least 90% correct findings, per rule | Pending |
| Median time to evidence at least 20% shorter than by hand | Pending |
| No access violation | Pending |
| Model: first check 10 points more helpful, no wrong evidence | Pending; the real provider was never called |
| Measured cost per incident | Pending |

## Known gaps

- Refused events are counted since the app started. A restart sets the counts to zero.
- The sender's dropped and refused counts are in its log and state file, not on `/sources`.
- An outage longer than 30 minutes loses events: they are too old for the server then.
- Two proxy minutes around each rotation of the Traefik log are unknown.
- Nobody is told when the host of RASADIX itself is down, unless `HEARTBEAT_URL` is set or something outside
  calls `/ready`.
- The load test uses the loopback network, so it says nothing about a real one.

## Way back

Notifications and model off, revoke the sources, start the previous version. The steps are in the
[pilot guide](pilot.md#when-something-fails). Nothing changes on the monitored services.

## Decision

Open. To be filled in by the decision owner: go on, extend or stop, with the date and the reason.
