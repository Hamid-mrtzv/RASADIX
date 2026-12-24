import { Resolver } from 'node:dns/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import { BlockList, connect, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import type { TLSSocket } from 'node:tls';
import type { Event } from '../src/events/event.js';
import { NAME } from '../src/sources/sources.js';
import type { Snapshot } from './docker.js';

type Sample = Extract<Event, { kind: 'route' }>['data'];

/** The fields used from Traefik's API. */
export interface Router {
  name: string;
  provider: string;
  rule: string;
  service: string;
  entryPoints?: string[];
  tls?: object;
}
export interface TraefikService {
  name: string;
  loadBalancer?: { servers?: { url?: string }[] | null };
}
export interface Entrypoint {
  name: string;
  address: string;
}

export interface Domain {
  /** With a port only when it was given by hand. */
  host: string;
  tls: boolean;
  /** The platform names the address of the proxy, and it may not listen there. */
  guessed?: boolean;
}

type Address = { host: string; port: number };

/** One domain as the platform describes it. */
export interface Listed extends Domain {
  /** The service behind it, when that is certain. */
  service: string | null;
  at: Address | null;
  /** Null when nobody says where the visitors go. */
  servers: string[] | null;
}

/** How the proxy serves one domain. */
interface Route {
  tls: boolean;
  /** The port on which the proxy itself listens for it. */
  entry: number | null;
  /** Null when the proxy does not say where it sends the visitors. */
  servers: string[] | null;
}

/** What the collector must remember about each domain across a restart. */
export type Remembered = Record<
  string,
  Route & {
    service: string | null;
    /** For how many minutes the proxy left it out although its service was ready. */
    gone: number;
  }
>;

const DEADLINE = 10_000;
/** No more domains than this are checked. */
const MAX_DOMAINS = 100;
const HOST = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;
/** Only `Host(...)`, alone or joined by "or". Anything else also depends on the request. */
const HOSTS_ONLY = /^\(*Host\([^()]*\)\)*(\s*\|\|\s*\(*Host\([^()]*\)\)*)*$/;
/** Names that no public name server knows. */
const PRIVATE = /^[^.]+$|\.(local|localhost|internal|lan|home\.arpa|test)$/;

/**
 * Asks the name server itself. The usual lookup has four threads for everything, so a
 * slow name server would keep healthy domains waiting until they seem to time out.
 */
export const resolver = new Resolver({ timeout: 2_000, tries: 2 });

/** Fails with ENOTFOUND only when the name server says that there is no address. */
const resolveName = async (name: string) => {
  const none = (error: Error) => {
    if (Object(error).code !== 'ENODATA') throw error;
    return [];
  };
  const found = await resolver.resolve4(name).catch(none);
  if (found.length || (await resolver.resolve6(name).catch(none)).length)
    return;
  throw Object.assign(new Error('no address'), { code: 'ENOTFOUND' });
};

/** The domains of a proxy, and how many rules were not understood. */
export function routesOf(
  routers: Router[],
  services: TraefikService[],
  entrypoints: Entrypoint[],
): { routes: Record<string, Route>; left: number } {
  const ports = new Map(
    entrypoints.map(({ name, address }) => [
      name,
      Number(/:(\d+)(\/tcp)?$/.exec(address)?.[1]) || null,
    ]),
  );
  const targets = new Map(services.map((it) => [it.name, it.loadBalancer]));
  const routes: Record<string, Route> = {};
  let left = 0;
  for (const router of routers) {
    const { provider, rule, service, entryPoints = [], tls } = router;
    if (provider === 'internal') continue;
    const names = HOSTS_ONLY.test(rule.trim())
      ? [...rule.matchAll(/[`"]([^`"]*)[`"]/g)].map(([, name = '']) =>
          name.toLowerCase(),
        )
      : [];
    if (!names.length || !names.every(isHost)) {
      left += 1;
      continue;
    }
    // Traefik can also split, copy or switch traffic. Such a service has no addresses.
    const target = targets.get(
      service.includes('@') ? service : `${service}@${provider}`,
    );
    const route = {
      tls: tls !== undefined,
      entry: entryPoints.map((name) => ports.get(name)).find(Boolean) ?? null,
      servers: target
        ? (target.servers ?? []).flatMap(({ url }) => url ?? [])
        : null,
    };
    for (const name of names) {
      // The plain one usually only sends visitors to the encrypted one.
      if (!routes[name] || (route.tls && !routes[name].tls)) {
        routes[name] = route;
      }
    }
  }
  return { routes, left };
}

const isHost = (name: string) =>
  HOST.test(name) && URL.canParse(`http://${name}`);

/** "https://shop.example.com=shop-web", several with spaces between them. */
export function parseDomains(text: string) {
  const domains = text
    .split(/\s+/)
    .filter(Boolean)
    .map((entry) => {
      const cut = entry.lastIndexOf('=');
      const url = URL.parse(entry.slice(0, cut));
      const service = entry.slice(cut + 1);
      const plain =
        url &&
        /^https?:$/.test(url.protocol) &&
        HOST.test(url.hostname) &&
        url.href === `${url.protocol}//${url.host}/`;
      if (!plain || !NAME.test(service)) {
        throw new Error('DOMAINS must look like https://shop.example.com=shop');
      }
      return { host: url.host, tls: url.protocol === 'https:', service };
    });
  if (new Set(domains.map(({ host }) => host)).size < domains.length) {
    throw new Error('DOMAINS names a domain twice');
  }
  return domains;
}

type Answer = Omit<Sample, 'route' | 'tls' | 'backend' | 'port'>;

/** One `GET /`. The body is not read and a redirect is not followed. */
function ask(
  { host, tls, guessed }: Domain,
  proxy: Address | null,
  deadline: number,
): Promise<Answer> {
  const { hostname, port } = new URL(`${tls ? 'https' : 'http'}://${host}`);
  const options = {
    host: proxy?.host ?? hostname,
    port: proxy?.port ?? (port || (tls ? 443 : 80)),
    path: '/',
    headers: { host, 'user-agent': 'rasadix-check' },
    agent: false,
    signal: AbortSignal.timeout(deadline),
    ...(tls && !isIP(hostname) && { servername: hostname }),
  };
  return new Promise((resolve) => {
    const request = (tls ? https : http).get(options, (response) => {
      const { statusCode: status = null, headers } = response;
      const to = URL.parse(headers.location ?? '');
      // Then it was the proxy that answered, and the app was not asked.
      const secured =
        guessed &&
        !tls &&
        to?.protocol === 'https:' &&
        to.hostname === hostname;
      resolve(
        secured
          ? { status: null, failure: 'unknown' }
          : {
              ...{ status, failure: 'none' },
              ...(tls && accepted(response.socket as TLSSocket)),
            },
      );
      response.destroy();
    });
    request.on('error', (error) =>
      resolve({ status: null, failure: failureOf(error), ...refused(error) }),
    );
  });
}

/** Node checked it, so only its time is left to tell. */
function accepted(socket: TLSSocket): Partial<Answer> {
  const { valid_from, valid_to } = socket.getPeerCertificate();
  const [from, to] = [valid_from, valid_to].map((it) => Date.parse(it ?? ''));
  if (!from || !to) return {};
  return { cert: 'valid', certFrom: iso(from), certTo: iso(to) };
}

const iso = (time: number) => `${new Date(time).toISOString().slice(0, 19)}Z`;

/** Why the certificate was not accepted, when that is what went wrong. */
function refused(error: Error): Partial<Answer> {
  const code = String(Object(error).code);
  if (code === 'CERT_HAS_EXPIRED') return { cert: 'expired' };
  if (code === 'CERT_NOT_YET_VALID') return { cert: 'early' };
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID') return { cert: 'name' };
  return UNTRUSTED.test(code) ? { cert: 'chain' } : {};
}
const UNTRUSTED =
  /^(DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_|CERT_(UNTRUSTED|REJECTED|SIGNATURE_FAILURE|CHAIN_TOO_LONG)|INVALID_CA|INVALID_PURPOSE)/;

function failureOf(error: Error): Sample['failure'] {
  if (refused(error).cert) return 'tls';
  const { code, cause } = Object(error);
  const reason = String(code ?? cause?.code);
  if (error.name === 'AbortError' || error.name === 'TimeoutError') {
    return 'timeout';
  }
  if (['ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(reason)) {
    return 'timeout';
  }
  if (reason === 'ENOTFOUND') return 'dns';
  if (reason === 'EAI_AGAIN') return 'unknown';
  if (reason === 'ECONNREFUSED') return 'refused';
  return /CERT|SSL|TLS|SELF_SIGNED|LEAF_SIGNATURE|EPROTO/.test(reason)
    ? 'tls'
    : 'closed';
}

/**
 * Asks the proxy itself first, because a server often cannot reach its own public
 * address. When no request got through, asks the way a visitor does, who may pass a
 * service in front that brings its own certificate. So the site gets one request.
 */
export async function checkDomain(
  domain: Domain,
  proxy: Address | null,
  deadline = DEADLINE,
  resolve: (name: string) => Promise<unknown> = resolveName,
): Promise<Answer> {
  const { hostname } = new URL(`http://${domain.host}`);
  const unknown: Answer = { status: null, failure: 'unknown' };
  let known = !PRIVATE.test(hostname) || !(proxy || domain.guessed);
  if (known && !isIP(hostname)) {
    try {
      await resolve(hostname);
    } catch (error) {
      if (Object(error).code === 'ENOTFOUND') {
        return { status: null, failure: 'dns' };
      }
      known = false;
    }
  }
  const direct = proxy && (await ask(domain, proxy, deadline));
  // The name that was not found is the one of the proxy, which must be gone.
  if (direct?.failure === 'dns') direct.failure = 'refused';
  const asked =
    ['none', 'timeout', 'closed'].includes(direct?.failure ?? '') ||
    // It sent the visitor to HTTPS.
    (domain.guessed && direct?.failure === 'unknown');
  if (direct && (!known || asked)) {
    return domain.guessed && direct.failure === 'refused' ? unknown : direct;
  }
  if (!known) return unknown;
  const visitor = await ask(domain, null, deadline);
  // Cloudflare answers with these itself when it cannot reach the server.
  const unreached =
    Number(visitor.status) >= 520 && Number(visitor.status) <= 530;
  if (!direct || (visitor.failure === 'none' && !unreached)) return visitor;
  // The proxy may listen elsewhere, so the other way has to agree.
  return domain.guessed &&
    direct.failure === 'refused' &&
    !unreached &&
    visitor.failure !== 'refused'
    ? unknown
    : direct;
}

type Network = { address: string; prefix: number };

/** The networks this container is a member of, without its own loopback. */
const ownNetworks = (): Network[] =>
  Object.values(networkInterfaces())
    .flatMap((it) => it ?? [])
    .filter(({ family, internal }) => family === 'IPv4' && !internal)
    .map(({ address, cidr }) => ({
      address,
      prefix: Number(cidr?.split('/')[1] ?? 32),
    }));

/** Opens and closes one connection to each address the proxy forwards to. */
export async function checkBackend(
  servers: string[],
  deadline = DEADLINE / 2,
  /** Null when every address can be reached, as between the pods of a cluster. */
  networks: Network[] | null = ownNetworks(),
): Promise<Sample['backend']> {
  if (!servers.length) return 'no_address';
  const near = new BlockList();
  for (const { address, prefix } of networks ?? []) {
    near.addSubnet(address, prefix);
  }
  const results = await Promise.all(
    servers.slice(0, 5).map(async (server) => {
      const url = URL.parse(server);
      const name = url?.hostname.replace(/^\[|\]$/g, '') ?? '';
      const address = isIP(name)
        ? name
        : (await resolver.resolve4(name).catch(() => []))[0];
      // From another network Docker drops the packets, which would look like silence.
      if (!url || !address || (networks && !near.check(address))) {
        return 'unknown';
      }
      return knock(address, portIn(url), deadline);
    }),
  );
  return (
    (['refused', 'timeout', 'unknown'] as const).find((it) =>
      results.includes(it),
    ) ?? 'open'
  );
}

const portIn = ({ port, protocol }: URL) =>
  Number(port) || (protocol === 'https:' ? 443 : 80);

/** The port that all of the addresses share. */
export function portOf(servers: string[]): number | null {
  const ports = servers.map((server) => {
    const url = URL.parse(server);
    return url && portIn(url);
  });
  return new Set(ports).size === 1 ? (ports[0] ?? null) : null;
}

const knock = (host: string, port: number, deadline: number) =>
  new Promise<Sample['backend']>((resolve) => {
    const socket = connect({ host, port, timeout: deadline });
    const done = (result: Sample['backend']) => {
      resolve(result);
      socket.destroy();
    };
    socket.on('connect', () => done('open'));
    socket.on('timeout', () => done('timeout'));
    socket.on('error', ({ code }: NodeJS.ErrnoException) =>
      done(code === 'ECONNREFUSED' ? 'refused' : 'timeout'),
    );
  });

export interface Settings {
  /** The address of Traefik's API. Empty means there is none. */
  traefik: string;
  /** Domains the user gave, with their service. */
  manual: ReturnType<typeof parseDomains>;
  /** Domains that must not be contacted. "*" stands for all of them. */
  skip: string[];
  /** The service for a domain of nobody, when the proxy is not a service itself. */
  unowned: string;
}

/** Finds the domains of a host and asks each one once a minute. */
export class Domains {
  constructor(
    private readonly settings: Settings,
    private readonly memory: Remembered,
    private readonly report: (name: string, problem: string) => void,
    private readonly check = {
      domain: (domain: Domain, proxy: Address | null) =>
        checkDomain(domain, proxy),
      backend: (servers: string[]) => checkBackend(servers),
    },
  ) {}

  async samples(
    snapshot: Snapshot,
  ): Promise<{ service: string; data: Sample }[]> {
    const { traefik, manual, skip, unowned } = this.settings;
    if (skip.includes('*')) return [];
    const proxy = URL.parse(traefik)?.hostname ?? '';
    const listed = traefik ? await this.discover() : null;
    if (listed) this.merge(listed, snapshot);

    const nobody = snapshot.owners.get(proxy) ?? unowned;
    const byHand = new Set(manual.map(({ host }) => host));
    const targets: (Listed & { service: string })[] = [
      ...manual.map((it) => ({ ...it, at: null, servers: null })),
      ...(snapshot.routes ?? [])
        .filter(({ host }) => !byHand.has(host))
        .map((it) => ({ ...it, service: it.service ?? nobody, guessed: true })),
      ...Object.entries(this.memory)
        .filter(([host]) => !byHand.has(host))
        .filter(([host, { service }]) => {
          if (!service) return true;
          const state = snapshot.services.find((it) => it.service === service);
          // Nobody knows whether it should run, and the proxy says nothing.
          const lost = listed && !listed[host] && state?.state.desired === null;
          return state && !lost;
        })
        .map(([host, route]) => ({
          ...{ host, tls: route.tls },
          at: route.entry ? { host: proxy, port: route.entry } : null,
          service: route.service ?? nobody,
          // Without a fresh list the addresses may belong to something else.
          servers: !listed ? null : listed[host] ? route.servers : [],
        })),
    ].filter(({ host }) => !skip.includes(host));
    this.report(
      'domains',
      targets.length > MAX_DOMAINS
        ? `only the first ${MAX_DOMAINS} of ${targets.length} are checked`
        : '',
    );
    return Promise.all(
      targets
        .sort((a, b) => (a.host < b.host ? -1 : 1))
        .slice(0, MAX_DOMAINS)
        .map(async ({ host, tls, guessed, at, service, servers }) => {
          const [answer, backend] = await Promise.all([
            // One that breaks must not take the others with it.
            this.check
              .domain({ host, tls, ...(guessed && { guessed }) }, at)
              .catch((): Answer => ({ status: null, failure: 'unknown' })),
            servers ? this.check.backend(servers) : ('unknown' as const),
          ]);
          const port = portOf(servers ?? []);
          return {
            service,
            data: { route: host, tls, ...answer, backend, port },
          };
        }),
    );
  }

  /**
   * Traefik forgets the domain of a container that is stopped, restarting or
   * unhealthy, which is when it matters. So a domain stays until its service is gone,
   * was stopped on purpose, or is ready for three minutes without it.
   */
  private merge(listed: Record<string, Route>, { owners, services }: Snapshot) {
    const { memory } = this;
    for (const [host, route] of Object.entries(listed)) {
      const servers = route.servers ?? [];
      const before = memory[host];
      const owner = servers
        .map((url) => owners.get(URL.parse(url)?.hostname ?? ''))
        .find(Boolean);
      const same =
        !servers.length || servers.join() === before?.servers?.join();
      const service = owner ?? (same ? before?.service : null) ?? null;
      memory[host] = { ...route, service, gone: 0 };
    }
    for (const [host, route] of Object.entries(memory)) {
      if (listed[host]) continue;
      const state = services.find(({ service }) => service === route.service);
      const { desired = 0, ready = 0 } = state?.state ?? {};
      if (desired === null) continue;
      route.gone = ready >= desired ? route.gone + 1 : 0;
      if (desired === 0 || route.gone === 3) delete memory[host];
    }
  }

  private async discover(): Promise<Record<string, Route> | null> {
    try {
      const { routes, left } = routesOf(
        await this.list<Router>('/api/http/routers'),
        await this.list<TraefikService>('/api/http/services'),
        await this.list<Entrypoint>('/api/entrypoints'),
      );
      this.report('traefik', '');
      this.report(
        'rules',
        left ? `${left} do not name whole domains and are not checked` : '',
      );
      return routes;
    } catch (error) {
      const { cause, message } = Object(error);
      this.report('traefik', String(cause?.code ?? message));
      return null;
    }
  }

  private async list<T>(path: string): Promise<T[]> {
    const items: T[] = [];
    // The last page names the first one as the next.
    for (let page = 1; ; page++) {
      const response = await fetch(
        new URL(`${path}?page=${page}`, this.settings.traefik),
        { signal: AbortSignal.timeout(DEADLINE), redirect: 'manual' },
      );
      if (!response.ok) throw new Error(`answered ${response.status}`);
      const part = await response.json();
      if (!Array.isArray(part)) throw new Error('returned no list');
      items.push(...part);
      if (Number(response.headers.get('x-next-page') ?? 0) <= page)
        return items;
    }
  }
}
