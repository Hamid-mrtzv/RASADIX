import { setTimeout as sleep } from 'node:timers/promises';

/** Runs `step` every second until the process is asked to end. */
export async function repeat(step: () => Promise<void>, stop: () => void) {
  let stopping = false;
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
      stopping = true;
      stop();
    });
  }
  while (!stopping) {
    await step();
    await sleep(1000);
  }
}
