import { Logger } from '@nestjs/common';
import { Outgoing } from './outgoing.js';

const DEADLINE = 10_000;

/**
 * Tells a service outside this host that the app still works. When the requests
 * stop, that service raises the alarm. The address may hold a secret, so it is
 * never logged.
 */
export class Heartbeat {
  private readonly logger = new Logger('Heartbeat');
  private readonly outgoing: Outgoing;
  private failing = false;
  private busy = false;

  constructor(
    private readonly url: string,
    deadline = DEADLINE,
  ) {
    this.outgoing = new Outgoing(deadline);
  }

  /** Never throws. Only a change is logged, not every minute of an outage. */
  async beat(): Promise<void> {
    // One is still under way, so its answer is the one that counts.
    if (this.busy) return;
    this.busy = true;
    const error = await this.send();
    this.busy = false;
    if (this.outgoing.stopped || !!error === this.failing) return;
    this.failing = !!error;
    if (error) this.logger.warn(`The heartbeat did not arrive: ${error}`);
    else this.logger.log('The heartbeat arrives again');
  }

  stop() {
    this.outgoing.stop();
  }

  private async send(): Promise<string | null> {
    try {
      return await this.outgoing.run(async (signal) => {
        const response = await fetch(this.url, { redirect: 'manual', signal });
        await response.body?.cancel();
        return response.ok ? null : `http_${response.status}`;
      });
    } catch (error) {
      // The message could name the address.
      return Object(error).name === 'TimeoutError' ? 'timeout' : 'unreachable';
    }
  }
}
