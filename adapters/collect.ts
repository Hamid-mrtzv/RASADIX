import { NAME } from '../src/sources/sources.js';
import { Collector, findDisks, readToken, remembered } from './collector.js';
import { Docker } from './docker.js';
import { repeat } from './repeat.js';
import { Sender } from './sender.js';

const {
  RASADIX_URL: url = '',
  MONITORED_ENV: env = '',
  DOCKER_URL: docker = 'http://gate:2375',
  STATE_DIR: folder = '/state',
} = process.env;

try {
  if (!NAME.test(env)) throw new Error('MONITORED_ENV is not a valid name');
  if (!/^https?:$/.test(URL.parse(url)?.protocol ?? '')) {
    throw new Error('RASADIX_URL must be the address of /v1/events');
  }
  const sender = new Sender(
    { url, state: `${folder}/collector.json`, inputs: [] },
    readToken(`${folder}/token`),
  );
  const platform = new Docker(docker, remembered(sender).docker, (problem) =>
    sender.report('events', problem),
  );
  const collector = new Collector(
    { env, host: 'host', disks: findDisks(folder, '/disks') },
    platform,
    sender,
  );
  const following = platform.follow();
  await repeat(
    () => collector.run(),
    () => {
      platform.stop();
      sender.stop();
    },
  );
  await following;
} catch (error) {
  console.error(`Cannot start: ${(error as Error).message}`);
  process.exitCode = 1;
}
