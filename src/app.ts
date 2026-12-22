import 'reflect-metadata';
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
import { PrismaClient } from './generated/prisma/client.js';
import { Scanner, ScanSchedule } from './jobs/scan.js';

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

@Module({})
class AppModule {}

/** `clock` is replaceable so tests can run at a fixed time. */
export async function createApp(
  config: Config,
  clock = () => new Date(),
): Promise<NestExpressApplication> {
  const db = createDatabase(config.databaseUrl);
  const app = await NestFactory.create<NestExpressApplication>(
    {
      module: AppModule,
      controllers: [HealthController, EventsController],
      providers: [
        { provide: PrismaClient, useValue: db },
        { provide: Intake, useValue: new Intake(db, clock) },
        ...(config.detection
          ? [
              {
                provide: ScanSchedule,
                useValue: new ScanSchedule(new Scanner(db, clock)),
              },
            ]
          : []),
      ],
    },
    { bodyParser: false },
  );
  app.useBodyParser('json', { limit: '16kb' });
  app.useGlobalFilters(new ErrorFilter());
  return app;
}
