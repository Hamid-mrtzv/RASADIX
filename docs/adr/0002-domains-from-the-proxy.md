# The collector asks the proxy for its domains, and asks each domain itself

To explain a 502, RASADIX has to know which domains exist, which service is behind each one, and
whether it answers. The collector reads the first two from Traefik's own API. Then it sends one
`GET /` a minute to each domain and opens one connection to the address behind it. For that it
joins one network of the proxy. The Docker gate stays as it is, and only the collector shares a
network with it.

## Considered options

- **Mounting Traefik's settings.** No request at all, but Dokploy keeps certificates and their
  private keys in the same folder.
- **Reading the labels of the containers.** The gate already shows them, but Dokploy writes the
  domains of an Application to a file, so half of them would be missing.
- **Only reading the access log.** It shows real visitors, but a domain without visitors looks
  fine, and it cannot tell a closed port from a crashed app.
- **The API and our own request (chosen).** One place for all domains, and an answer every minute.

## Consequences

- Every domain gets a request a minute that no visitor sent. It is on by default once the address
  of the proxy is set. It can be turned off for one domain or for all.
- Traefik forgets the domain of a container that is stopped or unhealthy. The collector has to
  remember it, or a broken service would look like one without a domain.
- On a shared network a stranger may have the same short name as a part of RASADIX. So the
  collector calls the app and the gate by names of their own.
- It looks from inside the server. A failure between the visitor and the server stays unseen.
