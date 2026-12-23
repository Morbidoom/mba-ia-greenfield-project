import { Module } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import queueConfig from '../config/queue.config';

/**
 * Shared BullMQ connection (Redis). Imported by the API (producer) and by the
 * worker (consumer); queues themselves are registered by the modules that use them.
 */
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [queueConfig.KEY],
      useFactory: (cfg: ConfigType<typeof queueConfig>) => ({
        connection: { host: cfg.host, port: cfg.port },
        prefix: cfg.prefix,
      }),
    }),
  ],
  exports: [BullModule],
})
export class QueueModule {}
