import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener, type Server } from 'node:http';
import { createServer as createSecure } from 'node:https';
import { type AddressInfo, createServer as createTcp } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import {
  type Container,
  type Snapshot,
  summarize,
} from '../adapters/docker.js';
import { Lifecycle } from '../adapters/lifecycle.js';
import {
  checkBackend,
  checkDomain,
  Domains,
  type Entrypoint,
  parseDomains,
  portOf,
  type Remembered,
  type Router,
  resolver,
  routesOf,
  type TraefikService,
} from '../adapters/routes.js';

const recorded: {
  routers: Router[];
  services: TraefikService[];
  entrypoints: Entrypoint[];
  containers: Container[];
} = JSON.parse(readFileSync('fixtures/traefik.json', 'utf8'));

const servers: { close(): unknown }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});
const listen = async (server: Server | ReturnType<typeof createTcp>) => {
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as AddressInfo).port;
};
const web = (listener: RequestListener) => listen(createServer(listener));

/** What the collector sees of Docker in the recording. */
const snapshot = (containers = recorded.containers) => {
  const lifecycle = new Lifecycle({ runs: {}, exits: [] });
  const seen = summarize(containers, lifecycle);
  // Here the API of the recorded proxy answers on this address.
  seen.owners.set('127.0.0.1', 'dokploy-traefik');
  return seen;
};

/** Traefik's API, which answers like the recording. */
const traefik = async (
  routers = () => recorded.routers,
  status = () => 200,
) => {
  const port = await web((request, response) => {
    const path = request.url?.split('?')[0];
    const body =
      path === '/api/http/routers'
        ? routers()
        : path === '/api/http/services'
          ? recorded.services
          : path === '/api/entrypoints'
            ? recorded.entrypoints
            : null;
    response.statusCode = body ? status() : 404;
    response.end(JSON.stringify(body));
  });
  return `http://127.0.0.1:${port}`;
};
const domains = (
  settings: Partial<ConstructorParameters<typeof Domains>[0]>,
  memory: Remembered = {},
  logs: string[] = [],
) =>
  new Domains(
    { traefik: '', manual: [], skip: [], unowned: 'host', ...settings },
    memory,
    (name, problem) => logs.push(`${name}: ${problem}`),
    {
      domain: async () => ({ status: 200, failure: 'none' }),
      backend: async (servers) => (servers.length ? 'open' : 'no_address'),
    },
  );
const told = async (it: Domains, seen: Snapshot = snapshot()) =>
  Object.fromEntries(
    (await it.samples(seen)).map(({ service, data }) => [
      data.route,
      `${service} ${data.backend} ${data.port}`,
    ]),
  );

test('AT61 reads one route for each domain, the encrypted one first', () => {
  const { routes, left } = routesOf(
    recorded.routers,
    recorded.services,
    recorded.entrypoints,
  );
  assert.deepEqual(routes['app.test'], {
    tls: true,
    entry: 443,
    servers: ['http://app:80'],
  });
  assert.deepEqual(routes['empty.test'], {
    tls: false,
    entry: 80,
    servers: [],
  });
  assert.equal(routes['web.test']?.servers?.length, 1);
  assert.equal(routes['sick.test'], undefined);
  // The one with a path. The two of Traefik itself name no domain.
  assert.equal(left, 1);
});

test('AT61 understands only rules that name whole domains', () => {
  const hosts = (rule: string) =>
    Object.keys(
      routesOf(
        [{ name: 'a@file', provider: 'file', rule, service: 'a' }],
        [],
        [],
      ).routes,
    );
  assert.deepEqual(hosts('Host(`A.example.com`) || Host(`b.example.com`)'), [
    'a.example.com',
    'b.example.com',
  ]);
  assert.deepEqual(hosts('Host(`a.test`, `b.test`)'), ['a.test', 'b.test']);
  assert.deepEqual(hosts('(Host(`a.test`))'), ['a.test']);
  for (const rule of [
    'Host(`a.test`) && PathPrefix(`/api`)',
    'Host(`a.test`) && !ClientIP(`10.0.0.0/8`)',
    'HostRegexp(`.+`)',
    'Host(`*.test`)',
    'Host(`a.test/x$(id)`)',
    // It looks like a name, but no address can be made of it.
    'Host(`256.1.1.1`)',
  ]) {
    assert.deepEqual(hosts(rule), [], rule);
  }
});

test('AT61 a service that is no plain load balancer has unknown addresses', async () => {
  const router = { name: 'a@file', provider: 'file', rule: 'Host(`a.test`)' };
  const { routes } = routesOf(
    [{ ...router, service: 'split' }],
    [{ name: 'split@file' }],
    [],
  );
  assert.equal(routes['a.test']?.servers, null);
  const routers = [{ ...router, service: 'nobody-knows' }];
  const it = domains({ traefik: await traefik(() => routers) });
  assert.deepEqual(await told(it), {
    'a.test': 'dokploy-traefik unknown null',
  });
});

test('AT62 one check that breaks does not take the others with it', async () => {
  const it = new Domains(
    { traefik: await traefik(), manual: [], skip: [], unowned: 'host' },
    {},
    () => {},
    {
      domain: async ({ host }) => {
        if (host === 'app.test') throw new Error('unexpected');
        return { status: 200, failure: 'none' };
      },
      backend: async () => 'open',
    },
  );
  const samples = await it.samples(snapshot());
  assert.equal(samples.length, 5);
  const broken = samples.find(({ data }) => data.route === 'app.test')?.data;
  assert.deepEqual([broken?.status, broken?.failure], [null, 'unknown']);
});

test('AT62 a password in the address of Traefik is refused, and not printed', () => {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['dist/adapters/collect.js'],
    {
      encoding: 'utf8',
      env: {
        MONITORED_ENV: 'prod',
        RASADIX_URL: 'http://127.0.0.1:1/v1/events',
        TRAEFIK_URL: `http://${['admin', 'CANARY'].join(':')}@traefik:8080`,
      },
    },
  );
  assert.equal(status, 1);
  assert.match(stderr, /TRAEFIK_URL/);
  assert.doesNotMatch(stdout + stderr, /CANARY/);
});

test('AT61 files each domain under the service that owns its address', async () => {
  assert.deepEqual(await told(domains({ traefik: await traefik() })), {
    'app.test': 'app open 80',
    'wrong.test': 'app open 3000',
    'web.test': 'shop-web open 80',
    'port.test': 'shop-port open 80',
    'empty.test': 'dokploy-traefik no_address null',
  });
});

test('AT61 a broken service keeps the domain that Traefik no longer lists', async () => {
  let routers = recorded.routers;
  const it = domains({ traefik: await traefik(() => routers) });
  await it.samples(snapshot());
  routers = routers.filter(({ name }) => !name.startsWith('shop-web'));
  const seen = (state: Partial<Snapshot['services'][number]['state']>) => {
    const all = snapshot();
    for (const { service, state: known } of all.services) {
      if (service === 'shop-web') Object.assign(known, state);
    }
    return all;
  };
  const down = { desired: 1, running: 0, ready: 0 };
  const at = async (state: object) => (await told(it, seen(state)))['web.test'];
  for (let minute = 0; minute < 5; minute++) {
    assert.equal(await at(down), 'shop-web no_address null');
  }
  // Between two crashes it looks ready for a moment.
  assert.equal(await at({}), 'shop-web no_address null');
  assert.equal(await at(down), 'shop-web no_address null');
  // Nobody knows whether it should run.
  assert.equal(await at({ ...down, desired: null }), undefined);
  assert.equal(await at(down), 'shop-web no_address null');
  // Ready for three minutes without the domain: somebody removed the domain.
  assert.equal(await at({}), 'shop-web no_address null');
  assert.equal(await at({}), 'shop-web no_address null');
  assert.equal(await at({}), undefined);
  assert.equal(await at(down), undefined);
});

test('AT61 a service that was stopped on purpose or removed loses its domain', async () => {
  let routers = recorded.routers;
  const it = domains({ traefik: await traefik(() => routers) });
  await it.samples(snapshot());
  routers = [];
  const all = snapshot();
  const web = all.services.find(({ service }) => service === 'shop-web');
  Object.assign(web?.state ?? {}, { desired: 0, running: 0, ready: 0 });
  all.services = all.services.filter(({ service }) => service !== 'shop-port');
  const left = Object.keys(await told(it, all));
  assert.ok(!left.includes('web.test'));
  assert.ok(!left.includes('port.test'));
});

test('AT61 without an answer from Traefik the known domains are still checked', async () => {
  let status = 200;
  const logs: string[] = [];
  const memory: Remembered = {};
  const url = await traefik(undefined, () => status);
  await domains({ traefik: url }, memory, logs).samples(snapshot());
  status = 500;
  // After a restart it starts from what was saved.
  const saved = JSON.parse(JSON.stringify(memory));
  const after = await told(domains({ traefik: url }, saved, logs));
  // The addresses may belong to another container by now.
  assert.equal(after['web.test'], 'shop-web unknown null');
  assert.equal(Object.keys(after).length, 5);
  assert.ok(logs.includes('traefik: answered 500'), logs.join('\n'));
});

test('AT62 a domain can be left out, and one can be given by hand', async () => {
  const manual = parseDomains('https://shop.example.com=shop-web');
  assert.deepEqual(manual, [
    { host: 'shop.example.com', tls: true, service: 'shop-web' },
  ]);
  const it = domains({
    traefik: await traefik(),
    manual,
    skip: ['app.test', 'empty.test', 'port.test', 'wrong.test'],
  });
  assert.deepEqual(await told(it), {
    'web.test': 'shop-web open 80',
    'shop.example.com': 'shop-web unknown null',
  });
  const off = domains({ traefik: await traefik(), manual, skip: ['*'] });
  assert.deepEqual(await told(off), {});
  for (const text of [
    'shop.example.com=web',
    'https://shop.example.com/path=web',
    `https://${['user', 'pass'].join(':')}@shop.example.com=web`,
    'https://shop.example.com=we b',
    'ftp://shop.example.com=web',
    'https://a.example.com=web http://a.example.com=api',
  ]) {
    assert.throws(() => parseDomains(text), /DOMAINS/, text);
  }
});

test('AT62 tells the answer, and follows no redirect', async () => {
  const seen: unknown[] = [];
  const port = await web((request, response) => {
    const { method, url, headers } = request;
    seen.push([method, url, headers.host, headers['user-agent']]);
    response.writeHead(Number(headers.host?.split('.')[0]), {
      location: 'http://elsewhere.test/',
    });
    // An endless body must not keep the check waiting.
    response.write('CANARY');
  });
  const ask = (host: string) =>
    checkDomain({ host, tls: false }, { host: '127.0.0.1', port });
  assert.deepEqual(await ask('301.test'), { status: 301, failure: 'none' });
  assert.deepEqual(await ask('502.test'), { status: 502, failure: 'none' });
  assert.deepEqual(seen[0], ['GET', '/', '301.test', 'rasadix-check']);
  assert.equal(seen.length, 2);
});

test('AT62 tells a refused connection, silence, a bad certificate and a missing name apart', async () => {
  const closed = await web(() => {});
  servers.splice(0).map((server) => server.close());
  const silent = await listen(createTcp(() => {}));
  // It has no certificate at all, so no handshake can succeed.
  const insecure = await listen(createSecure({}));
  const ask = (port: number, tls = false) =>
    checkDomain({ host: 'a.test', tls }, { host: '127.0.0.1', port }, 300);
  assert.equal((await ask(closed)).failure, 'refused');
  assert.equal((await ask(silent)).failure, 'timeout');
  assert.equal((await ask(insecure, true)).failure, 'tls');
  const lookup = (code: string) => async () => {
    throw Object.assign(new Error(code), { code });
  };
  const named = (code: string) =>
    checkDomain({ host: 'gone.example', tls: false }, null, 300, lookup(code));
  assert.deepEqual(await named('ENOTFOUND'), { status: null, failure: 'dns' });
  // The resolver itself is away, which says nothing about the domain.
  assert.equal((await named('EAI_AGAIN')).failure, 'unknown');
});

test('AT62 a site that is slow gets no second request', async () => {
  let requests = 0;
  const port = await web(() => {
    requests += 1;
  });
  const host = `127.0.0.1:${port}`;
  const proxy = { host: '127.0.0.1', port };
  const answer = await checkDomain({ host, tls: false }, proxy, 200);
  assert.deepEqual(answer, { status: null, failure: 'timeout' });
  assert.equal(requests, 1);
});

test('AT62 a domain that answers its visitors is fine, whatever the proxy says', async () => {
  const port = await web((_, response) => response.end());
  const closed = await web(() => {});
  servers.pop()?.close();
  const found = async () => {};
  const answer = await checkDomain(
    { host: `127.0.0.1:${port}`, tls: false },
    { host: '127.0.0.1', port: closed },
    300,
    found,
  );
  assert.deepEqual(answer, { status: 200, failure: 'none' });
});

test('AT63 tells an open, a closed and a silent port apart', async () => {
  const own = [{ address: '127.0.0.0', prefix: 8 }];
  const open = await listen(createTcp());
  const closed = await listen(createTcp());
  servers.pop()?.close();
  const ask = (...urls: string[]) => checkBackend(urls, 300, own);
  assert.equal(await ask(`http://127.0.0.1:${open}`), 'open');
  assert.equal(await ask(`http://127.0.0.1:${closed}`), 'refused');
  // One of two is enough for an error now and then.
  assert.equal(
    await ask(`http://127.0.0.1:${open}`, `http://127.0.0.1:${closed}`),
    'refused',
  );
  assert.equal(await ask(), 'no_address');
  // Reserved for documentation, so nothing ever answers there.
  const silent = [{ address: '192.0.2.0', prefix: 24 }];
  assert.equal(
    await checkBackend(['http://192.0.2.1:80'], 300, silent),
    'timeout',
  );
});

test('AT63 a backend outside the networks of the collector is unknown, and not contacted', async () => {
  const contacted: unknown[] = [];
  const port = await listen(createTcp((socket) => contacted.push(socket)));
  // Its own loopback is not the one of the proxy.
  assert.equal(
    await checkBackend([`http://127.0.0.1:${port}`], 300),
    'unknown',
  );
  assert.equal(
    await checkBackend(['http://nowhere.invalid:80'], 300),
    'unknown',
  );
  assert.deepEqual(contacted, []);
});

test('AT62 a silent name server does not make healthy domains look slow', async (t) => {
  const silent = createSocket('udp4').bind(0, '127.0.0.1');
  await new Promise((resolve) => silent.once('listening', resolve));
  const before = resolver.getServers();
  resolver.setServers([`127.0.0.1:${silent.address().port}`]);
  t.after(() => {
    resolver.setServers(before);
    silent.close();
  });
  const port = await web((_, response) => response.end());
  const started = Date.now();
  const failures = await Promise.all(
    Array.from({ length: 100 }, async (_, i) => {
      const domain = { host: `d${i}.example.com`, tls: false };
      const proxy = { host: 'localhost', port };
      const [{ failure }, backend] = await Promise.all([
        checkDomain(domain, proxy),
        checkBackend([`http://service-${i}:80`]),
      ]);
      return `${failure} ${backend}`;
    }),
  );
  assert.deepEqual([...new Set(failures)], ['none unknown']);
  assert.ok(Date.now() - started < 10_000);
});

test('AT62 a service in front that cannot reach the server is no answer', async () => {
  const closed = await web(() => {});
  servers.pop()?.close();
  const ask = async (status: number) => {
    const port = await web((_, response) => response.writeHead(status).end());
    const domain = { host: `127.0.0.1:${port}`, tls: false };
    return checkDomain(domain, { host: '127.0.0.1', port: closed }, 300);
  };
  // Cloudflare answers these itself when the server behind it does not.
  for (const status of [520, 521, 522, 526, 530]) {
    assert.deepEqual(await ask(status), { status: null, failure: 'refused' });
  }
  assert.equal((await ask(500)).status, 500);
});

test('AT62 a proxy that is gone is not a domain without a name', async () => {
  const proxy = { host: 'proxy.invalid', port: 80 };
  const domain = { host: 'localhost', tls: false };
  const answer = await checkDomain(domain, proxy, 3_000);
  assert.deepEqual(answer, { status: null, failure: 'refused' });
});

test('AT62 a connection that ends without an answer was not refused', async () => {
  let requests = 0;
  const port = await listen(
    createTcp((socket) =>
      socket.once('data', () => {
        requests += 1;
        socket.destroy();
      }),
    ),
  );
  const host = `127.0.0.1:${port}`;
  const answer = await checkDomain(
    { host, tls: false },
    { host: '127.0.0.1', port },
    300,
  );
  assert.deepEqual(answer, { status: null, failure: 'closed' });
  assert.equal(requests, 1);
});

test('AT63 a port is only named when all addresses share it', () => {
  assert.equal(portOf(['http://a:80', 'http://b']), 80);
  assert.equal(portOf(['http://a:80', 'http://b:81']), null);
  assert.equal(portOf([]), null);
});

test('AT70 the domains of a cluster are asked at the address it names', async () => {
  const asked: unknown[] = [];
  const listed = (host: string, service: string | null) => ({
    ...{ host, tls: true, service, servers: ['http://10.0.0.1:80'] },
    at: { host: '192.0.2.1', port: 443 },
  });
  const it = new Domains(
    {
      ...{ traefik: '', skip: ['skip.example.com'], unowned: 'cluster' },
      manual: [{ host: 'hand.example.com', tls: false, service: 'shop-web' }],
    },
    {},
    () => {},
    {
      domain: async (domain, at) => {
        asked.push([domain, at]);
        return { status: 200, failure: 'none' };
      },
      backend: async (servers) => (servers.length ? 'open' : 'no_address'),
    },
  );
  const samples = await it.samples({
    ...{ services: [], exits: [], owners: new Map() },
    routes: [
      listed('a.example.com', 'shop-api'),
      listed('b.example.com', null),
      listed('hand.example.com', 'shop-api'),
      listed('skip.example.com', 'shop-api'),
    ],
  });
  assert.deepEqual(
    samples.map(({ service, data }) => [service, data.route, data.backend]),
    [
      ['shop-api', 'a.example.com', 'open'],
      ['cluster', 'b.example.com', 'open'],
      ['shop-web', 'hand.example.com', 'unknown'],
    ],
  );
  const at = { host: '192.0.2.1', port: 443 };
  assert.deepEqual(asked, [
    [{ host: 'a.example.com', tls: true, guessed: true }, at],
    [{ host: 'b.example.com', tls: true, guessed: true }, at],
    [{ host: 'hand.example.com', tls: false }, null],
  ]);
});

test('AT70 a private name in a cluster is unknown when nobody listens where it points', async () => {
  const closed = await web(() => {});
  servers.pop()?.close();
  const proxy = { host: '127.0.0.1', port: closed };
  const domain = { host: 'shop.lan', tls: false };
  const unknown = { status: null, failure: 'unknown' };
  assert.deepEqual(
    await checkDomain({ ...domain, guessed: true }, proxy, 300),
    unknown,
  );
  assert.deepEqual(
    await checkDomain({ ...domain, guessed: true }, null, 300),
    unknown,
  );
  // Where the settings name the proxy, its refusal is a fact.
  assert.equal((await checkDomain(domain, proxy, 300)).failure, 'refused');
});

test('AT70 a guessed proxy that refuses proves nothing about a public name', async () => {
  const closed = await web(() => {});
  servers.pop()?.close();
  const silent = await web(() => {});
  const proxy = { host: '127.0.0.1', port: closed };
  const domain = { host: `127.0.0.1:${silent}`, tls: false };
  const found = async () => {};
  const asked = (guessed: boolean, host = domain.host) =>
    checkDomain({ ...domain, host, guessed }, proxy, 300, found);
  assert.equal((await asked(true)).failure, 'unknown');
  assert.equal((await asked(false)).failure, 'refused');
  // Both ways are closed, so a visitor is refused as well.
  assert.equal((await asked(true, `127.0.0.1:${closed}`)).failure, 'refused');
});

test('AT70 a proxy that only sends visitors to HTTPS did not ask the app', async () => {
  let location = 'https://shop.test/';
  let requests = 0;
  const port = await web((_, response) => {
    requests += 1;
    response.writeHead(308, { location }).end();
  });
  const ask = (guessed: boolean) =>
    checkDomain(
      { host: 'shop.test', tls: false, guessed },
      { host: '127.0.0.1', port },
      300,
      async () => {},
    );
  assert.deepEqual(await ask(true), { status: null, failure: 'unknown' });
  assert.equal(requests, 1);
  // The settings asked for exactly this address.
  assert.deepEqual(await ask(false), { status: 308, failure: 'none' });
  location = '/sign-in';
  assert.deepEqual(await ask(true), { status: 308, failure: 'none' });
});

test('AT70 between pods every address counts, IPv6 as well', async () => {
  const open = await listen(createTcp());
  const ask = (url: string) => checkBackend([url], 300, null);
  assert.equal(await ask(`http://127.0.0.1:${open}`), 'open');
  assert.equal(await ask('http://[::1]:1'), 'refused');
});

test('AT76 tells a good, an old, a foreign and an unknown certificate apart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rasadix-cert-'));
  const trusted = getCACertificates('default');
  t.after(() => {
    setDefaultCACertificates(trusted);
    rmSync(dir, { recursive: true });
  });
  const openssl = (...args: string[]) =>
    execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
  const file = (name: string) => readFileSync(join(dir, name), 'utf8');
  writeFileSync(
    join(dir, 'conf'),
    [
      ...['[ca]', 'default_ca=x', '[x]', 'database=index', 'serial=serial'],
      ...['new_certs_dir=.', 'default_md=sha256', 'policy=p'],
      ...['unique_subject=no', 'x509_extensions=e'],
      ...['[p]', 'commonName=supplied', '[e]', 'subjectAltName=DNS:a.test'],
      ...['[client]', 'extendedKeyUsage=clientAuth', ''],
    ].join('\n'),
  );
  writeFileSync(join(dir, 'index'), '');
  writeFileSync(join(dir, 'serial'), '01\n');
  const key = ['-newkey', 'rsa:2048', '-nodes', '-keyout'];
  openssl(
    ...['req', '-x509', ...key, 'ca.key', '-out', 'ca.crt'],
    ...['-subj', '/CN=test-ca', '-days', '2'],
  );
  openssl('req', ...key, 'a.key', '-out', 'a.csr', '-subj', '/CN=a.test');
  const signed = (from: string, to: string, extensions = 'e') => {
    openssl(
      ...['ca', '-batch', '-config', 'conf', '-cert', 'ca.crt'],
      ...['-keyfile', 'ca.key', '-in', 'a.csr', '-out', 'a.crt'],
      ...['-startdate', from, '-enddate', to, '-extensions', extensions],
    );
    return file('a.crt');
  };
  const good = signed('20260101000000Z', '20990101000000Z');
  const old = signed('20200101000000Z', '20200201000000Z');
  const purpose = signed('20260101000000Z', '20990101000000Z', 'client');
  const early = signed('20980101000000Z', '20990101000000Z');
  const ask = async (cert: string, host = 'a.test') => {
    const port = await listen(
      createSecure({ cert, key: file('a.key') }, (_, response) =>
        response.end(),
      ),
    );
    return checkDomain({ host, tls: true }, { host: '127.0.0.1', port }, 3_000);
  };
  const bad = { status: null, failure: 'tls' };
  assert.deepEqual(await ask(good), { ...bad, cert: 'chain' });
  setDefaultCACertificates([...trusted, file('ca.crt')]);
  assert.deepEqual(await ask(good), {
    ...{ status: 200, failure: 'none', cert: 'valid' },
    certFrom: '2026-01-01T00:00:00Z',
    certTo: '2099-01-01T00:00:00Z',
  });
  assert.deepEqual(await ask(purpose), { ...bad, cert: 'chain' });
  assert.deepEqual(await ask(old), { ...bad, cert: 'expired' });
  assert.deepEqual(await ask(early), { ...bad, cert: 'early' });
  assert.deepEqual(await ask(good, 'b.test'), { ...bad, cert: 'name' });
});
