import { S3ServiceException } from '@aws-sdk/client-s3';
import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import {
  ChannelNotFoundException,
  InvalidUploadPartsException,
  UploadSizeMismatchException,
  VideoNotFoundException,
  VideoUploadNotPendingException,
} from '../common/exceptions/domain.exception';
import { StorageService } from '../storage/storage.service';
import {
  VIDEO_PROCESS_JOB,
  VIDEO_PROCESSING_QUEUE,
} from '../video-processing/video-processing.constants';
import { Video, VideoStatus } from './entities/video.entity';
import { UPLOAD_PART_SIZE_BYTES } from './videos.constants';
import { partCountFor, VideosService } from './videos.service';

const USER_ID = 'user-1';
const CHANNEL = { id: 'channel-1', user_id: USER_ID };

function uniqueSlugError(): QueryFailedError {
  const err = new QueryFailedError('INSERT', [], new Error()) as any;
  err.code = '23505';
  err.detail = 'Key (slug)=(abc) already exists.';
  return err;
}

function makeVideo(overrides: Partial<Video> = {}): Video {
  return Object.assign(new Video(), {
    id: 'video-1',
    channel_id: CHANNEL.id,
    slug: 'aaaaaaaaaaa',
    title: 'T',
    status: VideoStatus.DRAFT,
    original_file_name: 'f.mp4',
    mime_type: 'video/mp4',
    size_bytes: 10,
    storage_key: 'videos/video-1/original',
    upload_id: 'upload-1',
    thumbnail_key: null,
    duration_seconds: null,
    width: null,
    height: null,
    metadata: null,
    processing_error: null,
    processed_at: null,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  });
}

describe('VideosService', () => {
  let service: VideosService;
  let repo: { create: jest.Mock; save: jest.Mock; findOne: jest.Mock };
  let channels: { findByUserId: jest.Mock };
  let storage: Record<string, jest.Mock | number>;
  let queue: { add: jest.Mock };

  beforeEach(async () => {
    repo = {
      create: jest.fn((data: Partial<Video>) => makeVideo(data)),
      save: jest.fn((v: Video) => Promise.resolve(v)),
      findOne: jest.fn(),
    };
    channels = { findByUserId: jest.fn().mockResolvedValue(CHANNEL) };
    storage = {
      createMultipartUpload: jest.fn().mockResolvedValue('upload-1'),
      abortMultipartUpload: jest.fn().mockResolvedValue(undefined),
      presignUploadParts: jest.fn((_k: string, _u: string, nums: number[]) =>
        Promise.resolve(nums.map((n) => ({ part_number: n, url: `u${n}` }))),
      ),
      completeMultipartUpload: jest.fn().mockResolvedValue(undefined),
      getObjectSize: jest.fn(),
      deleteObject: jest.fn().mockResolvedValue(undefined),
      presignGetObject: jest.fn().mockResolvedValue('http://storage/signed'),
      presignedUrlExpirationSeconds: 3600,
    };
    queue = { add: jest.fn().mockResolvedValue({ id: 'job' }) };

    const moduleRef = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: repo },
        { provide: ChannelsService, useValue: channels },
        { provide: StorageService, useValue: storage },
        { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: queue },
      ],
    }).compile();
    service = moduleRef.get(VideosService);
  });

  describe('partCountFor', () => {
    it('should round up to whole parts', () => {
      expect(partCountFor(1)).toBe(1);
      expect(partCountFor(UPLOAD_PART_SIZE_BYTES)).toBe(1);
      expect(partCountFor(UPLOAD_PART_SIZE_BYTES * 2 + 1)).toBe(3);
      expect(partCountFor(10 * 1024 ** 3)).toBe(160);
    });
  });

  describe('createDraft', () => {
    const dto = {
      title: 'Meu vídeo',
      file_name: 'meu.mp4',
      content_type: 'video/mp4',
      size_bytes: UPLOAD_PART_SIZE_BYTES * 2 + 1,
    };

    it('should save a draft and return one presigned URL per part', async () => {
      const result = await service.createDraft(USER_ID, dto);

      expect(storage.createMultipartUpload).toHaveBeenCalledWith(
        expect.stringMatching(/^videos\/[0-9a-f-]{36}\/original$/),
        'video/mp4',
      );
      const saved = repo.save.mock.calls[0][0] as Video;
      expect(saved).toMatchObject({
        channel_id: CHANNEL.id,
        status: VideoStatus.DRAFT,
        upload_id: 'upload-1',
        storage_key: `videos/${saved.id}/original`,
      });
      expect(saved.slug).toMatch(/^[0-9A-Za-z]{11}$/);
      expect(result.video.status).toBe(VideoStatus.DRAFT);
      expect(result.upload.part_count).toBe(3);
      expect(result.upload.part_size).toBe(UPLOAD_PART_SIZE_BYTES);
      expect(result.upload.parts.map((p) => p.part_number)).toEqual([1, 2, 3]);
      expect(Date.parse(result.upload.expires_at)).toBeGreaterThan(Date.now());
    });

    it('should retry with a new slug on a slug unique violation', async () => {
      repo.save
        .mockRejectedValueOnce(uniqueSlugError())
        .mockImplementationOnce((v: Video) => Promise.resolve(v));

      await service.createDraft(USER_ID, dto);

      expect(repo.save).toHaveBeenCalledTimes(2);
      const [first, second] = repo.save.mock.calls.map((c) => c[0] as Video);
      expect(first.slug).not.toBe(second.slug);
    });

    it('should abort the multipart upload when the insert fails', async () => {
      const failure = new Error('db down');
      repo.save.mockRejectedValue(failure);

      await expect(service.createDraft(USER_ID, dto)).rejects.toBe(failure);
      expect(storage.abortMultipartUpload).toHaveBeenCalledWith(
        expect.stringMatching(/^videos\/.+\/original$/),
        'upload-1',
      );
    });

    it('should give up after the maximum number of slug attempts', async () => {
      repo.save.mockRejectedValue(uniqueSlugError());

      await expect(service.createDraft(USER_ID, dto)).rejects.toBeInstanceOf(
        QueryFailedError,
      );
      expect(repo.save).toHaveBeenCalledTimes(5);
      expect(storage.abortMultipartUpload).toHaveBeenCalled();
    });

    it('should throw ChannelNotFoundException when the user has no channel', async () => {
      channels.findByUserId.mockResolvedValue(null);

      await expect(service.createDraft(USER_ID, dto)).rejects.toBeInstanceOf(
        ChannelNotFoundException,
      );
      expect(storage.createMultipartUpload).not.toHaveBeenCalled();
    });
  });

  describe('presignUploadParts', () => {
    it('should re-sign the requested parts in ascending order', async () => {
      repo.findOne.mockResolvedValue(
        makeVideo({ size_bytes: UPLOAD_PART_SIZE_BYTES * 3 }),
      );

      const result = await service.presignUploadParts(USER_ID, 'slug', [3, 1]);

      expect(storage.presignUploadParts).toHaveBeenCalledWith(
        'videos/video-1/original',
        'upload-1',
        [1, 3],
      );
      expect(result.parts).toHaveLength(2);
    });

    it('should look the video up inside the caller channel only', async () => {
      repo.findOne.mockResolvedValue(null);

      await expect(
        service.presignUploadParts(USER_ID, 'slug', [1]),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      expect(repo.findOne).toHaveBeenCalledWith({
        where: { slug: 'slug', channel_id: CHANNEL.id },
      });
    });

    it('should reject a video that is no longer a draft', async () => {
      repo.findOne.mockResolvedValue(
        makeVideo({ status: VideoStatus.PROCESSING, upload_id: null }),
      );

      await expect(
        service.presignUploadParts(USER_ID, 'slug', [1]),
      ).rejects.toBeInstanceOf(VideoUploadNotPendingException);
    });

    it('should reject a part number beyond the part count', async () => {
      repo.findOne.mockResolvedValue(makeVideo({ size_bytes: 10 }));

      await expect(
        service.presignUploadParts(USER_ID, 'slug', [2]),
      ).rejects.toBeInstanceOf(InvalidUploadPartsException);
    });
  });

  describe('completeUpload', () => {
    const parts = [
      { part_number: 2, etag: '"b"' },
      { part_number: 1, etag: '"a"' },
    ];

    beforeEach(() => {
      repo.findOne.mockResolvedValue(
        makeVideo({ size_bytes: UPLOAD_PART_SIZE_BYTES + 10 }),
      );
      (storage.getObjectSize as jest.Mock).mockResolvedValue(
        UPLOAD_PART_SIZE_BYTES + 10,
      );
    });

    it('should complete the upload, move to processing and enqueue the job', async () => {
      const result = await service.completeUpload(USER_ID, 'slug', parts);

      expect(storage.completeMultipartUpload).toHaveBeenCalledWith(
        'videos/video-1/original',
        'upload-1',
        [
          { partNumber: 2, etag: '"b"' },
          { partNumber: 1, etag: '"a"' },
        ],
      );
      expect(result.status).toBe(VideoStatus.PROCESSING);
      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: VideoStatus.PROCESSING,
          upload_id: null,
        }),
      );
      expect(queue.add).toHaveBeenCalledWith(
        VIDEO_PROCESS_JOB,
        { videoId: 'video-1' },
        expect.objectContaining({
          jobId: 'video-process-video-1',
          attempts: 3,
        }),
      );
    });

    it('should reject a part number beyond the part count', async () => {
      await expect(
        service.completeUpload(USER_ID, 'slug', [
          { part_number: 3, etag: '"c"' },
        ]),
      ).rejects.toBeInstanceOf(InvalidUploadPartsException);
      expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
    });

    it('should translate a storage InvalidPart error', async () => {
      (storage.completeMultipartUpload as jest.Mock).mockRejectedValue(
        new S3ServiceException({
          name: 'InvalidPart',
          $fault: 'client',
          $metadata: {},
        }),
      );

      await expect(
        service.completeUpload(USER_ID, 'slug', parts),
      ).rejects.toBeInstanceOf(InvalidUploadPartsException);
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('should propagate unexpected storage errors as they are', async () => {
      const failure = new Error('network');
      (storage.completeMultipartUpload as jest.Mock).mockRejectedValue(failure);

      await expect(service.completeUpload(USER_ID, 'slug', parts)).rejects.toBe(
        failure,
      );
    });

    it('should mark the video failed and delete the object on size mismatch', async () => {
      (storage.getObjectSize as jest.Mock).mockResolvedValue(5);

      await expect(
        service.completeUpload(USER_ID, 'slug', parts),
      ).rejects.toBeInstanceOf(UploadSizeMismatchException);
      expect(storage.deleteObject).toHaveBeenCalledWith(
        'videos/video-1/original',
      );
      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: VideoStatus.FAILED,
          processing_error: expect.stringContaining('does not match'),
        }),
      );
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('should reject completing a video that is not a draft', async () => {
      repo.findOne.mockResolvedValue(
        makeVideo({ status: VideoStatus.PROCESSING, upload_id: null }),
      );

      await expect(
        service.completeUpload(USER_ID, 'slug', parts),
      ).rejects.toBeInstanceOf(VideoUploadNotPendingException);
    });

    it('should mark the video failed when the job cannot be enqueued', async () => {
      const failure = new Error('redis down');
      queue.add.mockRejectedValue(failure);

      await expect(service.completeUpload(USER_ID, 'slug', parts)).rejects.toBe(
        failure,
      );
      expect(repo.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: VideoStatus.FAILED }),
      );
    });
  });

  describe('findBySlugForViewer', () => {
    it('should show a ready video to an anonymous viewer, with asset URLs', async () => {
      repo.findOne.mockResolvedValue(
        makeVideo({
          status: VideoStatus.READY,
          thumbnail_key: 'videos/video-1/thumbnail.jpg',
        }),
      );

      const result = await service.findBySlugForViewer('aaaaaaaaaaa');

      expect(result.stream_url).toBe('/videos/aaaaaaaaaaa/stream');
      expect(result.download_url).toBe('/videos/aaaaaaaaaaa/download');
      expect(result.thumbnail_url).toBe('/videos/aaaaaaaaaaa/thumbnail');
    });

    it('should hide a processing video from an anonymous viewer', async () => {
      repo.findOne.mockResolvedValue(
        makeVideo({ status: VideoStatus.PROCESSING }),
      );

      await expect(
        service.findBySlugForViewer('aaaaaaaaaaa'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      expect(channels.findByUserId).not.toHaveBeenCalled();
    });

    it('should hide a processing video from another user', async () => {
      repo.findOne.mockResolvedValue(
        makeVideo({ status: VideoStatus.PROCESSING }),
      );
      channels.findByUserId.mockResolvedValue({ id: 'other-channel' });

      await expect(
        service.findBySlugForViewer('aaaaaaaaaaa', 'someone-else'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('should show a failed video to its owner, without asset URLs', async () => {
      repo.findOne.mockResolvedValue(
        makeVideo({ status: VideoStatus.FAILED, processing_error: 'boom' }),
      );

      const result = await service.findBySlugForViewer('aaaaaaaaaaa', USER_ID);

      expect(result.status).toBe(VideoStatus.FAILED);
      expect(result.processing_error).toBe('boom');
      expect(result.stream_url).toBeNull();
    });

    it('should report an unknown slug as not found', async () => {
      repo.findOne.mockResolvedValue(null);

      await expect(
        service.findBySlugForViewer('missing'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });

  describe('getAssetUrl', () => {
    const ready = () =>
      makeVideo({
        status: VideoStatus.READY,
        original_file_name: 'férias.mp4',
        thumbnail_key: 'videos/video-1/thumbnail.jpg',
      });

    it('should only consider ready videos', async () => {
      repo.findOne.mockResolvedValue(null);

      await expect(
        service.getAssetUrl('slug', 'stream'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      expect(repo.findOne).toHaveBeenCalledWith({
        where: { slug: 'slug', status: VideoStatus.READY },
      });
    });

    it('should sign an inline URL with the video type for streaming', async () => {
      repo.findOne.mockResolvedValue(ready());

      await service.getAssetUrl('slug', 'stream');

      expect(storage.presignGetObject).toHaveBeenCalledWith(
        'videos/video-1/original',
        expect.objectContaining({
          audience: 'public',
          contentType: 'video/mp4',
          contentDisposition: expect.stringMatching(/^inline;/),
        }),
      );
    });

    it('should sign an attachment URL with the original name for download', async () => {
      repo.findOne.mockResolvedValue(ready());

      await service.getAssetUrl('slug', 'download');

      expect(storage.presignGetObject).toHaveBeenCalledWith(
        'videos/video-1/original',
        expect.objectContaining({
          contentDisposition: expect.stringContaining(
            'attachment; filename="f_rias.mp4"; filename*=UTF-8\'\'f%C3%A9rias.mp4',
          ),
        }),
      );
    });

    it('should sign the thumbnail as an inline JPEG', async () => {
      repo.findOne.mockResolvedValue(ready());

      await service.getAssetUrl('slug', 'thumbnail');

      expect(storage.presignGetObject).toHaveBeenCalledWith(
        'videos/video-1/thumbnail.jpg',
        expect.objectContaining({ contentType: 'image/jpeg' }),
      );
    });
  });
});
