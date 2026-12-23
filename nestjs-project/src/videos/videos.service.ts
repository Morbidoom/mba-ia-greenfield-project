import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { isUniqueViolationOn } from '../common/database/pg-errors';
import {
  ChannelNotFoundException,
  InvalidUploadPartsException,
  VideoNotFoundException,
  VideoUploadNotPendingException,
} from '../common/exceptions/domain.exception';
import { STORAGE_KEYS } from '../storage/storage.constants';
import { StorageService } from '../storage/storage.service';
import { CreateVideoDto } from './dto/create-video.dto';
import {
  PresignedPartsResponseDto,
  VideoUploadResponseDto,
} from './dto/video-response.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { generateVideoSlug } from './video-slug.util';
import { toVideoResponse } from './video-response.mapper';
import {
  UPLOAD_PART_SIZE_BYTES,
  VIDEO_SLUG_MAX_ATTEMPTS,
} from './videos.constants';

const SLUG_COLUMN = 'slug';

export function partCountFor(sizeBytes: number): number {
  return Math.ceil(sizeBytes / UPLOAD_PART_SIZE_BYTES);
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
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
