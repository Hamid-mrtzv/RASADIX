import type { Facts, Rule } from '../detection/evaluate.js';
import { NAME } from '../sources/sources.js';

/** A step for the operator to run. The product runs none of them. */
export interface Command {
  about: string;
  command: string;
}

const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$/;

/**
 * The containers of one service. Compose adds "-1" to the name, Swarm adds ".1." and
 * more, and a plain container has none. "api" must not find "api-worker".
 */
const containers = (service: string) =>
  `--filter 'name=^${service}([-_.][0-9]|$)'`;
const newest = (service: string) =>
  `"$(docker ps -alq ${containers(service)})"`;

const list = (service: string) => ({
  about: 'کانتینرهای سرویس و وضعیت هر کدام',
  command: `docker ps -a ${containers(service)}`,
});
const logs = (service: string) => ({
  about: 'آخرین لاگ تازه‌ترین کانتینر سرویس',
  command: `docker logs --tail 50 ${newest(service)}`,
});
const health = (service: string) => ({
  about: 'آخرین نتیجه‌های بررسی سلامت',
  command: `docker inspect -f '{{json .State.Health}}' ${newest(service)}`,
});
const domain = (resource: string, tls: boolean) => ({
  about: 'کد پاسخ دامنه، یا علت برقرار نشدن اتصال',
  command: `curl -sS -o /dev/null -m 10 -w '%{http_code}\\n' ${tls ? 'https' : 'http'}://${resource}/`,
});

const certificate = (resource: string) => ({
  about: 'گواهی دامنه: نام، امضاکننده و زمان پایان آن',
  command: `curl -sS -o /dev/null -m 10 -v https://${resource}/`,
});

const connections = {
  about: 'اتصال‌های بانک به تفکیک وضعیت، در psql همان بانک',
  command: 'SELECT state, count(*) FROM pg_stat_activity GROUP BY state;',
};

const COMMANDS: Record<
  Rule,
  (service: string, resource: string, facts: Facts) => Command[]
> = {
  R1: () => [connections],
  R2: (service) => [list(service), logs(service)],
  R3: (service) => [list(service), logs(service)],
  R4: () => [
    {
      about: 'سهم image، کانتینر، volume و کش ساخت. لاگ‌ها در این عدد نیستند',
      command: 'docker system df',
    },
  ],
  R5: (service) => [
    {
      about: 'نسخهٔ در حال اجرا و زمان ساخت هر کانتینر',
      command: `docker ps ${containers(service)} --format '{{.Names}} {{.Image}} {{.CreatedAt}}'`,
    },
  ],
  R6: (service) => [
    list(service),
    logs(service),
    {
      about:
        'اگر سرویس در Swarm است، مانند برنامه‌های Dokploy: علت شکست هر اجرا',
      command: `docker service ps --no-trunc ${service}`,
    },
  ],
  R7: (service) => [health(service), logs(service)],
  R8: (service) => [
    {
      about: 'سقف حافظه به بایت. صفر یعنی بدون سقف',
      command: `docker inspect -f '{{.HostConfig.Memory}}' ${newest(service)}`,
    },
    {
      about: 'مصرف حافظهٔ همهٔ کانتینرها در این لحظه',
      command: 'docker stats --no-stream',
    },
  ],
  R9: (service, resource, { observed }) => {
    const ask = domain(resource, Number(observed.tls) === 1);
    switch (observed.cause) {
      case 'dns':
      case 'tls':
      case 'cert_expired':
      case 'cert_early':
      case 'cert_name':
      case 'cert_chain':
      case 'proxy':
        return [ask];
      case 'not_ready':
        return [ask, health(service), logs(service)];
      default:
        return [ask, list(service), logs(service)];
    }
  },
  R10: (_, resource) => [certificate(resource)],
  // Whatever runs the backup is not known. The service it belongs to is.
  R11: (service) => [list(service), logs(service)],
};

/** What the state of a service in Kubernetes calls it: "shop/deployment/web". */
const OBJECT =
  /^([a-z0-9][a-z0-9-]*)\/(deployment|statefulset|daemonset|pod|cronjob)\/([a-z0-9][a-z0-9.-]*)$/;

function clusterCommands(
  { rule, resource, facts: { observed } }: Finding,
  object: string | null,
): Command[] {
  const own = (): Command[] => {
    const [, namespace, kind, name] = OBJECT.exec(object ?? '') ?? [];
    if (!namespace) return [];
    const kubectl = `kubectl -n ${namespace}`;
    const pods = {
      about: 'پادهای همین namespace، وضعیت و تعداد ری‌استارت هر کدام',
      command: `${kubectl} get pods -o wide`,
    };
    const events = {
      about:
        'رویدادهای تازه: علت دریافت نشدن image، پیدا نشدن گره یا شکست بررسی سلامت',
      command: `${kubectl} get events --sort-by '.lastTimestamp'`,
    };
    const logs = {
      about: 'آخرین لاگ سرویس',
      command: `${kubectl} logs ${kind}/${name}${kind === 'pod' ? '' : ' --all-pods'} --tail 50`,
    };
    if (kind === 'cronjob') {
      return [
        {
          about: 'زمان‌بندی بکاپ، آخرین اجرا و اینکه متوقف شده است یا نه',
          command: `${kubectl} get cronjob ${name}`,
        },
        {
          about: 'اجراهای همین namespace و نتیجهٔ هر کدام',
          command: `${kubectl} get jobs --sort-by .metadata.creationTimestamp`,
        },
        events,
      ];
    }
    const template = kind === 'pod' ? '.spec' : '.spec.template.spec';
    switch (rule) {
      case 'R4':
        return [];
      case 'R8':
        return [
          {
            about: 'سقف حافظهٔ هر کانتینر. خالی یعنی بدون سقف',
            command: `${kubectl} get ${kind} ${name} -o jsonpath='{${template}.containers[*].resources.limits.memory}'`,
          },
          {
            about: 'مصرف حافظه در این لحظه، اگر metrics-server نصب باشد',
            command: `${kubectl} top pods`,
          },
        ];
      case 'R9':
        return [
          {
            about: 'مقصدهای آمادهٔ هر Service و پورت آنها',
            command: `${kubectl} get endpointslices`,
          },
          pods,
          logs,
        ];
      default:
        return [pods, events, logs];
    }
  };
  if (rule === 'R1') return [connections];
  if (rule === 'R10') return [certificate(resource)];
  return rule === 'R9'
    ? [domain(resource, Number(observed.tls) === 1), ...own()]
    : own();
}

type Finding = { rule: Rule; resource: string; facts: Facts };

/**
 * Names come from labels and settings of others, and an operator will paste this into
 * a shell. So nothing that is not a plain name gets into a command.
 */
export function commandsFor(
  finding: Finding,
  service: string,
  /** Its name in a cluster, null when it has none there, absent on Docker. */
  object?: string | null,
): Command[] {
  const { rule, resource, facts } = finding;
  if (
    !NAME.test(service) ||
    ((rule === 'R9' || rule === 'R10') && !HOST.test(resource))
  )
    return [];
  if (object !== undefined) return clusterCommands(finding, object);
  return COMMANDS[rule](service, resource, facts);
}
