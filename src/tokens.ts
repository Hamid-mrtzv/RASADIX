import { createHash, randomBytes } from 'node:crypto';

// A token is 256 random bits, so a plain hash is enough: there is nothing to guess.
export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');
