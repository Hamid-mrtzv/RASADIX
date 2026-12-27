import type { Config } from '../config.js';
import {
  ANSWER_SCHEMA,
  answerSchemaOf,
  checkAnswer,
  type Item,
  PROMPT,
  type Question,
  type Rejection,
} from './contract.js';

interface Usage {
  input: number;
  output: number;
}

/** A failure with a fixed code. The provider's own words are never kept. */
export class ModelError extends Error {
  constructor(
    readonly reason: 'service_error' | 'incomplete',
    readonly usage?: Usage,
  ) {
    super(reason);
  }
}

export interface Model {
  name: string;
  /** Sends at most one request. */
  ask(
    question: Question,
    signal: AbortSignal,
  ): Promise<{ text: string; usage?: Usage }>;
}

export type Outcome =
  | { items: Item[]; reason?: undefined; usage?: Usage }
  | {
      items?: undefined;
      reason: Rejection | ModelError['reason'] | 'timeout' | 'interrupted';
      usage?: Usage;
    };

/** Asks once and never throws: whatever goes wrong becomes a reason. */
export async function explain(
  model: Model,
  question: Question,
  signal: AbortSignal,
): Promise<Outcome> {
  let abort = () => {};
  // Raced too, so a model that ignores the signal cannot hold anything up.
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    const { text, usage } = await Promise.race([
      model.ask(question, signal),
      aborted,
    ]);
    const result = checkAnswer(text, question);
    return {
      ...(typeof result === 'string' ? { reason: result } : { items: result }),
      ...(usage && { usage }),
    };
  } catch (error) {
    if (signal.aborted) {
      const late = signal.reason?.name === 'TimeoutError';
      return { reason: late ? 'timeout' : 'interrupted' };
    }
    if (!(error instanceof ModelError)) return { reason: 'service_error' };
    const { reason, usage } = error;
    return { reason, ...(usage && { usage }) };
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

/** For tests and the demo: the last allowed check of every rule, in rule order. */
export const fake: Model = {
  name: 'fake',
  async ask({ input }) {
    const { facts } = JSON.parse(input) as {
      facts: { rule: string; evidence: string[]; allowed: string[] }[];
    };
    const items = facts.map(({ rule, evidence, allowed }) => ({
      rule,
      evidence,
      check: allowed.at(-1),
    }));
    return { text: JSON.stringify({ items }) };
  },
};

const CLAUDE = 'claude-opus-5-6';

/** Its address is fixed and no setting changes it. */
export const claude = (apiKey: string, send: typeof fetch = fetch): Model => ({
  name: CLAUDE,
  async ask({ input }, signal) {
    const response = await send('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        'content-type': 'application/json',
        'anthropic-version': '2026-10-21',
        'x-api-key': apiKey,
      },
      body: JSON.stringify({
        model: CLAUDE,
        // Thinking counts too. The deadline is what really limits an answer.
        max_tokens: 8000,
        system: PROMPT,
        messages: [{ role: 'user', content: input }],
        output_config: {
          effort: 'low',
          format: { type: 'json_schema', schema: ANSWER_SCHEMA },
        },
      }),
    });
    if (!response.ok) throw new ModelError('service_error');
    const answer = (await response.json()) as {
      stop_reason: string;
      content: { type: string; text?: string }[];
      usage: { input_tokens: number; output_tokens: number };
    };
    const usage = {
      input: answer.usage.input_tokens,
      output: answer.usage.output_tokens,
    };
    // A refusal, a cut or a failed schema: the text is not an answer.
    if (answer.stop_reason !== 'end_turn') {
      throw new ModelError('incomplete', usage);
    }
    const text = answer.content.findLast(({ type }) => type === 'text')?.text;
    return { text: text ?? '', usage };
  },
});

/** A model served by Ollama. Sends the schema of the asked rules and the facts, nothing else. */
export const ollama = (
  baseUrl: string,
  modelName: string,
  send: typeof fetch = fetch,
): Model => ({
  name: modelName,
  async ask(question, signal) {
    const response = await send(`${baseUrl.replace(/\/+$/, '')}/api/chat`, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: modelName,
        stream: false,
        format: answerSchemaOf(question),
        options: { temperature: 0 },
        messages: [
          { role: 'system', content: PROMPT },
          { role: 'user', content: question.input },
        ],
      }),
    });
    if (!response.ok) throw new ModelError('service_error');
    const answer = (await response.json()) as {
      done?: boolean;
      done_reason?: string;
      message?: { content?: string };
      prompt_eval_count?: number;
      eval_count?: number;
    };
    if (!answer || typeof answer !== 'object') {
      throw new ModelError('service_error');
    }
    const usage =
      typeof answer.prompt_eval_count === 'number' &&
      typeof answer.eval_count === 'number'
        ? { input: answer.prompt_eval_count, output: answer.eval_count }
        : undefined;
    if (
      !answer.done ||
      (answer.done_reason !== undefined && answer.done_reason !== 'stop')
    ) {
      throw new ModelError('incomplete', usage);
    }
    const text =
      typeof answer.message?.content === 'string' ? answer.message.content : '';
    return { text, ...(usage && { usage }) };
  },
});

/** What the pages say about the model. */
export interface ModelState {
  mode: Config['model']['mode'];
  /** Null while it is off, also when its key or address is missing. */
  name: string | null;
  perDay: number;
}

/** Null means off. Without a key (claude) or address (ollama) it stays off too. */
export function createModel({
  mode,
  apiKey,
  ollamaUrl,
  ollamaModel,
}: Config['model']): Model | null {
  if (mode === 'fake') return fake;
  if (mode === 'claude') return apiKey ? claude(apiKey) : null;
  if (mode === 'ollama') {
    return ollamaUrl ? ollama(ollamaUrl, ollamaModel || 'qwen2.5:1.5b') : null;
  }
  return null;
}
