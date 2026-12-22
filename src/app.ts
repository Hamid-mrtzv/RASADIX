import 'reflect-metadata';
import {
  Controller,
  Get,
  type INestApplication,
  Inject,
  Logger,
  Module,
  type OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaPg } from '@prisma/adapter-pg';
import type { Config } from './config.js';
import { PrismaClient } from './generated/prisma/client.js';

const DATABASE_TIMEOUT_MS = 2000;

@Controller()
class HealthController implements OnModuleDestroy {
  private readonly logger = new Logger('Health');

  constructor(@Inject(PrismaClient) private readonly db: PrismaClient) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready() {
    try {
      await this.db.$queryRaw`SELECT 1`;
    } catch (error) {
      // Driver messages name the host, never the password. The last line is the reason.
      const reason = (error as Error).message.split('\n').at(-1);
      this.logger.warn(`Database check failed: ${reason}`);
      throw new ServiceUnavailableException({ status: 'unavailable' });
    }
    return { status: 'ok' };
  }

  async onModuleDestroy() {
    await this.db.$disconnect();
  }
}

@Module({})
class AppModule {}

export function createApp(config: Config): Promise<INestApplication> {
  const db = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: config.databaseUrl,
      connectionTimeoutMillis: DATABASE_TIMEOUT_MS,
      query_timeout: DATABASE_TIMEOUT_MS,
    }),
  });
  return NestFactory.create({
    module: AppModule,
    controllers: [HealthController],
    providers: [{ provide: PrismaClient, useValue: db }],
  });
}
