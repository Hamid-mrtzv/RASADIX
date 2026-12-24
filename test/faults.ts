import { readFileSync } from 'node:fs';

/** Something fixtures/faults.json says about one service. */
export interface Prepared {
  service: string;
  made: string;
  /** Why a platform cannot have it. */
  missing?: Record<string, string>;
}
export interface Fault extends Prepared {
  rule: string;
  /** The causes that are true. Any will do when the rule names none. */
  causes?: string[];
  /** Other rules that say something true about it. */
  also?: string[];
  /** Why it cannot be seen on a platform. It counts as not found all the same. */
  blind?: Record<string, string>;
}

interface Seen {
  services: string[];
  findings: { service: string; rule: string; cause: string }[];
}
interface Ratio {
  part: number;
  whole: number;
}

/** Lines of "service|name" and "finding|service|rule|cause". */
export function parse(text: string): Seen {
  const seen: Seen = { services: [], findings: [] };
  for (const line of text.split('\n').filter(Boolean)) {
    const [kind, service = '', rule = '', cause = ''] = line.split('|');
    if (kind === 'service') seen.services.push(service);
    else if (kind === 'finding') seen.findings.push({ service, rule, cause });
    else throw new Error(`This is not a line of a result: ${line}`);
  }
  return seen;
}

/** Compares what was found with what was broken on purpose. */
export function judge(
  platform: string,
  { faults, healthy }: { faults: Fault[]; healthy: Prepared[] },
  seen: Seen,
) {
  const here = ({ missing }: Prepared) => !missing?.[platform];
  const possible = faults.filter(here);
  const says = ({ service, rule, cause }: Seen['findings'][number]) =>
    `${service}: ${[rule, cause].filter(Boolean).join(' ')}`;
  const hits = (fault: Fault) =>
    seen.findings.filter(
      ({ service, rule, cause }) =>
        service === fault.service &&
        rule === fault.rule &&
        (fault.causes?.includes(cause) ?? true),
    );
  const found = possible.filter((fault) => hits(fault).length);
  const wrong = seen.findings.filter((finding) => {
    const fault = possible.find((it) => it.service === finding.service);
    return !(
      fault &&
      (hits(fault).includes(finding) || fault.also?.includes(finding.rule))
    );
  });
  const well = healthy.filter(here).map(({ service }) => service);
  // Nothing can be said about a service that never reported.
  const unseen = well.filter((service) => !seen.services.includes(service));
  const alarmed = well.filter((service) =>
    seen.findings.some((it) => it.service === service),
  );
  return {
    platform,
    /** Of the faults, how many were found with a true cause. */
    detected: { part: found.length, whole: possible.length },
    /** Of the findings, how many were true. */
    correct: {
      part: seen.findings.length - wrong.length,
      whole: seen.findings.length,
    },
    /** Of the services prepared to be well, how many have a finding. */
    alarmed: { part: alarmed.length, whole: well.length - unseen.length },
    unseen,
    /** Not found, although it should have been. */
    missed: possible
      .filter((it) => !found.includes(it) && !it.blind?.[platform])
      .map(({ service }) => service),
    lines: [
      ...faults.map((fault) => {
        const reason = fault.missing?.[platform];
        const [hit] = hits(fault);
        if (reason) return `cannot  ${fault.service}: ${reason}`;
        const blind = fault.blind?.[platform];
        if (blind && !hit) return `BLIND   ${fault.service}: ${blind}`;
        return hit
          ? `found   ${says(hit)}`
          : `MISSED  ${fault.service}: ${fault.rule}`;
      }),
      ...unseen.map((service) => `UNSEEN  ${service}`),
      ...wrong.map((finding) => `WRONG   ${says(finding)}`),
    ],
  };
}

if (import.meta.main) {
  const prepared = JSON.parse(readFileSync('fixtures/faults.json', 'utf8'));
  const results = process.argv.slice(2).map((file) => {
    const platform = file.replace(/^.*\/|\..*$/g, '');
    return judge(platform, prepared, parse(readFileSync(file, 'utf8')));
  });
  const total = (name: 'detected' | 'correct' | 'alarmed') =>
    results.reduce(
      (sum, { [name]: it }) => ({
        part: sum.part + it.part,
        whole: sum.whole + it.whole,
      }),
      { part: 0, whole: 0 },
    );
  const show = ({ part, whole }: Ratio) =>
    `${part}/${whole}${whole ? ` = ${Math.round((100 * part) / whole)}%` : ' = unknown'}`;
  for (const { platform, lines } of results) {
    console.log(`\n${platform}`);
    for (const line of lines) console.log(`  ${line}`);
  }
  const all = {
    platform: 'all',
    detected: total('detected'),
    correct: total('correct'),
    alarmed: total('alarmed'),
  };
  console.log('\nFaults found, true findings, healthy services with a finding');
  for (const it of [...results, all]) {
    console.log(
      `  ${it.platform.padEnd(11)} ${show(it.detected)}, ${show(it.correct)}, ${show(it.alarmed)}`,
    );
  }
  const perfect =
    results.length > 0 &&
    results.every(
      ({ missed, correct, alarmed, unseen }) =>
        missed.length === 0 &&
        correct.part === correct.whole &&
        alarmed.part === 0 &&
        unseen.length === 0,
    );
  process.exitCode = perfect ? 0 : 1;
}
