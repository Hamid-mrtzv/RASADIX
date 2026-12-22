import { createHash } from 'node:crypto';

/** Where a signal belongs in RASADIX. */
export interface Target {
  service: string;
  env: string;
}

/** The same input always gives the same ID, so sending again is harmless. */
export function stableId(prefix: string, ...parts: string[]): string {
  const hash = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return `${prefix}-${hash.slice(0, 32)}`;
}
