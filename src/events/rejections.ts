/** Counts refused events since the app started, per source and reason. */
export class Rejections {
  readonly since: Date;
  private readonly counts = new Map<string, number>();

  constructor(clock: () => Date) {
    this.since = clock();
  }

  /** Both parts come from fixed or registered names, so the list stays short. */
  add(code: string, source = '') {
    const key = `${source}/${code}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
  }

  list() {
    return [...this.counts].sort().map(([key, count]) => {
      const [source = '', code = ''] = key.split('/');
      return { source: source || null, code, count };
    });
  }
}
