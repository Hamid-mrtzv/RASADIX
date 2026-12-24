import { CalendarClock, Container, HardDrive } from 'lucide-react';
import type { Filling } from '../../../detection/disk.js';
import { THRESHOLDS } from '../../../detection/rules.js';
import type { Disks as Found, Storage } from '../../../incidents/disks.js';
import type { Trend } from '../../../incidents/trends.js';
import { Card } from '../beui/card.js';
import { Measure } from '../chart.js';
import { type Json, Name, Time, useLanguage } from '../language.js';
import { Meter, Note } from '../parts.js';

const GB = 1_000_000_000;

const Full = ({ of }: { of: Json<Filling> }) => {
  const { disks } = useLanguage().words;
  switch (of.state) {
    case 'filling':
      return disks.filling(<Time at={of.at} />);
    case 'unknown':
      return disks.noEstimate[of.reason];
    default:
      return disks[of.state];
  }
};

export function Disks({
  mounts,
  storage,
  trends = [],
}: Json<Found> & { trends?: Json<Trend>[] }) {
  const { words } = useLanguage();
  const text = words.disks;
  const size = (bytes: number) =>
    bytes >= GB || bytes === 0
      ? text.gigabytes(bytes / GB)
      : text.megabytes(bytes / 1_000_000);
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      {mounts.map(({ env, service, mount, freePct, full }) => (
        <Measure
          key={`${env}/${service}/${mount}`}
          data-disk={mount}
          data-full={full.state}
          icon={HardDrive}
          name={mount}
          of={[service, env]}
          label={text.free}
          percent={freePct}
          alarm={freePct <= THRESHOLDS.freePct}
          trend={trends.find(
            (it) =>
              it.kind === 'disk' &&
              it.env === env &&
              it.service === service &&
              it.mount === mount,
          )}
        >
          <Note icon={CalendarClock}>
            <Full of={full} />
          </Note>
        </Measure>
      ))}
      {storage.map((it) => {
        const parts = Object.keys(text.parts) as (keyof Storage)[];
        const all = parts.reduce((sum, part) => sum + it[part], 0) || 1;
        return (
          <Card
            key={`${it.env}/${it.service}`}
            as="section"
            data-storage={it.service}
            className="p-4 sm:p-5 lg:col-span-2"
          >
            <h3 className="flex items-center gap-3 text-sm">
              <Container
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground"
              />
              <Name of={[it.service, it.env]}>{text.storage}</Name>
            </h3>
            <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2 xl:grid-cols-4">
              {parts.map((part) => (
                <div
                  key={part}
                  className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5"
                >
                  <dt>{text.parts[part]}</dt>
                  <dd className="tabular-nums">{size(it[part])}</dd>
                  <div className="col-span-2">
                    <Meter percent={(100 * it[part]) / all} />
                  </div>
                </div>
              ))}
            </dl>
            <Note>{text.note}</Note>
          </Card>
        );
      })}
    </div>
  );
}
