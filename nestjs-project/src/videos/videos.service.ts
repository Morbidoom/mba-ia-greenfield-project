import { randomUUID } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { isUniqueViolationOn } from '../common/database/pg-errors';
import {
  ChannelNotFoundException,
  InvalidUploadPartsException,
  UploadSizeMismatchException,
  VideoNotFoundException,
  VideoUploadNotPendingException,
} from '../common/exceptions/domain.exception';
import {
  STORAGE_KEYS,
  THUMBNAIL_CONTENT_TYPE,
} from '../storage/storage.constants';
import { isS3ErrorNamed } from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import {
  VIDEO_PROCESS_JOB,
  VIDEO_PROCESS_JOB_OPTIONS,
  VIDEO_PROCESSING_QUEUE,
  videoProcessJobId,
} from '../video-processing/video-processing.constants';
import type { VideoProcessJobData } from '../video-processing/video-processing.types';
import { UploadedPartDto } from './dto/complete-upload.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import {
  PresignedPartsResponseDto,
  VideoResponseDto,
  VideoUploadResponseDto,
} from './dto/video-response.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { buildContentDisposition } from './content-disposition.util';
import { generateVideoSlug } from './video-slug.util';
import { toVideoResponse } from './video-response.mapper';
import {
  MAX_VIDEO_SIZE_BYTES,
  UPLOAD_PART_SIZE_BYTES,
  VIDEO_SLUG_MAX_ATTEMPTS,
} from './videos.constants';

const SLUG_COLUMN = 'slug';

export type VideoAsset = 'stream' | 'download' | 'thumbnail';

/** Storage errors that mean "the part list sent by the client is wrong". */
const INVALID_PARTS_ERRORS = [
  'InvalidPart',
  'InvalidPartOrder',
  'NoSuchUpload',
  'EntityTooSmall',
];

export function partCountFor(sizeBytes: number): number {
  return Math.ceil(sizeBytes / UPLOAD_PART_SIZE_BYTES);
}

@Injectable()
export class VideosService {
  private readonly logger = new Logger(VideosService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly processingQueue: Queue<VideoProcessJobData>,
  ) {}

  /**
   * Pre-registers the video as a draft and starts the direct-to-storage
   * multipart upload (technical-decisions-phase-03-videos TD-02).
   */
  async createDraft(
    userId: string,
    dto: CreateVideoDto,
  ): Promise<VideoUploadResponseDto> {
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) {
      throw new ChannelNotFoundException();
    }

    const id = randomUUID();
    const storageKey = STORAGE_KEYS.videoOriginal(id);
    const uploadId = await this.storageService.createMultipartUpload(
      storageKey,
      dto.content_type,
    );

    let video: Video;
    try {
      video = await this.insertWithUniqueSlug({
        id,
        channel_id: channel.id,
        title: dto.title,
        original_file_name: dto.file_name,
        mime_type: dto.content_type,
        size_bytes: dto.size_bytes,
        storage_key: storageKey,
        upload_id: uploadId,
        status: VideoStatus.DRAFT,
      });
    } catch (err) {
      // Compensation: do not leave an orphan multipart upload in the storage.
      await this.storageService.abortMultipartUpload(storageKey, uploadId);
      throw err;
    }

    const partCount = partCountFor(video.size_bytes);
    const partNumbers = Array.from({ length: partCount }, (_, i) => i + 1);
    const parts = await this.storageService.presignUploadParts(
      storageKey,
      uploadId,
      partNumbers,
    );

    return {
      video: toVideoResponse(video),
      upload: {
        part_size: UPLOAD_PART_SIZE_BYTES,
        part_count: partCount,
        expires_at: this.presignedUrlsExpireAt(),
        parts,
      },
    };
  }

  /** Re-signs part URLs (e.g. expired during a long 10 GiB upload). */
  async presignUploadParts(
    userId: string,
    slug: string,
    partNumbers: number[],
  ): Promise<PresignedPartsResponseDto> {
    const video = await this.findOwnedVideo(userId, slug);
    const uploadId = this.assertUploadPending(video);

    const partCount = partCountFor(video.size_bytes);
    if (partNumbers.some((n) => n < 1 || n > partCount)) {
      throw new InvalidUploadPartsException();
    }

    const parts = await this.storageService.presignUploadParts(
      video.storage_key,
      uploadId,
      [...partNumbers].sort((a, b) => a - b),
    );
    return { expires_at: this.presignedUrlsExpireAt(), parts };
  }

  /**
   * Closes the multipart upload, checks the real size and hands the video to
   * the worker (technical-decisions-phase-03-videos TD-02, TD-08).
   */
  async completeUpload(
    userId: string,
    slug: string,
    parts: UploadedPartDto[],
  ): Promise<VideoResponseDto> {
    const video = await this.findOwnedVideo(userId, slug);
    const uploadId = this.assertUploadPending(video);

    const partCount = partCountFor(video.size_bytes);
    if (parts.some((p) => p.part_number > partCount)) {
      throw new InvalidUploadPartsException();
    }

    try {
      await this.storageService.completeMultipartUpload(
        video.storage_key,
        uploadId,
        parts.map((p) => ({ partNumber: p.part_number, etag: p.etag })),
      );
    } catch (err) {
      if (isS3ErrorNamed(err, ...INVALID_PARTS_ERRORS)) {
        throw new InvalidUploadPartsException();
      }
      throw err;
    }

    const actualSize = await this.storageService.getObjectSize(
      video.storage_key,
    );
    if (actualSize !== video.size_bytes || actualSize > MAX_VIDEO_SIZE_BYTES) {
      await this.storageService.deleteObject(video.storage_key);
      video.status = VideoStatus.FAILED;
      video.upload_id = null;
      video.processing_error = `Uploaded size (${actualSize} bytes) does not match the declared size (${video.size_bytes} bytes)`;
      await this.videoRepository.save(video);
      throw new UploadSizeMismatchException();
    }

    video.status = VideoStatus.PROCESSING;
    video.upload_id = null;
    const saved = await this.videoRepository.save(video);
    await this.enqueueProcessing(saved);
    return toVideoResponse(saved);
  }

  private async enqueueProcessing(video: Video): Promise<void> {
    try {
      await this.processingQueue.add(
        VIDEO_PROCESS_JOB,
        { videoId: video.id },
        { ...VIDEO_PROCESS_JOB_OPTIONS, jobId: videoProcessJobId(video.id) },
      );
    } catch (err) {
      // Without a job nothing would ever move the video out of `processing`.
      this.logger.error(`Could not enqueue processing of video ${video.id}`);
      video.status = VideoStatus.FAILED;
      video.processing_error = 'Could not enqueue the processing job';
      await this.videoRepository.save(video);
      throw err;
    }
  }

  /**
   * Public read of the unique video URL. Ready videos are visible to anyone;
   * any other status only to the owner (technical-decisions-phase-03-videos
   * TD-07 revision, TD-10).
   */
  async findBySlugForViewer(
    slug: string,
    viewerUserId?: string,
  ): Promise<VideoResponseDto> {
    const video = await this.videoRepository.findOne({ where: { slug } });
    if (!video) {
      throw new VideoNotFoundException();
    }
    if (video.status !== VideoStatus.READY) {
      const viewerChannel = viewerUserId
        ? await this.channelsService.findByUserId(viewerUserId)
        : null;
      if (viewerChannel?.id !== video.channel_id) {
        throw new VideoNotFoundException();
      }
    }
    return toVideoResponse(video);
  }

  /**
   * Short-lived presigned URL for a public asset of a ready video; the
   * storage answers range requests with 206 (technical-decisions-phase-03-videos TD-07).
   */
  async getAssetUrl(slug: string, asset: VideoAsset): Promise<string> {
    const video = await this.videoRepository.findOne({
      where: { slug, status: VideoStatus.READY },
    });
    if (!video) {
      throw new VideoNotFoundException();
    }

    if (asset === 'thumbnail') {
      if (!video.thumbnail_key) {
        throw new VideoNotFoundException();
      }
      return this.storageService.presignGetObject(video.thumbnail_key, {
        audience: 'public',
        contentType: THUMBNAIL_CONTENT_TYPE,
        contentDisposition: buildContentDisposition('inline', 'thumbnail.jpg'),
      });
    }

    return this.storageService.presignGetObject(video.storage_key, {
      audience: 'public',
      contentType: video.mime_type,
      contentDisposition: buildContentDisposition(
        asset === 'download' ? 'attachment' : 'inline',
        video.original_file_name,
      ),
    });
  }

  /** Owner-only lookup: a video of another channel is reported as not found. */
  private async findOwnedVideo(userId: string, slug: string): Promise<Video> {
    const channel = await this.channelsService.findByUserId(userId);
    const video = channel
      ? await this.videoRepository.findOne({
          where: { slug, channel_id: channel.id },
        })
      : null;
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  private assertUploadPending(video: Video): string {
    if (video.status !== VideoStatus.DRAFT || !video.upload_id) {
      throw new VideoUploadNotPendingException();
    }
    return video.upload_id;
  }

  private async insertWithUniqueSlug(data: Partial<Video>): Promise<Video> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.videoRepository.save(
          this.videoRepository.create({ ...data, slug: generateVideoSlug() }),
        );
      } catch (err) {
        if (
          !isUniqueViolationOn(err, SLUG_COLUMN) ||
          attempt >= VIDEO_SLUG_MAX_ATTEMPTS
        ) {
          throw err;
        }
      }
    }
  }

  private presignedUrlsExpireAt(): string {
    return new Date(
      Date.now() + this.storageService.presignedUrlExpirationSeconds * 1000,
    ).toISOString();
  }
}
