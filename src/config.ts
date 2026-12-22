export interface Config {
  port: number;
  databaseUrl: string;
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

  return { port, databaseUrl };
}
