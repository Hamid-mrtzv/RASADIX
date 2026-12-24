import type { Filling } from '../../../detection/disk.js';
import type { Disks as Found, Storage } from '../../../incidents/disks.js';
import { Card, CardDescription, CardTitle } from '../beui/card.js';
import { Amount, type Json, Name, Time, useLanguage } from '../language.js';
import { Facts, Meter, Table } from '../parts.js';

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

export function Disks({ mounts, storage }: Json<Found>) {
  const { words, format } = useLanguage();
  const text = words.disks;
  const size = (bytes: number) =>
    bytes >= GB || bytes === 0
      ? text.gigabytes(bytes / GB)
      : text.megabytes(bytes / 1_000_000);
  return (
    <>
      {mounts.length > 0 && (
        <Table
          head={[text.mount, text.free, text.when, text.last]}
          rows={mounts.map(({ env, service, mount, freePct, at, full }) => ({
            key: `${env}/${service}/${mount}`,
            data: { 'data-disk': mount, 'data-full': full.state },
            cells: [
              <Name of={[service, env]}>{mount}</Name>,
              <span className="inline-flex items-center gap-3">
                <Amount>{format.percent(freePct)}</Amount>
                <Meter percent={freePct} alarm={full.state === 'full'} />
              </span>,
              <span>
                <Full of={full} />
              </span>,
              <Time at={at} />,
            ],
          }))}
        />
      )}
      {storage.map((it) => (
        <Card
          key={`${it.env}/${it.service}`}
          as="section"
          data-storage={it.service}
        >
          <CardTitle className="flex flex-wrap items-baseline gap-2">
            <span>{text.storage(<bdi>{it.service}</bdi>)}</span>
            <bdi className="font-normal text-muted-foreground text-xs">
              {it.env}
            </bdi>
          </CardTitle>
          <Facts
            items={[
              ...(Object.keys(text.parts) as (keyof Storage)[]).map(
                (part) => [text.parts[part], size(it[part])] as const,
              ),
              [text.measured, <Time at={it.at} />],
            ]}
          />
          <CardDescription>{text.note}</CardDescription>
        </Card>
      ))}
    </>
  );
}
