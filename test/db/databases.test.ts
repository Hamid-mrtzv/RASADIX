import assert from 'node:assert/strict';
import { type AddressInfo, createServer, type Socket } from 'node:net';
import { after, before, test } from 'node:test';
import { Client } from 'pg';
import { Databases, parseDatabases } from '../../adapters/databases.js';

const owner = String(process.env.DATABASE_URL);
const url = (user: string) => {
  const address = new URL(owner);
  Object.assign(address, { username: user, password: 'canary' });
  return address.href;
};
const open: Client[] = [];
const connect = async (address: string) => {
  const client = new Client({ connectionString: address });
  client.on('error', () => {});
  await client.connect();
  open.push(client);
  return client;
};
let admin: Client;

before(async () => {
  admin = await connect(owner);
  for (const role of ['watch', 'shop']) {
    await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD 'canary'`);
  }
  await admin.query(
    `CREATE ROLE narrow LOGIN PASSWORD 'canary' CONNECTION LIMIT 0`,
  );
});
after(() => Promise.all(open.map((client) => client.end())));

const watching = (address: string, memory: Record<string, number> = {}) =>
  new Databases([{ service: 'orders-db', url: address }], memory);

test('AT80 an ordinary role sees how many connections are used', async () => {
  const databases = watching(url('watch'));
  const before = await databases.read('orders-db');
  // 100 connections, and 3 of them are kept for a superuser.
  assert.deepEqual(before, { used: 1, capacity: 97, rejected: null });
  await connect(url('shop'));
  assert.equal((await databases.read('orders-db')).used, 2);
});

test('AT80 a role that could change something is not used', async () => {
  await assert.rejects(watching(owner).read('orders-db'), /superuser/);
});

test('AT80 a limit of the role itself is not a full database', async () => {
  const databases = watching(url('narrow'), { 'orders-db': 97 });
  await assert.rejects(databases.read('orders-db'), /limit of its own/);
});

test('AT80 a refused connection is counted, and nothing is guessed', async () => {
  const memory: Record<string, number> = {};
  await watching(url('watch'), memory).read('orders-db');
  await assert.rejects(async () => {
    for (;;) await connect(url('shop'));
  });
  assert.deepEqual(await watching(url('watch'), memory).read('orders-db'), {
    used: 97,
    capacity: 97,
    rejected: 1,
  });
  // How many there are is not known before the first answer.
  await assert.rejects(watching(url('watch')).read('orders-db'), /full/);
});

test('AT80 no failure shows the password', async () => {
  const wrong = url('nobody').replace(/:\d+\//, ':1/');
  for (const address of [url('nobody'), wrong]) {
    await assert.rejects(
      watching(address).read('orders-db'),
      (error: Error) => {
        assert.doesNotMatch(`${error.message} ${error.stack}`, /canary|nobody/);
        return true;
      },
    );
  }
});

test('AT80 a server that never hangs up is left after a while', async () => {
  const open = new Set<Socket>();
  // It says that it is full and then does nothing more.
  const said = Buffer.from('SFATAL\0C53300\0Mfull\0Rother\0\0');
  const head = Buffer.from([0x45, 0, 0, 0, said.length + 4]);
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    open.add(socket);
    socket.on('error', () => {});
    socket.once('data', () => socket.write(Buffer.concat([head, said])));
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  const databases = watching(`postgresql://watch:canary@127.0.0.1:${port}/x`, {
    'orders-db': 97,
  });
  const started = Date.now();
  assert.equal((await databases.read('orders-db')).rejected, 1);
  assert.ok(Date.now() - started < 8000);
  for (const socket of open) socket.destroy();
  server.close();
});

test('AT80 settings name a service for each database', () => {
  assert.deepEqual(
    parseDatabases('orders-db=postgresql://watch:a=b@db:5432/shop'),
    [{ service: 'orders-db', url: 'postgresql://watch:a=b@db:5432/shop' }],
  );
  assert.deepEqual(parseDatabases(''), []);
  for (const text of [
    'postgresql://watch:canary@db/shop',
    'orders-db=mysql://watch:canary@db/shop',
    'orders db=postgresql://watch:canary@db/shop',
    'orders-db=postgresql://watch:canary%ff@db/shop',
    'a=postgresql://watch:canary@db/shop a=postgresql://watch:canary@db/shop',
  ]) {
    assert.throws(
      () => parseDatabases(text),
      (error: Error) => !error.message.includes('canary'),
    );
  }
});
