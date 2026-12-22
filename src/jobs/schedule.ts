import {
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { causeOf } from '../errors.js';

/** Repeats one job while the app runs. The next run waits for the last one. */
export class Schedule implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger: Logger;
  private timer?: NodeJS.Timeout;
  private running = Promise.resolve();
  private stopped = false;

  constructor(
    private readonly name: string,
    private readonly work: () => Promise<void>,
    private readonly stop: () => void,
    /** Milliseconds until the next run. */
    private readonly wait: () => number,
  ) {
    this.logger = new Logger(name);
  }

  /** The first run starts at once, to catch up after an outage. */
  onApplicationBootstrap() {
    this.running = this.run();
  }

  async onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.stop();
    await this.running;
  }

  private async run() {
    try {
      await this.work();
    } catch (error) {
      this.logger.error(`${this.name} failed: ${causeOf(error)}`);
    }
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.running = this.run();
    }, this.wait());
  }
}
