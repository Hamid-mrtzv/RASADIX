import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { evaluate, type Rule, THRESHOLDS } from '../src/detection/evaluate.js';
import type { Event } from '../src/events/event.js';
import { commandsFor } from '../src/reports/commands.js';

const cases: { windowEnd: string; events: Event[] }[] = JSON.parse(
  readFileSync('fixtures/cases.json', 'utf8'),
);
const found = cases.flatMap(({ events, windowEnd }) =>
  evaluate(events, new Date(windowEnd), THRESHOLDS),
);
const rules = Object.keys(
  JSON.parse(readFileSync('contracts/checks.json', 'utf8')),
);

test('AT66 every rule offers a command, and every command only reads', () => {
  assert.deepEqual(
    [...new Set(found.map(({ rule }) => rule))].sort(),
    rules.toSorted(),
  );
  for (const finding of found) {
    const commands = commandsFor(finding, 'shop-api');
    assert.ok(commands.length > 0, finding.rule);
    for (const { command } of commands) {
      assert.match(
        command,
        /^(docker (ps|logs|inspect|stats --no-stream|system df|service ps)\b|curl -sS -o \/dev\/null |SELECT )/,
      );
      // Outside the quotes nothing may start a second command or write a file.
      const bare = command.replaceAll(/'[^']*'/g, '');
      assert.doesNotMatch(bare, /[>|&;`]\s*\S|-X|--data|\n/);
    }
  }
});

test('AT66 the command names the service and the domain of the finding', () => {
  const domain = found.find(({ resource }) => resource === 'admin.example.com');
  assert.ok(domain);
  assert.deepEqual(
    commandsFor(domain, 'shop-api').map(({ command }) => command),
    [
      "curl -sS -o /dev/null -m 10 -w '%{http_code}\\n' https://admin.example.com/",
      "docker ps -a --filter 'name=^shop-api([-_.][0-9]|$)'",
      'docker logs --tail 50 "$(docker ps -alq --filter \'name=^shop-api([-_.][0-9]|$)\')"',
    ],
  );
});

test('AT66 a name that is not a plain name gets into no command', () => {
  const facts = { observed: { cause: 'open', tls: 1 }, limits: {} };
  for (const bad of [
    "a'; reboot #",
    '$(id)',
    'a b',
    '-rf',
    '',
    'a\nid',
    '`id`',
  ]) {
    for (const rule of rules as Rule[]) {
      assert.deepEqual(
        commandsFor({ rule, resource: 'x.test', facts }, bad),
        [],
      );
    }
    assert.deepEqual(
      commandsFor({ rule: 'R9', resource: bad, facts }, 'shop'),
      [],
    );
  }
  // Workloads and partitions have free names, so they are left out of the text.
  for (const rule of ['R3', 'R4', 'R8'] as const) {
    const given = commandsFor({ rule, resource: '$(id)', facts }, 'shop');
    assert.ok(given.length > 0 && !JSON.stringify(given).includes('$(id)'));
  }
});

test('AT69 in a cluster every rule offers kubectl commands that only read', () => {
  for (const finding of found) {
    const commands = commandsFor(finding, 'shop-web', 'shop/deployment/web');
    assert.ok(commands.length > 0 || finding.rule === 'R4', finding.rule);
    for (const { command } of commands) {
      assert.match(
        command,
        /^(kubectl -n shop (get|logs|top)\b|curl -sS -o \/dev\/null |SELECT )/,
      );
      assert.doesNotMatch(command, /docker|secret|yaml|json( |$)/);
      const bare = command.replaceAll(/'[^']*'/g, '');
      assert.doesNotMatch(bare, /[>|&;`$]\s*\S|-X|--data|\n/);
    }
  }
});

test('AT69 the command names the object, and nothing that is not a plain name', () => {
  const facts = { observed: { reason: 'image_pull' }, limits: {} };
  const finding = { rule: 'R6' as const, resource: 'shop-web', facts };
  const of = (object: string) =>
    commandsFor(finding, 'shop-web', object).map(({ command }) => command);
  assert.deepEqual(of('shop/deployment/web'), [
    'kubectl -n shop get pods -o wide',
    "kubectl -n shop get events --sort-by '.lastTimestamp'",
    'kubectl -n shop logs deployment/web --all-pods --tail 50',
  ]);
  assert.ok(of('shop/pod/tool').at(-1)?.endsWith('logs pod/tool --tail 50'));
  // A domain of nobody in a cluster: there is nothing to look at but the domain.
  assert.deepEqual(commandsFor(finding, 'cluster', null), []);
  const domain = found.find(({ rule }) => rule === 'R9');
  assert.ok(domain);
  const [ask, ...others] = commandsFor(domain, 'cluster', null);
  assert.match(ask?.command ?? '', /^curl /);
  assert.deepEqual(others, []);
  for (const bad of [
    '$(id)/pod/x',
    'shop/pod/x;id',
    'shop/secret/x',
    '-A/pod/x',
    'shop/pod/-x',
  ]) {
    assert.deepEqual(of(bad), [], bad);
  }
});
