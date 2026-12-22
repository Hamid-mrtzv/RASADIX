import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { readSettings, Sender } from './sender.js';

const [path, ...rest] = process.argv.slice(2);
const token = process.env.RASADIX_TOKEN;
if (!path || rest.length || !token) {
  console.error('Usage: RASADIX_TOKEN=… node dist/adapters/send.js <settings>');
  process.exit(1);
}

let sender: Sender;
try {
  sender = new Sender(readSettings(readFileSync(path, 'utf8')), token);
} catch (error) {
  console.error(`Cannot start: ${(error as Error).message}`);
  process.exit(1);
}

let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    stopping = true;
    sender.stop();
  });
}
while (!stopping) {
  try {
    await sender.run();
  } catch (error) {
    // For example a full disk. What was read is still in memory.
    console.error(`Cannot save the state: ${Object(error).code}`);
  }
  await sleep(1000);
}
