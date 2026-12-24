import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codesIn } from '../adapters/logs.js';

const FROM = Date.parse('2026-12-01T10:44:00Z');
const count = (...lines: string[]) =>
  codesIn(lines.join('\n'), FROM, FROM + 60_000);
const at = (second: string, text: string) =>
  `2026-12-01T10:44:${second}.123456789Z ${text}`;

test('AT78 known errors become a code and a count', () => {
  assert.deepEqual(
    count(
      at('01', 'Error: connect ECONNREFUSED 10.0.0.2:5432'),
      at('02', 'dial tcp 10.0.0.2:5432: connect: connection refused'),
      at('03', 'FATAL: sorry, too many clients already'),
      at('04', 'password authentication failed for user "canary"'),
      at('05', 'write /data: no space left on device'),
      at('06', 'listening on port 3000'),
      at('07', "Error: Cannot find module '/app/canary.js'"),
      at('08', 'getaddrinfo ENOTFOUND canary.example.com'),
    ),
    {
      connection_refused: 2,
      too_many_connections: 1,
      auth_failed: 1,
      disk_full: 1,
      module_missing: 1,
      dns: 1,
    },
  );
});

test('AT78 a word that only looks like a known error is not one', () => {
  assert.deepEqual(
    count(
      at('01', "ModuleNotFoundError: No module named 'canary'"),
      at('02', 'FileNotFoundError: canary.txt'),
      at('03', 'PageNotFound /favicon.ico'),
      at('04', 'INFO DatabaseAccess layer ready'),
      at('05', 'GET /noauth/health 200'),
      at('06', 'NOAUTH Authentication required.'),
      at('07', "Error: EACCES: permission denied, open '/canary'"),
    ),
    { module_missing: 1, auth_failed: 1, permission_denied: 1 },
  );
});

test('AT78 only the lines of that minute count, whatever is before the time', () => {
  const late = 'connection refused';
  assert.deepEqual(
    count(
      `2026-12-01T10:43:59.999Z ${late}`,
      `2026-12-01T10:45:00Z ${late}`,
      `no time, ${late}`,
      // Docker's own bytes about the stream, one of them a line break.
      `\u0002\u0000\u0000\u0000\u0000\u0000\u0000\n${at('10', late)}`,
      `\u0002\u0000\u0000\u0000\u0000\u0000\u0000\u0050${at('11', late)}\r`,
      `2026-12-01T14:14:30.5+03:30 ${late}`,
    ),
    { connection_refused: 3 },
  );
});
