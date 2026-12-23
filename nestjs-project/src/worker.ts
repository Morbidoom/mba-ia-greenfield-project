import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { VIDEO_PROCESSING_QUEUE } from './video-processing/video-processing.constants';
import { WorkerModule } from './worker.module';

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  // Close the BullMQ worker gracefully on `docker compose stop` (SIGTERM).
  app.enableShutdownHooks();
  new Logger('VideoWorker').log(
    `Video worker started — consuming queue "${VIDEO_PROCESSING_QUEUE}"`,
  );
}
void bootstrap();
