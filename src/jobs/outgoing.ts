/** One request to the outside at a time. It has a deadline, and shutdown ends it. */
export class Outgoing {
  stopped = false;
  private open?: AbortController;

  constructor(private readonly deadline: number) {}

  /** Ends the open request. Later ones end at once. */
  stop() {
    this.stopped = true;
    this.open?.abort();
  }

  async run<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const request = new AbortController();
    this.open = request;
    if (this.stopped) request.abort();
    const timer = setTimeout(() => {
      request.abort(new DOMException('Too late', 'TimeoutError'));
    }, this.deadline);
    try {
      return await work(request.signal);
    } finally {
      clearTimeout(timer);
    }
  }
}
