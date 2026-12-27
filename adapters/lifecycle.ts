/** The fields used from one entry of GET /events. */
export interface DockerEvent {
  Action: string;
  Actor: { ID: string; Attributes: Record<string, string> };
  time: number;
  timeNano: number;
}

/** What is known about one container since its last start. */
interface Run {
  at: number;
  /** False when something may have happened that nobody saw. */
  known: boolean;
  /** Someone asked it to end. */
  asked?: boolean;
  /** The last signal someone sent that a program can handle or ignore. */
  signal?: { at: number; reload: boolean };
  oomAt?: number;
  /** What its health check said last. */
  unhealthy?: boolean;
  end?: { exitCode: number; planned: boolean | null; unhealthy?: boolean };
}

export interface Exit {
  container: string;
  name: string;
  labels: Record<string, string>;
  /** Seconds, and the exact time that tells two exits apart. */
  time: number;
  nano: number;
  exitCode: number;
  planned: boolean | null;
  oom: boolean;
}

/** Plain data, so it can be stored between two runs of the collector. */
export interface Memory {
  last?: { time: number; nano: number };
  runs: Record<string, Run>;
  /** Not handed over yet. */
  exits: Exit[];
}

/** SIGHUP, SIGUSR1 and SIGUSR2. Many programs reload on them and go on. */
const RELOAD = ['1', '10', '12'];
const SIGKILL = '9';
/** All that is kept of the labels. Others may hold secrets. */
const LABELS = [
  'com.docker.compose.project',
  'com.docker.compose.service',
  'com.docker.compose.oneoff',
  'com.docker.swarm.service.name',
  'com.docker.swarm.task.name',
];
const SECOND = 1e9;
/** What happened this shortly before an end is taken as its reason. */
const SOON = 10 * SECOND;
/** Exits wait here while the list of containers cannot be read. */
const MAX_EXITS = 1000;

/**
 * Tells a crash from a stop that someone asked for. Docker reports a signal
 * before the end it causes, and none before a crash.
 */
export class Lifecycle {
  /** Whether nothing was missed since the last known event. */
  private complete = true;

  constructor(readonly memory: Memory) {}

  /** Call it when the event stream is not there. Until `settle`, no end is certain. */
  disconnected() {
    this.complete = false;
  }

  /**
   * Call it a moment after a new connection. By then Docker has repeated its
   * recent events, starting at `last`. It keeps few of them, so when `last`
   * itself did not come, others may be missing too.
   */
  settle() {
    if (this.complete) return;
    this.complete = true;
    if (!this.memory.last) return;
    for (const run of Object.values(this.memory.runs)) {
      run.known = false;
      delete run.unhealthy;
      delete run.end;
    }
  }

  add({ Action, Actor, time, timeNano: nano }: DockerEvent) {
    const { memory } = this;
    if (memory.last && nano <= memory.last.nano) {
      if (nano === memory.last.nano) this.complete = true;
      return;
    }
    this.settle();
    memory.last = { time, nano };

    const { ID, Attributes } = Actor;
    if (Action === 'destroy') {
      delete memory.runs[ID];
      return;
    }
    let run = memory.runs[ID];
    if (!run || Action === 'start') {
      run = { at: nano, known: Action === 'start' };
      memory.runs[ID] = run;
    }
    run.at = nano;
    if (Action === 'oom') run.oomAt = nano;
    if (Action.startsWith('health_status: ')) {
      run.unhealthy = Action === 'health_status: unhealthy';
    }
    if (Action === 'stop') {
      run.asked = true;
      // Some versions of Docker report the stop after the end.
      if (run.end) run.end.planned = true;
      for (const exit of memory.exits) {
        if (exit.container === ID && nano - exit.nano < SOON) {
          exit.planned = true;
          exit.oom = false;
        }
      }
    }
    if (Action === 'kill') {
      const signal = Attributes.signal ?? '';
      if (signal === SIGKILL) run.asked = true;
      else run.signal = { at: nano, reload: RELOAD.includes(signal) };
    }
    if (Action !== 'die') return;

    const exitCode = Number(Attributes.exitCode);
    // The kernel may also kill a child, and the container goes on.
    const oom =
      !run.asked &&
      exitCode === 137 &&
      run.oomAt !== undefined &&
      nano - run.oomAt < SOON;
    const planned = oom ? false : isPlanned(run, nano);
    run.end = { exitCode, planned, unhealthy: run.unhealthy === true };
    memory.exits.push({
      container: ID,
      name: Attributes.name ?? '',
      labels: Object.fromEntries(
        LABELS.flatMap((key) => {
          const value = Attributes[key];
          return value === undefined ? [] : [[key, value]];
        }),
      ),
      time,
      nano,
      exitCode,
      planned,
      oom,
    });
    if (memory.exits.length > MAX_EXITS) memory.exits.shift();
  }

  /** From now on, an end of these containers without a signal is a crash. */
  running(ids: string[]) {
    const at = this.memory.last?.nano ?? 0;
    for (const id of ids) {
      const run = this.memory.runs[id];
      // It may have ended after the list was made.
      if (run?.known && run.end) continue;
      if (!run || run.end) this.memory.runs[id] = { at, known: true };
      else run.known = true;
    }
  }

  /** Forgets containers that no longer exist, but not those just started. */
  keep(ids: string[], now: number) {
    const present = new Set(ids);
    const old = (now / 1000 - 60) * SECOND;
    for (const [id, { at }] of Object.entries(this.memory.runs)) {
      if (!present.has(id) && at < old) delete this.memory.runs[id];
    }
  }

  endOf(id: string) {
    return this.complete ? this.memory.runs[id]?.end : undefined;
  }

  takeExits(): Exit[] {
    return this.memory.exits.splice(0);
  }
}

function isPlanned({ known, asked, signal }: Run, end: number) {
  if (asked) return true;
  if (signal) {
    const soon = end - signal.at < SOON;
    if (soon && !signal.reload) return true;
    // A dump, or a stop that took long: both look the same.
    if (soon || !signal.reload) return null;
  }
  return known ? false : null;
}
