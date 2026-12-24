# RASADIX

The language of evidence-first incident investigation.

## Signals

**Source**:
An authenticated sender allowed to report certain event kinds for certain services and environments.
_Avoid_: Agent, client, integration

**Scope**:
The one environment, and the services and event kinds, a **Source** may report. The services are
named, or are all that a **Collector** discovers. No two **Collectors** share an environment.
_Avoid_: Permission, role

**Adapter**:
Code that runs beside the monitored stack and turns its raw signals into **Events**.
_Avoid_: Agent

**Sender**:
The program that runs the **Adapters** over an allowlist of files and delivers the **Events**.
_Avoid_: Agent, forwarder

**Collector**:
The program that discovers the services of one platform, a Docker host or a Kubernetes cluster, and reports their state without a list of files.
_Avoid_: Agent, discovery

**Docker gate**:
The only part that can reach Docker. It lets a few read-only questions through and refuses the rest.
_Avoid_: Proxy, socket proxy

**Service**:
Everything that runs under one name, however many instances it has. In Kubernetes this is a workload,
not the object that Kubernetes calls a Service.
_Avoid_: Container, app

**Domain**:
A name under which a proxy offers a **Service** to visitors. A domain of nobody known belongs to the proxy.
_Avoid_: Route, host, site, URL

**Backend**:
The address and port to which the proxy sends the visitors of a **Domain**.
_Avoid_: Upstream, target

**Event**:
One sanitized fact from a **Source**: a proxy summary or the connections of a database for one minute, the state of a **Service** for one minute,
the answer of a **Domain** for one minute, a disk sample, the disk usage of Docker, an exit, a deploy,
how a **Backup** ended, or how often a **Log code** was seen.
_Avoid_: Log, message, metric

**Backup**:
Something that somebody saves regularly and tells RASADIX about, with the time by which the next success is due.
It succeeded, failed, is late, or is retired when nobody expects it any more.
_Avoid_: Dump, snapshot, job

**Refusal**:
A connection a full database turned away. Unknown when nobody saw one, because PostgreSQL does not count them.
_Avoid_: Rejection, error

**Log code**:
The name of one known error that was in the log of a **Service** in trouble. The text of the log never leaves the **Collector**.
_Avoid_: Log, log line, message

**Window**:
The complete minutes a **Rule** evaluates, including the start and excluding the end.
_Avoid_: Period, timeframe

**Baseline**:
The ten complete minutes before a deploy, used for comparison.

**Watermark**:
The end of the last **Window** evaluated for one service in one environment.
_Avoid_: Cursor, offset

## Detection

**Rule**:
A deterministic check, R1 to R11, over the **Events** in a **Window**.
_Avoid_: Detector, alert, heuristic

**Finding**:
The result of one **Rule** for one resource, with its observed values and thresholds.
_Avoid_: Diagnosis, root cause

**Evidence**:
A stored snapshot of an **Event** that supports a **Finding**.
_Avoid_: Proof, context

**Verdict**:
How far a **Finding** can be trusted: strong, context, unknown or clear.
_Avoid_: Confidence, score

**Check**:
The next investigation step offered to the **Operator**, chosen from an approved list.
_Avoid_: Fix, action, remediation

**Severity**:
Critical when nothing of a **Service** runs (R6), when a **Domain** gives no answer (R9), or when connection pressure or missing origin
answers come with 20% errors, over five complete minutes and at least 100 requests; otherwise warning.
_Avoid_: Priority, level

**Status**:
What the latest **Events** say about one **Service**: broken, unknown, off or healthy, in that order. Off means
off on purpose. Healthy covers only what was checked.
_Avoid_: Health, state (that is what a **Collector** reports)

**Silence**:
A time in which a **Collector** sent nothing for three minutes or more, although the app could receive it.
Everything it watches is unknown.
_Avoid_: Outage, downtime

**Notice**:
A **Finding** about what will become a problem while the **Service** works: a certificate that ends (R10) or a **Backup** (R11).
It opens an **Incident**, and does not make the **Status** broken.
_Avoid_: Warning (that is a **Severity**), alert

**Change**:
A new version, another number of instances, a stop or a deploy shortly before or during an **Incident**. It is context, never a **Cause**.
_Avoid_: Root cause, trigger

**Cause**:
What the **Events** show about why a **Domain** gives no answer, or that they do not show it. It says no more than was seen.
_Avoid_: Root cause, diagnosis

**Fault**:
Something broken on purpose, with the **Rule** and **Cause** that would be true. It measures how many are found.
_Avoid_: Chaos, bug

## Response

**Incident**:
One active problem for one service in one environment. It may hold several independent **Findings**.
_Avoid_: Alert, ticket, outage

**Report**:
The readable account of an **Incident**, built from a fixed template.
_Avoid_: Analysis, summary

**Explanation**:
The model's optional, validated ordering of **Checks** in a **Report**.
_Avoid_: AI diagnosis, answer

**Revision**:
One state of an **Incident**'s **Findings**. It rises with a new or corrected result, not when an **Operator** acts.
_Avoid_: Version

**Fallback**:
A **Report** that keeps its fixed form because there is no valid **Explanation**, with the reason.
_Avoid_: Error, retry

**Notification**:
One message that an **Incident** opened or became critical, or that a **Silence** began. It goes to one
**Destination**.
_Avoid_: Alert, page

**Destination**:
The one place that gets **Notifications**: a webhook or a Telegram chat.
_Avoid_: Channel, integration

**Heartbeat**:
The empty request that tells a service outside the host, after each complete scan, that RASADIX works. Its
absence is the news. It says nothing about the watched services.
_Avoid_: Ping, health check

**Operator**:
A person who can acknowledge, close and give feedback on an **Incident**. A viewer can only read.
_Avoid_: User, admin

**Feedback**:
An **Operator**'s opinion on whether the **Findings**, or separately the **Explanation**, were right. It is kept beside them and changes nothing.
_Avoid_: Correction, override

## Pilot

**Shadow mode**:
Running beside the usual investigation without telling the team's channel.
_Avoid_: Dry run, beta

**Scorecard**:
One row per **Incident** and mode, with what was true, what was found and how long it took.

**Gate**:
A condition the pilot must meet before a decision. Only an operator's evidence can meet it.
_Avoid_: Checklist, KPI
