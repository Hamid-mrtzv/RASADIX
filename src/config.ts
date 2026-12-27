import type { Keep } from './jobs/clean.js';

export interface Config {
  port: number;
  databaseUrl: string;
  /** Off stops the scans. Events are still received and stored. */
  detection: boolean;
  /** Off by default. Without a key (claude) or address (ollama), it stays off too. */
  model: {
    mode: 'off' | 'fake' | 'claude' | 'ollama';
    apiKey: string;
    perDay: number;
    ollamaUrl?: string;
    ollamaModel?: string;
  };
  /** Where new incidents are announced. Empty means off. May hold a secret. */
  notifyUrl: string;
  /** Asked after every complete scan. Empty means off. May hold a secret. */
  heartbeatUrl: string;
  /** Announces to one chat instead. The token is a secret. Without one it is off. */
  telegram: { token: string; chat: string } | null;
  /** Days until records are deleted. */
  keep: Keep;
}

/** Errors name the setting, never its value: the URL holds a password. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const port = Number(env.PORT ?? 3100);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be a whole number from 1 to 65535');
  }

  const databaseUrl = env.DATABASE_URL ?? '';
  const url = URL.parse(databaseUrl);
  if (
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !url.password ||
    /%(?![0-9a-f]{2})/i.test(url.password) ||
    url.pathname.length < 2
  ) {
    throw new Error(
      'DATABASE_URL must look like postgresql://user:password@host:5432/database',
    );
  }

  const detection = env.DETECTION ?? 'on';
  if (detection !== 'on' && detection !== 'off') {
    throw new Error('DETECTION must be on or off');
  }

  const mode = env.MODEL_MODE ?? 'off';
  if (
    mode !== 'off' &&
    mode !== 'fake' &&
    mode !== 'claude' &&
    mode !== 'ollama'
  ) {
    throw new Error('MODEL_MODE must be off, fake, claude or ollama');
  }
  const perDay = Number(env.MODEL_CALLS_PER_DAY ?? 20);
  if (!Number.isInteger(perDay) || perDay < 1 || perDay > 1000) {
    throw new Error(
      'MODEL_CALLS_PER_DAY must be a whole number from 1 to 1000',
    );
  }
  const apiKey = env.ANTHROPIC_API_KEY ?? '';
  if (!/^[\x21-\x7e]*$/.test(apiKey)) {
    throw new Error('ANTHROPIC_API_KEY must not contain spaces or line breaks');
  }
  const ollamaModel = env.OLLAMA_MODEL || 'qwen2.5:1.5b';
  if (!/^[\w.:/@-]+$/.test(ollamaModel)) {
    throw new Error(
      'OLLAMA_MODEL must be a model name without spaces or line breaks',
    );
  }

  const address = (name: string) => {
    const value = env[name] ?? '';
    const target = URL.parse(value);
    if (
      value &&
      (!target ||
        !['http:', 'https:'].includes(target.protocol) ||
        target.username ||
        target.password)
    ) {
      throw new Error(
        `${name} must be an http or https address without a user or password`,
      );
    }
    return value;
  };
  const notifyUrl = address('NOTIFY_URL');
  const heartbeatUrl = address('HEARTBEAT_URL');
  const ollamaUrl = address('OLLAMA_URL');

  const token = env.TELEGRAM_BOT_TOKEN ?? '';
  const chat = env.TELEGRAM_CHAT_ID ?? '';
  // The token becomes part of an address, so nothing else may be in it.
  if (token && !/^\d+:[\w-]+$/.test(token)) {
    throw new Error('TELEGRAM_BOT_TOKEN must be the token from BotFather');
  }
  if (token && !/^(-?\d+|@\w+)$/.test(chat)) {
    throw new Error('TELEGRAM_CHAT_ID must be a number or an @name');
  }
  if (token && notifyUrl) {
    throw new Error('Set NOTIFY_URL or Telegram, not both');
  }

  const days = (name: string, fallback: number) => {
    const value = Number(env[name] ?? fallback);
    if (!Number.isInteger(value) || value < 1 || value > 3650) {
      throw new Error(`${name} must be a whole number from 1 to 3650`);
    }
    return value;
  };
  const keep = {
    events: days('EVENT_TTL_DAYS', 7),
    incidents: days('INCIDENT_TTL_DAYS', 30),
    audits: days('AUDIT_TTL_DAYS', 90),
  };

  return {
    port,
    databaseUrl,
    detection: detection === 'on',
    model: { mode, apiKey, perDay, ollamaUrl, ollamaModel },
    notifyUrl,
    heartbeatUrl,
    telegram: token ? { token, chat } : null,
    keep,
  };
}
