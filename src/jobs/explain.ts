import { Logger } from '@nestjs/common';
import {
  buildQuestion,
  PROMPT_VERSION,
  type Question,
  startOfDay,
} from '../explanation/contract.js';
import { explain, type Model, type Outcome } from '../explanation/model.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { latestFindings } from '../incidents/read.js';
import { Schedule } from './schedule.js';

const SECOND = 1000;
const DEADLINE = 10 * SECOND;
/** A request older than this lost its process. Its answer is not wanted anymore. */
const LEASE = 60 * SECOND;
/** Any fixed number, as long as nothing else in this database uses it. */
const BUDGET_LOCK = 4025;

interface Claim {
  id: bigint;
  incidentId: string;
  revision: number;
  question: Question;
}

/** Puts each queued revision to the model, once at most. */
export class Explainer {
  private readonly logger = new Logger('Explain');
  private stopped = false;
  private open?: AbortController;

  constructor(
    private readonly db: PrismaClient,
    private readonly clock: () => Date,
    /** Null means off: whatever is still waiting is cancelled. */
    private readonly model: Model | null,
    private readonly perDay: number,
    private readonly deadline = DEADLINE,
  ) {}

  async run(): Promise<void> {
    const { model } = this;
    const now = this.clock();
    // Nobody knows whether these requests arrived, so they are not repeated.
    await this.db.explanation.updateMany({
      where: {
        state: 'running',
        reservedAt: { lt: new Date(now.getTime() - LEASE) },
      },
      data: { state: 'fallback', reason: 'interrupted', finishedAt: now },
    });
    if (!model) {
      await this.db.explanation.updateMany({
        where: { state: 'queued' },
        data: { state: 'fallback', reason: 'model_off', finishedAt: now },
      });
      return;
    }
    while (!this.stopped) {
      const claim = await this.claim(model);
      if (claim === 'empty') return;
      if (claim === 'settled') continue;
      // Outside any transaction: the database never waits for the network.
      await this.finish(claim, await this.ask(model, claim.question));
    }
  }

  /** Ends the open request and starts no other. */
  stop() {
    this.stopped = true;
    this.open?.abort();
  }

  private async ask(model: Model, question: Question): Promise<Outcome> {
    const request = new AbortController();
    this.open = request;
    if (this.stopped) request.abort();
    const timer = setTimeout(() => {
      request.abort(new DOMException('Too late', 'TimeoutError'));
    }, this.deadline);
    try {
      return await explain(model, question, request.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Counts the call before it is made, so a crash can only waste one. */
  private claim(model: Model): Promise<Claim | 'empty' | 'settled'> {
    return this.db.$transaction(async (tx) => {
      // Claims take turns, so two of them cannot both take the last call.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${BUDGET_LOCK})`;
      const next = await tx.explanation.findFirst({
        where: { state: 'queued' },
        orderBy: { id: 'asc' },
        include: { incident: true },
      });
      if (!next) return 'empty';
      const { id, incidentId, revision, incident } = next;
      const now = this.clock();
      const keepFixed = async (reason: string) => {
        await tx.explanation.update({
          where: { id },
          data: { state: 'fallback', reason, finishedAt: now },
        });
        this.logger.warn(`Incident ${incidentId}: no question, ${reason}`);
        return 'settled' as const;
      };
      const outdated = whyOutdated(incident, revision);
      if (outdated) return keepFixed(outdated);
      const question = buildQuestion(await latestFindings(tx, incidentId));
      if (typeof question === 'string') return keepFixed(question);
      const used = await tx.explanation.count({
        where: { reservedAt: { gte: startOfDay(now) } },
      });
      if (used >= this.perDay) return keepFixed('quota');
      await tx.explanation.update({
        where: { id },
        data: {
          state: 'running',
          reservedAt: now,
          model: model.name,
          promptVersion: PROMPT_VERSION,
        },
      });
      return { id, incidentId, revision, question };
    });
  }

  private async finish(
    { id, incidentId, revision }: Claim,
    { items, reason, usage }: Outcome,
  ) {
    const kept = await this.db.$transaction(async (tx) => {
      // The lock makes a scan in progress finish first.
      const [incident] = await tx.$queryRaw<
        { state: string; revision: number }[]
      >`SELECT state, revision FROM incident WHERE id = ${incidentId} FOR UPDATE`;
      const fallback = reason ?? whyOutdated(incident, revision);
      await tx.explanation.updateMany({
        // Not after the lease ran out: that attempt was already given up.
        where: { id, state: 'running' },
        data: {
          state: fallback ? 'fallback' : 'accepted',
          reason: fallback ?? null,
          ...(!fallback && items && { items: items.map((it) => ({ ...it })) }),
          inputTokens: usage?.input ?? null,
          outputTokens: usage?.output ?? null,
          finishedAt: this.clock(),
        },
      });
      return fallback;
    });
    if (kept) this.logger.warn(`Incident ${incidentId}: fixed report, ${kept}`);
  }
}

/** A later result or a closed incident: nobody should read an answer to the old one. */
const whyOutdated = (
  incident: { state: string; revision: number } | undefined,
  revision: number,
) => {
  if (incident?.revision !== revision) return 'stale';
  return incident.state === 'closed' ? 'closed' : undefined;
};

/** Looks for work every 5 seconds. Without a model there is only a leftover to cancel. */
export class ExplainSchedule extends Schedule {
  constructor(explainer: Explainer, on: boolean) {
    super(
      'Explain',
      () => explainer.run(),
      () => explainer.stop(),
      () => (on ? 5 : 60) * SECOND,
    );
  }
}
