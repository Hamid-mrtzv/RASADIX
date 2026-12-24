# Outside test

Three people who did not build RASADIX install it by themselves. We learn how long it takes, where
they get stuck, and whether what it says is true. **Nobody has done this yet.**

## Who and where

- Three people outside the team, one for each platform: Docker, Dokploy, Kubernetes.
- On a test server or cluster of their own, without customer data.
- They get a link to [install.md](install.md) and nothing else.

## Rules for the person who watches

- Start the clock when they open the guide. Stop it when `/status` shows the first service.
- Do not help for ten minutes after they get stuck. Then help, and write down what you said.
- Write down their own words, not your explanation.

## Then break one thing

They choose one that their installation can see, or something of their own, and do not say what:

| Fault | Works on | Needs |
|---|---|---|
| An app that keeps crashing, or takes more memory than its limit | all three | |
| An app that never passes its health check | all three | |
| An image that does not exist | Dokploy, Kubernetes | |
| A domain sent to a wrong port | all three | on Docker, the lines for Traefik in `.env` |
| A PostgreSQL without a free connection | all three | `DATABASES` ("Watch a database" in the README) |

They write down what is wrong before they look at RASADIX. Wait ten minutes.

## The record

One copy for each person. Leave out names, addresses and domains.

| Question | Answer |
|---|---|
| Person (A, B or C), date, platform and version | |
| Has installed something with Docker or Kubernetes before | |
| Minutes to the first service on `/status` | |
| Every place where they stopped, and for how many minutes | |
| Help they needed, word for word | |
| What they broke, written before looking | |
| What RASADIX said: rule and cause, or nothing | |
| Was it right, partly right, or wrong | |
| Reports about things that were fine | |
| Would they keep it running, and why | |

## When it counts

All three rows are filled in by the person who watched. An install over five minutes, an answer that
was wrong, or a fault that was missed becomes a GitHub issue with the record. It is not left out of the
result.
