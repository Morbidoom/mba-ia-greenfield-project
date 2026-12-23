import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import appConfig from './config/app.config';
import databaseConfig from './config/database.config';
import { envValidationSchema } from './config/env.validation';
import queueConfig from './config/queue.config';
import storageConfig from './config/storage.config';
import { ChannelsModule } from './channels/channels.module';
import { buildTypeOrmOptions } from './database/typeorm-options';
import { QueueModule } from './queue/queue.module';
import { UsersModule } from './users/users.module';
import { VideoProcessingModule } from './video-processing/video-processing.module';

/**
 * Root module of the `video-worker` process (technical-decisions-phase-03-videos
 * TD-04): same config, database and storage wiring as the API, no HTTP layer.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [appConfig, databaseConfig, queueConfig, storageConfig],
      validationSchema: envValidationSchema,
      validationOptions: { allowUnknown: true, abortEarly: false },
    }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [databaseConfig.KEY],
      useFactory: buildTypeOrmOptions,
    }),
    // Register the entities of the relation graph Video → Channel → User
    // (autoLoadEntities only knows entities passed to some forFeature).
    UsersModule,
    ChannelsModule,
    QueueModule,
    VideoProcessingModule,
  ],
})
export class WorkerModule {}
