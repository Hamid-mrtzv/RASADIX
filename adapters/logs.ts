import type { LogCode } from '../src/events/event.js';

/**
 * What a line has to hold. Only the code and a count ever leave this file. Names of
 * errors count as they are written: "FileNotFoundError" holds "eNotFound".
 */
const CODES: Record<LogCode, RegExp[]> = {
  connection_refused: [/\bECONNREFUSED\b/, /connection refused/i],
  too_many_connections: [
    /too many connections|too many clients|remaining connection slots|max number of clients reached/i,
  ],
  auth_failed: [
    /\b(WRONGPASS|NOAUTH)\b/,
    /authentication failed|access denied for user|no password supplied/i,
  ],
  disk_full: [/\bENOSPC\b/, /no space left on device|disk quota exceeded/i],
  out_of_memory: [
    /\bENOMEM\b/,
    /out of memory|OutOfMemoryError|cannot allocate memory/i,
  ],
  port_in_use: [/\bEADDRINUSE\b/, /address already in use/i],
  dns: [
    /\b(ENOTFOUND|EAI_AGAIN)\b/,
    /no such host|name or service not known|name resolution|could not translate host name/i,
  ],
  timeout: [/\bETIMEDOUT\b/, /timed out|i\/o timeout|deadline exceeded/i],
  permission_denied: [
    /\b(EACCES|EPERM)\b/,
    /permission denied|operation not permitted/i,
  ],
  module_missing: [
    /MODULE_NOT_FOUND|cannot find module|ModuleNotFoundError|no module named|ClassNotFoundException|error while loading shared libraries/i,
  ],
};

/**
 * Counts the lines with each known error, from `from` until `to`. Every line has to
 * start with its time. Docker puts up to 8 bytes about the stream before it.
 */
export function codesIn(
  text: string,
  from: number,
  to: number,
): Partial<Record<LogCode, number>> {
  const counts: Partial<Record<LogCode, number>> = {};
  for (const line of text.split('\n')) {
    const [, at = '', said = ''] =
      /^.{0,8}?(\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)) (.*)/s.exec(line) ??
      [];
    const time = Date.parse(at);
    if (!(time >= from && time < to)) continue;
    for (const [code, patterns] of Object.entries(CODES)) {
      if (!patterns.some((it) => it.test(said))) continue;
      counts[code as LogCode] = (counts[code as LogCode] ?? 0) + 1;
    }
  }
  return counts;
}

/** Reads the start of an answer, and no more than this. */
export async function limited(
  response: import('node:http').IncomingMessage,
  most = 1024 * 1024,
): Promise<string> {
  let text = '';
  // One character for each byte: the bytes about the stream are no text.
  for await (const part of response.setEncoding('latin1')) {
    text += part;
    if (text.length >= most) break;
  }
  return text.slice(0, most);
}
