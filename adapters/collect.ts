import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { CLUSTER, NAME } from '../src/sources/sources.js';
import { Collector, findDisks, readToken, remembered } from './collector.js';
import { Databases, parseDatabases } from './databases.js';
import { Docker } from './docker.js';
import { Kubernetes } from './kubernetes.js';
import { repeat } from './repeat.js';
import { checkBackend, checkDomain, Domains, parseDomains } from './routes.js';
import { Sender } from './sender.js';

/** Where Kubernetes puts the account of a pod. */
const ACCOUNT = '/var/run/secrets/kubernetes.io/serviceaccount';

const {
  PLATFORM: name = 'docker',
  RASADIX_URL: url = '',
  RASADIX_TOKEN: token = '',
  MONITORED_ENV: env = '',
  DOCKER_URL: docker = 'http://gate:2375',
  STATE_DIR: folder = '/state',
  TRAEFIK_URL: traefik = '',
  DOMAINS: domains = '',
  DOMAINS_SKIP: skip = '',
  LOG_CODES: logs = 'off',
  DATABASES: databases = '',
} = process.env;

function apiAddress() {
  const {
    KUBERNETES_SERVICE_HOST: host = '',
    KUBERNETES_SERVICE_PORT: port = '443',
  } = process.env;
  if (!host) throw new Error('PLATFORM=kubernetes only works in a cluster');
  return `https://${isIP(host) === 6 ? `[${host}]` : host}:${port}`;
}

try {
  if (name !== 'docker' && name !== 'kubernetes') {
    throw new Error('PLATFORM must be docker or kubernetes');
  }
  if (logs !== 'on' && logs !== 'off') {
    throw new Error('LOG_CODES must be on or off');
  }
  if (!NAME.test(env)) throw new Error('MONITORED_ENV is not a valid name');
  if (!/^https?:$/.test(URL.parse(url)?.protocol ?? '')) {
    throw new Error('RASADIX_URL must be the address of /v1/events');
  }
  if (traefik) {
    const api = URL.parse(traefik);
    if (
      !/^https?:$/.test(api?.protocol ?? '') ||
      api?.username ||
      api?.password
    ) {
      throw new Error(
        'TRAEFIK_URL must be the address of an API without login',
      );
    }
  }
  const manual = parseDomains(domains);
  const banks = parseDatabases(databases);
  const sender = new Sender(
    { url, state: `${folder}/collector.json`, inputs: [] },
    token || readToken(`${folder}/token`),
  );
  const report = (name: string, problem: string) =>
    sender.report(name, problem);
  const memory = remembered(sender);
  const { docker: runs, cluster, routes } = memory;
  memory.databases ??= {};
  const usage = new Databases(banks, memory.databases);
  const inCluster = name === 'kubernetes';
  const host = inCluster ? CLUSTER : 'host';
  const watched = inCluster
    ? null
    : new Docker(docker, runs, (problem) => report('events', problem));
  const platform =
    watched ??
    new Kubernetes(
      {
        url: apiAddress(),
        ca: readFileSync(`${ACCOUNT}/ca.crt`, 'utf8'),
        token: () => readToken(`${ACCOUNT}/token`),
      },
      cluster,
      report,
    );
  const collector = new Collector(
    { env, host, disks: inCluster ? {} : findDisks(folder, '/disks') },
    {
      read: () => platform.read(),
      databases: banks.map(({ service }) => service),
      database: (service) => usage.read(service),
      ...(watched && { storage: () => watched.storage() }),
      ...(logs === 'on' && {
        log: (path, from, to) => platform.log(path, from, to),
      }),
    },
    sender,
    Date.now,
    new Domains(
      {
        ...{ manual, unowned: host },
        traefik: inCluster ? '' : traefik,
        skip: skip
          .toLowerCase()
          .split(/[\s,]+/)
          .filter(Boolean),
      },
      routes,
      report,
      {
        domain: (domain, proxy) => checkDomain(domain, proxy),
        // Pods reach each other, whatever node they are on.
        backend: (servers) =>
          checkBackend(servers, undefined, inCluster ? null : undefined),
      },
    ),
  );
  const following = watched?.follow();
  await repeat(
    () => collector.run(),
    () => {
      watched?.stop();
      sender.stop();
    },
  );
  await following;
} catch (error) {
  console.error(`Cannot start: ${(error as Error).message}`);
  process.exitCode = 1;
}
