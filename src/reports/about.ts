import type { Language } from '../language.js';

const fa = {
  containers: 'کانتینرهای سرویس و وضعیت هر کدام',
  newestLog: 'آخرین لاگ تازه‌ترین کانتینر سرویس',
  health: 'آخرین نتیجه‌های بررسی سلامت',
  answer: 'کد پاسخ دامنه، یا علت برقرار نشدن اتصال',
  certificate: 'گواهی دامنه: نام، امضاکننده و زمان پایان آن',
  connections: 'اتصال‌های بانک به تفکیک وضعیت، در psql همان بانک',
  dockerUsage: 'سهم image، کانتینر، volume و کش ساخت. لاگ‌ها در این عدد نیستند',
  versions: 'نسخهٔ در حال اجرا و زمان ساخت هر کانتینر',
  swarmTasks:
    'اگر سرویس در Swarm است، مانند برنامه‌های Dokploy: علت شکست هر اجرا',
  memoryLimit: 'سقف حافظه به بایت. صفر یعنی بدون سقف',
  memoryNow: 'مصرف حافظهٔ همهٔ کانتینرها در این لحظه',
  pods: 'پادهای همین namespace، وضعیت و تعداد ری‌استارت هر کدام',
  events:
    'رویدادهای تازه: علت دریافت نشدن image، پیدا نشدن گره یا شکست بررسی سلامت',
  serviceLog: 'آخرین لاگ سرویس',
  schedule: 'زمان‌بندی بکاپ، آخرین اجرا و اینکه متوقف شده است یا نه',
  jobs: 'اجراهای همین namespace و نتیجهٔ هر کدام',
  containerLimits: 'سقف حافظهٔ هر کانتینر. خالی یعنی بدون سقف',
  podMemory: 'مصرف حافظه در این لحظه، اگر metrics-server نصب باشد',
  endpoints: 'مقصدهای آمادهٔ هر Service و پورت آنها',
};

/** What each command shows. */
export const ABOUT: Record<Language, Record<keyof typeof fa, string>> = {
  fa,
  en: {
    containers: 'The containers of the service and the state of each',
    newestLog: 'The last log of the newest container of the service',
    health: 'The last results of the health check',
    answer: 'The status code of the domain, or why no connection was made',
    certificate:
      'The certificate of the domain: its name, who signed it and when it ends',
    connections: 'Database connections by state, in psql on that database',
    dockerUsage:
      'What images, containers, volumes and the build cache take. Logs are not in these numbers',
    versions: 'The running version and when each container was created',
    swarmTasks:
      'If the service runs in Swarm, as Dokploy applications do: why each task failed',
    memoryLimit: 'The memory limit in bytes. Zero means no limit',
    memoryNow: 'What all containers use right now',
    pods: 'The pods of this namespace, with the state and restarts of each',
    events:
      'Recent events: why an image was not pulled, no node was found or a health check failed',
    serviceLog: 'The last log of the service',
    schedule:
      'The schedule of the backup, its last run and whether it is suspended',
    jobs: 'The jobs of this namespace and how each ended',
    containerLimits: 'The memory limit of each container. Empty means no limit',
    podMemory: 'Memory in use right now, if metrics-server is installed',
    endpoints: 'The ready targets of each Service and their ports',
  },
};
