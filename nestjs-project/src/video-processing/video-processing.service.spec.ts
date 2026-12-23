import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { MediaProbeService } from './media-probe.service';
import { UnprocessableMediaException } from './video-processing.errors';
import { VideoProcessingService } from './video-processing.service';

const PROBE = {
  durationSeconds: 20,
  width: 640,
  height: 360,
  hasVideoStream: true,
  metadata: {
    format_name: 'mp4',
    bit_rate: 1000,
    video_codec: 'h264',
    audio_codec: 'aac',
    frame_rate: 25,
  },
};

describe('VideoProcessingService', () => {
  let service: VideoProcessingService;
  let repo: { findOneBy: jest.Mock; update: jest.Mock };
  let storage: { presignGetObject: jest.Mock; putObject: jest.Mock };
  let probe: { probe: jest.Mock; extractFrame: jest.Mock };

  const video = (status: VideoStatus) =>
    Object.assign(new Video(), {
      id: 'v1',
      status,
      storage_key: 'videos/v1/original',
    });

  beforeEach(async () => {
    repo = { findOneBy: jest.fn(), update: jest.fn() };
    storage = {
      presignGetObject: jest.fn().mockResolvedValue('http://minio/signed'),
      putObject: jest.fn(),
    };
    probe = {
      probe: jest.fn().mockResolvedValue(PROBE),
      extractFrame: jest.fn().mockResolvedValue(Buffer.from([0xff, 0xd8])),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        VideoProcessingService,
        { provide: getRepositoryToken(Video), useValue: repo },
        { provide: StorageService, useValue: storage },
        { provide: MediaProbeService, useValue: probe },
      ],
    }).compile();
    service = moduleRef.get(VideoProcessingService);
  });

  it('should probe through an internal presigned URL and mark the video ready', async () => {
    repo.findOneBy.mockResolvedValue(video(VideoStatus.PROCESSING));

    await service.process('v1');

    expect(storage.presignGetObject).toHaveBeenCalledWith(
      'videos/v1/original',
      { audience: 'internal' },
    );
    expect(probe.extractFrame).toHaveBeenCalledWith('http://minio/signed', 2);
    expect(storage.putObject).toHaveBeenCalledWith(
      'videos/v1/thumbnail.jpg',
      expect.any(Buffer),
      'image/jpeg',
    );
    expect(repo.update).toHaveBeenCalledWith(
      { id: 'v1', status: VideoStatus.PROCESSING },
      expect.objectContaining({
        status: VideoStatus.READY,
        duration_seconds: 20,
        width: 640,
        height: 360,
        metadata: PROBE.metadata,
        thumbnail_key: 'videos/v1/thumbnail.jpg',
        processed_at: expect.any(Date),
      }),
    );
  });

  it.each([VideoStatus.DRAFT, VideoStatus.READY, VideoStatus.FAILED])(
    'should skip a video in %s (duplicate or late delivery)',
    async (status) => {
      repo.findOneBy.mockResolvedValue(video(status));

      await service.process('v1');

      expect(probe.probe).not.toHaveBeenCalled();
      expect(repo.update).not.toHaveBeenCalled();
    },
  );

  it('should skip a video that no longer exists', async () => {
    repo.findOneBy.mockResolvedValue(null);

    await expect(service.process('v1')).resolves.toBeUndefined();
    expect(probe.probe).not.toHaveBeenCalled();
  });

  it('should propagate probe failures without touching the video', async () => {
    repo.findOneBy.mockResolvedValue(video(VideoStatus.PROCESSING));
    probe.probe.mockRejectedValue(new UnprocessableMediaException('nope'));

    await expect(service.process('v1')).rejects.toBeInstanceOf(
      UnprocessableMediaException,
    );
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('should mark failed only a video that is still processing, truncating the reason', async () => {
    await service.markFailed('v1', 'x'.repeat(5000));

    expect(repo.update).toHaveBeenCalledWith(
      { id: 'v1', status: VideoStatus.PROCESSING },
      { status: VideoStatus.FAILED, processing_error: 'x'.repeat(1000) },
    );
  });
});
