import { createHash } from 'node:crypto';
import { NAME } from '../src/sources/sources.js';

/** Where a signal belongs in RASADIX. */
export interface Target {
  service: string;
  env: string;
}

/**
 * A valid name for what these parts identify. Another name than the plain one
 * carries a hash of the parts, so two things never share it.
 */
export function nameOf(parts: string[], taken = false): string {
  const plain = parts.join('-');
  if (!taken && NAME.test(plain)) return plain;
  const readable = plain
    .replace(/[^A-Za-z0-9_.-]/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, 55);
  const hash = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return `${readable || 'x'}-${hash.slice(0, 8)}`;
}

/** The same parts always give the same ID, so an unchanged event can be resent. */
export function stableId(prefix: string, ...parts: string[]): string {
  const hash = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return `${prefix}-${hash.slice(0, 32)}`;
}
