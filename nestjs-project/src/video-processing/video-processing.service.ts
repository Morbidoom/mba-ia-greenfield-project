import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  STORAGE_KEYS,
  THUMBNAIL_CONTENT_TYPE,
} from '../storage/storage.constants';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { MediaProbeService } from './media-probe.service';
import { thumbnailTimestamp } from './media-probe.util';
import { PROCESSING_ERROR_MAX_LENGTH } from './video-processing.constants';

/**
 * Runs inside the `video-worker` container (technical-decisions-phase-03-videos
 * TD-04/TD-05/TD-08): extracts metadata and the thumbnail and records the
 * outcome on the video.
 */
@Injectable()
export class VideoProcessingService {
  private readonly logger = new Logger(VideoProcessingService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
    private readonly mediaProbeService: MediaProbeService,
  ) {}

  /**
   * Idempotent: only a video in `processing` is touched, so a duplicate or
   * late delivery of the job is a no-op (at-least-once delivery).
   */
  async process(videoId: string): Promise<void> {
    const video = await this.videoRepository.findOneBy({ id: videoId });
    if (!video) {
      this.logger.warn(`Video ${videoId} no longer exists — skipping job`);
      return;
    }
    if (video.status !== VideoStatus.PROCESSING) {
      this.logger.log(
        `Video ${videoId} is ${video.status}, not processing — skipping job`,
      );
      return;
    }

    // ffprobe/ffmpeg read the object over HTTP range requests: no full download.
    const source = await this.storageService.presignGetObject(
      video.storage_key,
      { audience: 'internal' },
    );
    const probe = await this.mediaProbeService.probe(source);
    const frame = await this.mediaProbeService.extractFrame(
      source,
      thumbnailTimestamp(probe.durationSeconds),
    );

    const thumbnailKey = STORAGE_KEYS.videoThumbnail(video.id);
    await this.storageService.putObject(
      thumbnailKey,
      frame,
      THUMBNAIL_CONTENT_TYPE,
    );

    await this.videoRepository.update(
      { id: video.id, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.READY,
        duration_seconds: probe.durationSeconds,
        width: probe.width,
        height: probe.height,
        metadata: probe.metadata,
        thumbnail_key: thumbnailKey,
        processing_error: null,
        processed_at: new Date(),
      },
    );
    this.logger.log(`Video ${video.id} is ready`);
  }

  /** Terminal failure: retries exhausted or input that can never be processed. */
  async markFailed(videoId: string, reason: string): Promise<void> {
    await this.videoRepository.update(
      { id: videoId, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.FAILED,
        processing_error: reason.slice(0, PROCESSING_ERROR_MAX_LENGTH),
      },
    );
  }
}
