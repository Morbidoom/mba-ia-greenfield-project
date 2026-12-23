import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, UnrecoverableError } from 'bullmq';
import { VIDEO_PROCESSING_QUEUE } from './video-processing.constants';
import { UnprocessableMediaException } from './video-processing.errors';
import { VideoProcessingService } from './video-processing.service';
import type { VideoProcessJobData } from './video-processing.types';

/**
 * Consumer of `video.process` (registered only in `WorkerModule`, never in the
 * API). Failure policy — technical-decisions-phase-03-videos TD-08:
 * - input that is not a video → mark `failed` now, `UnrecoverableError` (no retry);
 * - any other error → rethrow so BullMQ retries with backoff; on the last
 *   attempt the video is marked `failed` with the reason.
 */
@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingProcessor.name);

  constructor(private readonly processingService: VideoProcessingService) {
    super();
  }

  async process(job: Job<VideoProcessJobData>): Promise<void> {
    const { videoId } = job.data;
    try {
      await this.processingService.process(videoId);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const unrecoverable = err instanceof UnprocessableMediaException;
      // attemptsMade counts the attempts that already failed (0 on the first run).
      const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);

      this.logger.error(
        `Processing video ${videoId} failed (attempt ${job.attemptsMade + 1}): ${reason}`,
      );
      if (unrecoverable || lastAttempt) {
        await this.processingService.markFailed(videoId, reason);
      }
      if (unrecoverable) {
        throw new UnrecoverableError(reason);
      }
      throw err;
    }
  }
}
