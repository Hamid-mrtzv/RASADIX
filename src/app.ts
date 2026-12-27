import 'reflect-metadata';
import { join } from 'node:path';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpStatus,
  Inject,
  Logger,
  Module,
  type OnApplicationShutdown,
  Post,
  Res,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Config } from './config.js';
import { createDatabase } from './database.js';
import { ErrorFilter } from './errors.js';
import { Intake } from './events/intake.js';
import { Rejections } from './events/rejections.js';
import { createModel } from './explanation/model.js';
import { PrismaClient } from './generated/prisma/client.js';
import { Incidents } from './incidents/incidents.js';
import { IncidentReader } from './incidents/read.js';
import { Cleaner, CleanSchedule } from './jobs/clean.js';
import { telegram, webhook } from './jobs/destination.js';
import { Explainer, ExplainSchedule } from './jobs/explain.js';
import { Heartbeat } from './jobs/heartbeat.js';
import { Notifier, NotifySchedule } from './jobs/notify.js';
import { Scanner, ScanSchedule } from './jobs/scan.js';
import { Watcher, WatchSchedule } from './jobs/silence.js';
import {
  IncidentsController,
  PagesController,
  SessionController,
  StatusController,
} from './web/controllers.js';
import { Sessions } from './web/sessions.js';

type Reply = { status(code: number): unknown };

@Controller()
class HealthController implements OnApplicationShutdown {
  private readonly logger = new Logger('Health');

  constructor(@Inject(PrismaClient) private readonly db: PrismaClient) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready(@Res({ passthrough: true }) reply: Reply) {
    try {
      await this.db.$queryRaw`SELECT 1`;
    } catch (error) {
      // Driver messages name the host, never the password. The last line is the reason.
      const reason = (error as Error).message.split('\n').at(-1);
      this.logger.warn(`Database check failed: ${reason}`);
      reply.status(HttpStatus.SERVICE_UNAVAILABLE);
      return { status: 'unavailable' };
    }
    return { status: 'ok' };
  }

  // After the running scan and the open requests have finished.
  async onApplicationShutdown() {
    await this.db.$disconnect();
  }
}

@Controller('v1/events')
class EventsController {
  constructor(@Inject(Intake) private readonly intake: Intake) {}

  @Post()
  async receive(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply,
  ) {
    const receipt = await this.intake.receive(authorization ?? '', body);
    reply.status(
      receipt.status === 'accepted' ? HttpStatus.ACCEPTED : HttpStatus.OK,
    );
    return receipt;
  }
}

/**
 * Pages load only files of this application and are never cached. No script inside a
 * page runs. Style attributes may: the sizes of meters and what moves are set there.
 */
function protect(
  _: unknown,
  reply: { setHeader(name: string, value: string): unknown },
  next: () => void,
) {
  reply.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; font-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  );
  reply.setHeader('X-Content-Type-Options', 'nosniff');
  reply.setHeader('Referrer-Policy', 'same-origin');
  reply.setHeader('Cache-Control', 'no-store');
  next();
}

@Module({})
class AppModule {}

/** `clock` is replaceable so tests can run at a fixed time. */
export async function createApp(
  config: Config,
  clock = () => new Date(),
): Promise<NestExpressApplication> {
  const db = createDatabase(config.databaseUrl);
  const model = createModel(config.model);
  const { mode, perDay } = config.model;
  if (mode !== 'off' && !model) {
    const setting = mode === 'ollama' ? 'OLLAMA_URL' : 'ANTHROPIC_API_KEY';
    new Logger('Explain').warn(`${setting} is empty: the model is off`);
  }
  const modelState = { mode, perDay, name: model?.name ?? null };
  const { notifyUrl, heartbeatUrl, keep } = config;
  const destination = config.telegram
    ? telegram(config.telegram)
    : notifyUrl
      ? webhook(notifyUrl)
      : null;
  const notifies = destination !== null;
  const rejections = new Rejections(clock);
  const reader = new IncidentReader(
    db,
    clock,
    modelState,
    notifies,
    rejections,
  );
  const explainer = new Explainer(db, clock, model, perDay);
  const app = await NestFactory.create<NestExpressApplication>(
    {
      module: AppModule,
      controllers: [
        HealthController,
        EventsController,
        SessionController,
        PagesController,
        IncidentsController,
        StatusController,
      ],
      providers: [
        { provide: PrismaClient, useValue: db },
        { provide: Intake, useValue: new Intake(db, clock) },
        { provide: Sessions, useValue: new Sessions(db, clock) },
        {
          provide: Incidents,
          useValue: new Incidents(db, clock, model !== null),
        },
        { provide: IncidentReader, useValue: reader },
        {
          provide: ExplainSchedule,
          useValue: new ExplainSchedule(explainer, model !== null),
        },
        {
          provide: NotifySchedule,
          useValue: new NotifySchedule(
            new Notifier(db, clock, destination),
            notifies,
          ),
        },
        {
          provide: CleanSchedule,
          useValue: new CleanSchedule(new Cleaner(db, clock, keep)),
        },
        ...(config.detection
          ? [
              {
                provide: ScanSchedule,
                useValue: new ScanSchedule(
                  new Scanner(db, clock, model !== null, notifies),
                  heartbeatUrl ? new Heartbeat(heartbeatUrl) : undefined,
                ),
              },
              {
                provide: WatchSchedule,
                useValue: new WatchSchedule(new Watcher(db, clock, notifies)),
              },
            ]
          : []),
      ],
    },
    { bodyParser: false },
  );
  app.disable('x-powered-by');
  app.use(protect);
  app.useStaticAssets(join(import.meta.dirname, 'web/ui/assets'), {
    prefix: '/assets',
    index: false,
    setHeaders: (reply) =>
      // With a version, the address changes when the content does.
      reply.setHeader(
        'Cache-Control',
        reply.req.query.v
          ? 'public, max-age=31536000, immutable'
          : 'public, max-age=86400',
      ),
  });
  app.useBodyParser('json', { limit: '16kb' });
  app.useBodyParser('urlencoded', { limit: '16kb', extended: false });
  app.useGlobalFilters(new ErrorFilter(rejections));
  return app;
}
